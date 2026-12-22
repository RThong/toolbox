// 按内容微调:纸有点弯时,四角对准了表格线仍会斜。用文件里的长直线反推弯曲量,再把内容居中
import { type Pixels, type Pt, px } from '../image/pixels';
import type { Bend } from './geometry';
import { solve } from './math';

export const LAYOUT_DPI = 150; // 只为找线和边距,用不着输出分辨率

const mm = (v: number) => px(v, LAYOUT_DPI);
const INK = 170; // 去阴影后低于它算墨迹
const LINE_LEN = mm(8); // 比字和手写笔画长才可能是表格线
const SURE_LEN = mm(20); // 正文里相邻的横笔画也能碰巧连成线,231 页各种字体实测最长 12mm;够长的线才能决定往哪边转
const GAP = 3; // 细线印得淡会断,断这么多行以内仍算同一条
const WOBBLE = 0.5; // 线上各点离直线的均方根偏差(px);文字行也能连成一串,但上下乱跳,靠它区分
const LINE_WIDTH = mm(1.5); // 比它粗的是色块
const MAX_SLOPE = 0.035; // 约 2°;更斜的是手写或斜线
const OUTLIER = 0.006;
const MAX_BEND = mm(8); // 算出的弯曲比这还大,多半是线找错了,宁可不动
const MAX_SHIFT = mm(5); // 边距差得更多,多半是原件排版如此(如只写了半页),不挪
const EDGE = mm(2); // 紧贴纸边的墨迹多半是桌面或阴影

type Ink = { at: (along: number, across: number) => boolean; len: number; wide: number };
type Line = { u: number; v: number; slope: number; n: number }; // u 横向、v 沿线方向的位置(-0.5~0.5)

// 沿一个方向逐行追踪细墨迹,每行最多漂 1.5px,连得够长的就是表格线
function findLines({ at, len, wide }: Ink): Line[] {
  type Track = { x: number; pts: Pt[]; row: number };
  const done: Track[] = [];
  let active: Track[] = [];
  for (let y = EDGE; y < len - EDGE; y++) {
    const next: Track[] = [];
    for (let x = EDGE; x < wide - EDGE; x++) {
      if (!at(y, x)) continue;
      const start = x;
      while (x < wide - EDGE && at(y, x)) x++;
      if (x - start > LINE_WIDTH) continue;
      const mid = (start + x - 1) / 2;
      const track = active.find((t) => t.row < y && Math.abs(t.x - mid) <= 1.5) ?? { x: mid, pts: [], row: y };
      track.pts.push([y, mid]);
      Object.assign(track, { x: mid, row: y });
      next.push(track);
    }
    const waiting = active.filter((t) => t.row < y);
    done.push(...waiting.filter((t) => y - t.row > GAP));
    active = [...next, ...waiting.filter((t) => y - t.row <= GAP)];
  }

  return [...done, ...active]
    .filter(({ pts }) => pts.length >= LINE_LEN)
    .map(({ pts }) => {
      const n = pts.length;
      const my = pts.reduce((a, [y]) => a + y, 0) / n;
      const mx = pts.reduce((a, [, x]) => a + x, 0) / n;
      const slope = pts.reduce((a, [y, x]) => a + (y - my) * (x - mx), 0) / pts.reduce((a, [y]) => a + (y - my) ** 2, 0);
      const wobble = Math.sqrt(pts.reduce((a, [y, x]) => a + (x - mx - slope * (y - my)) ** 2, 0) / n);
      return { u: mx / wide - 0.5, v: my / len - 0.5, slope, n, wobble };
    })
    .filter(({ slope, wobble }) => Math.abs(slope) <= MAX_SLOPE && wobble <= WOBBLE);
}

const basis = (u: number, v: number) => [1, u, v, u * v, v * v];
// 岭回归的权重:线少时只敢改整体角度,线多了才拟合弯曲
const RIDGE = [0.2, 1, 1, 2, 2].map((k) => k * mm(3));

// 斜率是位移沿线方向的导数:先拟合斜率场,再积分得到位移(px)
function fitBend(lines: Line[], len: number): (u: number, v: number) => number {
  const fitSlope = (ls: Line[]) => {
    const rows = ls.map((l) => ({ b: basis(l.u, l.v), ...l }));
    const A = RIDGE.map((r, i) => RIDGE.map((_, j) => rows.reduce((a, l) => a + l.n * l.b[i] * l.b[j], i === j ? r : 0)));
    return solve(A, RIDGE.map((_, i) => rows.reduce((a, l) => a + l.n * l.b[i] * l.slope, 0)));
  };
  const slopeAt = (c: number[], l: Line) => basis(l.u, l.v).reduce((a, b, i) => a + b * c[i], 0);

  const sure = lines.filter((l) => l.n >= SURE_LEN);
  if (!sure.length) return () => 0;

  const rough = fitSlope(sure);
  const [a, b, c, d, e] = fitSlope(lines.filter((l) => Math.abs(l.slope - slopeAt(rough, l)) <= OUTLIER));
  const shift = (u: number, v: number) => len * v * (a + b * u + (v / 2) * (c + d * u) + (e * v * v) / 3);

  const worst = Math.max(...[-0.5, 0, 0.5].flatMap((u) => [-0.5, 0.5].map((v) => Math.abs(shift(u, v)))));
  return worst <= MAX_BEND ? shift : () => 0;
}

// 首尾墨迹到两侧边缘的距离之差的一半:正数表示取景要往正方向挪
function offCenter(counts: Uint32Array): number {
  const solid = (n: number) => n >= 5; // 滤掉零星噪点
  const [first, last] = [counts.findIndex(solid), counts.findLastIndex(solid)];
  const shift = first < 0 ? 0 : (first + last + 1 - counts.length) / 2;

  return Math.abs(shift) <= MAX_SHIFT ? shift : 0;
}

// page:按四角拉正、去过阴影的 LAYOUT_DPI 整页
export function straighten({ data, w, h, ch }: Pixels): Bend {
  const ink = Uint8Array.from({ length: w * h }, (_, i) => Number(data[i * ch + 1] < INK));
  const right = fitBend(findLines({ at: (y, x) => !!ink[y * w + x], len: h, wide: w }), h);
  const down = fitBend(findLines({ at: (x, y) => !!ink[y * w + x], len: w, wide: h }), w);

  const [cols, rows] = [new Uint32Array(w), new Uint32Array(h)];
  for (let y = EDGE; y < h - EDGE; y++)
    for (let x = EDGE; x < w - EDGE; x++) {
      if (!ink[y * w + x]) continue;
      const [u, v] = [x / w - 0.5, y / h - 0.5];
      cols[Math.min(Math.max(Math.round(x - right(u, v)), 0), w - 1)]++;
      rows[Math.min(Math.max(Math.round(y - down(v, u)), 0), h - 1)]++;
    }
  const [cx, cy] = [offCenter(cols), offCenter(rows)];

  return {
    dx: (x, y) => (right(x - 0.5, y - 0.5) + cx) / w,
    dy: (x, y) => (down(y - 0.5, x - 0.5) + cy) / h,
  };
}
