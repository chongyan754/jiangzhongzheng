/* 恃强凌弱 · 筑堡 AI 回归：node test/ai-bully-fort.mjs
 *
 * 钉住三件事：
 *   1. 战斗部分和「恃强凌弱」逐字节一致：同一局面下，第一回合的招募/进攻动作完全相同
 *      （筑堡跑在所有行动之后，所以第一回合的堡垒只会"多出来"，不会改变当回合怎么打）
 *   2. 每回合最多修 ai.fortressPerTurn（默认 1）座，多回合累计能修出来
 *   3. "恃强凌弱"的取向还在：同一块地，对面越弱系数越高
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

globalThis.window = globalThis;
globalThis.devicePixelRatio = 1;
for (const f of ['src/names.js', 'src/config.js', 'src/graph.js', 'src/state.js']) {
  new Function(fs.readFileSync(path.join(ROOT, f), 'utf8'))();
}
// 两个脚本都定义 global.AIPlayer，谁后加载谁占坑 → 加载完立刻抓走
new Function(fs.readFileSync(path.join(ROOT, 'src/ai-恃强凌弱.js'), 'utf8'))();
const Bully = globalThis.AIPlayer;
new Function(fs.readFileSync(path.join(ROOT, 'src/ai-恃强凌弱-筑堡.js'), 'utf8'))();
const BullyFort = globalThis.AIPlayer;

let fails = 0;
const ok = (c, m) => { if (c) console.log('  ✓ ' + m); else { fails++; console.log('  ✗ ' + m); } };

const map = JSON.parse(fs.readFileSync(path.join(ROOT, 'maps/grid-20x20.json'), 'utf8'));
const graph = GraphBuilder.fromJSON(map);

const snap = (game) => game.nodes.map(n => [n.owner, n.soldier, n.building, n.building === 'warehouse' ? n.treasury : 0].join(',')).join('|');

/* ---------- 1. 战斗部分和恃强凌弱完全一致 ---------- */
console.log('--- 战斗部分逐字节一致（筑堡只在收尾） ---');
{
  const mk = () => {
    const g = new Game(graph);
    g.setup({ seed: 4242, factionCount: 6 });
    g.beginTurn(true);
    for (const r of g.regionsOf(0)) if (r.warehouse) r.warehouse.treasury += 60;
    g.recompute();
    return g;
  };
  const a = mk(), b = mk();
  globalThis.AIPlayer = Bully;
  const ra = new Bully(a, 0).playTurn();
  const beforeB = snap(b);
  globalThis.AIPlayer = BullyFort;
  const rb = new BullyFort(b, 0).playTurn();

  const sameStats = ['recruit', 'move', 'attack', 'kill', 'cut'].every(k => (ra.stats[k] || 0) === (rb.stats[k] || 0));
  ok(sameStats, `招募/调遣/进攻/歼兵/切断 五个计数一致（${JSON.stringify(rb.stats)}）`);

  // 己方格子去掉"堡垒"这个差异之后，归属/兵力必须一模一样
  const strip = (g) => g.nodes.map(n => [n.owner, n.soldier].join(',')).join('|');
  ok(strip(a) === strip(b), '归属和小兵完全一致（差别只有堡垒）');

  const fortA = a.nodes.filter(n => n.building === 'fortress').length;
  const fortB = b.nodes.filter(n => n.building === 'fortress').length;
  ok(fortB >= fortA, `筑堡版多修了 ${fortB - fortA} 座（${fortA} → ${fortB}）`);
  ok(beforeB !== snap(b), '第一个回合就确实动了棋盘');
}

/* ---------- 2. 每回合最多 1 座，且只砌在前线（敌边 > 0） ---------- */
console.log('--- 堡垒上限与选址 ---');
{
  const W = 20, idx = (x, y) => y * W + x;
  // 摆一块 3×3 的己方地，四周（ring）归 1 号势力，再给仓库塞够钱
  const scene = ({ ringOwner = 1 } = {}) => {
    const g = new Game(graph);
    g.setup({ seed: 4242, factionCount: 6 });
    for (const n of g.nodes) { n.owner = null; n.soldier = 0; n.building = null; n.treasury = 0; n.acted = false; }
    for (let y = 3; y <= 5; y++) for (let x = 3; x <= 5; x++) g.nodes[idx(x, y)].owner = 0;
    if (ringOwner !== null) {
      for (const n of g.nodes) if (n.owner === null) { n.owner = ringOwner; n.soldier = 1; }
    }
    g.recompute();
    for (const r of g.regionsOf(0)) if (r.warehouse) { r.warehouse.treasury = 500; r.copper = 500; }
    return g;
  };

  const g = scene();
  const ai = new BullyFort(g, 0);
  ai.fortressPhase();
  const forts = g.nodes.filter(n => n.building === 'fortress');
  ok(forts.length <= g.cfg.ai.fortressPerTurn, `一次筑堡阶段修了 ${forts.length} 座（上限 ${g.cfg.ai.fortressPerTurn}）`);
  ok(forts.length > 0, '有前线时确实会修');
  ok(forts.every(n => ai.enemyEdges(n.id) >= 1), `修的都是贴着敌国的格子（敌边 ${forts.map(n => ai.enemyEdges(n.id)).join('/')}）`);

  const rear = scene({ ringOwner: null });            // 四周是荒地，没有敌人
  new BullyFort(rear, 0).fortressPhase();
  ok(rear.nodes.filter(n => n.building === 'fortress').length === 0, '后方没有敌人 → 一座都不修');
}

/* ---------- 3. 恃强凌弱的取向还在 ---------- */
console.log('--- 恃强凌弱取向 ---');
{
  // 手工摆一块棋盘：0 号自己 2×2，1 号只有 2 格（弱），2 号一大片（强）
  const W = 8, H = 8;
  const small = JSON.parse(JSON.stringify(map));
  const g = new Game(GraphBuilder.fromJSON(small));
  g.setup({ seed: 9, factionCount: 3 });
  for (const n of g.nodes) { n.owner = null; n.soldier = 0; n.building = null; n.treasury = 0; }
  const at = (x, y) => g.nodes[y * W + x];
  for (const [x, y] of [[3, 3], [4, 3], [3, 4], [4, 4]]) at(x, y).owner = 0;
  for (const [x, y] of [[0, 0], [1, 0]]) at(x, y).owner = 1;
  for (let y = 4; y <= 7; y++) for (let x = 4; x <= 7; x++) at(x, y).owner = 2;
  g.recompute();

  const ai = new BullyFort(g, 0);
  const weak = ai.preyFactor(1), strong = ai.preyFactor(2);
  ok(g.regionsOf(1).reduce((a, r) => a + r.nodes.length, 0) < g.regionsOf(2).reduce((a, r) => a + r.nodes.length, 0),
    '棋盘摆对了：1 号地盘确实比 2 号小');
  ok(weak > strong, `对弱国系数 ${weak.toFixed(2)} > 对强国 ${strong.toFixed(2)}（越弱越想去打）`);
}

console.log(fails ? `\n${fails} 项失败 ❌` : '\n恃强凌弱 · 筑堡冒烟通过 ✅');
process.exit(fails ? 1 : 0);