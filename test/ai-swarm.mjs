/* 筑堡爆兵 AI 回归：node test/ai-swarm.mjs
 *
 * 钉住四条规则：
 *   1. 只招"这回合就能占下对面格子"的兵，等级 = 目标所需的最低等级（1 级能占就招 1 级）
 *   2. 招完之后仓库剩下的铜钱，必须够"零收入"烧 recruitReserveTurns 轮（按招募后的军费）
 *   3. 一个能占的都没有 → 一个兵都不招；4 级都打不动 → 也不招
 *   4. 招来的兵当回合能行动（acted = false）；堡垒每回合最多 1 座
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

globalThis.window = globalThis;
globalThis.devicePixelRatio = 1;
for (const f of ['src/names.js', 'src/config.js', 'src/graph.js', 'src/state.js',
  'src/ai-经典模式-筑堡爆兵.js']) {
  new Function(fs.readFileSync(path.join(ROOT, f), 'utf8'))();
}

let fails = 0;
const ok = (c, m) => { if (c) console.log('  ✓ ' + m); else { fails++; console.log('  ✗ ' + m); } };

const W = 8, H = 8;
const idx = (x, y) => y * W + x;
const mapJson = { format: 'tugraph/1', name: 't', type: 'grid', width: W, height: H, diagonal: false };
const STEP = [[1, 0], [-1, 0], [0, 1], [0, -1]];

const OWN = [[3, 3], [4, 3], [3, 4], [4, 4]];      // 己方 2×2
const OWN3 = [];                                   // 己方 3×3（筑堡用）
for (let y = 3; y <= 5; y++) for (let x = 3; x <= 5; x++) OWN3.push([x, y]);

function blank() {
  const game = new Game(GraphBuilder.fromJSON(JSON.parse(JSON.stringify(mapJson))));
  game.setup({ seed: 1, factionCount: 4 });
  for (const n of game.nodes) {
    n.owner = null; n.soldier = 0; n.building = null; n.treasury = 0; n.acted = false;
  }
  return game;
}
const ringOf = (own) => {
  const set = new Set();
  for (const [x, y] of own) for (const [dx, dy] of STEP) {
    const nx = x + dx, ny = y + dy;
    if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
    if (own.some(c => c[0] === nx && c[1] === ny)) continue;
    set.add(idx(nx, ny));
  }
  return [...set];
};

/** 己方 own 块 + 其余整张棋盘归 owner（null = 无主），环上的格子摆 soldier 级兵 */
function board({ own = OWN, restOwner = null, ringSoldier = 0 } = {}) {
  const game = blank();
  for (const [x, y] of own) game.nodes[idx(x, y)].owner = 0;
  if (restOwner !== null) for (const n of game.nodes) if (n.owner === null) n.owner = restOwner;
  if (ringSoldier) for (const id of ringOf(own)) game.nodes[id].soldier = ringSoldier;
  game.recompute();      // 补仓库（这里每块图都有空格，不会为了腾地方撤兵）
  return game;
}

function fund(game, fid, copper) {
  for (const r of game.regionsOf(fid)) {
    if (!r.warehouse) continue;
    r.warehouse.treasury = copper;
    r.copper = copper;
  }
}
const soldiersOf = (game, fid) => game.nodes.filter(n => n.owner === fid && n.soldier);

const RESERVE = 10;

/* ---------- 1. 只有 3 级能打下对面 → 招 3 级 ---------- */
console.log('--- 等级跟着"能不能马上打下来"走 ---');
{
  const game = board({ restOwner: 1, ringSoldier: 2 });    // 边界全是 2 级兵（警戒 2）→ 要 3 级
  fund(game, 0, 400);
  new AIPlayer(game, 0).recruitPhase();
  const mine = soldiersOf(game, 0);
  ok(mine.length > 0, `招了 ${mine.length} 个兵`);
  ok(mine.every(n => n.soldier === 3), `全部是 3 级（${mine.map(n => n.soldier).join(',')}）`);
  ok(mine.every(n => n.acted === false), '新兵当回合就能行动（acted = false）');
}

