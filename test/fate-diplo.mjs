/* 1.7 新增：外交（劝降 / 羞辱）与灭国结算
 *   · 每个势力都有首领名（老存档读进来现起）
 *   · 外交只走敌方仓库；玩家随便写什么，AI 一律拒绝并骂回来
 *   · 打下对手的最后一格（= 最后一座仓库）→ move() 返回 eliminated，UI 拿去开弹窗
 *   · 灭国掷骰：50% 战死 / 50% 被俘；被俘三条路各有反应文案
 * 用法： node test/fate-diplo.mjs */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

globalThis.window = globalThis;
globalThis.devicePixelRatio = 1;
for (const f of ['src/names.js', 'src/config.js', 'src/graph.js', 'src/state.js']) {
  new Function(fs.readFileSync(path.join(ROOT, f), 'utf8'))();
}

let fails = 0;
const ok = (c, m) => { if (c) console.log('  ✓ ' + m); else { fails++; console.log('  ✗ ' + m); } };

const W = 8, H = 8;
const idx = (x, y) => y * W + x;
const mapJson = { format: 'tugraph/1', name: 't', type: 'grid', width: W, height: H, diagonal: false };

function blank(seed) {
  const game = new Game(GraphBuilder.fromJSON(JSON.parse(JSON.stringify(mapJson))));
  game.setup({ seed: seed || 7, factionCount: 3 });
  for (const n of game.nodes) {
    n.owner = null; n.soldier = 0; n.building = null; n.treasury = 0; n.acted = false;
  }
  game.factions.forEach((f, i) => { f.ai = i !== 0; f.alive = true; });
  game.current = 0;
  return game;
}

/* ---------- 1. 首领名 ---------- */
console.log('--- 首领名：现起、固定、跟存档走 ---');
{
  const g = blank(11);
  const a = g.leaderName(0), b = g.leaderName(0);
  ok(typeof a === 'string' && a.length === 2, `首领名是两个字的：${a}`);
  ok(a === b, '同一个势力每次问都是同一个名字');
  const names = g.factions.map((f, i) => g.leaderName(i));
  ok(new Set(names).size === names.length, `各家首领不重名：${names.join(' / ')}`);

  const saved = g.save();
  ok((saved.factions || []).every(f => f.leader), '存档里带着首领名');

  const g2 = new Game(GraphBuilder.fromJSON(JSON.parse(JSON.stringify(mapJson))));
  g2.load(saved);
  ok(g2.factions[0].leader === a, `读档后首领名不变：${g2.factions[0].leader}`);

  // 老存档：factions 里没有 leader 字段 → 读进来现起一个
  const old = JSON.parse(JSON.stringify(saved));
  for (const f of old.factions) delete f.leader;
  const g3 = new Game(GraphBuilder.fromJSON(JSON.parse(JSON.stringify(mapJson))));
  g3.load(old);
  ok(g3.factions.every(f => typeof f.leader === 'string' && f.leader.length === 2),
    `老存档也补上了首领名：${g3.factions.map(f => f.leader).join(' / ')}`);
}

/* ---------- 2. 外交：只走仓库，AI 一律拒绝 ---------- */
console.log('--- 外交：劝降 / 羞辱 ---');
{
  const g = blank(23);
  // 我方 (2,2) (2,3)，敌方 (3,2) (3,3)（仓库会自动落在其中一格）
  for (const [x, y] of [[2, 2], [2, 3]]) g.nodes[idx(x, y)].owner = 0;
  for (const [x, y] of [[3, 2], [3, 3]]) g.nodes[idx(x, y)].owner = 1;
  g.recompute();
  const wh = g.nodes.find(n => n.owner === 1 && n.building === 'warehouse');
  ok(!!wh, '敌方有仓库');

  const res = g.diplomacy('persuade', wh.id, '');
  ok(res.ok, '劝降能发出去');
  ok(res.text === g.diplomacyDefault('persuade'), '不填就用默认劝降文案');
  ok(res.reply && res.reply.length > 20, `对面回了一段：${res.reply.slice(0, 24)}…`);
  ok(res.reply.indexOf(g.leaderName(1)) >= 0, '回话里有点名：敌方首领');
  ok(g.logs[g.logs.length - 1].kind === 'diplomacy', '外交进了战报');

  const hum = g.diplomacy('humiliate', wh.id, '你自己写的骂词');
  ok(hum.ok && hum.text === '你自己写的骂词', '羞辱可以用自定义文案');
  ok(hum.reply !== res.reply, '骂回去的话每次不一样（多条文案）');

  const own = g.diplomacy('persuade', idx(2, 2), '');
  ok(!own.ok, `对自己仓库不能外交：${own.reason}`);
  g.nodes[idx(3, 2)].building = null;
  g.nodes[idx(3, 3)].building = null;
  const noWh = g.diplomacy('persuade', idx(3, 3), '');
  ok(!noWh.ok, `不是仓库不能外交：${noWh.reason}`);
}

