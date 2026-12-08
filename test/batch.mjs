/* 批量调遣测试：node test/batch.mjs
 *
 * 钉住六件事：
 *   1. 只用 1 级兵，高级兵一概不动；
 *   2. 图里没有能用的 1 级兵了，会现招一个再派过去；
 *   3. 兵不在目标旁边时，会先在自家图里挪过去（图内调遣不消耗行动）；
 *   4. 打不动的格子（警戒 ≥ 1）直接跳过，不留副作用（不白花钱、不动兵）；
 *   5. 整笔拖拽只压一条历史 —— 撤回一次全部还原；
 *   6. 动作都走 move/recruit，战报一条不少。
 */
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const ctx = { console, Math, JSON, Date, Set, Map, Array, Object, Number, String };
ctx.window = ctx; ctx.globalThis = ctx;
vm.createContext(ctx);
for (const f of ['src/names.js', 'src/config.js', 'src/graph.js', 'src/state.js']) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
}
const { GraphBuilder, Game, CONFIG } = ctx;

let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };

/** 一条 n 格的直线 0-1-2-...-(n-1)；给了 edges 就用给的 */
function line(n, edges) {
  const g = GraphBuilder.parseText(JSON.stringify({
    type: 'generic',
    nodes: Array.from({ length: n }, (_, i) => ({ id: i, x: i, y: 0 })),
    edges: edges || Array.from({ length: n - 1 }, (_, i) => [i, i + 1])
  }));
  const game = new Game(g, CONFIG);
  game.setup({ seed: 3, factionCount: 2, humanFactions: [0] });
  game.nodes.forEach(x => { x.owner = null; x.building = null; x.soldier = 0; x.acted = false; x.treasury = 0; });
  return game;
}

/** 势力 0 占 own 这些格子，仓库在 0；soldiers 是 {节点: 等级} */
function scene(own, soldiers, treasury = 100) {
  const g = line(12);
  for (const i of own) g.nodes[i].owner = 0;
  g.nodes[0].building = 'warehouse';
  g.nodes[0].treasury = treasury;
  for (const k of Object.keys(soldiers)) g.nodes[+k].soldier = soldiers[k];
  g.recompute();
  return g;
}

console.log('\n▶ 占无主空地：现成的 1 级兵自己走过来');
{
  const g = scene([0, 1, 2, 3], { 1: 1 });   // 1 号格一个 1 级兵，目标 4 空着
  g.batchStart(0, 1);
  const r = g.batchCell(4);
  ok(r.ok && r.how === 'move', `#4 被占下来了（${r.how || r.reason}）`);
  ok(g.nodes[4].owner === 0 && g.nodes[4].soldier === 1, '4 号格：归属我 + 1 级兵');
  ok(g.nodes[4].acted === true, '跨出去打的这一下用掉了行动');
  g.batchEnd();
}

console.log('\n▶ 不用高级兵');
{
  const g = scene([0, 1, 2, 3], { 1: 3 });   // 只有 3 级兵
  g.batchStart(0, 1);
  const r = g.batchCell(4);
  ok(r.ok && r.how === 'recruit', `没 1 级兵就现招（${r.how || r.reason}）`);
  ok(g.nodes[4].soldier === 1, '过去的是 1 级兵');
  ok(g.nodes[1].soldier === 3, '3 级兵原地没动');
  g.batchEnd();
}

console.log('\n▶ 兵不在边上：先在自家图里挪过去');
{
  const g = scene([0, 1, 2, 3, 4, 5], { 1: 1 });   // 兵在 1，目标 6
  g.batchStart(0, 1);
  const r = g.batchCell(6);
  ok(r.ok, `远程目标也能派过去（${r.how || r.reason}）`);
  ok(g.nodes[6].soldier === 1 && g.nodes[1].soldier === 0, '兵从 1 挪到 6');
  g.batchEnd();
}

console.log('\n▶ 自己的空格：直接招');
{
  const g = scene([0, 1, 2, 3], {});   // 一个兵都没有
  g.batchStart(0, 1);
  const before = g.nodes[0].treasury;
  const r = g.batchCell(2);
  ok(r.ok && r.how === 'recruit', `自己的空格直接招（${r.how || r.reason}）`);
  ok(g.nodes[0].treasury === before - CONFIG.rules.recruitCost[1], '扣了招募价');
  g.batchEnd();
}

console.log('\n▶ 打不动的格子：跳过且不留副作用');
{
  const g = scene([0, 1, 2, 3], { 1: 1 });
  g.nodes[4].owner = 1; g.nodes[4].soldier = 1;   // 警戒 1
  g.nodes[5].owner = 1; g.nodes[5].building = 'warehouse';
  g.recompute();
  const before = g.nodes[0].treasury;
  g.batchStart(0, 1);
  const r = g.batchCell(4);
  ok(!r.ok, `警戒 1 的格子跳过（${r.reason}）`);
  ok(g.nodes[0].treasury === before, '没有为了打不动的格子白花钱');
  ok(g.nodes[1].soldier === 1, '源兵还在原地');
  g.batchEnd();
}

