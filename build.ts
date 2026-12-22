import { cp, rm } from 'node:fs/promises';

await rm('dist', { recursive: true, force: true });
const result = await Bun.build({
  entrypoints: ['index.html', 'card-photo-to-scan/index.html', 'doc-photo-to-scan/index.html'],
  outdir: 'dist',
  minify: true,
});
if (!result.success) {
  result.logs.forEach((l) => console.error(l));
  process.exit(1);
}

// 模型与 wasm 不经打包器:shared/scan/detect.ts 按页面相对路径取它们
const ORT = 'node_modules/onnxruntime-web/dist';
await cp('shared/scan/models', 'dist/shared/scan/models', { recursive: true });
await Promise.all(
  ['ort-wasm-simd-threaded.wasm', 'ort-wasm-simd-threaded.mjs'].map((f) => cp(`${ORT}/${f}`, `dist/shared/scan/${f}`)),
);
// 用 legacy 版:默认版直接调用很新的 JS API,系统没更新到最新的 iPhone 读不了任何 PDF
const PDFJS = 'node_modules/pdfjs-dist';
await Promise.all(
  ['legacy/build/pdf.min.mjs', 'legacy/build/pdf.worker.min.mjs', 'cmaps', 'standard_fonts', 'wasm', 'LICENSE'].map((f) =>
    cp(`${PDFJS}/${f}`, `dist/shared/pdf/pdfjs/${f.replace('legacy/build/', '')}`, { recursive: true }),
  ),
);
console.log(result.outputs.map((o) => o.path.replace(`${process.cwd()}/`, '')).join('\n'));