/* ---------- 3. 打下最后一格 → eliminated ---------- */
console.log('--- 灭国：进攻打掉最后一座仓库 ---');
{
  const g = blank(31);
  for (const [x, y] of [[2, 2], [2, 3]]) g.nodes[idx(x, y)].owner = 0;
  for (const [x, y] of [[3, 2], [3, 3]]) g.nodes[idx(x, y)].owner = 1;
  g.recompute();
  const wh = g.nodes.find(n => n.owner === 1 && n.building === 'warehouse');
  ok(!!wh, `敌方仓库在 (${wh.x},${wh.y})`);

  const from = idx(2, 2);
  g.nodes[from].soldier = 3;
  g.nodes[from].soldierName = '阿甲';
  g.nodes[from].acted = false;

  const res = g.move(from, wh.id);
  ok(res.ok, '进攻成功');
  ok(Array.isArray(res.eliminated) && res.eliminated.length === 1, '返回了灭国事件');
  const e = res.eliminated[0];
  ok(e.faction === 1 && e.by === 0, `灭的是第 ${e.faction} 家，动手的是第 ${e.by} 家`);
  ok(e.reason === 'nowarehouse', `理由是"仓库全丢"（${e.reason}）：还剩一格残部也算灭`);
  ok((g.elimQueue || []).length === 1, '事件进了 elimQueue，等 UI 来取');
  ok(!g.factions[1].doomed === false, '同一家只报一次（doomed 已置位）');
}

/* ---------- 4. 灭国掷骰：两种下场都会出现 ---------- */
console.log('--- 灭国：战死 / 被俘 ---');
{
  const g = blank(41);
  g.nodes[idx(2, 2)].owner = 0; g.nodes[idx(2, 3)].owner = 0;
  g.nodes[idx(3, 2)].owner = 1; g.nodes[idx(3, 3)].owner = 1;
  g.recompute();
  const modes = { killed: 0, captured: 0 };
  let sample = null, killedSample = null;
  for (let i = 0; i < 60; i++) {
    const r = g.fateStart(1, 0);
    modes[r.mode]++;
    if (r.mode === 'captured' && !sample) sample = r;
    if (r.mode === 'killed' && !killedSample) killedSample = r;
  }
  ok(killedSample && killedSample.text.indexOf('{') < 0, '战死文案里的占位符都换掉了');
  ok(modes.killed > 0 && modes.captured > 0, `两种下场都出得来（战死 ${modes.killed} / 被俘 ${modes.captured}）`);
  ok(sample && sample.choices.length === 3, '被俘给三条路');
  ok(sample.text.indexOf(g.leaderName(1)) >= 0, '感人文案里点到了敌方首领');

  for (const key of ['recruit', 'execute', 'harem']) {
    const r = g.fateDecide(key, 1, 0, '');
    ok(r.ok && r.reply && r.reply.indexOf(g.leaderName(1)) >= 0,
      `「${r.label}」有敌首的反应：${String(r.reply).slice(0, 18)}…`);
    ok(g.logs[g.logs.length - 1].kind === 'fate', '灭国结算进了战报');
  }

  const mine = g.fateDecide('recruit', 1, 0, '朕赦你无罪');
  ok(mine.text === '朕赦你无罪', '自定义的"王曰"原样留着');
}

/* ---------- 5. 玩家被俘：对面挑一条，你还能回一句 ---------- */
console.log('--- 玩家被灭：对面替你选 ---');
{
  const g = blank(53);
  g.nodes[idx(2, 2)].owner = 0; g.nodes[idx(2, 3)].owner = 0;
  g.nodes[idx(3, 2)].owner = 1; g.nodes[idx(3, 3)].owner = 1;
  g.recompute();
  const picked = g.fateEnemyDecide(0, 1);
  ok(picked.ok && ['recruit', 'execute', 'harem'].indexOf(picked.choice) >= 0,
    `对面挑了「${picked.label}」`);
  ok(picked.text && picked.text.length > 10, `对面说了句：${picked.text.slice(0, 20)}…`);
  ok(picked.default, '给了你一句可以照念的默认台词');

  const say = g.fatePlayerSay(0, 1, picked.choice, '');
  ok(say.ok && say.text === picked.default, '不填就用默认那句');
  const custom = g.fatePlayerSay(0, 1, picked.choice, '我自己写的一句');
  ok(custom.ok && custom.text === '我自己写的一句', '也能自己写');
  ok(g.logs[g.logs.length - 1].kind === 'fate', '你这句也进了战报');
}

