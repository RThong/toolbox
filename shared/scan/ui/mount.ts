// 扫描类页面的共用界面:选照片、找四角、拖红点、下载。各页的差别由 ScanKind 传进来
import { toJpeg } from '../../image/canvas';
import type { Gray, Pixels, Pt } from '../../image/pixels';
import { detect, loadModel } from '../detect';
import { grayHalf, ratioOff, refineStable, snapCornerStable, turned, validQuad } from '../geometry';

type Side = {
  src: ImageData;
  gray: Gray;
  corners: Pt[]; // 按照片里的位置排:左上/右上/右下/左下
  placed: string; // 出图后要说的话:四角找得准不准
  told: boolean; // 说过没有
  turn: number; // 内容顺时针转了几个 90°
  url: string;
};

// corners 都已按用户选的方向转好:左上/右上/右下/左下
// 把算好的结果放上页面。和计算分开:算完时用户可能又改了,过期的结果不能露面
export type Show = (out: HTMLCanvasElement) => void;

type ScanKind = {
  names: string[]; // 每个照片位的名字,与页面里的 .slot 一一对应
  noun: string; // 拍的是什么,用在提示语里
  mm: (corners: Pt[], photo: Pt) => Pt; // 实物尺寸;photo 是照片宽高
  maxOff: number; // 长宽比偏差超过它就提示
  band: number; // 贴边搜索半宽(占画面短边比例)
  slack: number; // 角点可拖出画面多少
  hint: string; // 长宽比不对时的补充提示
  quality: number; // PDF 里 JPEG 的质量
  draw: (photo: Pixels, corners: Pt[]) => Show | Promise<Show>;
  pdf: (jpgs: (Uint8Array | null)[], mm: (Pt | undefined)[]) => Promise<Uint8Array>;
  slow?: boolean; // draw 要算好几秒:先盖上「处理中」
  take?: (file: File) => boolean; // 不是照片、由页面自己处理的文件,收下就返回 true
};

const CORNER_NAMES = ['左上角', '右上角', '右下角', '左下角'];
const SVG_NS = 'http://www.w3.org/2000/svg';

const $ = <T extends Element>(sel: string) => document.querySelector<T>(sel)!;

