import { expect, test } from 'bun:test';
import { blurry, sharpen } from './clarity';
import { consensus, fit, grayHalf, homography, refineStable, step, turned, validQuad, warp } from './geometry';
import { heatmapCorners } from './heatmap';
import { addWriting, register } from './original';
import { straighten } from './straighten';
import { whiten } from './whiten';

test('step 在暗→亮台阶处最大', () => {
  const profile = [...Array(20).fill(100), ...Array(20).fill(200)];
  const d = step(profile);
  expect(d.indexOf(Math.max(...d)) + 4).toBe(20);
});

test('fit 剔除离群点后还原直线', () => {
  const pts = Array.from({ length: 50 }, (_, i): [number, number] => [i, 0.1 * i + 5]);
  pts[10][1] = 999;
  const [k, b] = fit(pts);
  expect(k).toBeCloseTo(0.1, 6);
  expect(b).toBeCloseTo(5, 6);
});

test('homography 把输出矩形四角映射到源四边形', () => {
  const dst: [number, number][] = [[0, 0], [100, 0], [100, 60], [0, 60]];
  const src: [number, number][] = [[12, 8], [210, 30], [205, 150], [5, 130]];
  const [a, b, c, d, e, f, g, h] = homography(dst, src);
  dst.forEach(([x, y], i) => {
    const z = g * x + h * y + 1;
    expect((a * x + b * y + c) / z).toBeCloseTo(src[i][0], 6);
    expect((d * x + e * y + f) / z).toBeCloseTo(src[i][1], 6);
  });
});

test('heatmapCorners 取每张热力图最大连通块的质心', () => {
  const [w, h] = [8, 8];
  const data = new Float32Array(4 * w * h);
  // 第 0 张:(2,3) 一个 2×2 大块 + (7,7) 一个孤立小点,应取大块质心 (2.5,3.5)
  [[2, 3], [3, 3], [2, 4], [3, 4], [7, 7]].forEach(([x, y]) => (data[y * w + x] = 0.9));
  // 第 1 张全低于阈值,应返回 null
  data[w * h + 10] = 0.2;
  const [p0, p1] = heatmapCorners(data, w, h);
  expect(p0).toEqual([(2.5 + 0.5) / w, (3.5 + 0.5) / h]);
  expect(p1).toBeNull();
});

test('validQuad 拒掉 NaN、自相交、角点重合', () => {
  const ok: [number, number][] = [[10, 10], [90, 12], [88, 60], [12, 58]];
  expect(validQuad(ok, 100, 70)).toBe(true);
  expect(validQuad([[NaN, 10], ok[1], ok[2], ok[3]], 100, 70)).toBe(false);
  expect(validQuad([ok[0], ok[2], ok[1], ok[3]], 100, 70)).toBe(false);
  expect(validQuad([ok[0], ok[0], ok[2], ok[3]], 100, 70)).toBe(false);
});

test('turned 每转一次卡面顺时针 90°:新左上 = 原左下', () => {
  const c: [number, number][] = [[0, 0], [1, 0], [1, 1], [0, 1]];
  expect(turned(c, 1)).toEqual([c[3], c[0], c[1], c[2]]);
  expect(turned(c, 4)).toEqual(c);
});

test('whiten 把阴影里的纸提成白,字和大块黑底仍是黑', () => {
  const [w, h] = [960, 960];
  const data = new Uint8ClampedArray(w * h * 4);
  const ink = (x: number, y: number) => (x % 40 < 6 && y % 40 < 20) || (x > 500 && y > 500);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const light = 1 - (0.4 * x) / w; // 右侧比左侧暗 40%
      const v = (ink(x, y) ? 30 : 220) * light;
      data.set([v, v, v * 0.85, 255], (y * w + x) * 4);
    }
  const out = whiten({ data, w, h, ch: 4 }).data;
  const at = (x: number, y: number) => [...out.subarray((y * w + x) * 4, (y * w + x) * 4 + 3)];
  [[20, 30], [500, 30], [940, 30]].forEach(([x, y]) => expect(Math.min(...at(x, y))).toBeGreaterThan(245));
  [[2, 10], [922, 10], [750, 750]].forEach(([x, y]) => expect(Math.max(...at(x, y))).toBeLessThan(60));
});

test('consensus 在一半点是噪点时仍找回直线', () => {
  const pts = Array.from({ length: 150 }, (_, i): [number, number] => [i, i < 70 ? 30 - 0.1 * i : (i * 37) % 75]);
  const [k, b] = fit(consensus(pts));
  expect(k).toBeCloseTo(-0.1, 1);
  expect(Math.abs(b - 30)).toBeLessThan(1);
});

