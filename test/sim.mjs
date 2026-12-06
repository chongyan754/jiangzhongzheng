/* 无头逻辑测试：node test/sim.mjs
 * 只在 Node 里跑规则，不涉及 DOM。 */
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeCtx() {
  const ctx = { console, Math, JSON, Date, Set, Map, Array, Object, Number, String };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  ctx.devicePixelRatio = 1;
  vm.createContext(ctx);
  for (const f of ['src/names.js', 'src/config.js', 'src/graph.js', 'src/state.js', 'src/ai-恃强凌弱.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
  }
  return ctx;
}

const ctx = makeCtx();
const { GraphBuilder, Game, CONFIG } = ctx;

let fails = 0;
function ok(cond, msg) {
  if (!cond) { fails++; console.log('  ✗ ' + msg); }
  else console.log('  ✓ ' + msg);
}

function invariants(game, tag) {
  // 1. 单格图：没有仓库、没有兵、铜钱 0
  //    其余图：正好一个仓库，仓库格不能站兵，铜钱与 region.copper 一致
  for (const r of game.regions) {
    if (r.faction === null) continue;
    const wh = r.nodes.filter(id => game.nodes[id].building === 'warehouse');
    if (r.nodes.length < 2) {
      if (wh.length) { fails++; console.log(`  ✗ [${tag}] 单格图 ${r.key} 竟然有仓库`); return; }
      if (r.warehouse) { fails++; console.log(`  ✗ [${tag}] 单格图 ${r.key} region.warehouse 非空`); return; }
      if (game.nodes[r.nodes[0]].soldier) { fails++; console.log(`  ✗ [${tag}] 单格图 ${r.key} 竟然有兵`); return; }
      if (r.copper !== 0) { fails++; console.log(`  ✗ [${tag}] 单格图 ${r.key} 铜钱不为 0`); return; }
      continue;
    }
    if (wh.length !== 1) { fails++; console.log(`  ✗ [${tag}] 图 ${r.key} 仓库数=${wh.length}（应恒为 1）`); return; }
    if (game.nodes[wh[0]].treasury !== r.copper) { fails++; console.log(`  ✗ [${tag}] 图 ${r.key} 铜钱不同步`); return; }
    if (game.nodes[wh[0]].soldier) { fails++; console.log(`  ✗ [${tag}] 仓库节点有兵`); return; }
    if (!r.warehouse) { fails++; console.log(`  ✗ [${tag}] 图 ${r.key} region.warehouse 为空`); return; }
  }
  // 2. 建筑节点不得有兵
  for (const n of game.nodes) {
    if (n.building && n.soldier) { fails++; console.log(`  ✗ [${tag}] 节点 ${n.id} 同时有建筑与兵`); return; }
  }
  // 3. regionKey 一致
  for (const n of game.nodes) {
    const r = game.regionOf(n.id);
    if (!r || !r.nodes.includes(n.id)) { fails++; console.log(`  ✗ [${tag}] 节点 ${n.id} 归属不一致`); return; }
    if (r.faction !== n.owner) { fails++; console.log(`  ✗ [${tag}] 节点 ${n.id} owner 与图不一致`); return; }
  }
}

console.log('\n=== 1. 初始化 ===');
{
  const g = GraphBuilder.grid(20, 20, true);
  const game = new Game(g, CONFIG);
  game.setup({ seed: 777 });
  ok(g.nodeCount === 400, '节点数 400');
  ok(g.edges.length === 1482, '边数 1482（八方向）');
  const owned = game.nodes.filter(n => n.owner !== null).length;
  ok(owned === 100, `已占领节点 ${owned} = 100`);
  const neutral = game.nodes.filter(n => n.owner === null).length;
  ok(neutral === 300, `无主节点 ${neutral} = 300`);
  ok(game.factions.length === 50, '势力 50 个');
  const twoCellRegions = game.regions.filter(r => r.faction !== null && r.nodes.length === 2);
  ok(twoCellRegions.length === 50, `50 个各含 2 格的图（实际 ${twoCellRegions.length}）`);
  ok(game.regions.filter(r => r.faction !== null).every(r => r.warehouse), '每个图都有仓库');
  const gold = game.regionsOf(game.current).reduce((a, r) => a + r.copper, 0);
  ok(gold === 10 + 2, `首回合：初始 10 + 收入 2 = ${gold}`);
  invariants(game, 'init');
}

console.log('\n=== 2. 收入 / 孤岛不产钱 ===');
{
  // 构造一块孤岛：节点 0 单独属于势力 0
  const g = GraphBuilder.grid(20, 20, true);
  const game = new Game(g, CONFIG);
  game.setup({ seed: 1 });
  // 清空，手工布一个孤岛 + 一块 3 格
  for (const n of game.nodes) { n.owner = null; n.building = null; n.soldier = 0; n.treasury = 0; }
  game.nodes[0].owner = 0; game.nodes[0].building = 'warehouse'; game.nodes[0].treasury = 10;
  game.nodes[1].owner = 1; game.nodes[1].building = 'warehouse'; game.nodes[1].treasury = 10;
  game.nodes[2].owner = 1; game.nodes[3].owner = 1; // 1,2,3 连成 3 格
  game.current = 0; game.round = 1;
  game.recompute();
  const r0 = game.regionsOf(0)[0], r1 = game.regionsOf(1)[0];
  ok(r0.nodes.length === 1 && r1.nodes.length === 3, '孤岛 1 格 / 大图 3 格');
  const g0 = r0.copper;
  game.beginTurn(true);
  const after0 = game.regionsOf(0)[0].copper;
  ok(after0 === g0, `孤岛不产钱（${g0} → ${after0}）`);
  game.current = 1;
  game.beginTurn(true);
  ok(game.regionsOf(1)[0].copper === 13, `3 格图产 3 铜钱（10 → ${game.regionsOf(1)[0].copper}）`);
}

console.log('\n=== 3. 警戒 & 占领 ===');
{
  const g = GraphBuilder.grid(20, 20, true);
  const game = new Game(g, CONFIG);
  game.setup({ seed: 2 });
  for (const n of game.nodes) { n.owner = null; n.building = null; n.soldier = 0; n.treasury = 0; }

  // 势力 0：仓库 (0,0)=0，空点 (1,0)=1、(2,0)=2
  game.nodes[0].owner = 0; game.nodes[0].building = 'warehouse'; game.nodes[0].treasury = 100;
  game.nodes[1].owner = 0;
  game.nodes[2].owner = 0;
  // 势力 1：仓库 (1,2)=41，小兵 (1,1)=21
  game.nodes[41].owner = 1; game.nodes[41].building = 'warehouse'; game.nodes[41].treasury = 100;
  game.nodes[21].owner = 1; game.nodes[21].soldier = 1;
  game.recompute();

  ok(game.alertAt(0) === 1, '仓库自身警戒 1');
  ok(game.alertAt(1) === 1, '仓库相邻己方节点警戒 1');
  ok(game.alertAt(2) === 0, '无保护己方节点警戒 0');

  ok(game.canMove(21, 0).ok === false, '1 级兵无法拿下警戒 1 的节点');
  ok(game.canMove(21, 2).ok === true, '1 级兵可以拿下警戒 0 的节点');

  game.nodes[21].soldier = 2;
  ok(game.canMove(21, 0).ok === true, '2 级兵可以拿警戒 1');

  // 堡垒 = 2 级警戒
  game.nodes[2].building = 'fortress';
  game.recompute();
  ok(game.alertAt(2) === 2, '堡垒自身警戒 2');
  ok(game.alertAt(1) === 2, '堡垒向相邻己方提供 2 级警戒');
  game.nodes[21].soldier = 2;
  ok(game.canMove(21, 2).ok === false, '2 级兵拿不下 2 级警戒');
  game.nodes[21].soldier = 3;
  ok(game.canMove(21, 2).ok === true, '3 级兵拿下 2 级警戒');
  game.nodes[21].soldier = 4;
  ok(game.canMove(21, 0).ok === true, '4 级兵横扫');
  invariants(game, 'alert');
}

console.log('\n=== 4. 攻破仓库 → 铜钱蒸发 + 补建 ===');
{
  const g = GraphBuilder.grid(20, 20, true);
  const game = new Game(g, CONFIG);
  game.setup({ seed: 3 });
  for (const n of game.nodes) { n.owner = null; n.building = null; n.soldier = 0; n.treasury = 0; }

  // 势力 1：仓库 (1,0)=1，铜钱 60，另有 (2,0)(3,0)
  game.nodes[1].owner = 1; game.nodes[1].building = 'warehouse'; game.nodes[1].treasury = 60;
  game.nodes[2].owner = 1; game.nodes[3].owner = 1;
  // 势力 0：仓库 (1,1)=21，4 级兵 (0,0)=0（与仓库对角相邻）
  game.nodes[21].owner = 0; game.nodes[21].building = 'warehouse'; game.nodes[21].treasury = 5;
  game.nodes[0].owner = 0; game.nodes[0].soldier = 4;
  game.recompute();

  ok(game.regionOfFaction(2).copper === 60, '攻前铜钱 60');
  const res = game.move(0, 1);
  ok(res.ok, '4 级兵拿下仓库');
  ok(game.nodes[1].owner === 0 && game.nodes[1].soldier === 4, '节点易主');
  const reg = game.regionsOf(1)[0];
  ok(reg && reg.copper === 0, '新仓库铜钱归零');
  ok(reg && reg.warehouse.id !== 1, '仓库换了位置');
  invariants(game, 'warehouse-captured');
}

console.log('\n=== 5. 断图：铜钱跟着仓库走 ===');
{
  const g = GraphBuilder.grid(20, 20, true);
  const game = new Game(g, CONFIG);
  game.setup({ seed: 4 });
  for (const n of game.nodes) { n.owner = null; n.building = null; n.soldier = 0; n.treasury = 0; }

  // 势力 1 占一条竖线 (0,0)-(0,5)，仓库在 (0,0)
  for (let y = 0; y <= 5; y++) game.nodes[y * 20].owner = 1;
  game.nodes[0].building = 'warehouse'; game.nodes[0].treasury = 40;
  // 势力 0：仓库 (1,3)=61，4 级兵 (1,2)=41
  game.nodes[61].owner = 0; game.nodes[61].building = 'warehouse'; game.nodes[61].treasury = 0;
  game.nodes[41].owner = 0; game.nodes[41].soldier = 4;
  game.recompute();
  ok(game.regionsOf(1).length === 1, '断前 1 个图');
  ok(game.regionsOf(1)[0].copper === 40, '断前铜钱 40');

  const r = game.move(41, 40);   // (1,2) -> (0,2)
  ok(r.ok, '切入 (0,2)');
  const regs = game.regionsOf(1);
  ok(regs.length === 2, `被切成 2 个图（实际 ${regs.length}）`);
  const withWh = regs.find(r2 => r2.nodes.includes(0));
  const other = regs.find(r2 => !r2.nodes.includes(0));
  ok(withWh && withWh.copper === 40, '仓库那侧保留 40 铜钱');
  ok(other && other.copper === 0, '另一侧从 0 开始（实际 ' + (other && other.copper) + '）');
  ok(other && other.warehouse && other.warehouse.id !== 0, '另一侧自动补了仓库');
  invariants(game, 'split');
}

console.log('\n=== 6. 破产：军费 > 库存 → 兵全灭 ===');
{
  const g = GraphBuilder.grid(20, 20, true);
  const game = new Game(g, CONFIG);
  game.setup({ seed: 5 });
  for (const n of game.nodes) { n.owner = null; n.building = null; n.soldier = 0; n.treasury = 0; }
  for (let i = 0; i < 4; i++) game.nodes[i].owner = 0;   // 4 格
  game.nodes[0].building = 'warehouse'; game.nodes[0].treasury = 3;
  game.nodes[1].soldier = 4;                              // 军费 54
  game.recompute();
  game.current = 0;
  game.beginTurn(true);
  ok(game.regionsOf(0)[0].copper === 0, '破产后铜钱归零');
  ok(game.nodes.filter(n => n.soldier).length === 0, '小兵全部消灭');
}

console.log('\n=== 7. 随机对局 300 回合 + 撤回 ===');
{
  const g = GraphBuilder.grid(20, 20, true);
  CONFIG.ai.enabled = false;      // 这一段只测规则，关掉 AI 干扰
  const game = new Game(g, CONFIG);
  game.setup({ seed: 99 });
  let rng = 12345;
  const rand = () => (rng = (rng * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;

  let moves = 0, recruits = 0, builds = 0, undos = 0;
  for (let t = 0; t < 300; t++) {
    const fid = game.current;
    // 每个兵随机动一次
    for (const id of game.nodes.filter(n => n.owner === fid && n.soldier).map(n => n.id)) {
      if (!game.nodes[id].soldier || game.nodes[id].acted) continue;
      const opts = game.targetsFor(id);
      if (opts.length && rand() < 0.8) {
        const before = JSON.stringify(game.snapshot());
        const res = game.move(id, opts[Math.floor(rand() * opts.length)]);
        if (res.ok) {
          moves++;
          if (rand() < 0.05) {
            const u = game.undo();
            if (u.ok) {
              undos++;
              if (JSON.stringify(game.snapshot()) !== before) { fails++; console.log('  ✗ 撤回状态不一致'); }
            }
          }
        }
      }
    }
    // 招募
    for (const r of game.regionsOf(fid)) {
      for (const id of r.nodes) {
        if (game.canRecruit(id, 1).ok && rand() < 0.12) { game.recruit(id, 1); recruits++; }
      }
    }
    // 建堡垒
    for (const r of game.regionsOf(fid)) {
      for (const id of r.nodes) {
        if (game.canBuild(id).ok && rand() < 0.02) { game.buildFortress(id); builds++; }
      }
    }
    game.endTurn();
    if (t % 50 === 0) invariants(game, 'turn' + t);
    if (game.over) break;
  }
  invariants(game, 'final');
  ok(moves > 25, `发生了移动 ${moves} 次`);
  ok(recruits > 10, `发生了招募 ${recruits} 次`);
  ok(builds > 0, `发生了建造 ${builds} 次`);
  ok(undos > 0, `发生了撤回 ${undos} 次`);
  const owned = game.nodes.filter(n => n.owner !== null).length;
  console.log(`  最终：回合 ${game.round}，已占领 ${owned} 格，存活势力 ${game.factions.filter(f => f.alive).length}`);
  CONFIG.ai.enabled = true;
}

console.log('\n=== 9. 断出来的孤块：没空位就撤一个兵来建仓 ===');
{
  const g = GraphBuilder.grid(20, 20, true);
  const game = new Game(g, CONFIG);
  game.setup({ seed: 11 });
  for (const n of game.nodes) { n.owner = null; n.building = null; n.soldier = 0; n.treasury = 0; }

  // 势力 1：(0,0)=0 仓库，(1,0)=1 通道，(2,0)=2 二级兵，(3,0)=3 一级兵
  game.nodes[0].owner = 1; game.nodes[0].building = 'warehouse'; game.nodes[0].treasury = 30;
  game.nodes[1].owner = 1;
  game.nodes[2].owner = 1; game.nodes[2].soldier = 2;
  game.nodes[3].owner = 1; game.nodes[3].soldier = 1;
  // 势力 0：(1,2)=41 仓库，(1,1)=21 4 级兵
  game.nodes[41].owner = 0; game.nodes[41].building = 'warehouse'; game.nodes[41].treasury = 10;
  game.nodes[21].owner = 0; game.nodes[21].soldier = 4;
  game.recompute();

  ok(game.move(21, 1).ok, '4 级兵切断通道');
  const frag = game.regionsOf(1).find(r2 => r2.nodes.includes(2));
  ok(frag && frag.nodes.length === 2, '切出 2 格孤块');
  ok(frag && frag.warehouse !== null, '孤块没有空位 → 也要有仓库');
  ok(game.nodes.filter(n => n.owner === 1 && n.soldier).length === 1, '两个兵里被撤掉一个腾位置');
  ok(game.graves.length === 1, '被撤掉的兵留下十字架');
  invariants(game, 'fragment');

  // 兵往外打一格，图里空出位置
  const survivor = game.nodes.filter(n => n.owner === 1 && n.soldier)[0];
  const tgt = game.targetsFor(survivor.id);
  ok(tgt.length > 0, '剩下的兵还有地方可走');
  game.move(survivor.id, tgt[0]);
  ok(game.regionsOf(1).filter(r2 => r2.nodes.length >= 2).every(r2 => r2.warehouse), '扩张后每块 ≥2 格的地都仍有仓库');
  invariants(game, 'fragment2');
}

console.log('\n=== 10. 全图边界打击（不是只能打身边八格） ===');
{
  const g = GraphBuilder.grid(20, 20, true);
  const game = new Game(g, CONFIG);
  game.setup({ seed: 21 });
  for (const n of game.nodes) { n.owner = null; n.building = null; n.soldier = 0; n.treasury = 0; }

  // 势力 0：一条横线 (0,0)-(5,0)，仓库在 (0,0)，2 级兵在另一端 (5,0)
  for (let x = 0; x <= 5; x++) game.nodes[x].owner = 0;
  game.nodes[0].building = 'warehouse'; game.nodes[0].treasury = 20;
  game.nodes[5].soldier = 2;
  // 势力 1：(0,1)=20、(1,1)=21、(1,2)=41 仓库 —— 20 号靠着图的另一头，警戒 1
  game.nodes[20].owner = 1; game.nodes[21].owner = 1;
  game.nodes[41].owner = 1; game.nodes[41].building = 'warehouse';
  game.recompute();

  const tg = game.targetsFor(5);
  ok(game.alertAt(20) === 1, '目标 (0,1) 有 1 级警戒');
  ok(tg.indexOf(20) >= 0, '远处 (0,1) 在可打击范围内（离小兵 5 格）');
  ok(game.canMove(5, 20).ok === true, 'canMove 允许跨图打击');
  ok(tg.indexOf(80) < 0, '不与图相邻的 (0,4) 不在范围内');
  ok(game.canMove(5, 80).ok === false, '与图不相邻的目标被拒绝');
  ok(tg.indexOf(2) >= 0, '图内空格可以自由调遣到任意位置');
  ok(game.canMove(5, 2).ok === true, '图内远程调遣合法');

  const r = game.move(5, 20);
  ok(r.ok && game.nodes[20].soldier === 2 && game.nodes[20].owner === 0, '远程拿下 (0,1)');
  ok(game.nodes[5].soldier === 0 && game.nodes[5].owner === 0, '原格留空但仍是己方领土');
  invariants(game, 'frontier');
}

console.log('\n=== 11. AI 对局 ===');
{
  const g = GraphBuilder.grid(20, 20, true);
  const game = new Game(g, CONFIG);
  // 全 AI，跑 30 个 endTurn（每个 endTurn 会把一圈 AI 势力都推完）
  CONFIG.ai.humanFactions = [];
  game.setup({ seed: 2026 });
  ok(game.factions.every(f => f.ai), '50 个势力全部交给 AI');

  const t0 = Date.now();
  let turns = 0;
  for (let i = 0; i < 30; i++) { game.endTurn(); turns++; }
  const ms = Date.now() - t0;
  invariants(game, 'ai');

  const owned = game.nodes.filter(n => n.owner !== null).length;
  const soldiers = game.nodes.filter(n => n.soldier).length;
  const forts = game.nodes.filter(n => n.building === 'fortress').length;
  const aiLogs = game.logs.filter(l => l.type === 'ai').length;
  console.log(`  AI 跑了 ${turns} 次 endTurn（回合 ${game.round}），${ms}ms；占领 ${owned} 格，兵 ${soldiers} 个，堡垒 ${forts} 座，AI 日志 ${aiLogs} 条`);

  ok(owned > 100, 'AI 扩张了领土');
  ok(soldiers > 0, 'AI 有在招兵');
  ok(aiLogs > 0, 'AI 有输出日志');
  ok(forts === 0, 'AI 不再修堡垒（该逻辑已移除）');
  ok(game.round > 1, '回合数推进正常');

  // 单势力 AI 行为：给它一块地和钱，看它是否优先打弱侧/修堡
  const g2 = GraphBuilder.grid(20, 20, true);
  const g2game = new Game(g2, CONFIG);
  g2game.setup({ seed: 5 });
  for (const n of g2game.nodes) { n.owner = null; n.building = null; n.soldier = 0; n.treasury = 0; }
  // 势力 0：一条横线 6 格，仓库 (0,0)，钱 200
  for (let x = 0; x <= 5; x++) g2game.nodes[x].owner = 0;
  g2game.nodes[0].building = 'warehouse'; g2game.nodes[0].treasury = 200;
  // 边界上一个空位 (3,1)=63 贴敌 3 个（(2,0)(3,0)(4,0) 算己方，所以另造敌人）
  g2game.nodes[22].owner = 1; g2game.nodes[23].owner = 1; g2game.nodes[24].owner = 1;
  g2game.nodes[42].owner = 1; g2game.nodes[42].building = 'warehouse';
  g2game.recompute();
  g2game.current = 0;
  const res = g2game.runAI(0);
  ok(res && res.stats.recruit > 0, 'AI 会招兵');
  const newFort = g2game.nodes.filter(n => n.building === 'fortress');
  ok(newFort.length === 0, 'AI 不会自己修堡垒');
  invariants(g2game, 'ai-single');
  CONFIG.ai.humanFactions = [0];
}

console.log('\n=== 8. 地图文件解析（往返） ===');
{
  const raw = fs.readFileSync(path.join(ROOT, 'maps', 'grid-20x20.json'), 'utf8');
  const g = GraphBuilder.parseText(raw);
  ok(g.nodeCount === 400 && g.edges.length === 1482, '地图文件解析正确');
  ok(g.meta.type === 'grid' && g.meta.width === 20, '地图元信息正确');
  const round = GraphBuilder.toJSON(g);
  const g2 = GraphBuilder.parseText(round);
  ok(g2.nodeCount === g.nodeCount && g2.edges.length === g.edges.length, '导出再导入一致');
  let bad = false;
  try { GraphBuilder.parseText('{oops'); } catch (e) { bad = true; }
  ok(bad, '坏 JSON 会报错');
}

console.log('\n=== 12. 单格据点：没有仓库、也没有兵 ===');
{
  const g = GraphBuilder.grid(8, 8, true);
  const game = new Game(g, CONFIG);
  game.setup({ seed: 33 });
  for (const n of game.nodes) { n.owner = null; n.building = null; n.soldier = 0; n.treasury = 0; n.acted = false; }
  const lone = game.graph.nodeAt(2, 2).id;
  game.nodes[lone].owner = 0;
  game.nodes[lone].soldier = 3;
  // 远处放一个正常势力，别让它被"统一全图"
  const a = game.graph.nodeAt(7, 7).id, b = game.graph.nodeAt(6, 7).id;
  game.nodes[a].owner = 1; game.nodes[b].owner = 1;
  game.nodes[b].building = 'warehouse'; game.nodes[b].treasury = 99;
  game.factions.forEach((f, i) => { f.alive = i <= 1; });
  game.recompute();

  ok(game.nodes[lone].soldier === 0, '单格据点上的小兵被撤走');
  ok(game.nodes[lone].building === null, '单格据点不会建仓库');
  ok(game.graves.some(gv => gv.id === lone), '被撤走的兵留下十字架');
  ok(game.regionOf(lone).warehouse === null, 'region.warehouse 为空');
  ok(game.regionOf(lone).copper === 0, '单格据点铜钱为 0');
  ok(game.nodes[lone].owner === 0, '领土归属不变（只是光秃秃一格）');

  // 单格上本来有仓库 → 拆掉、钱蒸发
  game.nodes[lone].building = 'warehouse';
  game.nodes[lone].treasury = 40;
  game.recompute();
  ok(game.nodes[lone].building === null && game.nodes[lone].treasury === 0, '单格上的仓库被拆掉、铜钱蒸发');

  // 兵再站上去也会被立刻撤走
  game.nodes[lone].soldier = 2;
  game.recompute();
  ok(game.nodes[lone].soldier === 0, '再次驻军也会被立刻撤走');

  for (let i = 0; i < 20; i++) { game.current = 0; game.beginTurn(true); }
  ok(game.nodes[lone].owner === 0 && !game.nodes[lone].building && !game.nodes[lone].soldier, '20 回合后仍是空的一格');
  ok(game.factions[0].alive, '该势力仍然存活');
  invariants(game, 'lone');

  // 破产溃散 → 十字架只留一轮
  const g3 = GraphBuilder.grid(6, 6, true);
  const g3game = new Game(g3, CONFIG);
  g3game.setup({ seed: 44 });
  for (const n of g3game.nodes) { n.owner = null; n.building = null; n.soldier = 0; n.treasury = 0; n.acted = false; }
  const w = g3game.graph.nodeAt(1, 1).id, s = g3game.graph.nodeAt(2, 1).id;
  g3game.nodes[w].owner = 0; g3game.nodes[w].building = 'warehouse'; g3game.nodes[w].treasury = 0;
  g3game.nodes[s].owner = 0; g3game.nodes[s].soldier = 4;     // 军费 54，钱 0 → 必破产
  g3game.factions.forEach((f, i) => { f.alive = i === 0; });
  g3game.current = 0;
  g3game.recompute();
  g3game.beginTurn(true);
  ok(g3game.nodes[s].soldier === 0, '军费不足 → 小兵溃散');
  ok(g3game.graves.some(gv => gv.id === s), '溃散的格子留下十字架');
  g3game.current = 0;
  g3game.beginTurn(true);
  ok(!g3game.graves.some(gv => gv.id === s), '十字架只保留一轮，下次轮到自己时消失');
}

console.log('\n=== 13. 两块地合并：仓库并作一个，铜钱合过去 ===');
{
  const g = GraphBuilder.grid(6, 6, true);
  const game = new Game(g, CONFIG);
  game.setup({ seed: 55 });
  for (const n of game.nodes) { n.owner = null; n.building = null; n.soldier = 0; n.treasury = 0; }
  const A = game.graph.nodeAt(0, 0).id, B = game.graph.nodeAt(0, 1).id;
  game.nodes[A].owner = 0; game.nodes[A].building = 'warehouse'; game.nodes[A].treasury = 5;
  game.nodes[B].owner = 0; game.nodes[B].building = 'warehouse'; game.nodes[B].treasury = 12;
  game.factions.forEach((f, i) => { f.alive = i === 0; });
  game.recompute();

  const r = game.regionsOf(0)[0];
  const whs = r.nodes.filter(id => game.nodes[id].building === 'warehouse');
  ok(whs.length === 1, '合并后只剩一个仓库');
  ok(whs[0] === B, '保留铜钱多的那个仓库');
  ok(game.nodes[B].treasury === 17, `铜钱合并 5+12=17（实际 ${game.nodes[B].treasury}）`);
  invariants(game, 'merge');

  // 十字架：兵踩上去就消失
  game.graves = [{ id: A, faction: 0, round: 1 }];
  game.recompute();
  ok(game.graves.some(gv => gv.id === A), '空格上的十字架会保留');
  game.nodes[A].soldier = 2;               // 兵进入这一格
  game.recompute();
  ok(!game.graves.some(gv => gv.id === A), '有兵进入后十字架消失');
  ok(game.nodes[A].soldier === 2, '兵正常站上去');
}

console.log('\n=== 14. 初始人数：默认 = 节点数/8，可指定，放不下就少开 ===');
{
  // 默认自动：400 / 8 = 50
  const g = GraphBuilder.grid(20, 20, true);
  const game = new Game(g, CONFIG);
  game.setup({ seed: 7 });
  ok(game.factions.length === 50, `400 节点的默认人数 50（实际 ${game.factions.length}）`);

  // 指定人数
  const g2 = GraphBuilder.grid(20, 20, true);
  const game2 = new Game(g2, CONFIG);
  game2.setup({ seed: 7, factionCount: 6 });
  ok(game2.factions.length === 6, `指定 6 家 → 6（实际 ${game2.factions.length}）`);
  ok(game2.nodes.filter(n => n.owner !== null).length === 12, '6 家各占 2 格 = 12 格');
  ok(game2.factions.every(f => f.alive), '开局没有"空势力"');

  // 小图：16 节点 → 默认 2 家；强行要 20 家也只会开到塞得下的数量
  const g3 = GraphBuilder.grid(4, 4, true);
  const game3 = new Game(g3, CONFIG);
  game3.setup({ seed: 7 });
  ok(game3.factions.length === 2, `16 节点的默认人数 2（实际 ${game3.factions.length}）`);

  const g4 = GraphBuilder.grid(4, 4, true);
  const game4 = new Game(g4, CONFIG);
  game4.setup({ seed: 7, factionCount: 20 });
  ok(game4.factions.length <= 8, `16 节点最多只能开 8 组相邻两格（实际 ${game4.factions.length}）`);
  ok(game4.factions.every(f => game4.regionsOf(f.id).length > 0), '每个势力都分到了地');
  invariants(game4, 'tiny');
}

console.log('\n' + (fails === 0 ? '全部通过 ✅' : `失败 ${fails} 项 ❌`));
process.exit(fails ? 1 : 0);
