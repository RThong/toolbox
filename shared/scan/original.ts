// 有原版文件时:印刷部分直接用原版,只从照片里取后来手写 / 盖章的部分叠上去
import type { Pixels, Pt } from '../image/pixels';
import { solve } from './math';

type Dark = { d: Float32Array; w: number; h: number }; // 0(白)~255(黑)
type Place = (x: number, y: number) => Pt; // 原版上的位置 → 照片页上的位置,都是占页宽 / 页高的比例
type Match = { x: number; y: number; px: number; py: number };

// 这两个要跑 870 万像素,用普通循环:Float32Array.from 带回调慢好几倍
function darkness({ data, w, h, ch }: Pixels): Dark {
  const d = new Float32Array(w * h);
  for (let i = 0, p = 0; i < d.length; i++, p += ch) d[i] = 255 - (data[p] + 2 * data[p + 1] + data[p + 2]) / 4;
  return { d, w, h };
}

function half({ d, w, h }: Dark): Dark {
  const [W, H] = [w >> 1, h >> 1];
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const p = 2 * y * w + 2 * x;
      out[y * W + x] = (d[p] + d[p + 1] + d[p + w] + d[p + w + 1]) / 4;
    }
  return { d: out, w: W, h: H };
}

// 粗对齐:行、列方向的墨量分布各自拉伸平移到最像。打印时常被缩放(如 95%),所以比例也要搜
function alignProfile(a: Float64Array, b: Float64Array): Pt {
  const n = a.length;
  const norm = (v: Float64Array) => {
    const m = v.reduce((s, x) => s + x, 0) / n;
    return v.map((x) => x - m);
  };
  const [p, q] = [norm(a), norm(b)];
  let best = { score: -Infinity, scale: 1, shift: 0 };
  for (let scale = 0.86; scale <= 1.1; scale += 0.004)
    for (let shift = -0.12; shift <= 0.18; shift += 0.003) {
      let [dot, qq, pp] = [0, 1e-9, 1e-9];
      for (let i = 0; i < n; i++) {
        const j = Math.round(i * scale + shift * n);
        if (j < 0 || j >= n) continue;
        dot += p[i] * q[j];
        qq += q[j] * q[j];
        pp += p[i] * p[i];
      }
      const score = dot / Math.sqrt(qq * pp);
      if (score > best.score) best = { score, scale, shift };
    }
  return [best.scale, best.shift];
}

function profiles({ d, w, h }: Dark): [Float64Array, Float64Array] {
  const [cols, rows] = [new Float64Array(w), new Float64Array(h)];
  d.forEach((v, i) => {
    cols[i % w] += v;
    rows[Math.floor(i / w)] += v;
  });
  return [cols, rows];
}

// 把原版切成小块,每块在照片页的预期位置附近找最像的地方(归一化互相关)
function matchBlocks(orig: Dark, page: Dark, place: Place, [nx, ny]: Pt, r: number, reach: number): Match[] {
  const { w, h } = orig;
  const centers = Array.from({ length: nx * ny }, (_, i): Pt => [((i % nx) + 0.5) / nx, (Math.floor(i / nx) + 0.5) / ny]);

  return centers.flatMap(([x, y]) => {
    const [cx, cy] = [Math.round(x * w), Math.round(y * h)];
    const pts: { x: number; y: number; v: number }[] = [];
    for (let yy = Math.max(cy - r, 0); yy < Math.min(cy + r, h); yy += 2)
      for (let xx = Math.max(cx - r, 0); xx < Math.min(cx + r, w); xx += 2) {
        const [tx, ty] = place(xx / w, yy / h);
        pts.push({ x: Math.round(tx * page.w), y: Math.round(ty * page.h), v: orig.d[yy * w + xx] });
      }
    const mean = pts.reduce((a, p) => a + p.v, 0) / pts.length;
    const sd = Math.sqrt(pts.reduce((a, p) => a + (p.v - mean) ** 2, 0));
    if (sd / Math.sqrt(pts.length) < 25) return []; // 几乎空白,没东西可对

    let best = { score: -1, dx: 0, dy: 0 };
    for (let dy = -reach; dy <= reach; dy++)
      for (let dx = -reach; dx <= reach; dx++) {
        let s = 0;
        let ss = 0;
        let sv = 0;
        for (let q = 0; q < pts.length; q++) {
          const px = pts[q].x + dx;
          const py = pts[q].y + dy;
          const v = px >= 0 && py >= 0 && px < page.w && py < page.h ? page.d[py * page.w + px] : 0;
          s += v;
          ss += v * v;
          sv += v * (pts[q].v - mean);
        }
        // 微弱偏向不动:一块里只有一根直线时,沿线方向怎么挪都一样像
        const score = sv / (sd * Math.sqrt(Math.max(ss - (s * s) / pts.length, 1e-6))) - 0.004 * Math.hypot(dx, dy);
        if (score > best.score) best = { score, dx, dy };
      }
    if (best.score < 0.45 || Math.max(Math.abs(best.dx), Math.abs(best.dy)) === reach) return [];

    const [tx, ty] = place(x, y);
    return [{ x, y, px: tx + best.dx / page.w, py: ty + best.dy / page.h }];
  });
}

