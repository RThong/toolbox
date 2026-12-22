// 选 fastvit_t8:实测四张证件照粗定位最大误差为短边 1.5%,在精修搜索窗(6%)内;lcnet100 到 3.9%,余量太小
// 只要 CPU(wasm)后端:默认入口带 WebGPU,会多拉 27MB 的 jsep.wasm
import * as ort from 'onnxruntime-web/wasm';
import type { Pt } from '../image/pixels';
import { heatmapCorners } from './heatmap';

const N = 256;

// 模型和 wasm 与页面同源托管(构建时拷进 dist),不请求任何第三方;各工具页共用这一份,浏览器只下载一次
const ASSETS = new URL('../shared/scan/', location.href).href;
ort.env.wasm.wasmPaths = ASSETS;
// GitHub Pages 不带跨域隔离响应头,开不了多线程
ort.env.wasm.numThreads = 1;

let session: Promise<ort.InferenceSession> | undefined;

// 自己下载模型而不是把 URL 交给 onnxruntime:这样才拿得到进度,慢网络下用户知道还要等多久
async function fetchModel(onProgress?: (ratio: number) => void): Promise<Uint8Array> {
  const res = await fetch(`${ASSETS}models/fastvit_t8.onnx`);
  if (!res.ok || !res.body) throw new Error(`模型下载失败:HTTP ${res.status}`);
  // 传输被 gzip 时 content-length 是压缩后大小、读到的是解压后字节,比值会超 1,故封顶 99%
  const total = Number(res.headers.get('content-length')) || 0;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    if (total) onProgress?.(Math.min(loaded / total, 0.99));
  }
  const buf = new Uint8Array(loaded);
  chunks.reduce((off, c) => (buf.set(c, off), off + c.length), 0);
  return buf;
}

export const loadModel = (onProgress?: (ratio: number) => void) => {
  session ??= fetchModel(onProgress).then((buf) => ort.InferenceSession.create(buf));
  return session;
};

// 逐次对半缩到接近 N 再缩到 N×N。一步 drawImage 缩 10 倍会混叠,
// 实测一张照片的粗定位因此偏了短边 20%(超出精修搜索窗);对半缩每步近似 2×2 平均
// pad:四周垫灰边,宽度占原图边长的比例
function shrink(bitmap: ImageBitmap, pad: number): OffscreenCanvasRenderingContext2D {
  let src: CanvasImageSource = bitmap;
  let [w, h] = [bitmap.width, bitmap.height];
  while (w >= 4 * N && h >= 4 * N) {
    [w, h] = [Math.round(w / 2), Math.round(h / 2)];
    const c = new OffscreenCanvas(w, h);
    c.getContext('2d')!.drawImage(src, 0, 0, w, h);
    src = c;
  }
  const ctx = new OffscreenCanvas(N, N).getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, N, N);
  const inner = N / (1 + 2 * pad);
  ctx.drawImage(src, pad * inner, pad * inner, inner, inner);
  return ctx;
}

async function detectPadded(bitmap: ImageBitmap, pad: number): Promise<Pt[] | null> {
  const ctx = shrink(bitmap, pad);
  const { data } = ctx.getImageData(0, 0, N, N);
  const x = new Float32Array(3 * N * N);
  for (let i = 0; i < N * N; i++) for (let c = 0; c < 3; c++) x[c * N * N + i] = data[i * 4 + c] / 255;

  const out = await (await loadModel()).run({ img: new ort.Tensor('float32', x, [1, 3, N, N]) });
  const hm = out.heatmap;
  const [, , h, w] = hm.dims as number[];
  const pts = heatmapCorners(hm.data as Float32Array, w, h);
  if (pts.some((p) => !p)) return null;

  const undo = (v: number) => v * (1 + 2 * pad) - pad;
  return pts.map((p): Pt => [undo(p![0]) * bitmap.width, undo(p![1]) * bitmap.height]);
}

// 目标占画面太满时模型认不出(实测 A4 占画面约一半就失败),垫边让它显得小一些再试
// 0.7 专治纸几乎占满画面;合成照片逐档试出来的
const PADS = [0, 0.3, 0.2, 0.7];

// 返回原图像素坐标的四角(左上/右上/右下/左下);都认不出时返回 null
export async function detect(bitmap: ImageBitmap): Promise<Pt[] | null> {
  for (const pad of PADS) {
    const pts = await detectPadded(bitmap, pad);
    if (pts) return pts;
  }
  return null;
}
