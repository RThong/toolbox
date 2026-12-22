export function percentile(a: number[], q: number): number {
  const s = [...a].sort((x, y) => x - y);
  const i = (q / 100) * (s.length - 1);
  const lo = Math.floor(i);

  return s[lo] + (s[Math.ceil(i)] - s[lo]) * (i - lo);
}

// 高斯消元解线性方程组
export function solve(A: number[][], b: number[]): number[] {
  const M = A.map((row, i) => [...row, b[i]]);
  const n = b.length;
  for (let c = 0; c < n; c++) {
    const p = M.reduce((best, row, r) => (r >= c && Math.abs(row[c]) > Math.abs(M[best][c]) ? r : best), c);
    [M[c], M[p]] = [M[p], M[c]];
    M.forEach((row, r) => {
      if (r === c) return;
      const f = row[c] / M[c][c];
      M[r] = row.map((v, j) => v - f * M[c][j]);
    });
  }

  return M.map((row, i) => row[n] / row[i]);
}
