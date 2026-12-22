import type { Pt } from '../shared/image/pixels';

export const CARD_MM: Pt = [85.6, 54];
export const CORNER_MM = 3.18; // ID-1 标准圆角半径
export const WARP_DPI = 600; // 先按 600dpi 拉正,再缩到输出 DPI,比直接出小图清楚
export const QUALITY = 0.85; // JPEG 质量;300dpi 下 75→85 只多 ~80KB,取 85 给字边留余量
export const CONTRAST = 1.08; // 略提对比度,更像扫描件
export const SLOTS_TOP = [0.2, 0.55]; // 正、背面上沿在 A4 上的位置;style.css 里的 .slot 要一致