test('straighten 把弯掉的表格线摆正,并让边距居中', () => {
  const [w, h] = [1240, 1754];
  // 内容框:左边距 100、右边距 120;竖线越往下越往外撇
  const lines = [100, 400, 800, 1120];
  const flare = (x: number, y: number) => ((x - w / 2) / w) * 24 * (y / h - 0.5);
  const data = new Uint8ClampedArray(w * h * 3).fill(255);
  for (let y = 150; y < h - 150; y++)
    lines.forEach((x) => [0, 1, 2].forEach((k) => data.fill(0, (y * w + Math.round(x + flare(x, y)) + k) * 3, (y * w + Math.round(x + flare(x, y)) + k) * 3 + 3)));

  const page = { data, w, h, ch: 3 as const };
  const out = warp(page, [[0, 0], [w, 0], [w, h], [0, h]], w, h, straighten(page)).data;
  const inkX = (y: number) => Array.from({ length: w }, (_, x) => x).filter((x) => out[(y * w + x) * 3] < 128);
  const [top, bottom] = [inkX(200), inkX(h - 200)];
  expect(Math.abs(top[0] - bottom[0])).toBeLessThanOrEqual(2);
  expect(Math.abs(top.at(-1)! - bottom.at(-1)!)).toBeLessThanOrEqual(2);
  expect(Math.abs(top[0] - (w - 1 - top.at(-1)!))).toBeLessThanOrEqual(3);
});

test('straighten 遇到只写了左上角的页不挪动', () => {
  const [w, h] = [1240, 1754];
  const data = new Uint8ClampedArray(w * h * 3).fill(255);
  for (let y = 100; y < 300; y++) data.fill(0, (y * w + 100) * 3, (y * w + 400) * 3);
  const { dx, dy } = straighten({ data, w, h, ch: 3 });
  expect([dx(0.2, 0.2), dy(0.2, 0.2)]).toEqual([0, 0]);
});

test('结合原版:缩放偏移后仍对得上,只叠加手写,印刷部分保持原版', () => {
  const [w, h] = [1240, 1754];
  const blank = () => new Uint8ClampedArray(w * h * 3).fill(255);
  const box = (d: Uint8ClampedArray, x: number, y: number, bw: number, bh: number, v: number) => {
    for (let yy = y; yy < y + bh; yy++) d.fill(v, (yy * w + x) * 3, (yy * w + x + bw) * 3);
  };
  // 伪随机排布的「印刷字」
  const words = Array.from({ length: 420 }, (_, i) => [80 + ((i * 397) % 1050), 80 + ((i * 631) % 1560), 8 + ((i * 7) % 30), 6 + ((i * 5) % 12)]);
  const orig = blank();
  words.forEach(([x, y, bw, bh]) => box(orig, x, y, bw, bh, 0));
  const written = [1180, 700, 5, 90];
  const photo = blank();
  const put = ([x, y, bw, bh]: number[], v: number) => box(photo, Math.round(x * 0.95 + 30), Math.round(y * 0.95 + 40), Math.round(bw * 0.95), Math.round(bh * 0.95), v);
  words.forEach((b) => put(b, 40));
  put(written, 90);

  const [o, p] = [orig, photo].map((data) => ({ data, w, h, ch: 3 as const }));
  const { place, matched } = register(o, p);
  expect(matched).toBeGreaterThan(0.8);
  const out = addWriting(o, p, place).data;
  expect(out[(745 * w + 1182) * 3]).toBeLessThan(80);
  const changed = orig.reduce((n, v, i) => n + Number(Math.abs(v - out[i]) > 60), 0) / 3;
  expect(changed).toBeLessThan(5 * 90 * 2.5);
  // 完全不同的文件不能硬对
  const other = blank();
  Array.from({ length: 300 }, (_, i) => box(other, 60 + ((i * 211) % 1100), 60 + ((i * 877) % 1600), 5 + ((i * 11) % 60), 4 + ((i * 3) % 20), 0));
  expect(register({ data: other, w, h, ch: 3 }, p).matched).toBeLessThan(0.6);
}, 30_000);

