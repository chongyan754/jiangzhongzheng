/* 1.7.3：小兵名与撤回的兼容
 *   · 兵名跟着兵走，撤回要把"名字"一起退回去，而不是把兵退回去、名字留在原地
 *   · 反复撤回不会把名字洗掉或换一个
 *   · 存档里的撤回栈也带着名字；老存档（撤回栈里没名字）退回来时补一个，且不重名
 * 用法： node test/undo-names.mjs */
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

const mapJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'maps/terrain-20x20.json'), 'utf8'));
const mkGraph = () => GraphBuilder.fromJSON(JSON.parse(JSON.stringify(mapJson)));

function fresh(seed) {
  const g = new Game(mkGraph());
  g.setup({ seed: seed || 9, factionCount: 4 });
  g.beginTurn(true);
  // 保证有一对"相邻的自己格子"：随机开局未必给得出来，测试只关心名字，局面怎么好看无所谓
  const a = g.nodes.find(n => n.owner === g.current && !n.building);
  if (a) {
    for (const id of g.graph.neighbors(a.id)) {
      const b = g.nodes[id];
      if (b && b.ownable !== false && !b.building && !b.soldier && b.owner !== g.current) {
        b.owner = g.current;
        g.recompute();
        break;
      }
    }
  }
  return g;
}

/** 找一对"自己的格子 A + 相邻的自己空格 B"，好做图内调遣 */
function pair(g) {
  for (const a of g.nodes) {
    if (a.owner !== g.current || a.building) continue;
    for (const id of g.graph.neighbors(a.id)) {
      const b = g.nodes[id];
      if (b && b.owner === g.current && !b.building && !b.soldier) return [a, b];
    }
  }
  return null;
}

console.log('--- 招兵 → 调遣 → 撤回：名字必须跟着兵一起回去 ---');
{
  const g = fresh(101);
  const pr = pair(g);
  ok(!!pr, '找到一对相邻的自己的格子');
  const a = pr[0], b = pr[1];
  g.nodes[a.id].soldier = 1;
  g.nodes[a.id].soldierName = '阿甲';

  g.move(a.id, b.id);                       // 图内调遣：名字跟过去
  ok(g.nodes[b.id].soldier === 1 && g.nodes[b.id].soldierName === '阿甲', '调遣后名字到了新格子');
  ok(g.nodes[a.id].soldier === 0 && !g.nodes[a.id].soldierName, '原格子的兵和名字都清空');

  const u = g.undo();
  ok(u.ok, '撤回成功');
  ok(g.nodes[a.id].soldier === 1 && g.nodes[a.id].soldierName === '阿甲', '兵回到原格，名字也回到原格');
  ok(g.nodes[b.id].soldier === 0 && !g.nodes[b.id].soldierName, '新格子上不留名字（以前会留一个孤儿名字）');
}

console.log('--- 反复撤回：名字不会被洗掉/换掉 ---');
{
  const g = fresh(102);
  const pr = pair(g);
  const a = pr[0], b = pr[1];
  g.nodes[a.id].soldier = 2;
  g.nodes[a.id].soldierName = '乙乙';
  const seen = [];
  for (let i = 0; i < 5; i++) {
    g.move(a.id, b.id); g.undo();
    seen.push(g.nodes[a.id].soldierName + '/' + (g.nodes[b.id].soldierName || '-'));
  }
  ok(seen.every(s => s === '乙乙/-'), `五轮下来始终是 乙乙/-：${seen.join(' ')}`);
}

