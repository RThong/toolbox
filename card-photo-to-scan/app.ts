import { type Pixels, type Pt, px } from '../shared/image/pixels';
import { BAND, OUT_DPI, warp } from '../shared/scan/geometry';
import { mountScan } from '../shared/scan/ui/mount';
import { CARD_MM, CONTRAST, CORNER_MM, QUALITY, WARP_DPI } from './card';
import { buildPdf } from './pdf';

mountScan({
  names: ['正面', '背面'],
  noun: '卡片',
  mm: () => CARD_MM,
  maxOff: 0.08,
  band: BAND,
  slack: 0, // 角点移出图片后,透视采样会把边缘像素拉成大片条纹
  hint: '卡片竖着放时点「旋转 90°」。',
  quality: QUALITY,
  draw: (photo, corners) => (out) => paintCard(photo, corners, out),
  pdf: buildPdf,
});

function paintCard(photo: Pixels, corners: Pt[], out: HTMLCanvasElement) {
  const [W, H] = CARD_MM.map((mm) => px(mm, WARP_DPI));
  const flat = warp(photo, corners, W, H);
  const big = new OffscreenCanvas(W, H);
  big.getContext('2d')!.putImageData(new ImageData(flat.data as Uint8ClampedArray<ArrayBuffer>, W, H), 0, 0);

  const [w, h] = CARD_MM.map((mm) => px(mm, OUT_DPI));
  const r = px(CORNER_MM, OUT_DPI);
  out.width = w;
  out.height = h;
  const ctx = out.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(0, 0, w, h, r);
  ctx.clip();
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(big, 0, 0, w, h);
  ctx.restore();

  // 略提对比度,更像扫描件(纸白提完仍是白)
  const img = ctx.getImageData(0, 0, w, h);
  const off = -128 * (CONTRAST - 1);
  img.data.forEach((v, k) => {
    if (k % 4 !== 3) img.data[k] = v * CONTRAST + off;
  });
  ctx.putImageData(img, 0, 0);

  ctx.strokeStyle = '#c8c8c8';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(1, 1, w - 2, h - 2, r);
  ctx.stroke();
}