const terms = (x: number, y: number) => {
  const [u, v] = [2 * x - 1, 2 * y - 1];
  return [1, u, v, u * u, u * v, v * v, u * u * u, u * u * v, u * v * v, v * v * v];
};

// 用平滑曲面拟合各块的位移,剔掉对错的块
function smooth(ms: Match[], tol: number, base: Place): Place {
  if (ms.length < 20) return base;
  const fit = (list: Match[]) => {
    const T = list.map((m) => terms(m.x, m.y));
    const n = T[0].length;
    const A = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => T.reduce((a, t) => a + t[i] * t[j], i === j ? 0.01 : 0)));
    const off = list.map((m) => [m.px - m.x, m.py - m.y]);
    const [cx, cy] = [0, 1].map((k) => solve(A, Array.from({ length: n }, (_, i) => T.reduce((a, t, q) => a + t[i] * off[q][k], 0))));
    return (x: number, y: number): Pt => {
      const t = terms(x, y);
      return [x + t.reduce((a, v, i) => a + v * cx[i], 0), y + t.reduce((a, v, i) => a + v * cy[i], 0)];
    };
  };
  const err = (p: Place, m: Match) => Math.hypot(p(m.x, m.y)[0] - m.px, p(m.x, m.y)[1] - m.py);

  return [4, 2, 1].reduce<{ place: Place; list: Match[] }>(
    ({ place, list }, k) => {
      const kept = ms.filter((m) => err(place, m) <= tol * k);
      return kept.length >= 20 ? { place: fit(kept), list: kept } : { place, list };
    },
    { place: fit(ms), list: ms },
  ).place;
}

// 平滑曲面之外的局部皱褶:邻近几块残差的加权平均
function local(ms: Match[], base: Place, tol: number, [nx, ny]: Pt): Place {
  const res = ms.map((m) => ({ ...m, ex: m.px - base(m.x, m.y)[0], ey: m.py - base(m.x, m.y)[1] })).filter((m) => Math.hypot(m.ex, m.ey) <= tol);
  const [gx, gy] = [nx * 2, ny * 2];
  const node = Array.from({ length: (gx + 1) * (gy + 1) }, (_, i): Pt => {
    const [x, y] = [(i % (gx + 1)) / gx, Math.floor(i / (gx + 1)) / gy];
    const [bx, by] = base(x, y);
    // 权重里的 0.5 是「没有残差」的先验:周围没几块可信时就用平滑曲面
    const sum = res.reduce(
      (a, m) => {
        const k = Math.exp(-(((m.x - x) * nx) ** 2 + ((m.y - y) * ny) ** 2) / 1.2);
        return { k: a.k + k, ex: a.ex + k * m.ex, ey: a.ey + k * m.ey };
      },
      { k: 0.5, ex: 0, ey: 0 },
    );
    return [bx + sum.ex / sum.k, by + sum.ey / sum.k];
  });

  return (x, y) => {
    const [fx, fy] = [Math.min(Math.max(x, 0), 0.99999) * gx, Math.min(Math.max(y, 0), 0.99999) * gy];
    const [ix, iy] = [Math.floor(fx), Math.floor(fy)];
    const [a, b] = [fx - ix, fy - iy];
    const [p, q, r, s] = [node[iy * (gx + 1) + ix], node[iy * (gx + 1) + ix + 1], node[(iy + 1) * (gx + 1) + ix], node[(iy + 1) * (gx + 1) + ix + 1]];
    const mix = (k: 0 | 1) => (p[k] * (1 - a) + q[k] * a) * (1 - b) + (r[k] * (1 - a) + s[k] * a) * b;
    return [mix(0), mix(1)];
  };
}

