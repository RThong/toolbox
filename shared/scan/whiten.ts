import type { Pixels } from '../image/pixels';
import { percentile } from './math';

const CELL = 32; // 估纸面亮度的格子边长;300dpi 下约 2.7mm
const REACH = 3; // 闭运算半径(格):比这更宽的深色块才会被误当成阴影
const FLOOR = 0.5; // 纸面亮度下限(相对整页):再暗就当成黑底色块 / 照片,不提亮
const [BLACK, WHITE] = [0.1, 0.92]; // 相对纸面亮度:低于 BLACK 压成纯黑,高于 WHITE 提成纯白

function percentileOfHist(hist: Uint32Array, q: number): number {
  const target = hist.reduce((a, b) => a + b, 0) * q;
  let acc = 0;
  return hist.findIndex((n) => (acc += n) >= target);
}

// 去阴影:分通道估出每处「纸本来有多亮」,再除掉它,阴影、光照不匀和偏黄一起消失
// missing 标出的像素最后涂白:先按边缘像素参与估亮度,免得把旁边的纸估得过亮
export function whiten({ data, w, h, ch, missing }: Pixels & { missing?: Uint8Array }): Pixels {
  const [gw, gh] = [Math.ceil(w / CELL), Math.ceil(h / CELL)];
  const near = (g: Float32Array, r: number, pick: (vals: number[]) => number) =>
    g.map((_, i) => {
      const [cx, cy] = [i % gw, Math.floor(i / gw)];
      const vals: number[] = [];
      for (let y = Math.max(cy - r, 0); y <= Math.min(cy + r, gh - 1); y++)
        for (let x = Math.max(cx - r, 0); x <= Math.min(cx + r, gw - 1); x++) vals.push(g[y * gw + x]);
      return pick(vals);
    });

  const out = new Uint8ClampedArray(data);
  for (let k = 0; k < 3; k++) {
    // 格内取 90 分位:避开字的黑,也不被个别噪点带高
    const cells = Float32Array.from({ length: gw * gh }, (_, i) => {
      const hist = new Uint32Array(256);
      const [x0, y0] = [(i % gw) * CELL, Math.floor(i / gw) * CELL];
      for (let y = y0; y < Math.min(y0 + CELL, h); y += 2)
        for (let x = x0; x < Math.min(x0 + CELL, w); x += 2) hist[data[(y * w + x) * ch + k]]++;
      return percentileOfHist(hist, 0.9);
    });
    const floor = Math.max(percentile([...cells], 90) * FLOOR, 1);

    // 先取大再取小(闭运算):填平粗体字、细线,又不把阴影的边界推走
    const closed = near(near(cells, REACH, (v) => Math.max(...v)), REACH, (v) => Math.min(...v));
    const paper = near(closed, 1, (v) => v.reduce((a, b) => a + b, 0) / v.length).map((v) => Math.max(v, floor));

    for (let y = 0; y < h; y++) {
      const gy = Math.min(Math.max((y + 0.5) / CELL - 0.5, 0), gh - 1);
      const y0 = Math.floor(gy);
      const r0 = y0 * gw;
      const r1 = Math.min(y0 + 1, gh - 1) * gw;
      const fy = gy - y0;
      for (let x = 0; x < w; x++) {
        const gx = Math.min(Math.max((x + 0.5) / CELL - 0.5, 0), gw - 1);
        const x0 = Math.floor(gx);
        const x1 = Math.min(x0 + 1, gw - 1);
        const fx = gx - x0;
        const top = paper[r0 + x0] * (1 - fx) + paper[r0 + x1] * fx;
        const bot = paper[r1 + x0] * (1 - fx) + paper[r1 + x1] * fx;
        const i = (y * w + x) * ch + k;
        out[i] = (255 * (data[i] / (top * (1 - fy) + bot * fy) - BLACK)) / (WHITE - BLACK);
      }
    }
  }

  missing?.forEach((gone, i) => gone && out.fill(255, i * ch, i * ch + 3));

  return { data: out, w, h, ch };
}
