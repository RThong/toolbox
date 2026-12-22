import type { Pt } from '../image/pixels';

export const A4_MM: Pt = [210, 297];

// PDF 的长度单位是 1/72 英寸
export const mmToPt = (mm: number) => (mm / 25.4) * 72;
