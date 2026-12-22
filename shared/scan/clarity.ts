// 单张照片的清晰度:判断小字糊没糊(blurry),以及把没糊死的字加深、磨利(sharpen)
// 输入都是 300dpi、去过阴影的整页(纸面 = 255)
import type { Pixels } from '../image/pixels';

const EVERY = 5; // 隔几行抽一行,够统计了
const SWING = 12; // 小于它的起伏是噪点
const MIN_SAMPLES = 300; // 样本太少(几乎空白、只有大字)就不下结论

// 笔画间的窄缝:手机的自动锐化会把边缘磨利,只看边缘会漏判;但糊死的缝透不出白底,锐化也救不回来
const NARROW = 12; // 约 1mm 内的「黑-白-黑」
const OPEN = 0.8; // 透出的白达到纸面的八成才算没糊
// 以一份密排小字的申请表校准:原版扫描 0.55,小字已认不清的手机照片 0.70,清楚的稀疏文字 0.28
const MAX_CLOSED = 0.65;
// 从白到黑要过渡多少 px:专抓整体虚焦、手抖。同一份原版加模糊,到 4.5 左右小字就认不出了
const MAX_EDGE = 5;

// 沿一条线取出交替的明暗极值点
function extremes(at: (i: number) => number, n: number): { v: number; i: number; steep: number }[] {
  const out: { v: number; i: number; steep: number }[] = [];
  let [dir, v, i, steep] = [0, at(0), 0, 0];
  for (let k = 1; k < n; k++) {
    const x = at(k);
    steep = Math.max(steep, Math.abs(x - at(k - 1)));
    const onward = dir >= 0 ? x >= v : x <= v;
    if (onward) [v, i] = [x, k];
    else if (Math.abs(x - v) > SWING) {
      out.push({ v, i, steep });
      [dir, v, i, steep] = [dir >= 0 ? -1 : 1, x, k, Math.abs(x - at(k - 1))];
    }
  }
  return out;
}

function measure({ data, w, h, ch }: Pixels): { closed: number; edge: number } {
  const passes = [
    { n: w, step: 1, lines: h, lineStep: w },
    { n: h, step: w, lines: w, lineStep: 1 },
  ].map(({ n, step, lines, lineStep }) => {
    const edges = new Uint32Array(300); // 每格 0.1px
    let [gaps, closed, total] = [0, 0, 0];
    for (let l = 0; l < lines; l += EVERY) {
      const ex = extremes((i) => data[(l * lineStep + i * step) * ch + 1], n);
      for (let k = 1; k < ex.length; k++) {
        const [a, b, c] = [ex[k - 1], ex[k], ex[k + 1]];
        const drop = Math.abs(b.v - a.v);
        if (drop > 120) {
          edges[Math.min(Math.floor((drop / Math.max(b.steep, 1)) * 10), 299)]++;
          total++;
        }
        const dark = c && Math.max(a.v, c.v);
        if (!c || b.v < a.v || c.i - a.i > NARROW || dark > 130) continue;
        gaps++;
        if ((b.v - dark) / (255 - dark) < OPEN) closed++;
      }
    }
    let acc = 0;
    return { gaps, closed, edge: total < MIN_SAMPLES ? 0 : edges.findIndex((c) => (acc += c) >= total / 2) / 10 };
  });

  const gaps = passes[0].gaps + passes[1].gaps;
  return {
    closed: gaps < MIN_SAMPLES ? 0 : (passes[0].closed + passes[1].closed) / gaps,
    edge: Math.max(passes[0].edge, passes[1].edge), // 手抖往往只糊一个方向,取较糊的
  };
}

export function blurry(page: Pixels): boolean {
  const { closed, edge } = measure(page);
  return closed > MAX_CLOSED || edge > MAX_EDGE;
}

const RADIUS = 2;
const AMOUNT = 0.7; // 再大就会在笔画外勒出白边、把纸纹也提出来
const GAMMA = 1.4; // >1 让灰笔迹变黑,纸面 255 不受影响

// 反锐化 + 压深。只放大照片里已有的明暗差,不生成任何笔画
export function sharpen({ data, w, h, ch }: Pixels): Pixels {
  const out = new Uint8ClampedArray(data);
  const curve = Uint8Array.from({ length: 256 }, (_, v) => Math.round(255 * Math.min(Math.max((v - 30) / 212, 0), 1) ** GAMMA));
  const lum = new Float32Array(w * h);
  for (let i = 0; i < lum.length; i++) lum[i] = (data[i * ch] + 2 * data[i * ch + 1] + data[i * ch + 2]) / 4;

  // 亮度做一次方框模糊,三个通道加同样的增量,免得字边出彩边
  const size = 2 * RADIUS + 1;
  const rows = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = RADIUS; x < w - RADIUS; x++) {
      const i = y * w + x;
      rows[i] = (lum[i - 2] + lum[i - 1] + lum[i] + lum[i + 1] + lum[i + 2]) / size;
    }
  for (let y = RADIUS; y < h - RADIUS; y++)
    for (let x = RADIUS; x < w - RADIUS; x++) {
      const i = y * w + x;
      const soft = (rows[i - 2 * w] + rows[i - w] + rows[i] + rows[i + w] + rows[i + 2 * w]) / size;
      const add = AMOUNT * (lum[i] - soft);
      for (let k = 0; k < 3; k++) out[i * ch + k] = curve[Math.min(Math.max(Math.round(data[i * ch + k] + add), 0), 255)];
    }

  return { data: out, w, h, ch };
}
