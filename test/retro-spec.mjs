/* 复古版（规格复刻）回归：node test/retro-spec.mjs
 *
 * 钉住这套 AI 的基本可用性与保守性格（对照经典模式）：
 *   · 无头跑完若干回合不抛错，有存活势力 / 有兵 / 有领土；
 *   · 同种子下库存比经典模式更高（保留现金、不乱花钱）；
 *   · 兵以 1 级为主（保守堆量，不轻易出高级兵）。
 * 性格指标这里只做宽松断言，具体兵种构成可对照 tools/diag-ai.mjs 人工核对。
 */
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROUNDS = 40;
const SEEDS = [2026, 7, 99];

function makeCtx(aiFile) {
  const ctx = { console, Math, JSON, Date, Set, Map, Array, Object, Number, String };
  ctx.window = ctx; ctx.globalThis = ctx; ctx.devicePixelRatio = 1;
  vm.createContext(ctx);
  for (const f of ['src/config.js', 'src/graph.js', 'src/state.js', aiFile]) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
  }
  return ctx;
}

function run(aiFile, seed) {
  const c = makeCtx(aiFile);
  c.CONFIG.ai.humanFactions = [];
  c.CONFIG.ai.verbose = false;
  const g = new c.Game(
    c.GraphBuilder.grid(c.CONFIG.map.width, c.CONFIG.map.height, c.CONFIG.map.diagonal),
    c.CONFIG
  );
  g.setup({ seed });
  for (let i = 1; i <= ROUNDS; i++) { if (!g.endTurn()) break; }
  const lv = { 1: 0, 2: 0, 3: 0, 4: 0 };
  let copper = 0, soldiers = 0, owned = 0;
  for (const n of g.nodes) { if (n.soldier) { lv[n.soldier]++; soldiers++; } if (n.owner !== null) owned++; }
  for (const r of g.regions) if (r.faction !== null) copper += r.copper;
  const alive = new Set(g.nodes.filter(n => n.owner !== null).map(n => n.owner)).size;
  return { lv, copper, soldiers, owned, alive };
}

let fails = 0;
const ok = (cond, msg) => { if (cond) console.log('  ✓ ' + msg); else { fails++; console.log('  ✗ ' + msg); } };

const retro = SEEDS.map(s => run('src/ai-复古版.js', s));
const classic = SEEDS.map(s => run('src/ai-经典模式.js', s));

console.log('--- 可用性 ---');
retro.forEach((r, i) => {
  ok(r.alive > 0 && r.soldiers > 0 && r.owned > 0, `种子 ${SEEDS[i]}：复古版存活 ${r.alive} 家、兵 ${r.soldiers}、领土 ${r.owned}`);
});

console.log('--- 保守性格（对照经典） ---');
retro.forEach((r, i) => {
  ok(r.copper >= classic[i].copper, `种子 ${SEEDS[i]}：复古版库存 ${r.copper} ≥ 经典 ${classic[i].copper}（更攒钱）`);
  ok(r.lv[1] > 0, `种子 ${SEEDS[i]}：复古版以 1 级兵为主（${r.lv[1]} 个 1 级）`);
});

console.log(fails ? `\n${fails} 项失败 ❌` : '\n复古版规格测试通过 ✅');
process.exit(fails ? 1 : 0);