// orig、page 同尺寸(300dpi 整页)。matched:对上的块占有墨迹块的比例,太低说明不是同一份文件
export function register(orig: Pixels, page: Pixels): { place: Place; matched: number } {
  const o = [darkness(orig)];
  const p = [darkness(page)];
  [1, 2, 3].forEach((i) => (o.push(half(o[i - 1])), p.push(half(p[i - 1]))));

  const [oc, or] = profiles(o[3]);
  const [pc, pr] = profiles(p[3]);
  const [[sx, tx], [sy, ty]] = [alignProfile(oc, pc), alignProfile(or, pr)];
  let place: Place = (x, y) => [x * sx + tx, y * sy + ty];
  place = smooth(matchBlocks(o[2], p[2], place, [8, 11], 36, 14), 0.01, place);
  place = smooth(matchBlocks(o[1], p[1], place, [12, 17], 44, 10), 0.004, place);

  const grid: Pt = [20, 28];
  const fine = matchBlocks(o[1], p[1], place, grid, 30, 5);
  place = local(fine, place, 0.004, grid);
  const inked = matchBlocks(o[1], o[1], (x, y) => [x, y], grid, 30, 1).length;

  return { place, matched: fine.length / Math.max(inked, 1) };
}

const PRINTED = 60; // 原版上比它深的算印刷墨迹
const WRITTEN = 45; // 照片页上比它深的才可能是手写
const REACH = 8; // 离印刷墨迹这么远(px)就不受它的糊边影响
const SPECK = 30; // 原版上比它小的墨点是扫描脏点,不算印刷
const MIN_DOT = 14; // 空白处的小点小撇(浊点、句点、断开的一笔)也要留,只滤掉比它还小的噪点
const MIN_AREA = 40; // 紧挨印刷墨迹的要求更严:够大、够长,且不能整条贴着印刷线,否则是没对齐的残影
const MIN_SPAN = 14;
const GHOST = 4;

const around = (i: number, w: number) => [i - 1, i + 1, i - w, i + w, i - w - 1, i - w + 1, i + w - 1, i + w + 1];

// 连通块
function blobs(on: (i: number) => boolean, w: number, h: number): number[][] {
  const seen = new Uint8Array(w * h);
  const out: number[][] = [];
  for (let s = 0; s < w * h; s++) {
    if (seen[s] || !on(s)) continue;
    const blob = [s];
    seen[s] = 1;
    for (let q = 0; q < blob.length; q++)
      for (const n of around(blob[q], w)) {
        if (n < 0 || n >= w * h || seen[n] || !on(n)) continue;
        seen[n] = 1;
        blob.push(n);
      }
    out.push(blob);
  }
  return out;
}

const span = (blob: number[], w: number) => {
  const [lo, hi] = [Math.min, Math.max].map((f) => [(i: number) => i % w, (i: number) => Math.floor(i / w)].map((g) => blob.reduce((a, i) => f(a, g(i)), g(blob[0]))));
  return Math.max(hi[0] - lo[0], hi[1] - lo[1]) + 1;
};

// 边长 2r+1 的方框均值
function boxMean(d: Float32Array, w: number, h: number, r: number): Float32Array {
  const pass = (src: Float32Array, step: number, n: number, lines: number, lineStep: number) => {
    const out = new Float32Array(src.length);
    for (let l = 0; l < lines; l++) {
      let sum = 0;
      for (let i = -r; i < n; i++) {
        if (i + r < n) sum += src[l * lineStep + (i + r) * step];
        if (i - r - 1 >= 0) sum -= src[l * lineStep + (i - r - 1) * step];
        if (i >= 0) out[l * lineStep + i * step] = sum / (2 * r + 1);
      }
    }
    return out;
  };
  return pass(pass(d, 1, w, h, w), w, h, w, 1);
}

// 印刷字在照片里会糊出一圈晕,离字越近、字越密就越深。按(距离, 疏密)分组,量出这张照片里晕的深度,
// 比晕明显更深的才是笔迹。用固定宽度一刀切会把圈在字上的圆圈、贴着框的勾一起切掉
function haloLimit(pd: Float32Array, toPrint: Uint8Array, dense: Float32Array): (i: number) => number {
  const BINS = 8;
  const bin = (i: number) => toPrint[i] * BINS + Math.min(Math.floor(dense[i] / 20), BINS - 1);
  const hist = Array.from({ length: (REACH + 1) * BINS }, () => new Uint32Array(256));
  pd.forEach((v, i) => hist[bin(i)][Math.min(Math.max(Math.round(v), 0), 255)]++);
  const limit = hist.map((hs, b) => {
    const dist = Math.floor(b / BINS);
    if (dist === 0) return Infinity;
    if (dist === REACH) return WRITTEN;
    const total = hs.reduce((a, n) => a + n, 0) * 0.93;
    let acc = 0;
    return Math.max(WRITTEN, hs.findIndex((n) => (acc += n) >= total) + 5);
  });
  return (i) => limit[bin(i)];
}

