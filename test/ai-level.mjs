/* 等级关系测试：node test/ai-level.mjs
 *
 * 起因：AI 把 4 级兵（👑）派去占一块空地，看起来像"4 级和 1 级搞反了"。
 * 这里钉住四件事：
 *   1. 规则层等级关系是对的（警戒 / 能否打 / 军费 / 造价都随等级单调）；
 *   2. AI 不会拿高级兵去捡空地；
 *   3. AI 的行动顺序是"低级先动"，把硬目标留给高级兵；
 *   4. 没有硬目标时，AI 不会硬招 3/4 级兵。
 */
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeCtx() {
  const ctx = { console, Math, JSON, Date, Set, Map, Array, Object, Number, String };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  for (const f of ['src/names.js', 'src/config.js', 'src/graph.js', 'src/state.js', 'src/ai-恃强凌弱.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
  }
  return ctx;
}

const ctx = makeCtx();
const { GraphBuilder, Game, CONFIG, AIPlayer } = ctx;

let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };

/* 一条 7 个格子的直线：0-1-2-3-4-5-6 */
function line() {
  const g = GraphBuilder.parseText(JSON.stringify({
    type: 'generic',
    nodes: [0, 1, 2, 3, 4, 5, 6].map(i => ({ id: i, x: i, y: 0 })),
    edges: [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6]]
  }));
  const game = new Game(g, CONFIG);
  game.setup({ seed: 1, factionCount: 2, humanFactions: [0, 1] });
  game.nodes.forEach(n => { n.owner = null; n.building = null; n.soldier = 0; n.acted = false; n.treasury = 0; });
  // 势力 0：0(仓库,50) 1 2
  game.nodes.forEach((n, i) => { if (i <= 2) n.owner = 0; });
  game.nodes[0].building = 'warehouse';
  game.nodes[0].treasury = 50;
  game.recompute();
  return game;
}

/* 1. 规则层的等级关系 */
console.log('\n▶ 等级关系（规则层）');
{
  const g = line();
  g.nodes[1].soldier = 1; g.recompute();
  const a1 = g.alertAt(1);
  g.nodes[1].soldier = 4; g.recompute();
  const a4 = g.alertAt(1);
  ok(a1 === 1 && a4 === 4, `警戒随等级单调：1 级→${a1}，4 级→${a4}`);

  ok(CONFIG.rules.recruitCost[1] < CONFIG.rules.recruitCost[4], '造价随等级升高');
  ok(CONFIG.rules.upkeep[1] < CONFIG.rules.upkeep[4], '军费随等级升高');

  // 对面势力 1 占 3、4 两格，3 号格站一个 4 级兵（警戒 4）
  const g2 = line();
  g2.nodes[3].owner = 1; g2.nodes[4].owner = 1;
  g2.nodes[4].building = 'warehouse';
  g2.nodes[3].soldier = 4;
  g2.nodes[2].soldier = 4;      // 我方 4 级兵在 2
  g2.recompute();
  ok(g2.alertAt(3) === 4, `4 级兵守的格子警戒 = ${g2.alertAt(3)}`);
  const chk = g2.canMove(2, 3);
  ok(!chk.ok, `我方 4 级兵打不动对方 4 级兵：${chk.reason || chk.kind}`);

  // 但 4 级兵能打下来只有 2 级兵守的格子
  const g3 = line();
  g3.nodes[3].owner = 1; g3.nodes[4].owner = 1;
  g3.nodes[4].building = 'warehouse';
  g3.nodes[3].soldier = 2;
  g3.nodes[2].soldier = 4;
  g3.recompute();
  ok(g3.canMove(2, 3).ok, '4 级兵能打下 2 级兵守的格子');
}

/* 2. 高级兵不去捡空地 */
console.log('\n▶ AI 不拿大王当小兵');
{
  const g = line();
  g.nodes[2].soldier = 4;              // 我方 4 级兵在最前沿，3 号格是空地
  g.recompute();
  const ai = new AIPlayer(g, 0);
  const pick = ai.bestAction(2);
  ok(pick.id !== 3, `4 级兵没被派去占空地（选择：${pick.id === null ? '原地不动' : '#' + pick.id}）`);

  const g2 = line();
  g2.nodes[2].soldier = 1;
  g2.recompute();
  const pick2 = new AIPlayer(g2, 0).bestAction(2);
  ok(pick2.id === 3, `1 级兵会去占同一块空地（选择：#${pick2.id}）`);
}

/* 3. 4 级兵该出手时照样出手 */
console.log('\n▶ 高级兵该出手时照样出手');
{
  const g = line();
  g.nodes[3].owner = 1; g.nodes[4].owner = 1;
  g.nodes[4].building = 'warehouse';
  g.nodes[3].soldier = 2;
  g.nodes[2].soldier = 4;
  g.recompute();
  const pick = new AIPlayer(g, 0).bestAction(2);
  ok(pick.id === 3, `4 级兵去打 2 级兵（选择：${pick.id === null ? '原地不动' : '#' + pick.id}）`);
}

/* 4. 行动顺序：低级先动 */
console.log('\n▶ 行动顺序（低级先动）');
{
  const g = line();
  // 势力 0 扩到 0..4：2 号格放 4 级兵，4 号格放 1 级兵，5/6 是空地
  g.nodes[3].owner = 0; g.nodes[4].owner = 0;
  g.nodes[2].soldier = 4;
  g.nodes[4].soldier = 1;
  g.recompute();
  const order = [];
  const orig = g.move.bind(g);
  g.move = (from, to) => { order.push(g.nodes[from].soldier); return orig(from, to); };
  new AIPlayer(g, 0).attackPhase();
  ok(order.length > 0 && order[0] === 1, `先动的是 1 级兵（实际出手顺序：${order.join(' → ') || '没动手'}）`);
}

/* 5. 没有硬目标就别招 3/4 级 */
console.log('\n▶ 招募等级上限');
{
  const g = line();
  g.nodes[0].treasury = 200;
  const ai = new AIPlayer(g, 0);
  const dem = ai.demandOf(g.regionOf(0));
  ok(dem.minLevel === 1, `外面只有空地时 minLevel = ${dem.minLevel}`);
  const lvl = ai.pickLevel(g.regionOf(0), dem.minLevel);
  ok(lvl >= 1 && lvl <= 2, `软目标下最多招到 2 级（实际 ${lvl}）`);

  // 对面 3 级兵守着：这时才允许招 4 级
  const g2 = line();
  g2.nodes[5].owner = 1; g2.nodes[6].owner = 1;
  g2.nodes[6].building = 'warehouse';
  g2.nodes[5].soldier = 3;
  // 势力 0 推到 4 号格，与 5 相邻
  g2.nodes[3].owner = 0; g2.nodes[4].owner = 0;
  g2.nodes[1].soldier = 1;
  g2.nodes[0].treasury = 200;
  g2.recompute();
  const ai2 = new AIPlayer(g2, 0);
  const dem2 = ai2.demandOf(g2.regionOf(0));
  ok(dem2.minLevel === 4, `对面有 3 级兵时 minLevel = ${dem2.minLevel}（要 4 级才打得动）`);
  const lvl2 = ai2.pickLevel(g2.regionOf(0), dem2.minLevel);
  ok(lvl2 === 4, `这时才会招 4 级（实际 ${lvl2}）`);
}

console.log('\n' + (fails === 0 ? '等级关系测试通过 ✅' : `失败 ${fails} 项 ❌`));
process.exit(fails ? 1 : 0);