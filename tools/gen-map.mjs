/* 生成标准 20x20 八方向网格地图
 * 用法： node tools/gen-map.mjs
 * 产物：
 *   maps/grid-20x20.json   可拖入网页的地图文件
 *   src/map-default.js     启动时内置的同一张图（file:// 下 fetch 不可用，所以内联）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const W = 20, H = 20, DIAGONAL = true;

const nodes = [];
const edges = [];
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) nodes.push({ id: y * W + x, x, y });
}
const id = (x, y) => y * W + x;
const seen = new Set();
const link = (a, b) => {
  const k = a < b ? a + '_' + b : b + '_' + a;
  if (seen.has(k)) return;
  seen.add(k);
  edges.push([a, b]);
};
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const dirs = DIAGONAL ? [[1, 0], [0, 1], [1, 1], [1, -1]] : [[1, 0], [0, 1]];
    for (const [dx, dy] of dirs) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      link(id(x, y), id(nx, ny));
    }
  }
}

const map = {
  format: 'tugraph/1',
  name: 'grid-20x20-八方向',
  type: 'grid',
  width: W,
  height: H,
  diagonal: DIAGONAL,
  nodes,
  edges
};

fs.mkdirSync(path.join(ROOT, 'maps'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'maps', 'grid-20x20.json'), JSON.stringify(map), 'utf8');
fs.writeFileSync(
  path.join(ROOT, 'src', 'map-default.js'),
  '/* 由 tools/gen-map.mjs 生成，勿手改 */\nwindow.DEFAULT_MAP = ' + JSON.stringify(map) + ';\n',
  'utf8'
);

console.log(`nodes=${nodes.length} edges=${edges.length}`);