/* ---------- 2. 只有 1 级能打下对面 → 只招 1 级 ---------- */
console.log('--- 1 级能占就只招 1 级 ---');
{
  const game = board({ restOwner: null });                 // 边界全是无主荒地（警戒 0）
  fund(game, 0, 2000);
  new AIPlayer(game, 0).recruitPhase();
  const mine = soldiersOf(game, 0);
  ok(mine.length > 0, `招了 ${mine.length} 个兵`);
  ok(mine.every(n => n.soldier === 1), `全部是 1 级（${mine.map(n => n.soldier).join(',')}）`);
}

/* ---------- 3. 军费护栏：钱不够烧 10 轮就不招 ---------- */
console.log('--- 军费护栏（零收入烧 10 轮当前军费） ---');
{
  // 已有 1 个 3 级兵（军费 18 → 护栏 180），边界全是 2 级兵（要 3 级才能打）
  const withArmy = (copper) => {
    const g = board({ restOwner: 1, ringSoldier: 2 });
    g.nodes[idx(3, 3)].soldier = 3;
    g.nodes[idx(3, 3)].acted = false;
    g.recompute();
    fund(g, 0, copper);
    return g;
  };

  const game = withArmy(1000);
  new AIPlayer(game, 0).recruitPhase();
  for (const r of game.regionsOf(0)) {
    const up = game.upkeepOfRegion(r).upkeep;
    ok(r.copper >= RESERVE * up, `仓库 ${r.copper} ≥ 10×当前军费 ${up} = ${RESERVE * up}`);
  }

  // 造价 30：剩 179 < 10×18 = 180 → 一个都不该招
  const poor = withArmy(30 + 179);
  new AIPlayer(poor, 0).recruitPhase();
  ok(soldiersOf(poor, 0).length === 1, `只够 9.9 轮军费 → 一个都不招（场上仍只有那 1 个兵）`);

  // 剩 210 ≥ 180 → 招 1 个，招完军费翻倍，下一轮就停下了
  const rich = withArmy(240);
  new AIPlayer(rich, 0).recruitPhase();
  ok(soldiersOf(rich, 0).length === 2, `够 1 轮护栏 → 招 ${soldiersOf(rich, 0).length - 1} 个，招完自动停`);
}

/* ---------- 4. 无可攻目标 / 打不动 → 不招 ---------- */
console.log('--- 无可攻目标 / 打不动 → 不招 ---');
{
  const game = blank();                                    // 整张棋盘都是自己的 → 没有边界
  for (const n of game.nodes) n.owner = 0;
  game.recompute();
  fund(game, 0, 5000);
  new AIPlayer(game, 0).recruitPhase();
  ok(soldiersOf(game, 0).length === 0, '没有可攻打的边界格 → 一个兵都不招');

  const tough = board({ restOwner: 1, ringSoldier: 4 });   // 边界警戒 4 → 要 5 级，不存在
  fund(tough, 0, 5000);
  new AIPlayer(tough, 0).recruitPhase();
  ok(soldiersOf(tough, 0).length === 0, '目标警戒 4（4 级都打不动）→ 不招');
}

/* ---------- 5. 堡垒仍然每回合最多 1 座（而且只砌在前线） ---------- */
console.log('--- 继承筑堡（上限 1） ---');
{
  const game = board({ own: OWN3, restOwner: 1, ringSoldier: 1 });
  fund(game, 0, 500);
  const ai = new AIPlayer(game, 0);
  ai.fortressPhase();
  const forts = game.nodes.filter(n => n.building === 'fortress');
  ok(forts.length === 1, `一次筑堡阶段修了 ${forts.length} 座（上限 1）`);
  ok(!forts.length || ai.enemyEdges(forts[0].id) >= 1, `修的是贴着敌国的那一排（敌边 ${forts.map(n => ai.enemyEdges(n.id)).join('/')}）`);

  // 后方一格敌边都没有 → 不砌
  const rear = board({ own: OWN3 });
  fund(rear, 0, 500);
  new AIPlayer(rear, 0).fortressPhase();
  ok(rear.nodes.filter(n => n.building === 'fortress').length === 0, '屁股后面没有敌人 → 一座都不修');
}

console.log(fails ? `\n${fails} 项失败 ❌` : '\n筑堡爆兵冒烟通过 ✅');
process.exit(fails ? 1 : 0);