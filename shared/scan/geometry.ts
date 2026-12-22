// 四角与透视:贴边、校验、旋转、拉正。不碰 DOM
import type { Gray, Pixels, Pt } from '../image/pixels';
import { percentile, solve } from './math';

export const OUT_DPI = 300; // 扫描仪默认档,实测最小字(约 1.5mm 高)仍清晰;600dpi 体积约 ×3

const F = 2; // 精修时降采样倍数
const K = 4; // 台阶两侧各取 K 像素求均值,平掉背景纹理
export const BAND = 0.06; // 精修搜索半宽(占画面短边比例);实测 DocAligner 粗定位最大偏差为短边 1.5%,留足余量
const SIGMA = 2;

export function grayHalf({ data, w, h, ch }: Pixels): Gray {
  const W = Math.floor(w / F);
  const H = Math.floor(h / F);
  const g = new Float32Array(W * H);
  const lum = (x: number, y: number) => {
    const i = (y * w + x) * ch;
    return 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  };
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++)
      g[y * W + x] = (lum(2 * x, 2 * y) + lum(2 * x + 1, 2 * y) + lum(2 * x, 2 * y + 1) + lum(2 * x + 1, 2 * y + 1)) / 4;

  return blur({ data: g, w: W, h: H });
}

function blur({ data, w, h }: Gray): Gray {
  const r = Math.ceil(3 * SIGMA);
  const raw = Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / (2 * SIGMA * SIGMA)));
  const sum = raw.reduce((a, b) => a + b, 0);
  const kernel = raw.map((v) => v / sum);
  const pass = (src: Float32Array, dx: number, dy: number) => {
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        let acc = 0;
        for (let k = -r; k <= r; k++) {
          const xx = Math.min(Math.max(x + k * dx, 0), w - 1);
          const yy = Math.min(Math.max(y + k * dy, 0), h - 1);
          acc += src[yy * w + xx] * kernel[k + r];
        }
        out[y * w + x] = acc;
      }
    return out;
  };

  return { data: pass(pass(data, 1, 0), 0, 1), w, h };
}

// step[i] = 后 K 像素均值 − 前 K 像素均值,对应位置 i+K
export function step(a: number[]): number[] {
  const c = a.reduce((acc, v) => (acc.push(acc[acc.length - 1] + v), acc), [0]);
  const win = c.slice(K).map((v, i) => (v - c[i]) / K);

  return win.slice(K).map((v, i) => v - win[i]);
}

// 沿法线由外向内取一段亮度,最强的「暗→亮」台阶就是边。
// 手拖后吸附也用最强:实测 128 次拖动(偏 8/20px、四个方向)失败 4 次,改取「离放下处最近的明显台阶」反而失败 24 次(背景纹理被当成边)
function hit(img: Gray, p: Pt, inward: Pt, band: number): { at: Pt; rise: number } {
  const clamp = (v: number, hi: number) => Math.min(Math.max(Math.round(v), 0), hi);
  const s = Array.from({ length: 2 * band }, (_, i) => i - band);
  const profile = s.map((t) => {
    const x = clamp(p[0] + inward[0] * t, img.w - 1);
    const y = clamp(p[1] + inward[1] * t, img.h - 1);
    return img.data[y * img.w + x];
  });
  const d = step(profile);
  const rise = Math.max(...d);
  const t = s[d.indexOf(rise) + K];

  return { at: [p[0] + inward[0] * t, p[1] + inward[1] * t], rise };
}

export function fit(pts: Pt[]): Pt {
  const line = (p: Pt[]): Pt => {
    const n = p.length;
    const [sv, su] = p.reduce(([a, b], [v, u]) => [a + v, b + u], [0, 0]);
    const svv = p.reduce((a, [v]) => a + v * v, 0);
    const svu = p.reduce((a, [v, u]) => a + v * u, 0);
    const k = (n * svu - sv * su) / (n * svv - sv * sv);
    return [k, (su - k * sv) / n];
  };
  const trim = (p: Pt[]) => {
    const [k, b] = line(p);
    const r = p.map(([v, u]) => Math.abs(u - (k * v + b)));
    const cut = Math.max(2, percentile(r, 80));
    return p.filter((_, i) => r[i] <= cut);
  };

  return line(trim(trim(trim(pts))));
}

// 只留最多点共线的那一组:边缘有一段出画时,那段的点全是噪点,可能占一半,fit 的逐轮剔除救不回来
export function consensus(pts: Pt[]): Pt[] {
  const TOL = 3; // 容许纸边轻微弯曲
  const apart = Math.floor(pts.length / 6); // 两点太近,定出的直线方向不可信
  let best: Pt[] = [];
  for (let i = 0; i < pts.length; i++)
    for (let j = i + apart; j < pts.length; j += 3) {
      const [[v0, u0], [v1, u1]] = [pts[i], pts[j]];
      const k = (u1 - u0) / (v1 - v0);
      const near = pts.filter(([v, u]) => Math.abs(u - u0 - k * (v - v0)) <= TOL);
      if (near.length > best.length) best = near;
    }
  return best;
}

