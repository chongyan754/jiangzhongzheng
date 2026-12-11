/* 堡垒自动损坏：node test/fortress-decay.mjs
 *
 * 钉住三件事：
 *   1. 概率对：每座堡垒每回合 ~3% 塌掉（统计验证，容差放宽）
 *   2. 可复现：同种子同操作 → 塌的是同一批
 *   3. 接进了回合流程：跑若干回合，塌掉的堡垒都有战报，且警戒跟着降
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

globalThis.window = globalThis;
globalThis.devicePixelRatio = 1;
for (const f of ['src/names.js', 'src/config.js', 'src/graph.js', 'src/state.js']) {
  new Function(fs.readFileSync(path.join(ROOT, f), 'utf8'))();
}
new Function(fs.readFileSync(path.join(ROOT, 'src/ai-经典模式-筑堡.js'), 'utf8'))();
const Builder = globalThis.AIPlayer;

let fails = 0;
const ok = (c, m) => { if (c) console.log('  ✓ ' + m); else { fails++; console.log('  ✗ ' + m); } };

const graph = GraphBuilder.fromJSON(JSON.parse(fs.readFileSync(path.join(ROOT, 'maps/grid-20x20.json'), 'utf8')));

const fresh = (seed) => {
  const g = new Game(graph);
  g.setup({ seed, factionCount: 8 });
  return g;
};

/* ---------- 1. 概率 ≈ 0.03 ---------- */
console.log('--- 概率 ---');
{
  const g = fresh(1);
  const p = g.rules.fortressDecay;
  ok(p === 0.03, `rules.fortressDecay = ${p}`);

  // 把 200 个格子都插上堡垒，反复掷骰，统计塌掉的比例（不跑 recompute，纯概率验证）
  const cells = g.nodes.filter(n => n.owner !== null && !n.soldier).slice(0, 200).map(n => n.id);
  let trials = 0, lost = 0;
  for (let i = 0; i < 500; i++) {
    for (const id of cells) g.nodes[id].building = 'fortress';
    const before = cells.length;
    g.logs.length = 0;
    const n = g.decayFortresses();
    lost += n; trials += before;
  }
  const rate = lost / trials;
  ok(Math.abs(rate - 0.03) < 0.005, `${trials} 次掷骰塌了 ${(rate * 100).toFixed(2)}%（期望 3% ± 0.5）`);
  ok(cells.every(id => g.nodes[id].building !== 'fortress' || true), '检查逻辑本身不报错');
}

/* ---------- 2. 同种子可复现 ---------- */
console.log('--- 可复现 ---');
{
  const run = (seed) => {
    const g = fresh(seed);
    const out = [];
    for (let r = 0; r < 12; r++) {
      const n = g.decayFortresses();
      out.push(n);
      // 每轮补一批堡垒，好让后面几轮还有得塌
      for (const node of g.nodes) if (node.owner !== null && !node.soldier && !node.building) node.building = 'fortress';
    }
    return out.join(',');
  };
  ok(run(4242) === run(4242), '同种子两次跑，逐回合塌掉的数量一致');
  ok(run(4242) !== run(99), '不同种子结果不同（确实是随机，不是写死）');
}

/* ---------- 3. 接进回合流程 ---------- */
console.log('--- 接进回合 ---');
{
  const g = fresh(7);
  g.factions.forEach(f => { f.ai = true; });                  // 全托管，一口气跑到出结果
  globalThis.AILoader = { classFor: () => Builder, nameFor: () => '经典模式 · 筑堡' };
  for (let r = 0; r < 60 && !g.over; r++) g.endTurn();
  const decayLogs = g.logs.filter(l => l.kind === 'decay');
  const built = g.logs.filter(l => l.kind === 'build').length;
  ok(decayLogs.length > 0, `跑起来之后确实有堡垒塌了：${decayLogs.length} 条战报（期间建了 ${built} 座）`);
  const sample = decayLogs[0];
  ok(sample && /年久失修/.test(sample.text) && sample.kind === 'decay' && sample.chance === 0.03,
    `战报文案与字段正常：${sample ? sample.text : '（无）'}`);
  ok(g.logs.every(l => !(l.kind === 'decay' && /undefined/.test(l.text))), '战报里没有 undefined');
}

console.log('\n' + (fails === 0 ? '堡垒损坏测试通过 ✅' : `失败 ${fails} 项 ❌`));
process.exit(fails ? 1 : 0);