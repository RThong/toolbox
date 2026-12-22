import type { Pixels } from './pixels';

export function paint(out: HTMLCanvasElement, { data, w, h, ch }: Pixels) {
  const rgba = ch === 4 ? data : Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) => (i % 4 === 3 ? 255 : data[(i >> 2) * 3 + (i % 4)]));
  out.width = w;
  out.height = h;
  out.getContext('2d')!.putImageData(new ImageData(rgba as Uint8ClampedArray<ArrayBuffer>, w, h), 0, 0);
}

export const toJpeg = (canvas: HTMLCanvasElement, quality: number) =>
  new Promise<Uint8Array>((resolve, reject) =>
    canvas.toBlob((b) => (b ? b.arrayBuffer().then((a) => resolve(new Uint8Array(a))) : reject(new Error('JPEG 编码失败'))), 'image/jpeg', quality),
  );