export function mountScan(kind: ScanKind) {
  const slots = [...document.querySelectorAll<HTMLButtonElement>('.slot')];
  const fileInput = $<HTMLInputElement>('#file');
  const statusEl = $<HTMLParagraphElement>('#status');
  const downloadBtn = $<HTMLButtonElement>('#download');
  const editor = $<HTMLDivElement>('#editor');
  const photo = $<HTMLImageElement>('#photo');
  const overlay = $<SVGSVGElement>('#overlay');
  const quad = $<SVGPolygonElement>('#quad');
  const warnEl = $<HTMLParagraphElement>('#warn');
  const snap = $<HTMLInputElement>('#snap');

  const sides: (Side | undefined)[] = kind.names.map(() => undefined);
  // load / run:最近一次读照片、出图的序号,对不上就是过期的;loading / drawing:还没完成
  const jobs = slots.map(() => ({ load: 0, run: 0, loading: false, drawing: false }));
  let active = 0;
  let pickingFor = 0;
  let modelOk = true;

  // 模型下载进度只能盖掉临时的话,不能盖掉「读不了」这类用户需要看到的
  let passing = true;
  const say = (text: string, temporary = false) => {
    statusEl.textContent = text;
    passing = temporary;
  };
  const sayModel = (text: string) => passing && say(text, true);

  // 页面一打开就开始下载模型,用户放照片时多半已就绪
  sayModel('正在加载识别模型…（只有第一次打开需要下载）');
  loadModel((ratio) => sayModel(`正在加载识别模型… ${Math.round(ratio * 100)}%（只有第一次打开需要下载）`)).then(
    () => sayModel('识别模型已就绪。'),
    () => {
      modelOk = false;
      sayModel(`识别模型加载失败：可以继续用，四角需要手动拖到${kind.noun}的角上。`);
    },
  );

  // iOS Safari 单个 canvas 上限约 16.7M 像素,24MP 的手机原图得先缩;12M 像素给 300dpi 整页 A4(8.7M)也够
  const MAX_PIXELS = 12e6;

  async function decode(file: File): Promise<ImageBitmap> {
    const full = await createImageBitmap(file);
    const k = Math.sqrt(MAX_PIXELS / (full.width * full.height));
    if (k >= 1) return full;
    const small = await createImageBitmap(full, {
      resizeWidth: Math.round(full.width * k),
      resizeHeight: Math.round(full.height * k),
      resizeQuality: 'high',
    });
    full.close();
    return small;
  }

  // 模型认不出时也要给用户一个能拖的起点,不能卡住
  function fallbackQuad(w: number, h: number): Pt[] {
    const [mw, mh] = kind.mm([[0, 0], [w, 0], [w, h], [0, h]], [w, h]);
    const cw = Math.min(w * 0.8, h * 0.8 * (mw / mh));
    const ch = cw * (mh / mw);
    const [x0, y0] = [(w - cw) / 2, (h - ch) / 2];
    return [[x0, y0], [x0 + cw, y0], [x0 + cw, y0 + ch], [x0, y0 + ch]];
  }

  // 有照片还没处理完时不让下载,否则存下来的是上一次的结果
  function updateBusy() {
    jobs.forEach(({ loading, drawing }, i) => slots[i].classList.toggle('busy', loading || drawing));
    const ready = sides.some(Boolean) && sides.every((s, i) => !s || slots[i].classList.contains('filled'));
    downloadBtn.disabled = !ready || jobs.some(({ loading, drawing }) => loading || drawing);
  }

  async function load(i: number, file: File) {
    if (kind.take?.(file)) return;
    if (!file.type.startsWith('image/')) {
      say(`「${file.name}」不是图片，请换一张照片。`);
      return;
    }
    say(`正在识别${kind.names[i]}照片…`, true);
    const job = jobs[i];
    const id = ++job.load;
    job.loading = true;
    updateBusy();

    try {
      // createImageBitmap 默认按 EXIF 转正,与 <img> 的显示方向一致
      const bitmap = await decode(file);
      const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d', { willReadFrequently: true })!;
      ctx.drawImage(bitmap, 0, 0);
      const src = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
      const gray = grayHalf({ data: src.data, w: src.width, h: src.height, ch: 4 });

      // 识别失败只是少了自动框,不算读图失败
      const rough = (modelOk && (await detect(bitmap).catch(() => null))) || null;
      // 精修失败(如纸边贴着画面边缘)时,模型的粗框仍比默认框准
      const usable = (c: Pt[] | null) => (c && validQuad(c, src.width, src.height) ? c : null);
      const exact = usable(rough && refineStable(gray, rough, kind.band));
      const found = exact ?? usable(rough);
      const corners = found ?? fallbackQuad(src.width, src.height);
      const placed = exact
        ? `${kind.names[i]}已放好。`
        : found
          ? `${kind.names[i]}已放好，但四角只是大致位置，请检查红点有没有对准${kind.noun}的角。`
          : `没认出${kind.names[i]}照片里的${kind.noun}，请把四个红点拖到${kind.noun}的角上。`;

      if (id !== job.load) return;

      const old = sides[i];
      if (old) URL.revokeObjectURL(old.url);
      sides[i] = { src, gray, corners, placed, told: false, turn: 0, url: URL.createObjectURL(file) };
      select(i); // 出图前就切过去:出图要几秒,期间拖红点不能对着旧照片

      // 要先看到照片效果才用得上的控件
      document.querySelectorAll<HTMLElement>('.after-photo').forEach((el) => (el.hidden = false));
      await render(i);
    } catch {
      if (id === job.load) say(`读不了「${file.name}」：浏览器不支持这种图片格式（如 HEIC）、文件已损坏或图片太大，请换成 JPEG 或 PNG。`);
    } finally {
      if (id === job.load) job.loading = false;
      updateBusy();
    }
  }

  const facing = (s: Side) => turned(s.corners, s.turn);
  const sideMm = (s: Side) => kind.mm(facing(s), [s.src.width, s.src.height]);

  async function render(i: number) {
    const s = sides[i];
    if (!s) return;
    const job = jobs[i];
    const run = ++job.run;
    job.drawing = true;
    updateBusy();

    try {
      // 要算好几秒:先让浏览器画出「处理中」;期间又有新改动就只算最后一次
      if (kind.slow) await new Promise((r) => setTimeout(r, 50));
      if (run !== job.run) return;
      const show = await kind.draw({ data: s.src.data, w: s.src.width, h: s.src.height, ch: 4 }, facing(s));
      if (run !== job.run) return;

      const canvas = slots[i].querySelector('canvas')!;
      show(canvas);
      canvas.hidden = false;
      slots[i].classList.add('filled');
      slots[i].setAttribute('aria-label', `${kind.names[i]}：点击调整四角`);
      // 第一次出图可能被旋转、拖角取代,所以由真正画上去的这次来说
      if (!s.told) say(s.placed);
      s.told = true;
    } catch {
      if (run !== job.run) return;
      slots[i].classList.remove('filled');
      s.told = false;
      say('处理失败，可能是内存不足。请刷新页面后重试。');
    } finally {
      if (run === job.run) job.drawing = false;
      updateBusy();
    }
  }

  const handles = CORNER_NAMES.map((name) => {
    const c = document.createElementNS(SVG_NS, 'circle');
    c.setAttribute('class', 'handle');
    c.setAttribute('tabindex', '0');
    c.setAttribute('role', 'button');
    c.setAttribute('aria-label', `${name}，方向键移动`);
    overlay.append(c);
    return c;
  });

  function select(i: number) {
    active = i;
    slots.forEach((s, k) => s.classList.toggle('active', k === i));
    const s = sides[i];
    $<HTMLParagraphElement>('#editor-empty').hidden = !!s;
    editor.hidden = !s;
    if (!s) return;

    $<HTMLHeadingElement>('#editor-title').textContent = kind.names[i];
    photo.src = s.url;
    photo.alt = `${kind.names[i]}原图`;
    overlay.setAttribute('viewBox', `0 0 ${s.src.width} ${s.src.height}`);
    drawQuad();
    updateWarn();
  }

  // 红点按屏幕尺寸定大小(半径 11px,手指也按得准),而不是按原图:原图缩进手机屏后会只剩几个像素
  function sizeHandles() {
    const s = sides[active];
    if (!s || !photo.clientWidth || !photo.clientHeight) return;
    const scale = Math.max(s.src.width / photo.clientWidth, s.src.height / photo.clientHeight);
    handles.forEach((h) => h.setAttribute('r', String(11 * scale)));
  }

  photo.addEventListener('load', sizeHandles);
  new ResizeObserver(sizeHandles).observe(photo);

  function drawQuad() {
    const s = sides[active];
    if (!s) return;
    quad.setAttribute('points', s.corners.map((p) => p.join(',')).join(' '));
    handles.forEach((h, k) => {
      h.setAttribute('cx', String(s.corners[k][0]));
      h.setAttribute('cy', String(s.corners[k][1]));
    });
  }

  // 只在松手 / 抬键时更新:拖动中每帧改写 role=alert 会让读屏软件连续播报
  function updateWarn() {
    const s = sides[active];
    if (!s) return;
    const off = ratioOff(facing(s), sideMm(s));
    warnEl.hidden = off <= kind.maxOff;
    warnEl.textContent = `四角可能没对准：框出的长宽比和标准尺寸差了 ${Math.round(off * 100)}%。把红点拖到${kind.noun}的角上；${kind.hint}`;
  }

  function commit(k: number) {
    const s = sides[active];
    if (!s) return;
    const snapped = snap.checked && snapCornerStable(s.gray, s.corners, k, kind.band);
    if (snapped && validQuad(snapped, s.src.width, s.src.height)) s.corners = snapped;
    drawQuad();
    updateWarn();
    render(active);
  }

  const toSvg = (e: PointerEvent): Pt => {
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(overlay.getScreenCTM()!.inverse());
    return [p.x, p.y];
  };

  const MOVES: Record<string, Pt> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

  const limit = (v: number, size: number) => Math.min(Math.max(v, -kind.slack * size), (1 + kind.slack) * size);
  const inside = (s: Side, [x, y]: Pt): Pt => [limit(x, s.src.width), limit(y, s.src.height)];

  handles.forEach((h, k) => {
    h.addEventListener('pointerdown', (e) => {
      h.setPointerCapture(e.pointerId);
      h.classList.add('dragging');
    });
    h.addEventListener('pointermove', (e) => {
      const s = sides[active];
      if (!s || !h.hasPointerCapture(e.pointerId)) return;
      s.corners[k] = inside(s, toSvg(e));
      drawQuad();
    });
    // cancel:手机上拖到一半被系统手势或来电打断,也按松手处理
    ['pointerup', 'pointercancel'].forEach((type) =>
      h.addEventListener(type, () => {
        h.classList.remove('dragging');
        commit(k);
      }),
    );

    // 键盘微调不吸附:每步很小,一吸附就会被拉回原处
    h.addEventListener('keydown', (e) => {
      const s = sides[active];
      const d = MOVES[e.key];
      if (!s || !d) return;
      e.preventDefault();
      const unit = Math.min(s.src.width, s.src.height) * 0.002 * (e.shiftKey ? 10 : 1);
      s.corners[k] = inside(s, [s.corners[k][0] + d[0] * unit, s.corners[k][1] + d[1] * unit]);
      drawQuad();
    });
    h.addEventListener('keyup', (e) => {
      if (!MOVES[e.key]) return;
      updateWarn();
      render(active);
    });
  });

  slots.forEach((slot, i) => {
    slot.addEventListener('click', () => {
      if (sides[i]) return select(i);
      pickingFor = i;
      fileInput.click();
    });
    slot.addEventListener('dragover', (e) => {
      e.preventDefault();
      slot.classList.add('over');
    });
    slot.addEventListener('dragleave', () => slot.classList.remove('over'));
    slot.addEventListener('drop', (e) => {
      e.preventDefault();
      slot.classList.remove('over');
      const file = e.dataTransfer?.files[0];
      if (file) load(i, file);
    });
  });

  $<HTMLButtonElement>('#rotate').addEventListener('click', () => {
    const s = sides[active];
    if (!s) return;
    s.turn = (s.turn + 1) % 4;
    updateWarn();
    render(active);
  });

  $<HTMLButtonElement>('#replace').addEventListener('click', () => {
    pickingFor = active;
    fileInput.click();
  });

  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (file) load(pickingFor, file);
  });

  downloadBtn.addEventListener('click', async () => {
    // 编码要一会儿,期间可能又旋转:尺寸和画面都取点击这一刻的
    const sizes = sides.map((s) => s && sideMm(s));
    const bytes = await Promise.all(slots.map((slot, i) => (sides[i] ? toJpeg(slot.querySelector('canvas')!, kind.quality) : null)))
      .then((jpgs) => kind.pdf(jpgs, sizes))
      .catch(() => null);
    if (!bytes) {
      say('生成 PDF 失败，请刷新页面后重试。');
      return;
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/pdf' }));
    a.download = '扫描件.pdf';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    say(`已下载 扫描件.pdf（${Math.round(bytes.length / 1024)} KB）。`);
  });

  return { say, redraw: () => render(active), hasPhoto: () => !!sides[active] };
}
