/* 七套 AI 怎么给"拆堡垒"打分：node test/ai-fortress-value.mjs
 *
 * 要求：拿下一座堡垒的分，必须和干掉一个 2 级小兵完全相等。
 * 做法：手工摆一个小场面（攻方 3 级兵 → 敌方格），同一个目标格只改它自己的状态，量三种差：
 *   b0 = 空格（无兵无建筑，靠相邻的 2 级兵把警戒顶到 2，免得踩到 gruntPenalty）
 *   b1 = 站着一个 1 级兵
 *   bf = 一座堡垒
 * 断言 (bf-b0) === (b2-b0)，也就是"拆堡垒 == 杀 2 级兵"。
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

const map = JSON.parse(fs.readFileSync(path.join(ROOT, 'maps/grid-20x20.json'), 'utf8'));
const graph = GraphBuilder.fromJSON(map);

let fails = 0;
const ok = (c, m) => { if (c) console.log('  ✓ ' + m); else { fails++; console.log('  ✗ ' + m); } };

/** 加载一个 AI 脚本，拿它的类（脚本会覆盖 global.AIPlayer） */
function loadClass(file) {
  new Function(fs.readFileSync(path.join(ROOT, 'src/' + file), 'utf8'))();
  return globalThis.AIPlayer;
}

const ME = 2, ENEMY = 1;

/** 摆一个场面：A(目标格, 敌方) 邻 B(攻方, 我方 3 级兵) 邻 C(敌方 2 级兵, 把警戒顶到 2) */
function makeScene() {
  const g = new Game(graph);
  g.setup({ seed: 20261211, factionCount: 4 });
  g.beginTurn(true);
  g.recompute();

  for (const tId of g.nodes.map(n => n.id)) {
    const nbs = g.graph.neighbors(tId);
    if (nbs.length < 3) continue;
    // 目标格要有一个"能站人的邻格"给守军，还得有一个邻格给攻方
    const guardId = nbs.find(x => x !== tId);
    const mineId = nbs.find(x => x !== tId && x !== guardId);
    if (guardId == null || mineId == null) continue;

    // 清掉这三格原来的状态，避免旧的仓库/堡垒/兵干扰
    for (const id of [tId, guardId, mineId]) {
      const n = g.nodes[id];
      n.soldier = 0; n.building = null; n.treasury = 0;
    }
    g.nodes[tId].owner = ENEMY;
    g.nodes[guardId].owner = ENEMY;
    g.nodes[guardId].soldier = 2;          // 警戒 = 2（3 级兵才打得下来）
    g.nodes[mineId].owner = ME;
    g.nodes[mineId].soldier = 3;           // 攻方：3 级兵

    if (g.alertAt(tId) !== 2) continue;    // 场面不合格就再找一个
    return { g, targetId: tId, soldierId: mineId };
  }
  return null;
}

const SCRIPTS = [
  'ai-经典模式.js',
  'ai-经典模式-骑士.js',
  'ai-经典模式-海量小兵.js',
  'ai-恃强凌弱.js',
  'ai-经典模式-筑堡.js',
  'ai-经典模式-筑堡爆兵.js',
  'ai-恃强凌弱-筑堡.js'
];

for (const file of SCRIPTS) {
  console.log(`\n--- ${file} ---`);
  const Cls = loadClass(file);

  const scene = makeScene();
  if (!scene) { ok(false, '摆不出场面'); continue; }
  const { g, targetId, soldierId } = scene;
  const t = g.nodes[targetId];
  const ai = new Cls(g, ME);
  const score = () => ai.evaluateTarget(soldierId, targetId).score;

  t.soldier = 0; t.building = null;
  const b0 = score();
  t.soldier = 1;
  const b1 = score();
  t.soldier = 2;
  const b2 = score();
  t.soldier = 0; t.building = 'fortress';
  const bf = score();
  t.soldier = 0; t.building = null;

  const d1 = b1 - b0, d2 = b2 - b0, df = bf - b0;
  ok(d1 > 0 && df > 0, `两种目标都比空地值钱：杀 1 级兵 +${d1.toFixed(2)}、拆堡垒 +${df.toFixed(2)}`);
  ok(Math.abs(df - d2) < 1e-9, `拆堡垒（+${df.toFixed(2)}）== 杀 2 级兵（+${d2.toFixed(2)}）`);
  ok(df >= 15 - 1e-9, `不比老版本（固定 +15）更差：+${df.toFixed(2)}`);
}

console.log('\n' + (fails === 0 ? '堡垒估值测试通过 ✅' : `失败 ${fails} 项 ❌`));
process.exit(fails ? 1 : 0);