console.log('\n▶ 整笔拖拽 = 一步撤回');
{
  const g = scene([0, 1, 2, 3, 4, 5, 6], { 1: 1, 2: 1, 3: 1 });
  const histBefore = g.history.length;
  const before = g.nodes.map(n => [n.owner, n.soldier, n.treasury]);

  g.batchStart(0, 1);
  const done = [4, 5, 6].map(id => g.batchCell(id).ok);
  g.batchEnd();

  ok(done.filter(Boolean).length === 3, `连着铺了 ${done.filter(Boolean).length} 格`);
  const pushed = g.history.length - histBefore;
  ok(pushed === 1, `整笔只压了 ${pushed} 条历史（不是一格一条）`);

  const u = g.undo(0);
  ok(u.ok, `撤回成功（${u.reason || 'ok'}）`);
  const after = g.nodes.map(n => [n.owner, n.soldier, n.treasury]);
  ok(JSON.stringify(before) === JSON.stringify(after), '撤回后逐格还原（归属/兵/钱）');
}

console.log('\n▶ 从敌方格子上起手也能拖（兵源自己找）');
{
  const g = scene([0, 1, 2, 3], { 1: 1 });
  g.batchStart(0, 4);                 // 起手格子是敌人的 4
  const r = g.batchCell(4);
  ok(r.ok, `照样派人过去（${r.how || r.reason}）`);
  ok(g.nodes[4].owner === 0, '4 号格变成我的');
  g.batchEnd();
}

console.log('\n▶ 敌境里连着推：现成的兵用完，钱接上');
{
  // 0(仓库) — 1 — 2，另外 1—3、2—3；2、3 是敌人的地
  const g = line(4, [[0, 1], [1, 2], [1, 3], [2, 3]]);
  g.nodes[0].owner = 0; g.nodes[0].building = 'warehouse'; g.nodes[0].treasury = 100;
  g.nodes[1].owner = 0; g.nodes[1].soldier = 1;
  g.nodes[2].owner = 1; g.nodes[3].owner = 2;   // 两个各自独立的单格敌图（没有仓库，警戒 0）
  g.recompute();

  g.batchStart(0, 2);                 // 就看这一笔能不能把 2、3 都吃掉
  const a = g.batchCell(2);
  const b2 = g.batchCell(3);
  g.batchEnd();

  ok(a.ok && a.how === 'move', `第一格用现成的兵（${a.how || a.reason}）`);
  ok(b2.ok && b2.how === 'recruit', `第二格当场招一个接上（${b2.how || b2.reason}）`);
  ok(g.nodes[3].owner === 0, '3 号格也是我的了');
  ok(g.nodes[0].treasury === 100 - CONFIG.rules.recruitCost[1], '这一笔里钱真的花出去了');
  ok(g.history.length > 0, '整笔只算一步（历史条目数见下一组）');
}

console.log('\n▶ 后方被自己的兵堵死也能出兵（图内调遣是任意格直达）');
{
  // 3×3：0(0,0) 1(1,0) 2(2,0) / 3(0,1) 4(1,1) 5(1,2)... 8 是敌人的格子
  const E = [[0,1],[1,2],[3,4],[4,5],[6,7],[7,8],[0,3],[1,4],[2,5],[3,6],[4,7],[5,8]];
  const g = line(9, E);
  for (let i = 0; i < 9; i++) if (i !== 8) g.nodes[i].owner = 0;
  g.nodes[0].owner = 0;
  g.nodes[8].owner = 1;                       // 8 号是个单格敌图，警戒 0
  // 0 号格是后方的 1 级兵；1/3/4 号格放高级兵，把 0 往前的路全堵死
  g.nodes[0].soldier = 1;
  g.nodes[1].soldier = 2; g.nodes[3].soldier = 2; g.nodes[4].soldier = 2;
  g.nodes[0].owner = 0;
  // 仓库放在一个不影响通路的地方
  g.nodes[2].building = 'warehouse'; g.nodes[2].treasury = 0;   // 一分钱都没有
  g.recompute();

  g.batchStart(0, 0);
  const r = g.batchCell(8);
  g.batchEnd();

  ok(r.ok && r.how === 'move', `兵从后方直接跳过去打了（${r.how || r.reason}）`);
  ok(g.nodes[8].owner === 0, '8 号格是我的了');
  ok(g.nodes[0].soldier === 0, '后方的兵确实被调走了');
}

console.log('\n▶ 战报照常写');
{
  const g = scene([0, 1, 2, 3], { 1: 1 });
  g.batchStart(0, 1);
  g.batchCell(4);
  g.batchEnd();
  const kinds = [...new Set(g.logs.map(l => l.kind))];
  ok(kinds.includes('attack') || kinds.includes('move'), `有进攻/调遣记录（${kinds.join(',')}）`);
  ok(g.logs.some(l => /批量调遣/.test(l.text)), '有一行批量汇总');
}

console.log('\n' + (fails === 0 ? '批量调遣测试通过 ✅' : `失败 ${fails} 项 ❌`));
process.exit(fails ? 1 : 0);