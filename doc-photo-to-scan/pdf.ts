import { PDFDocument } from 'pdf-lib';
import type { Pt } from '../shared/image/pixels';
import { mmToPt } from '../shared/pdf/paper';

// 图铺满整张 A4,横竖由 mm 决定
export async function buildPagePdf(jpg: Uint8Array, mm: Pt): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const [width, height] = mm.map(mmToPt);
  pdf.addPage([width, height]).drawImage(await pdf.embedJpg(jpg), { x: 0, y: 0, width, height });

  return pdf.save();
}
