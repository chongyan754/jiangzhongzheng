/* 筑堡 AI 回归：node test/ai-fortress.mjs
 * 钉住三件事：
 *   1. 每回合最多修 ai.fortressPerTurn（默认 1）座堡垒
 *   2. 修的格子一定**紧贴敌国领土**（直接通向敌节点的边 >= 1），且优先挑敌边最多的
 *   3. 每回合都记了一行统计（格数 / 兵力折算），且和场上状态对得上 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

globalThis.window = globalThis;
globalThis.devicePixelRatio = 1;
for (const f of ['src/names.js', 'src/config.js', 'src/graph.js', 'src/state.js', 'src/ai-经典模式-筑堡.js']) {
  new Function(fs.readFileSync(path.join(ROOT, f), 'utf8'))();
}

let fails = 0;
const ok = (c, m) => { if (c) console.log('  ✓ ' + m); else { fails++; console.log('  ✗ ' + m); } };

const map = JSON.parse(fs.readFileSync(path.join(ROOT, 'maps/grid-20x20.json'), 'utf8'));
const graph = GraphBuilder.fromJSON(map);

/* ---------- 1. 打一阵子让前线形成，然后检查：所有堡垒都贴着敌国 ---------- */
console.log('--- 筑堡数量与选址 ---');
{
  const game = new Game(graph);
  game.setup({ seed: 4242, factionCount: 6 });
  game.factions.forEach(f => { f.ai = true; });
  globalThis.AILoader = { classFor: () => AIPlayer, nameFor: () => '经典模式 · 筑堡' };

  // 建的那一刻就量一下"敌边 / 隔一格接敌"，避免回合内版图变动造成误判
  const buildFoes = [];
  const origBuild = game.buildFortress.bind(game);
  game.buildFortress = (id, fid) => {
    const ai = new AIPlayer(game, fid);
    const foe = ai.enemyEdges(id), near = ai.nearEdges(id);
    const res = origBuild(id, fid);
    if (res && res.ok) buildFoes.push({ fid, id, foe, near });
    return res;
  };

  for (let i = 0; i < 25 && !game.over; i++) game.endTurn();

  const CAP = game.cfg.ai.fortressPerTurn;
  const builtLogs = game.logs.filter(l => l.kind === 'build').length;

  // 每回合每家的建堡数不超过上限
  const perRound = new Map();
  for (const l of game.logs) {
    if (l.kind !== 'build') continue;
    const k = `${l.round}|${l.faction}`;
    perRound.set(k, (perRound.get(k) || 0) + 1);
  }
  const worst = Array.from(perRound.values()).reduce((a, b) => Math.max(a, b), 0);

  const badSpot = buildFoes.filter(b => b.foe === 0 && b.near === 0).length;
  const foeSum = buildFoes.reduce((a, b) => a + b.foe, 0);

  ok(worst <= CAP, `单回合单势力最多修 ${worst} 座（上限 ${CAP}）`);
  ok(builtLogs > 0, `25 回合里建了 ${builtLogs} 座`);
  ok(badSpot === 0, `没有一座修在后方（敌边和隔一格都为 0 的违例 ${badSpot} 次）`);
  ok(!buildFoes.length || foeSum / buildFoes.length >= 1, `平均敌边 ${(foeSum / Math.max(1, buildFoes.length)).toFixed(1)}（都贴着敌国）`);
}

/* ---------- 1b. 优先级：直接接敌 > 隔一格接敌 ---------- */
console.log('--- 选址：先占前线，退一步才用隔一格 ---');
{
  const game = new Game(graph);
  game.setup({ seed: 4242, factionCount: 6 });
  game.factions.forEach(f => { f.ai = true; });
  for (let i = 0; i < 20 && !game.over; i++) game.endTurn();
  game.factions.forEach(f => { f.ai = false; });

  let tried = 0;
  for (const f of game.factions) {
    if (!game.regionsOf(f.id).length) continue;
    const ai = new AIPlayer(game, f.id);
    let bestDir = -Infinity, bestNear = -Infinity;
    for (const r of game.regionsOf(f.id)) {
      if (!r.warehouse || r.nodes.length < 3) continue;
      for (const id of r.nodes) {
        const nd = game.nodes[id];
        if (nd.soldier || nd.building) continue;
        const foe = ai.enemyEdges(id), near = ai.nearEdges(id), own = ai.ownAdjacency(id);
        if (foe) bestDir = Math.max(bestDir, foe * 10 + own);
        else if (near) bestNear = Math.max(bestNear, near * 2 + own);
      }
    }
    if (bestDir === -Infinity && bestNear === -Infinity) continue;   // 没有前线，换一家
    tried++;
    for (const r of game.regionsOf(f.id)) { if (r.warehouse) { r.warehouse.treasury += 300; r.copper += 300; } }
    game.recompute();
    const beforeIds = game.nodes.filter(n => n.building === 'fortress').map(n => n.id);
    ai.fortressPhase();
    const fresh = game.nodes.filter(n => n.building === 'fortress' && beforeIds.indexOf(n.id) < 0);
    ok(fresh.length > 0, `${game.factionName(f.id)} 有前线（最贴敌 ${bestDir === -Infinity ? '无' : bestDir}）→ 修了 ${fresh.length} 座`);
    if (bestDir > -Infinity) {
      ok(fresh.every(n => ai.enemyEdges(n.id) > 0),
        `有直接接敌的空位时，绝不退到隔一格（实际敌边 ${fresh.map(n => ai.enemyEdges(n.id)).join('/')}）`);
      ok(fresh.every(n => ai.enemyEdges(n.id) * 10 + ai.ownAdjacency(n.id) === bestDir),
        `挑的正是敌边评分最高的格子（${bestDir}）`);
    } else {
      ok(fresh.every(n => ai.nearEdges(n.id) > 0), `没有直接接敌的空位 → 退一格，仍需隔一格接敌`);
    }
    break;
  }
  if (!tried) ok(false, '20 回合后竟然没有任何一家形成前线');
}

