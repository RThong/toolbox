// 图片处理的公共类型:不碰 DOM,纯函数才能在 bun test 里直接测
export type Pt = [number, number];
export type Gray = { data: Float32Array; w: number; h: number };
export type Pixels = { data: Uint8Array | Uint8ClampedArray; w: number; h: number; ch: 3 | 4 };

export const px = (mm: number, dpi: number) => Math.round((mm / 25.4) * dpi);