/* ---------- 5. 误判两个坑：孤格不算亡、AI 互吃不进队列 ---------- */
console.log('--- 灭国判定：只在你参与的进攻里算 ---');
{
  // (a) 对手的地本来就被切成一块块孤格（孤格按规则不建仓）→ 攻一格不算灭
  const g = blank(61);
  g.nodes[idx(2, 2)].owner = 0; g.nodes[idx(2, 3)].owner = 0;
  g.nodes[idx(3, 2)].owner = 1;
  g.nodes[idx(5, 5)].owner = 1;
  g.recompute();
  ok(g.regionsOf(1).every(r => !r.warehouse), '对手两格互不相连，本来就没有仓库');
  const from = idx(2, 2);
  g.nodes[from].soldier = 4; g.nodes[from].acted = false;
  const a = g.move(from, idx(3, 2));
  ok(a.ok && a.eliminated.length === 0, '攻掉一格后没报灭国（旧的会在这里误判）');
  ok(g.regionsOf(1).length === 1, '对手还剩一格，确实还在场上');
  ok((g.elimQueue || []).length === 0, '队列也是空的');

  // (b) 玩家没动手，AI 之间互吃 → 不进队列（免得你什么都没干就弹灭国）
  //     关键点：回合推进时 current 会被改成"正在行动的 AI"，这里照样模拟出来
  const h = blank(67);
  h.nodes[idx(2, 2)].owner = 2; h.nodes[idx(2, 3)].owner = 2;
  h.nodes[idx(3, 2)].owner = 1; h.nodes[idx(3, 3)].owner = 1;
  h.recompute();
  h.current = 2;                                  // ← 轮到第 2 家 AI 行动（真回合里就是这样）
  ok(h.playerFaction() === 0, 'current 是 AI，但 playerFaction() 还是第 0 家');
  const wh = h.nodes.find(n => n.owner === 1 && n.building === 'warehouse');
  const from2 = idx(2, 2);
  h.nodes[from2].soldier = 4; h.nodes[from2].acted = false;
  const b = h.move(from2, wh.id);
  ok(b.ok, 'AI 打 AI 的进攻照常成立');
  ok(b.eliminated.length === 0, 'AI 之间互吃不算你的灭国（哪怕 current 就是它）');
  ok((h.elimQueue || []).length === 0, '不往队列里塞，UI 就不会弹窗');

  // (c) 别人把你打灭 → 照样要进队列（你得知道这局结束了）
  const k = blank(71);
  k.nodes[idx(2, 2)].owner = 0;
  k.nodes[idx(3, 2)].owner = 1; k.nodes[idx(3, 3)].owner = 1;
  k.recompute();
  k.current = 1;                                  // ← AI 正在行动
  const from3 = idx(3, 2);
  k.nodes[from3].soldier = 4; k.nodes[from3].acted = false;
  const c = k.move(from3, idx(2, 2));
  ok(c.ok && c.eliminated.length === 1 && c.eliminated[0].faction === 0,
    `你被灭照样报（第 ${c.eliminated[0].faction} 家出局，动手的是第 ${c.eliminated[0].by} 家）`);
  ok((k.elimQueue || []).length === 1, '这条进了队列，UI 才会给你开「亡 国」');

  // (d) 你主动去打别人 → 照常报
  const m = blank(73);
  m.nodes[idx(2, 2)].owner = 0; m.nodes[idx(2, 3)].owner = 0;
  m.nodes[idx(3, 2)].owner = 2; m.nodes[idx(3, 3)].owner = 2;
  m.recompute();
  m.current = 0;
  const mwh = m.nodes.find(n => n.owner === 2 && n.building === 'warehouse');
  const from4 = idx(2, 2);
  m.nodes[from4].soldier = 4; m.nodes[from4].acted = false;
  const d = m.move(from4, mwh.id);
  ok(d.ok && d.eliminated.length === 1 && d.eliminated[0].by === 0, '你打灭一家 → 照常报，by 是你');

  // (e) 托管（玩家那家也标成 AI）→ 没有"你"，谁都不弹
  const t = blank(79);
  t.factions[0].ai = true;
  ok(t.playerFaction() === null, 'AI 托管时 playerFaction() 为 null');
}

console.log('\n' + (fails === 0 ? '外交与灭国全部通过 ✅' : `失败 ${fails} 项 ❌`));
if (fails) process.exit(1);
