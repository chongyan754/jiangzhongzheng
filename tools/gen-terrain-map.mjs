/* 生成带地形（0/1 矩阵）的网格地图
 * 用法： node tools/gen-terrain-map.mjs
 *   maps/terrain-20x20.json   20×20，约 1/4 是山
 *   maps/huge-224x224.json    224×224 = 50176 格，用来压渲染
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeTerrain(w, h, seed, mountainRatio) {
  let s = seed >>> 0;
  const rnd = () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
  const cells = new Uint8Array(w * h).fill(1);
  // 随机撒几团山，连片一点，看着像地形
  let guard = 0;
  const target = Math.floor(w * h * mountainRatio);
  let count = 0;
  while (count < target && guard++ < w * h * 40) {
    const cx = Math.floor(rnd() * w), cy = Math.floor(rnd() * h);
    const r = 1 + Math.floor(rnd() * 4);
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const x = cx + dx, y = cy + dy;
        if (x < 0 || y < 0 || x >= w || y >= h) continue;
        if (dx * dx + dy * dy > r * r) continue;
        const i = y * w + x;
        if (cells[i] === 0) continue;
        cells[i] = 0; count++;
      }
    }
  }
  // 别把地图切碎：至少留一条从左上到右下都能走的通道（简单粗暴：清一条横带）
  const midY = Math.floor(h / 2);
  for (let x = 0; x < w; x++) cells[midY * w + x] = 1;

  const rows = [];
  for (let y = 0; y < h; y++) {
    let row = '';
    for (let x = 0; x < w; x++) row += cells[y * w + x] ? '1' : '0';
    rows.push(row);
  }
  return rows;
}

function write(name, w, h, rows, title) {
  const map = {
    format: 'tugraph/1',
    name: title,
    type: 'grid',
    width: w,
    height: h,
    diagonal: true,
    terrain: rows
  };
  const out = path.join(ROOT, 'maps', name);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(map, null, 2));
  const total = w * h;
  const land = rows.join('').split('').filter(c => c === '1').length;
  console.log(`${name}: ${w}×${h} = ${total} 格，可占领 ${land}，山 ${total - land}`);
}

write('terrain-20x20.json', 20, 20, makeTerrain(20, 20, 7788, 0.28), '地形 20×20（带山）');
write('huge-224x224.json', 224, 224, makeTerrain(224, 224, 4242, 0.25), '大图 224×224（50176 格）');