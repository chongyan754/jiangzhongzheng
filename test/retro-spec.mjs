/* 复古版（规格复刻）回归：node test/retro-spec.mjs
 *
 * 钉住这套 AI 的基本可用性与进攻活跃度（对照经典模式）：
 *   · 无头跑完若干回合不抛错，有存活势力 / 有兵 / 有领土；
 *   · 会主动歼兵、破仓（不是缩在家里攒钱修堡）；
 *   · 能升级出 2 级主力兵（不被 1 级兵预算卡住，啃得动前线）；
 * 性格指标这里只做宽松断言，具体兵种构成可对照 test/_tmp.mjs 人工核对。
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
  const kinds = {};
  for (const l of g.logs) kinds[l.kind] = (kinds[l.kind] || 0) + 1;
  return { lv, copper, soldiers, owned, alive, kill: kinds.kill || 0, wh: kinds.warehouse || 0 };
}

let fails = 0;
const ok = (cond, msg) => { if (cond) console.log('  ✓ ' + msg); else { fails++; console.log('  ✗ ' + msg); } };

const retro = SEEDS.map(s => run('src/ai-复古版.js', s));
const classic = SEEDS.map(s => run('src/ai-经典模式.js', s));

console.log('--- 可用性 ---');
retro.forEach((r, i) => {
  ok(r.alive > 0 && r.soldiers > 0 && r.owned > 0, `种子 ${SEEDS[i]}：复古版存活 ${r.alive} 家、兵 ${r.soldiers}、领土 ${r.owned}`);
});

console.log('--- 进攻活跃度（对照经典） ---');
retro.forEach((r, i) => {
  ok(r.kill >= 150, `种子 ${SEEDS[i]}：复古版主动歼兵 ${r.kill}（经典 ${classic[i].kill}）`);
  ok(r.wh >= 60, `种子 ${SEEDS[i]}：复古版破仓 ${r.wh}（经典 ${classic[i].wh}）`);
  ok(r.lv[2] >= r.lv[1], `种子 ${SEEDS[i]}：复古版 2 级主力（${r.lv[2]} 个）不少于 1 级（${r.lv[1]} 个）`);
});

console.log(fails ? `\n${fails} 项失败 ❌` : '\n复古版规格测试通过 ✅');
process.exit(fails ? 1 : 0);
