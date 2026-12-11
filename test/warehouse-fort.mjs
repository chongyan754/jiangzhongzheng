/* 仓库兜底回归：node test/warehouse-fort.mjs
 *
 * 规则：任何一块「图」都必须有且只有一个仓库。整张图被塞满时要腾地方，
 * 顺序是 ① 先随机撤一个兵（留十字架） ② 还是没空位（全是堡垒）→ 随机拆一座堡垒改建仓库。
 * 之前的 bug：只有 ①，遇到"整张图全是堡垒"就永远补不出仓库。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

globalThis.window = globalThis;
globalThis.devicePixelRatio = 1;
for (const f of ['src/names.js', 'src/config.js', 'src/graph.js', 'src/state.js']) {
  new Function(fs.readFileSync(path.join(ROOT, f), 'utf8'))();
}

let fails = 0;
const ok = (c, m) => { if (c) console.log('  ✓ ' + m); else { fails++; console.log('  ✗ ' + m); } };

const W = 8, H = 8;
const idx = (x, y) => y * W + x;
const mapJson = { format: 'tugraph/1', name: 't', type: 'grid', width: W, height: H, diagonal: false };

function blank() {
  const game = new Game(GraphBuilder.fromJSON(JSON.parse(JSON.stringify(mapJson))));
  game.setup({ seed: 1, factionCount: 4 });
  for (const n of game.nodes) {
    n.owner = null; n.soldier = 0; n.building = null; n.treasury = 0; n.acted = false;
  }
  return game;
}

const count = (g, fid, kind) => g.nodes.filter(n => n.owner === fid && n.building === kind).length;

/* ---------- 1. 整张图全是堡垒 → 拆一座建仓库 ---------- */
console.log('--- 全是堡垒的图（被切断后没有空位） ---');
{
  const g = blank();
  const cells = [[3, 3], [4, 3], [3, 4]];        // 一块 L 形 3 格
  for (const [x, y] of cells) {
    const n = g.nodes[idx(x, y)];
    n.owner = 0;
    n.building = 'fortress';
    n.treasury = 0;
  }
  g.recompute();

  ok(count(g, 0, 'warehouse') === 1, `补出了 1 个仓库（现在 ${count(g, 0, 'warehouse')} 个）`);
  ok(count(g, 0, 'fortress') === cells.length - 1, `堡垒从 ${cells.length} 座减到 ${count(g, 0, 'fortress')} 座（拆掉了 1 座）`);
  ok(g.logs.some(l => /整张图全是堡垒/.test(l.text)), '战报里写明了"拆掉堡垒改建成仓库"');
  const r = g.regionsOf(0)[0];
  ok(!!r.warehouse && r.key === 'R' + r.warehouse.id, '这块图正确绑定了仓库和铜钱');
  ok(g.nodes.filter(n => n.owner === 0).every(n => n.building !== 'fortress' || n.id !== r.warehouse.id), '仓库那格已经不是堡垒了');
}

/* ---------- 2. 有兵也有堡垒：先撤兵（原有行为不变） ---------- */
console.log('--- 兵 + 堡垒：仍然先撤兵 ---');
{
  const g = blank();
  g.nodes[idx(2, 2)].owner = 0; g.nodes[idx(2, 2)].soldier = 2;     // 只有 2 格，且都有东西
  g.nodes[idx(3, 2)].owner = 0; g.nodes[idx(3, 2)].building = 'fortress';
  g.recompute();
  ok(count(g, 0, 'warehouse') === 1, '补出了仓库');
  ok(!g.nodes[idx(2, 2)].soldier, '撤掉的是那个小兵（不是堡垒）');
  ok(count(g, 0, 'fortress') === 1, '堡垒没被动');
  ok(g.logs.some(l => /撤走/.test(l.text)), '战报里写了"撤走小兵"');
}

/* ---------- 3. 有空格时不动任何东西 ---------- */
console.log('--- 有空位：什么都不拆 ---');
{
  const g = blank();
  for (const [x, y] of [[3, 3], [4, 3], [4, 4]]) g.nodes[idx(x, y)].owner = 0;
  g.nodes[idx(3, 3)].building = 'fortress';
  g.recompute();
  ok(count(g, 0, 'warehouse') === 1, '补出了仓库');
  ok(count(g, 0, 'fortress') === 1, '堡垒还在');
  ok(!g.logs.some(l => /拆掉|撤走/.test(l.text)), '没有拆任何东西');
  const r = g.regionsOf(0)[0];
  ok(r.warehouse.id !== idx(3, 3), '仓库没有占堡垒那格');
}

console.log(fails ? `\n${fails} 项失败 ❌` : '\n仓库兜底冒烟通过 ✅');
process.exit(fails ? 1 : 0);