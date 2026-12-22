import { expect, test } from 'bun:test';
import { turned } from '../shared/scan/geometry';
import { pageMm } from './page';

test('pageMm 按框的方向选 A4 横竖,旋转后跟着变', () => {
  const tall: [number, number][] = [[0, 0], [70, 0], [70, 100], [0, 100]];
  expect(pageMm(tall, [100, 100])).toEqual([210, 297]);
  expect(pageMm(turned(tall, 1), [100, 100])).toEqual([297, 210]);
});

test('pageMm 斜拍 50° 的竖版 A4,画面里宽大于高,仍判为竖版', () => {
  const [tilt, focal, distance] = [(50 * Math.PI) / 180, 4000, 480];
  const corners = [[-105, -148.5], [105, -148.5], [105, 148.5], [-105, 148.5]].map(([x, y]): [number, number] => {
    const z = distance - y * Math.sin(tilt);
    return [1500 + (focal * x) / z, 2000 + (focal * y * Math.cos(tilt)) / z];
  });
  expect(corners[2][0] - corners[3][0]).toBeGreaterThan(corners[3][1] - corners[0][1]);
  expect(pageMm(corners, [3000, 4000])).toEqual([210, 297]);
});
