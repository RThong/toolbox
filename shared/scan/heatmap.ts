import type { Pt } from '../image/pixels';

// DocAligner 热力图(1×4×H×W)→ 四角(0~1 归一化):每张图取 ≥0.3 的最大连通块质心,同官方 postprocess
export function heatmapCorners(data: Float32Array, w: number, h: number): (Pt | null)[] {
  return Array.from({ length: 4 }, (_, k) => {
    const hm = data.subarray(k * w * h, (k + 1) * w * h);
    const seen = new Uint8Array(w * h);
    let best = { n: 0, sx: 0, sy: 0 };
    for (let i = 0; i < w * h; i++) {
      if (seen[i] || hm[i] < 0.3) continue;
      const blob = { n: 0, sx: 0, sy: 0 };
      const stack = [i];
      seen[i] = 1;
      while (stack.length) {
        const j = stack.pop()!;
        const [x, y] = [j % w, Math.floor(j / w)];
        blob.n++;
        blob.sx += x;
        blob.sy += y;
        const next = [x > 0 && j - 1, x < w - 1 && j + 1, y > 0 && j - w, y < h - 1 && j + w];
        next.forEach((n) => {
          if (n !== false && !seen[n] && hm[n] >= 0.3) {
            seen[n] = 1;
            stack.push(n);
          }
        });
      }
      if (blob.n > best.n) best = blob;
    }
    return best.n ? [(best.sx / best.n + 0.5) / w, (best.sy / best.n + 0.5) / h] : null;
  });
}