// 竖边 x = a*y + c 与横边 y = d*x + e 的交点
function meet([a, c]: Pt, [d, e]: Pt): Pt {
  const y = (d * c + e) / (1 - d * a);
  return [a * y + c, y];
}

const dist = (p: Pt, q: Pt) => Math.hypot(p[0] - q[0], p[1] - q[1]);

const aspect = (c: Pt[]) => (dist(c[0], c[1]) + dist(c[3], c[2])) / (dist(c[0], c[3]) + dist(c[1], c[2]));

// 四边形长宽比与标准尺寸的相对偏差;偏差大多半是没找准边
export const ratioOff = (c: Pt[], [w, h]: Pt): number => Math.abs(aspect(c) / (w / h) - 1);

// 四边形在实物上的宽高比:把透视反推回去。斜拍约 45° 以上,竖纸在画面里会显得比高还宽,不能直接量边长
// ponytail: 焦距按画面对角线的 0.8 倍估(手机主摄约 0.6,2 倍镜头约 1.2),只够分横竖;要精确比例得读 EXIF
export function realAspect(c: Pt[], [w, h]: Pt): number {
  const f = 0.8 * Math.hypot(w, h);
  const [tl, tr, br, bl] = c.map(([x, y]) => [(x - w / 2) / f, (y - h / 2) / f, 1]);
  const cross = (p: number[], q: number[]) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
  const dot = (p: number[], q: number[]) => p.reduce((sum, v, i) => sum + v * q[i], 0);
  // 以左上角的深度为 1,求右上、左下两角的深度,就能得到三角的空间位置
  const diagonal = cross(tl, br);
  const side = (p: number[], other: number[]) => {
    const depth = dot(diagonal, other) / dot(cross(p, br), other);
    return Math.hypot(...p.map((v, i) => depth * v - tl[i]));
  };

  return side(tr, bl) / side(bl, tr);
}

// 边 e(0 上 / 1 右 / 2 下 / 3 左):两端角下标、由外向内的法线、拟合时哪一维当自变量(横边 y=f(x),竖边 x=f(y))
const EDGES: [number, number, Pt, 0 | 1][] = [
  [0, 1, [0, 1], 0],
  [1, 2, [-1, 0], 1],
  [3, 2, [0, -1], 0],
  [0, 3, [1, 0], 1],
];
// 角 k 是哪两条边的交点:[竖边, 横边]
const CORNER_EDGES = [
  [3, 0],
  [1, 0],
  [1, 2],
  [3, 2],
];

// small:降采样坐标下的四角
function edgeLine(img: Gray, small: Pt[], e: number, reach: number): Pt {
  const band = Math.floor(Math.min(img.w, img.h) * reach);
  const [i, j, n, v] = EDGES[e];
  const [a, b] = [small[i], small[j]];

  const hits = Array.from({ length: 150 }, (_, t) => 0.15 + (0.7 * t) / 149)
    .map((t) => hit(img, [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], n, band))
    .map(({ at, rise }) => ({ pt: [at[v], at[1 - v]] as Pt, rise }));
  const pts = hits.map(({ pt }) => pt);
  const size = v === 0 ? img.h : img.w;
  const mayLeave = [a, b].some((p) => p[1 - v] < band || p[1 - v] > size - band);

  if (!mayLeave) return fit(pts);

  // 出画的那段没有边,找到的是纸面噪点,台阶弱得多,先滤掉;剩下的还不共线,就是整条边都不在画面里
  const clear = percentile(hits.map(({ rise }) => rise), 95) * 0.3;
  const strong = hits.filter(({ rise }) => rise >= clear).map(({ pt }) => pt);
  const line = consensus(strong);
  const found = strong.length >= pts.length * 0.2 && line.length >= strong.length * 0.6;
  return found ? fit(line) : [NaN, NaN]; // NaN 过不了 validQuad,调用方会退回粗框或用户摆的位置
}

const toSmall = (c: Pt[]) => c.map(([x, y]): Pt => [x / F, y / F]);

function cornerAt(lines: Pt[], k: number): Pt {
  const [v, h] = CORNER_EDGES[k];
  const [x, y] = meet(lines[v], lines[h]);
  return [x * F, y * F];
}

// 四角顺序按照片里的位置(左上/右上/右下/左下,原图像素),与内容朝向无关
function refine(img: Gray, rough: Pt[], band = BAND): Pt[] {
  const small = toSmall(rough);
  const lines = EDGES.map((_, e) => edgeLine(img, small, e, band));

  return rough.map((_, k) => cornerAt(lines, k));
}

// 只重算角 k 相邻的两条边:用户已摆好的其余三个角不能被连带改动
function snapCorner(img: Gray, corners: Pt[], k: number, band = BAND): Pt[] {
  const small = toSmall(corners);
  const lines: Pt[] = [];
  CORNER_EDGES[k].forEach((e) => (lines[e] = edgeLine(img, small, e, band)));

  return corners.map((p, i) => (i === k ? cornerAt(lines, k) : p));
}