console.log('--- 打完之后撤回：被打死的名字回来，地上不留名 ---');
{
  const g = fresh(103);
  g.factions.forEach((f, i) => { f.ai = i !== 0; });
  g.current = 0;
  // 造一个确定的局面：A 是我的兵，E1/E2 是对面两格（E1 贴着 A，E1 与 E2 相邻）
  let a = null, e1 = null, e2 = null;
  for (const n of g.nodes) {
    if (n.owner !== 0 || n.building) continue;
    for (const id of g.graph.neighbors(n.id)) {
      const t1 = g.nodes[id];
      if (!t1 || t1.ownable === false || t1.owner === 0 || t1.building) continue;
      for (const id2 of g.graph.neighbors(t1.id)) {
        const t2 = g.nodes[id2];
        if (!t2 || t2.ownable === false || t2.owner === 0 || t2.building || t2.id === n.id) continue;
        a = n; e1 = t1; e2 = t2; break;
      }
      if (a) break;
    }
    if (a) break;
  }
  ok(!!a && !!e2, '造出一个贴着两格敌地的自己格子');
  if (a && e2) {
    e1.owner = 1; e2.owner = 1;
    e1.building = null; e1.soldier = 0; e1.soldierName = null;
    e2.building = null; e2.soldier = 0; e2.soldierName = null;
    g.recompute();
    a.soldier = 4; a.soldierName = '丙丙';
    e1.soldier = 1; e1.soldierName = '丁丁';
    g.recompute();
    ok(g.nodes[e1.id].soldier === 1, '对面那一格确实站着兵（两格连成一片，允许驻军）');
    const nb = e1;
    const enemyOwner = nb.owner;
    const r = g.move(a.id, nb.id);
    ok(r.ok, '进攻成功');
    const u = g.undo();
    ok(u.ok, '撤回成功');
    ok(g.nodes[nb.id].owner === enemyOwner && g.nodes[nb.id].soldier === 1 && g.nodes[nb.id].soldierName === '丁丁',
      '被打死的那个兵和它的名字一起回来了');
    ok(g.nodes[a.id].soldier === 4 && g.nodes[a.id].soldierName === '丙丙', '自己的兵和名字也都回来了');
    const names = g.nodes.filter(n => n.soldier && n.soldierName).map(n => n.soldierName);
    ok(new Set(names).size === names.length, `场上没有重名的小兵：${names.join(' ')}`);
  }
}

console.log('--- 存档：撤回栈里也带名字 ---');
{
  const g = fresh(104);
  const pr = pair(g);
  const a = pr[0], b = pr[1];
  g.nodes[a.id].soldier = 1; g.nodes[a.id].soldierName = '戊戊';
  g.move(a.id, b.id);
  const data = JSON.parse(JSON.stringify(g.save()));
  const last = data.history[data.history.length - 1];
  ok(data.history.length > 0 && last.k[a.id].length === 6, '存档里的快照是 6 项（多了小兵名）');

  const g2 = new Game(mkGraph());
  g2.setup({ seed: 104, factionCount: 4 });
  g2.load(data);
  const u = g2.undo();
  ok(u.ok, '读档后还能撤回');
  ok(g2.nodes[a.id].soldierName === '戊戊' && !g2.nodes[b.id].soldierName,
    `读档撤回后名字也回来了：${g2.nodes[a.id].soldierName}`);
}

console.log('--- 老存档：撤回栈里没名字 → 退回来补一个，不重名 ---');
{
  const g = fresh(105);
  const pr = pair(g);
  const a = pr[0], b = pr[1];
  g.nodes[a.id].soldier = 1; g.nodes[a.id].soldierName = '己己';
  g.move(a.id, b.id);
  const data = JSON.parse(JSON.stringify(g.save()));
  for (const h of data.history) h.k = h.k.map(x => x.slice(0, 5));   // 模拟老版本
  delete data.nodes.soldierNames;

  const g2 = new Game(mkGraph());
  g2.setup({ seed: 105, factionCount: 4 });
  g2.load(data);
  const u = g2.undo();
  ok(u.ok, '老存档也能撤回');
  ok(g2.nodes[a.id].soldier === 1 && !!g2.nodes[a.id].soldierName,
    `退回来的兵现起了一个名字：${g2.nodes[a.id].soldierName}`);
  ok(!g2.nodes[b.id].soldierName, '新格子上没有孤儿名字');
  const names = g2.nodes.filter(n => n.soldier && n.soldierName).map(n => n.soldierName);
  ok(new Set(names).size === names.length, '补出来的名字不和场上其他兵撞');
}

console.log('\n' + (fails === 0 ? '撤回与小兵名全部通过 ✅' : `失败 ${fails} 项 ❌`));
if (fails) process.exit(1);
