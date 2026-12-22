import type { Pt } from '../shared/image/pixels';
import { A4_MM } from '../shared/pdf/paper';
import { realAspect } from '../shared/scan/geometry';

// photo:照片的宽高
export const pageMm = (corners: Pt[], photo: Pt): Pt => (realAspect(corners, photo) > 1 ? [A4_MM[1], A4_MM[0]] : A4_MM);
