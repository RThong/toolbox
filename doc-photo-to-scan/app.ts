import { paint } from '../shared/image/canvas';
import { type Pixels, type Pt, px } from '../shared/image/pixels';
import { firstPage, PdfjsLoadError } from '../shared/pdf/first-page';
import { blurry, sharpen } from '../shared/scan/clarity';
import { OUT_DPI, SLACK, warp } from '../shared/scan/geometry';
import { addWriting, register } from '../shared/scan/original';
import { LAYOUT_DPI, straighten } from '../shared/scan/straighten';
import { mountScan, type Show } from '../shared/scan/ui/mount';
import { whiten } from '../shared/scan/whiten';
import { pageMm } from './page';
import { buildPagePdf } from './pdf';

const $ = <T extends Element>(sel: string) => document.querySelector<T>(sel)!;
const originalBtn = $<HTMLButtonElement>('#original');
const originalInput = $<HTMLInputElement>('#original-file');
const note = $<HTMLParagraphElement>('#original-note');
const ORIGINAL_HINT = note.textContent;

let original: File | undefined; // 原版文件:印刷部分用它的,只从照片取手写

const ui = mountScan({
  names: ['文件'],
  noun: '纸',
  mm: pageMm,
  maxOff: 0.25, // 斜拍约 30° 时四角全对也会偏 18%,比卡片放宽
  band: 0.025, // 窄过纸的页边距:浅色桌面上纸边对比弱,搜宽了会吸到标题文字
  slack: SLACK * 0.99, // 纸角常差一点没拍全;出画部分延伸的是纸边像素,去阴影后就是白纸
  hint: '如果纸本来就不是 A4，内容会被拉伸。',
  quality: 0.55, // 比 85 小约四成;300dpi 下放大 3 倍看小字仍无差别
  draw: drawPage,
  pdf: ([jpg], [mm]) => buildPagePdf(jpg!, mm!),
  slow: true,
  take: takeOriginal,
});

const isPdf = (file: File) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name);

function takeOriginal(file: File): boolean {
  if (!isPdf(file)) return false;
  setOriginal(file);
  if (!ui.hasPhoto()) ui.say('已记下原版，再放入填好的照片。');
  return true;
}

function setOriginal(file?: File) {
  original = file;
  originalBtn.textContent = file ? '移除原版' : '用原版 PDF 提高清晰度';
  note.textContent = file ? `正在结合「${file.name}」…` : ORIGINAL_HINT;
  ui.redraw();
}

const PHOTO_ONLY = '现在显示的是只用照片的结果。';

// 用不上原版时 result 为 null,退回只用照片;宁可不用原版,也不能把手写叠到错的地方
async function withOriginal(file: File, page: Pixels): Promise<{ result: Pixels | null; text: string }> {
  const fail = (why: string) => ({ result: null, text: `${why}${PHOTO_ONLY}` });
  const orig = await firstPage(file, page.w, page.h).catch((e: unknown) => (e instanceof PdfjsLoadError ? 'offline' : 'unreadable'));
  if (orig === 'offline') return fail('读取 PDF 的组件没下载成功，请检查网络，再点「移除原版」重新选一次。');
  if (typeof orig === 'string') return fail(`读不了「${file.name}」，请换成 PDF、JPEG 或 PNG。`);

  try {
    const { place, matched } = register(orig, page);
    if (matched < 0.6) return fail(`「${file.name}」和照片对不上：确认是同一份文件的第一页；照片倒着或横着时先点「旋转 90°」。`);
    return { result: addWriting(orig, page, place), text: `已结合「${file.name}」：印刷部分用原版，手写取自照片。请核对手写有没有缺漏。` };
  } catch {
    return fail(`结合「${file.name}」时出错，可能是内存不足。`);
  }
}

async function drawPage(photo: Pixels, corners: Pt[]): Promise<Show> {
  const mm = pageMm(corners, [photo.w, photo.h]);
  // 直接按 300dpi 拉正:A4 的 600dpi 有 35M 像素,超 iOS canvas 上限,且手机原图也没那么多细节
  const [w, h] = mm.map((v) => px(v, OUT_DPI));
  const [lw, lh] = mm.map((v) => px(v, LAYOUT_DPI));
  const bend = straighten(whiten(warp(photo, corners, lw, lh)));
  const page = whiten(warp(photo, corners, w, h, bend));

  // 对位和取手写的阈值是按没增强的页面定的,所以增强只用在纯照片的结果上
  const combined = original && (await withOriginal(original, page));
  const result = combined?.result || sharpen(page);
  const clear = !!combined?.result || !blurry(page);

  return (out) => {
    paint(out, result);
    note.textContent = combined?.text ?? ORIGINAL_HINT;
    $<HTMLParagraphElement>('#blurry').hidden = clear;
    $<HTMLDivElement>('.sheet').style.aspectRatio = mm.join(' / ');
  };
}

originalBtn.addEventListener('click', () => (original ? setOriginal() : originalInput.click()));
originalInput.addEventListener('change', () => {
  const file = originalInput.files?.[0];
  originalInput.value = '';
  if (file) setOriginal(file);
});