// 每个像素到最近 on 像素的棋盘距离,封顶 cap
function distance(on: (i: number) => boolean, w: number, h: number, cap: number): Uint8Array {
  const d = Uint8Array.from({ length: w * h }, (_, i) => (on(i) ? 0 : cap));
  const relax = (i: number, x: number, y: number, s: 1 | -1) => {
    const near = (dx: number, dy: number) => {
      const [xx, yy] = [x + dx, y + dy];
      if (xx >= 0 && xx < w && yy >= 0 && yy < h) d[i] = Math.min(d[i], d[yy * w + xx] + 1);
    };
    near(-s, 0);
    near(-s, -s);
    near(0, -s);
    near(s, -s);
  };
  for (let i = 0; i < w * h; i++) if (d[i]) relax(i, i % w, Math.floor(i / w), 1);
  for (let i = w * h - 1; i >= 0; i--) if (d[i]) relax(i, i % w, Math.floor(i / w), -1);
  return d;
}

// 原版打底,叠上照片里多出来的笔迹
export function addWriting(orig: Pixels, page: Pixels, place: Place): Pixels {
  const { w, h } = orig;
  const photo = new Uint8ClampedArray(w * h * 3).fill(255);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const [nx, ny] = place((x + 0.5) / w, (y + 0.5) / h);
      const [u, v] = [nx * page.w - 0.5, ny * page.h - 0.5];
      const [x0, y0] = [Math.floor(u), Math.floor(v)];
      if (x0 < 0 || y0 < 0 || x0 >= page.w - 1 || y0 >= page.h - 1) continue;
      const [fx, fy] = [u - x0, v - y0];
      const i = (y0 * page.w + x0) * page.ch;
      const [r, b] = [page.ch, page.w * page.ch];
      for (let k = 0; k < 3; k++)
        photo[(y * w + x) * 3 + k] =
          (page.data[i + k] * (1 - fx) + page.data[i + r + k] * fx) * (1 - fy) + (page.data[i + b + k] * (1 - fx) + page.data[i + b + r + k] * fx) * fy;
    }

  const od = darkness(orig).d;
  const pd = darkness({ data: photo, w, h, ch: 3 }).d;
  const print = new Uint8Array(w * h);
  blobs((i) => od[i] > PRINTED, w, h)
    .filter((b) => b.length >= SPECK)
    .forEach((b) => b.forEach((i) => (print[i] = 1)));
  const toPrint = distance((i) => !!print[i], w, h, REACH);
  const limit = haloLimit(pd, toPrint, boxMean(od, w, h, 5));

  const keep = new Uint8Array(w * h);
  blobs((i) => pd[i] > limit(i), w, h)
    .filter((b) => {
      const far = b.reduce((a, i) => Math.max(a, toPrint[i]), 0);
      return far >= REACH ? b.length >= MIN_DOT : far > GHOST && b.length >= MIN_AREA && span(b, w) >= MIN_SPAN;
    })
    .forEach((b) => b.forEach((i) => (keep[i] = 1)));

  // 沿着笔迹往暗处补几步(接上贴着印刷线的部分),最后两步不管深浅,让边缘自然过渡
  const GROW = 3;
  let front = Array.from(keep.keys()).filter((i) => keep[i]);
  const grow = (from: number[], ok: (i: number) => boolean) =>
    from.flatMap((i) =>
      around(i, w).filter((n) => {
        if (n < 0 || n >= w * h || keep[n] || !ok(n)) return false;
        keep[n] = 1;
        return true;
      }),
    );
  for (let k = 0; k < GROW; k++) front = grow(front, (i) => pd[i] > WRITTEN);
  front = Array.from(keep.keys()).filter((i) => keep[i]);
  for (let k = 0; k < 2; k++) front = grow(front, () => true);

  const out = new Uint8ClampedArray(w * h * 3);
  for (let i = 0; i < w * h; i++)
    for (let k = 0; k < 3; k++) {
      const base = orig.data[i * orig.ch + k];
      out[i * 3 + k] = keep[i] ? Math.min(base, ((photo[i * 3 + k] - 75) / 145) * 255) : base; // 拉对比:照片里笔迹偏灰
    }

  return { data: out, w, h, ch: 3 };
}
