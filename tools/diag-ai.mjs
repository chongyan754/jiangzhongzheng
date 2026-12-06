/* AI 平衡诊断：node tools/diag-ai.mjs [回合数] [seed]
 * 把 50 个势力全交给 AI，看每个回合的兵力构成 / 要塞数 / 铜钱，用来调经济参数。 */
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROUNDS = Number(process.argv[2] || 40);
const SEED = Number(process.argv[3] || 2026);

function makeCtx() {
  const ctx = { console, Math, JSON, Date, Set, Map, Array, Object, Number, String };
  ctx.window = ctx; ctx.globalThis = ctx; ctx.devicePixelRatio = 1;
  vm.createContext(ctx);
  for (const f of ['src/config.js', 'src/graph.js', 'src/state.js', 'src/ai-恃强凌弱.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
  }
  return ctx;
}

const ctx = makeCtx();
const { GraphBuilder, Game, CONFIG } = ctx;
CONFIG.ai.humanFactions = [];
CONFIG.ai.verbose = false;

const g = new Game(GraphBuilder.grid(CONFIG.map.width, CONFIG.map.height, CONFIG.map.diagonal), CONFIG);
g.setup({ seed: SEED });

function snap() {
  const lv = { 1: 0, 2: 0, 3: 0, 4: 0 };
  let forts = 0, whs = 0, soldierNodes = 0;
  for (const n of g.nodes) {
    if (n.soldier) { lv[n.soldier]++; soldierNodes++; }
    if (n.building === 'fortress') forts++;
    if (n.building === 'warehouse') whs++;
  }
  const owned = g.nodes.filter(n => n.owner !== null).length;
  const regions = g.regions.filter(r => r.faction !== null);
  const alive = new Set(g.nodes.filter(n => n.owner !== null).map(n => n.owner));
  return { lv, forts, whs, owned, regions: regions.length, alive: alive.size, soldiers: soldierNodes };
}

function line(r, tag) {
  return `${tag} 回合${String(g.round).padStart(3)} | 存活${String(r.alive).padStart(2)} 势力 | 领土${String(r.owned).padStart(3)} | 图${String(r.regions).padStart(3)} | 兵${String(r.soldiers).padStart(3)} (1级${r.lv[1]} 2级${r.lv[2]} 3级${r.lv[3]} 4级${r.lv[4]}) | 仓库${r.whs} 要塞${r.forts}`;
}

console.log(line(snap(), '起始'));
for (let i = 1; i <= ROUNDS; i++) {
  if (!g.endTurn()) break;
  if (i % 5 === 0 || g.over) console.log(line(snap(), '  '));
  if (g.over) { console.log('  → 游戏结束：' + JSON.stringify(g.over)); break; }
}

// 细节：活着的大势力
const top = g.regions
  .filter(r => r.faction !== null)
  .sort((a, b) => b.nodes.length - a.nodes.length)
  .slice(0, 8);
console.log('\n大「图」明细：');
for (const r of top) {
  const c = g.soldierCounts(r);
  const u = g.upkeepOfRegion(r);
  console.log(`  ${g.factionName(r.faction)} ${String(r.nodes.length).padStart(2)}格 币${String(r.copper).padStart(3)} 兵[${c[1]}/${c[2]}/${c[3]}/${c[4]}] 费${u.upkeep} 仓${r.warehouse ? '#' + r.warehouse.id : '无'}`);
}