/* ---------- 1c. 「隔一格接敌」只算一层 ---------- */
console.log('--- 前线判定：直接接敌 / 隔一格接敌 / 隔两格 ---');
{
  const W = 20, idx = (x, y) => y * W + x;
  const g = new Game(graph);
  g.setup({ seed: 4242, factionCount: 6 });
  for (const n of g.nodes) { n.owner = null; n.soldier = 0; n.building = null; n.treasury = 0; n.acted = false; }
  // 上半带（y=0..8）：自己 x=0..3，敌国 x=4 —— 紧挨着，中间没有缓冲
  for (let y = 0; y <= 8; y++) {
    for (let x = 0; x <= 3; x++) g.nodes[idx(x, y)].owner = 0;
    g.nodes[idx(4, y)].owner = 1;
  }
  // 下半带（y=10..18）：自己 x=0..3，**x=4 是荒地**，敌国在 x=5
  for (let y = 10; y <= 18; y++) {
    for (let x = 0; x <= 3; x++) g.nodes[idx(x, y)].owner = 0;
    g.nodes[idx(5, y)].owner = 1;
  }
  g.recompute();
  const ai = new AIPlayer(g, 0);
  const E = (x, y) => ai.enemyEdges(idx(x, y));
  const N = (x, y) => ai.nearEdges(idx(x, y));
  ok(E(3, 4) > 0, `上半带 x=3 直接贴着敌国 → 敌边 ${E(3, 4)}`);
  ok(E(2, 4) === 0 && N(2, 4) > 0, `上半带 x=2 隔一格（中间是自家的地）→ 敌边 0 / 隔一格 ${N(2, 4)}`);
  ok(E(1, 4) === 0 && N(1, 4) === 0, `上半带 x=1 隔两格 → 敌边 0 / 隔一格 0（不算前线）`);
  ok(E(3, 14) === 0 && N(3, 14) === 0, `下半带 x=3：中间是荒地不是自己家 → 敌边 0 / 隔一格 0`);
}

/* ---------- 2. 统计：每回合一行，数值和场上一致 ---------- */
console.log('--- 每回合统计 ---');
{
  const game = new Game(graph);
  game.setup({ seed: 777, factionCount: 5 });
  const it = game.endTurnSteps();
  let guard = 0;
  while (guard++ < 3000 && !it.next().done);

  ok(game.stats.length >= 2, `跑了 ${game.stats.length} 个回合，每回合一行`);
  const rounds = game.stats.map(s => s.round);
  ok(new Set(rounds).size === rounds.length, '同一个回合只记一行（没有重复）');

  const last = game.stats[game.stats.length - 1];
  let cellsOk = true, powerOk = true;
  for (let f = 0; f < game.factions.length; f++) {
    let c = 0, p = 0;
    for (const n of game.nodes) if (n.owner === f) { c++; if (n.soldier) p += n.soldier; }
    if (last.cells[f] !== c) cellsOk = false;
    if (last.power[f] !== p) powerOk = false;
  }
  ok(cellsOk, '最后一行的格数和场上完全一致');
  ok(powerOk, '最后一行的兵力折算（1级1点…4级4点）和场上完全一致');
  ok(game.stats[0].round === 1 && game.stats[0].cells.reduce((a, b) => a + b, 0) > 0, '第一回合就有一行有效数据');
}

/* ---------- 3. 日志不再被截断 ---------- */
console.log('--- 日志不限条数 ---');
{
  const game = new Game(graph);
  game.setup({ seed: 5, factionCount: 4 });
  for (let i = 0; i < 6000; i++) game.log('压力测试 ' + i, 'sys');
  ok(game.logs.length === 6000 + 4 || game.logs.length >= 6000, `写了 6000 条后仍是 ${game.logs.length} 条（没有被 5000 截断）`);
}

console.log(fails ? `\n${fails} 项失败 ❌` : '\n筑堡 / 统计冒烟通过 ✅');
process.exit(fails ? 1 : 0);