test('straighten 不把文字行当成斜线', () => {
  const [w, h] = [1240, 1754];
  const data = new Uint8ClampedArray(w * h * 3).fill(255);
  // 每个「词」是一串挨得很近、上下跳动的短笔画,词内略往下斜,但整行是平的
  for (let row = 200; row < 1500; row += 40)
    for (let x = 150; x < 1090; x += 5) {
      const y = row + [0, 1, 2, 1][(x / 5) % 4] + Math.round((x % 100) * 0.02);
      for (let k = 0; k < 4; k++) data.fill(0, ((y + k) * w + x) * 3, ((y + k) * w + x + 4) * 3);
    }
  const { dy } = straighten({ data, w, h, ch: 3 });
  expect(Math.abs(dy(1, 0.5) - dy(0, 0.5)) * h).toBeLessThan(1);
});

test('blurry 只标出糊掉的页;sharpen 加深字迹、不弄脏纸面', () => {
  const [w, h] = [600, 600];
  // 密排的 3px 笔画、4px 窄缝;radius 是方框模糊的半径
  const page = (radius: number) => {
    const ink = (x: number, y: number) => (y % 40 < 24 && x % 70 < 60 && x % 7 < 3 ? 40 : 255);
    const span = Array.from({ length: 2 * radius + 1 }, (_, k) => k - radius);
    const data = new Uint8ClampedArray(w * h * 3);
    for (let i = 0; i < w * h; i++) {
      const v = span.reduce((sum, d) => sum + ink(Math.max((i % w) + d, 0), Math.floor(i / w)), 0) / span.length;
      data.fill(v, i * 3, i * 3 + 3);
    }
    return { data, w, h, ch: 3 as const };
  };
  expect(blurry(page(0))).toBe(false);
  expect(blurry(page(2))).toBe(true);
  expect(blurry({ data: new Uint8ClampedArray(w * h * 3).fill(255), w, h, ch: 3 })).toBe(false);

  const soft = page(1);
  const out = sharpen(soft).data;
  const at = (d: Uint8ClampedArray | Uint8Array, x: number, y: number) => d[(y * w + x) * 3];
  expect(at(out, 72, 50)).toBeLessThan(at(soft.data, 72, 50));
  expect(at(out, 300, 72)).toBe(255);
});

test('没拍到的部分补成白纸,不把画面边缘的墨迹拉成长条', () => {
  const [w, h] = [400, 400];
  const data = new Uint8ClampedArray(w * h * 3).fill(200);
  for (let y = 180; y < 220; y++) data.fill(20, y * w * 3, (y * w + 60) * 3); // 一条碰到左边缘的墨迹
  const page = whiten(warp({ data, w, h, ch: 3 }, [[-20, 0], [w, 0], [w, h], [-20, h]], 420, 400)).data;
  const at = (x: number) => page[(200 * 420 + x) * 3];
  expect(at(10)).toBe(255);
  expect(at(40)).toBeLessThan(60);
  expect(page[(100 * 420 + 40) * 3]).toBeGreaterThan(245);
});

test('straighten 只有几段碰巧连成的短线时不转,有长线时才转', () => {
  const [w, h] = [1240, 1754];
  const slope = (length: number) => {
    const data = new Uint8ClampedArray(w * h * 3).fill(255);
    for (let x = 0; x < length; x++) data.fill(0, ((Math.round(800 + x * 0.03) * w + 300 + x) * 3), (Math.round(800 + x * 0.03) * w + 301 + x) * 3);
    const { dy } = straighten({ data, w, h, ch: 3 });
    return ((dy(1, 0.5) - dy(0, 0.5)) * h) / w;
  };
  expect(slope(72)).toBe(0);
  expect(slope(600)).toBeCloseTo(0.03, 2);
});

test('贴边:只有一角出画时照样贴准;整条边出画时认输,不把噪点当边', () => {
  const [w, h] = [1500, 2000];
  let seed = 1;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 12;
  // 纸的左边线从 (top, 0) 斜到 (bottom, h)
  const shot = (top: number, bottom: number) => {
    const data = new Uint8ClampedArray(w * h * 3);
    for (let i = 0; i < w * h; i++) {
      const [x, y] = [i % w, Math.floor(i / w)];
      const paper = x >= top + ((bottom - top) * y) / h && x < 1400 && y > 100 && y < 1900;
      data.fill((paper ? 200 : 90) + noise(), i * 3, i * 3 + 3);
    }
    return refineStable(grayHalf({ data, w, h, ch: 3 }), [[top + 8, 104], [1396, 97], [1404, 1903], [bottom - 6, 1896]], 0.025);
  };
  const corner = shot(-50, 90);
  expect(validQuad(corner, w, h)).toBe(true);
  expect(Math.abs(corner[0][0] - -43)).toBeLessThan(4);
  expect(Math.abs(corner[3][0] - 83)).toBeLessThan(4);
  expect(validQuad(shot(-30, -30), w, h)).toBe(false);
});