// 透视变换 8 系数:输出坐标 (x,y) → 输入坐标 (u,v)
export function homography(dst: Pt[], src: Pt[]): number[] {
  const rows = dst.flatMap(([x, y], i) => {
    const [u, v] = src[i];
    return [
      [x, y, 1, 0, 0, 0, -u * x, -u * y],
      [0, 0, 0, x, y, 1, -v * x, -v * y],
    ];
  });

  return solve(rows, src.flat());
}

// 输出页上 (x,y) 处该往哪偏着取样;坐标和返回值都是占页宽 / 页高的比例,与分辨率无关
export type Bend = { dx: (x: number, y: number) => number; dy: (x: number, y: number) => number };
const INSET = 0.004; // 偏出纸外时改取纸边内侧约 1mm 的像素,免得带进桌面

// missing:取样点落在照片外的像素记 1(没拍到的部分),值是最近的边缘像素
export function warp(src: Pixels, corners: Pt[], w: number, h: number, bend?: Bend): Pixels & { missing: Uint8Array } {
  const [a, b, c, d, e, f, g, hh] = homography([[0, 0], [w, 0], [w, h], [0, h]], corners);
  const { data, w: sw, h: sh, ch } = src;
  const out = new Uint8ClampedArray(w * h * ch);
  const missing = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let [ox, oy] = [x + 0.5, y + 0.5];
      if (bend) {
        const [nx, ny] = [ox / w, oy / h];
        ox = Math.min(Math.max(nx + bend.dx(nx, ny), INSET), 1 - INSET) * w;
        oy = Math.min(Math.max(ny + bend.dy(nx, ny), INSET), 1 - INSET) * h;
      }
      const z = g * ox + hh * oy + 1;
      const [ru, rv] = [(a * ox + b * oy + c) / z, (d * ox + e * oy + f) / z];
      if (ru < 0 || rv < 0 || ru > sw || rv > sh) missing[y * w + x] = 1;
      const u = Math.min(Math.max(ru - 0.5, 0), sw - 1.001);
      const v = Math.min(Math.max(rv - 0.5, 0), sh - 1.001);
      const [x0, y0] = [Math.floor(u), Math.floor(v)];
      const [fx, fy] = [u - x0, v - y0];
      const i00 = (y0 * sw + x0) * ch;
      const i10 = i00 + ch;
      const i01 = i00 + sw * ch;
      const i11 = i01 + ch;
      for (let k = 0; k < ch; k++) {
        const top = data[i00 + k] * (1 - fx) + data[i10 + k] * fx;
        const bot = data[i01 + k] * (1 - fx) + data[i11 + k] * fx;
        out[(y * w + x) * ch + k] = top * (1 - fy) + bot * fy;
      }
    }

  return { data: out, w, h, ch, missing };
}

// 反复精修直到四角稳定:粗框偏得超出搜索窗时(如手拖偏 100px+),单轮只能拉回一部分,
// 下一轮以上一轮结果为起点就能进窗。最多 5 轮,四角都移动不足 1px 即停
function untilStable(once: (c: Pt[]) => Pt[], start: Pt[]): Pt[] {
  let cur = start;
  for (let i = 0; i < 5; i++) {
    const next = once(cur);
    const moved = Math.max(...next.map((p, k) => dist(p, cur[k])));
    cur = next;
    if (!(moved >= 1)) break;
  }
  return cur;
}

export const refineStable = (img: Gray, rough: Pt[], band = BAND) => untilStable((c) => refine(img, c, band), rough);
export const snapCornerStable = (img: Gray, corners: Pt[], k: number, band = BAND) =>
  untilStable((c) => snapCorner(img, c, k, band), corners);

// 精修结果能不能用:角点重合、拖成细条时直线拟合会退化成 NaN 或自相交,那时应保留用户原来的角点
export const SLACK = 0.05; // 角点最多出画多少(占画面边长比例)
export function validQuad(c: Pt[], w: number, h: number): boolean {
  const inRange = c.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y) && x > -SLACK * w && x < (1 + SLACK) * w && y > -SLACK * h && y < (1 + SLACK) * h);
  const cross = c.map((p, i) => {
    const [q, r] = [c[(i + 1) % 4], c[(i + 2) % 4]];
    return (q[0] - p[0]) * (r[1] - q[1]) - (q[1] - p[1]) * (r[0] - q[0]);
  });
  const convex = cross.every((v) => v > 0) || cross.every((v) => v < 0);
  const minSide = Math.min(...c.map((p, i) => dist(p, c[(i + 1) % 4])));

  return inRange && convex && minSide > 0.02 * Math.min(w, h);
}

// 拍摄对象在照片里横放或倒放时,把照片位置顺序的四角转成内容顺序:每转一次,内容顺时针转 90°
export const turned = (c: Pt[], t: number): Pt[] => c.map((_, i) => c[(i - (t % 4) + 4) % 4]);
