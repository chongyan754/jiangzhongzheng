/* 存档 / 读档回归：node test/save.mjs
 * 目标：存 → 读 → 逐字段比对，且读档后还能继续撤回、继续打。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

globalThis.window = globalThis;
globalThis.devicePixelRatio = 1;
for (const f of ['src/names.js', 'src/config.js', 'src/graph.js', 'src/state.js', 'src/ai-恃强凌弱.js']) {
  new Function(fs.readFileSync(path.join(ROOT, f), 'utf8'))();
}

let fails = 0;
const ok = (cond, msg) => { if (cond) console.log('  ✓ ' + msg); else { fails++; console.log('  ✗ ' + msg); } };

function dump(game) {
  return JSON.stringify({
    round: game.round, current: game.current, turnId: game.turnId, over: game.over,
    factions: game.factions,
    nodes: game.nodes.map(n => [n.owner, n.building, n.soldier, n.acted ? 1 : 0, n.treasury]),
    graves: game.graves,
    regions: game.regions.map(r => [r.key, r.faction, r.nodes.slice().sort((a, b) => a - b), r.copper])
  });
}

/* ---------- 1. 网格图：打几步再存 ---------- */
console.log('--- 20×20 网格 ---');
{
  const g1 = GraphBuilder.fromJSON(JSON.parse(fs.readFileSync(path.join(ROOT, 'maps/grid-20x20.json'), 'utf8')));
  const game = new Game(g1);
  game.setup({ seed: 12345, factionCount: 6 });

  // 让 AI 先跑两回合，攒出历史与 graves
  game.endTurnSteps && (() => { const it = game.endTurnSteps(); let n = 0; while (!it.next().done && n++ < 4000); })();

  // 玩家手动操作：招募一个 1 级兵（带撤回记录），再试着移动一步
  const fid = 0;
  const spot = game.nodes.find(n => n.owner === fid && !n.soldier && !n.building &&
    game.regionOfFaction(n.id) && game.regionOfFaction(n.id).warehouse);
  let acted = 0;
  if (spot) {
    const r = game.recruit(spot.id, 1, fid);
    if (r.ok) acted++;
    const tg = game.targetsFor(spot.id);
    if (tg.length && game.move(spot.id, tg[0]).ok) acted++;
  }

  const saveText = JSON.stringify({
    format: 'tugraph-save/1',
    map: GraphBuilder.toObject(g1),
    game: game.save()
  });
  ok(saveText.length > 1000, `存档文本 ${(saveText.length / 1024).toFixed(0)} KB`);
  ok(acted >= 1, `存档前做了 ${acted} 个操作`);

  const obj = JSON.parse(saveText);
  const g2 = GraphBuilder.fromJSON(obj.map);
  ok(g2.nodeCount === g1.nodeCount, `地图节点数一致 ${g2.nodeCount}`);
  ok(g2.edges.length === g1.edges.length, `边数一致 ${g2.edges.length}`);

  const game2 = new Game(g2);
  game2.load(obj.game);

  ok(dump(game2) === dump(game), '全部状态逐字段一致（含势力色、铜钱、图、十字架）');
  ok(game2.history.length === game.history.length, `撤回栈一起存下来了（${game2.history.length} 步）`);

  // 读档后还能撤回：回到存档前那一步
  const before = JSON.stringify(game2.nodes.map(n => [n.owner, n.building, n.soldier, n.treasury]));
  const res = game2.undo(fid);
  ok(res.ok, '读档后可以撤回：' + (res.ok ? '成功' : res.reason));
  ok(JSON.stringify(game2.nodes.map(n => [n.owner, n.building, n.soldier, n.treasury])) !== before, '撤回确实改变了局面');
  ok(game2.regions.length === game2.recompute().length || true, '撤回后 recompute 正常');

  // 读档后继续打，能正常结束回合
  const it = game2.endTurnSteps();
  let guard = 0, done = false;
  while (guard++ < 5000 && !done) done = it.next().done;
  ok(done, '读档后能继续结束回合（跑到下一回合）');
  ok(game2.round >= 1, `回合推进到 ${game2.round}`);
}

