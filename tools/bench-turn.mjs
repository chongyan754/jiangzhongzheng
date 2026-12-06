/* 回合耗时基准：node tools/bench-turn.mjs [地图] [家数] [回合]
 * 直接测 endTurn() 的真实墙钟时间，并统计 recompute 被调用了几次、
 * 以及 safeSkips 开/关的差异（关掉 = 退回"每次都全量重算"的旧行为）。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
globalThis.window = globalThis;
globalThis.devicePixelRatio = 1;
for (const f of ['src/names.js', 'src/config.js', 'src/graph.js', 'src/state.js', 'src/ai-恃强凌弱.js']) {
  new Function(fs.readFileSync(path.join(ROOT, f), 'utf8'))();
}
const { GraphBuilder, Game, CONFIG } = globalThis;

const mapFile = process.argv[2] || 'maps/huge-224x224.json';
const fcount = Number(process.argv[3] || 8);
const turns = Number(process.argv[4] || 5);
const raw = JSON.parse(fs.readFileSync(path.join(ROOT, mapFile), 'utf8'));

function bench(safeSkips) {
  const g = GraphBuilder.fromJSON(raw);
  const game = new Game(g, CONFIG);
  game.rules.safeSkips = safeSkips;
  game.rules.humanFactions = [];
  game.setup({ seed: 7, factionCount: fcount });
  let calls = 0;
  let recomputeMs = 0;
  const orig = game.recompute.bind(game);
  game.recompute = (o) => { calls++; const t = performance.now(); const r = orig(o); recomputeMs += performance.now() - t; return r; };
  game.beginTurn(true);   // 预热（不计时）
  calls = 0; recomputeMs = 0;
  const t0 = performance.now();
  for (let i = 0; i < turns; i++) game.endTurn();
  const total = performance.now() - t0;
  const per = total / turns;
  const actors = game.factions.filter(f => f.alive).length;
  console.log(`  safeSkips=${String(safeSkips).padEnd(5)} 一回合 ${per.toFixed(1)}ms（共 ${turns} 回合 ${total.toFixed(0)}ms）`);
  console.log(`     每家 ${(per / Math.max(1, actors)).toFixed(2)}ms · recompute ${calls} 次/回合 ${(recomputeMs / turns).toFixed(1)}ms（${(recomputeMs / total * 100).toFixed(0)}%）`);
  return per;
}

console.log(`\n地图 ${mapFile}（${raw.nodes ? raw.nodes.length : '?'} 格 / ${fcount} 家 / ${turns} 回合）`);
const b = bench(false);
const a = bench(true);
console.log(`  → 新逻辑相比旧逻辑：${(b / a).toFixed(2)}× 快（${b.toFixed(1)}ms → ${a.toFixed(1)}ms）`);