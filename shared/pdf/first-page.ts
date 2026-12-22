// 把文件(PDF 第一页或图片)画成指定像素大小的整页
// pdf.js 约 1.7MB,真要读 PDF 时才加载,所以不进打包,构建时原样拷进 dist/shared/pdf/pdfjs
import type { Pixels } from '../image/pixels';

const PDFJS = new URL('../shared/pdf/pdfjs/', location.href).href;

export class PdfjsLoadError extends Error {}

let pdfjs: Promise<typeof import('pdfjs-dist')> | undefined;
let tries = 0;
function loadPdfjs() {
  if (pdfjs) return pdfjs;

  // 有的浏览器会记住 import 失败的地址,重试时得换一个
  const url = `${PDFJS}pdf.min.mjs${tries++ ? `?retry=${tries}` : ''}`;
  const worker = `${PDFJS}pdf.worker.min.mjs`;
  pdfjs = Promise.all([import(url), fetch(worker).then((res) => (res.ok ? res.arrayBuffer() : Promise.reject(res.status)))]).then(
    ([lib]) => {
      lib.GlobalWorkerOptions.workerSrc = worker;
      return lib;
    },
    () => {
      pdfjs = undefined; // 断网失败过一次,联网后还能再试
      throw new PdfjsLoadError();
    },
  );
  return pdfjs;
}

async function drawPdf(file: File, canvas: HTMLCanvasElement, w: number) {
  const lib = await loadPdfjs();
  const task = lib.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    cMapUrl: `${PDFJS}cmaps/`,
    standardFontDataUrl: `${PDFJS}standard_fonts/`,
    wasmUrl: `${PDFJS}wasm/`,
  });
  try {
    const page = await (await task.promise).getPage(1);
    const viewport = page.getViewport({ scale: w / page.getViewport({ scale: 1 }).width });
    await page.render({ canvas, viewport }).promise;
  } finally {
    await task.destroy();
  }
}

export async function firstPage(file: File, w: number, h: number): Promise<Pixels> {
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = [w, h];
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  if (file.type.startsWith('image/')) ctx.drawImage(await createImageBitmap(file), 0, 0, w, h);
  else await drawPdf(file, canvas, w);

  return { data: ctx.getImageData(0, 0, w, h).data, w, h, ch: 4 };
}