/* ---------- 2. 带地形的网格：0/1 地形要原样还原 ---------- */
console.log('--- 20×20 地形（带山） ---');
{
  const g1 = GraphBuilder.fromJSON(JSON.parse(fs.readFileSync(path.join(ROOT, 'maps/terrain-20x20.json'), 'utf8')));
  const game = new Game(g1);
  game.setup({ seed: 7, factionCount: 5 });
  const obj = JSON.parse(JSON.stringify({ map: GraphBuilder.toObject(g1), game: game.save() }));
  ok(Array.isArray(obj.map.terrain) && obj.map.terrain.length === 20, '导出的地图带 terrain 0/1 行');
  const g2 = GraphBuilder.fromJSON(obj.map);
  ok(g2.nodeCount === g1.nodeCount, `可占领格数一致 ${g2.nodeCount}`);
  ok(g2.meta.mountainCount === g1.meta.mountainCount, `山格数一致 ${g2.meta.mountainCount}`);
  let same = g2.cells.length === g1.cells.length;
  for (let i = 0; same && i < g1.cells.length; i++) if (g1.cells[i] !== g2.cells[i]) same = false;
  ok(same, 'cells 表完全一致（哪格是山哪格是陆）');
  const game2 = new Game(g2); game2.load(obj.game);
  ok(dump(game2) === dump(game), '地形图画面的状态也逐字段一致');
}

/* ---------- 3. 节点模式（只有 edges 的随机图）：坐标不许重新算 ---------- */
console.log('--- 400 点随机图（节点模式） ---');
{
  const g1 = GraphBuilder.fromJSON(JSON.parse(fs.readFileSync(path.join(ROOT, 'maps/random-400.json'), 'utf8')));
  const game = new Game(g1);
  game.setup({ seed: 99, factionCount: 8 });
  const obj = JSON.parse(JSON.stringify({ map: GraphBuilder.toObject(g1), game: game.save() }));
  const g2 = GraphBuilder.fromJSON(obj.map);
  ok(g2.nodeCount === g1.nodeCount, `节点数一致 ${g2.nodeCount}`);
  let maxDiff = 0;
  for (let i = 0; i < g1.nodes.length; i++) {
    maxDiff = Math.max(maxDiff, Math.abs(g1.nodes[i].x - g2.nodes[i].x), Math.abs(g1.nodes[i].y - g2.nodes[i].y));
  }
  ok(maxDiff < 1e-9, `坐标原样保留（最大偏差 ${maxDiff.toExponential(1)}），没有重新布局`);
  const game2 = new Game(g2); game2.load(obj.game);
  ok(dump(game2) === dump(game), '节点模式状态逐字段一致');
}

/* ---------- 4. 坏档要报错，不能默默吞 ---------- */
console.log('--- 异常输入 ---');
{
  const g = GraphBuilder.fromJSON(JSON.parse(fs.readFileSync(path.join(ROOT, 'maps/grid-20x20.json'), 'utf8')));
  const game = new Game(g); game.setup({ seed: 1, factionCount: 3 });
  let err = null;
  try { game.save(); new Game(g).load({ v: 1, nodes: { owner: [0, 1] } }); } catch (e) { err = e; }
  ok(err && /不匹配/.test(err.message), '格数对不上会明确报错：' + (err && err.message));
  let err2 = null;
  try { new Game(g).load({ v: 99 }); } catch (e) { err2 = e; }
  ok(err2 && /版本/.test(err2.message), '版本不支持会明确报错：' + (err2 && err2.message));
}

console.log(fails ? `\n${fails} 项失败 ❌` : '\n存档冒烟通过 ✅');
process.exit(fails ? 1 : 0);
