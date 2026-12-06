/* 等价性对拍：node test/equiv.mjs
 *
 * 目的：证明"跳过无结构变化的 recompute"这套优化**没有改变 AI 行为**。
 * 做法：同一 seed / 同一张地图跑两局，A 用 rules.safeSkips = true（新逻辑，
 *       允许跳过重算），B 用 rules.safeSkips = false（旧逻辑，每次都全量重算）。
 *       每回合结束后逐字段比对：所有节点的 owner/building/soldier/treasury/acted、
 *       所有「图」的 key/faction/copper、势力存活、铜钱读数、以及整份战报文本。
 * 任何一步不一致就打印差异并失败。 */
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeCtx() {
  const ctx = { console, Math, JSON, Date, Set, Map, Array, Object, Number, String };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  ctx.devicePixelRatio = 1;
  vm.createContext(ctx);
  for (const f of ['src/names.js', 'src/config.js', 'src/graph.js', 'src/state.js', 'src/ai-恃强凌弱.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
  }
  return ctx;
}

const ctx = makeCtx();
const { GraphBuilder, Game, CONFIG } = ctx;

let fails = 0;
function ok(cond, msg) {
  if (!cond) { fails++; console.log('  ✗ ' + msg); }
  else console.log('  ✓ ' + msg);
}

/* 把一局的"可见状态"压成可比较的结构 */
function fingerprint(game) {
  const nodes = game.nodes.map(n => [n.owner, n.building, n.soldier, n.treasury, n.acted ? 1 : 0]);
  const regions = game.regions
    .map(r => [r.key, r.faction, r.copper, r.nodes.length])
    .sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1));
  const facs = game.factions.map(f => [f.alive ? 1 : 0, f.copper != null ? f.copper : null]);
  const graves = game.graves.map(g => g.id).sort((a, b) => a - b);
  return { nodes, regions, facs, graves, round: game.round, current: game.current };
}

function diff(a, b) {
  const out = [];
  const push = (p, x, y) => { if (out.length < 8) out.push(`${p}: ${JSON.stringify(x)} ≠ ${JSON.stringify(y)}`); };
  if (a.round !== b.round) push('round', a.round, b.round);
  if (a.current !== b.current) push('current', a.current, b.current);
  if (a.nodes.length !== b.nodes.length) { push('nodes.length', a.nodes.length, b.nodes.length); return out; }
  for (let i = 0; i < a.nodes.length; i++) {
    if (JSON.stringify(a.nodes[i]) !== JSON.stringify(b.nodes[i])) push(`node#${i}`, a.nodes[i], b.nodes[i]);
  }
  if (a.regions.length !== b.regions.length) push('regions.length', a.regions.length, b.regions.length);
  const n = Math.min(a.regions.length, b.regions.length);
  for (let i = 0; i < n; i++) {
    if (JSON.stringify(a.regions[i]) !== JSON.stringify(b.regions[i])) push(`region#${i}`, a.regions[i], b.regions[i]);
  }
  for (let i = 0; i < a.facs.length; i++) {
    if (JSON.stringify(a.facs[i]) !== JSON.stringify(b.facs[i])) push(`faction#${i}`, a.facs[i], b.facs[i]);
  }
  if (JSON.stringify(a.graves) !== JSON.stringify(b.graves)) push('graves', a.graves, b.graves);
  return out;
}

/* 跑一局，返回 {fp, logs} */
function run(graphData, seed, factionCount, safeSkips, turns) {
  const graph = GraphBuilder.fromJSON(JSON.parse(JSON.stringify(graphData)));
  const g = new Game(graph, CONFIG);
  g.rules.safeSkips = safeSkips;
  g.setup({ seed: seed, factionCount: factionCount });
  for (let t = 0; t < turns; t++) {
    if (g.over) break;
    g.endTurn();
  }
  return { fp: fingerprint(g), logs: g.logs.map(l => l.text), turns: g.round };
}

const maps = [
  ['maps/grid-20x20.json', 20, 50, '20×20 网格 / 50 家'],
  ['maps/terrain-20x20.json', 31, 0, '20×20 山地地形 / 自动家数'],
  ['maps/random-400.json', 7, 16, '400 点随机图 / 16 家'],
];

const TURNS = 12;

for (const [file, seed, fc, label] of maps) {
  console.log(`\n▶ ${label}（seed=${seed}, ${TURNS} 回合）`);
  const graphData = JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));
  const A = run(graphData, seed, fc, true, TURNS);
  const B = run(graphData, seed, fc, false, TURNS);
  const d = diff(A.fp, B.fp);
  ok(d.length === 0, `局面逐字段一致（跳过重算 vs 每次都重算）${d.length ? '\n      ' + d.join('\n      ') : ''}`);
  const logDiff = (() => {
    if (A.logs.length !== B.logs.length) return `日志条数 ${A.logs.length} ≠ ${B.logs.length}`;
    for (let i = 0; i < A.logs.length; i++) {
      if (A.logs[i] !== B.logs[i]) return `第 ${i} 条：\n        ${A.logs[i]}\n        ${B.logs[i]}`;
    }
    return '';
  })();
  ok(!logDiff, `战报逐条一致（共 ${A.logs.length} 条）${logDiff ? '\n      ' + logDiff : ''}`);
}

/* 单步动作级别的对拍：手动招募 / 建堡垒 / 图内调遣 / 跨图进攻，逐个动作比对
 * （回合级对拍会掩盖"某一动作后铜钱短暂滞后"这类问题，所以要逐步比） */
console.log('\n▶ 逐步动作对拍（招募 / 建堡垒 / 调遣 / 进攻）');
{
  const graphData = JSON.parse(fs.readFileSync(path.join(ROOT, 'maps/grid-20x20.json'), 'utf8'));
  function runSteps(safeSkips) {
    const graph = GraphBuilder.fromJSON(JSON.parse(JSON.stringify(graphData)));
    const g = new Game(graph, CONFIG);
    g.rules.safeSkips = safeSkips;
    g.setup({ seed: 2026, factionCount: 12, humanFactions: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] });
    const steps = [];
    const snap = (tag) => steps.push([tag, g.regions.map(r => [r.key, r.faction, r.copper]).sort((a, b) => String(a[0]) < String(b[0]) ? -1 : 1), g.nodes.map(n => [n.owner, n.building, n.soldier, n.treasury])]);
    const cnt = { recruit: 0, build: 0, move: 0, attack: 0 };
    for (let turn = 0; turn < 40; turn++) {
      if (g.over) break;
      const fid = g.current;
      g.beginTurn(true);
      snap(`T${turn} begin/${fid}`);
      const mine = g.regionsOf(fid);
      for (const r of mine) {
        // 建堡垒（先建，否则铜钱会被招募花光）
        for (const id of r.nodes) {
          if (g.canBuild(id, fid).ok) { g.buildFortress(id, fid); cnt.build++; snap(`T${turn} build@${id}`); break; }
        }
        // 招募
        for (const id of r.nodes) {
          if (g.canRecruit(id, 1, fid).ok) { g.recruit(id, 1, fid); cnt.recruit++; snap(`T${turn} recruit@${id}`); break; }
        }
        // 图内调遣
        for (const id of r.nodes) {
          const n = g.nodes[id];
          if (!n.soldier || n.acted) continue;
          for (const nb of g.graph.neighbors(id)) {
            if (g.nodes[nb].owner === fid && !g.nodes[nb].soldier && !g.nodes[nb].building) {
              g.move(id, nb, 1, fid); cnt.move++; snap(`T${turn} move@${id}->${nb}`); break;
            }
          }
          if (g.nodes[id].soldier === 0) break;
        }
      }
      // 跨图进攻：找一个能打的目标（可能打不了，跳过即可）
      const my = g.regionsOf(fid);
      outer: for (const r of my) {
        for (const id of r.nodes) {
          const n = g.nodes[id];
          if (!n.soldier || n.acted) continue;
          for (const nb of g.graph.neighbors(id)) {
            const t = g.nodes[nb];
            if (t.owner === fid) continue;
            const chk = g.canMove(id, nb, n.soldier, fid);
            if (chk.ok && chk.kind !== 'move') { g.move(id, nb, n.soldier, fid); cnt.attack++; snap(`T${turn} attack@${id}->${nb}`); break outer; }
          }
        }
      }
      snap(`T${turn} end`);
      g.endTurn();
      while (g.current !== fid && !g.over) g.endTurn();   // 绕一圈回到自己
    }
    return { steps, cnt };
  }
  const A = runSteps(true);
  const B = runSteps(false);
  let bad = '';
  if (A.steps.length !== B.steps.length) bad = `步数 ${A.steps.length} ≠ ${B.steps.length}`;
  else {
    for (let i = 0; i < A.steps.length; i++) {
      if (JSON.stringify(A.steps[i]) !== JSON.stringify(B.steps[i])) { bad = `第 ${i} 步 ${A.steps[i][0]} 不一致`; break; }
    }
  }
  ok(!bad, `逐步 ${A.steps.length} 个检查点全部一致（招募 ${A.cnt.recruit} / 建堡垒 ${A.cnt.build} / 调遣 ${A.cnt.move} / 进攻 ${A.cnt.attack}）${bad ? '：' + bad : ''}`);
  ok(A.cnt.recruit > 0 && A.cnt.move > 0 && A.cnt.attack > 0,
    `招募 / 调遣 / 进攻都被覆盖到了（招募 ${A.cnt.recruit} / 调遣 ${A.cnt.move} / 进攻 ${A.cnt.attack}）`);
}

/* 建堡垒单独对拍：正常对局里早期钱不够，这里直接给足铜钱，专测"建堡垒跳过重算"这条路 */
console.log('\n▶ 建堡垒对拍（给足铜钱）');
{
  const graphData = JSON.parse(fs.readFileSync(path.join(ROOT, 'maps/grid-20x20.json'), 'utf8'));
  function runBuild(safeSkips) {
    const graph = GraphBuilder.fromJSON(JSON.parse(JSON.stringify(graphData)));
    const g = new Game(graph, CONFIG);
    g.rules.safeSkips = safeSkips;
    g.setup({ seed: 555, factionCount: 6, humanFactions: [0, 1, 2, 3, 4, 5] });
    const steps = [];
    let built = 0;
    for (let turn = 0; turn < 8; turn++) {
      if (g.over) break;
      const fid = g.current;
      g.beginTurn(true);
      for (const r of g.regionsOf(fid)) if (r.warehouse) { r.warehouse.treasury += 200; g._syncCopper(r); }
      for (const r of g.regionsOf(fid)) {
        for (const id of r.nodes) {
          if (g.canBuild(id, fid).ok) {
            g.buildFortress(id, fid); built++;
            steps.push(['build', id, g.regions.map(x => [x.key, x.faction, x.copper]).sort((a, b) => String(a[0]) < String(b[0]) ? -1 : 1),
              g.nodes.map(n => [n.owner, n.building, n.soldier, n.treasury])]);
            break;
          }
        }
      }
      g.endTurn();
    }
    return { steps, built };
  }
  const A = runBuild(true);
  const B = runBuild(false);
  let bad = A.steps.length !== B.steps.length ? `步数不同 ${A.steps.length} ≠ ${B.steps.length}` : '';
  if (!bad) {
    for (let i = 0; i < A.steps.length; i++) {
      if (JSON.stringify(A.steps[i]) !== JSON.stringify(B.steps[i])) { bad = `第 ${i} 次建堡垒后不一致`; break; }
    }
  }
  ok(!bad && A.built > 0, `建堡垒 ${A.built} 次，每次之后的局面都一致${bad ? '：' + bad : ''}`);
}

/* 索引本身的正确性：regionsByFaction 必须与暴力过滤完全等价 */
console.log('\n▶ regionsOf 查表 vs 暴力过滤');
{
  const graphData = JSON.parse(fs.readFileSync(path.join(ROOT, 'maps/terrain-20x20.json'), 'utf8'));
  const graph = GraphBuilder.fromJSON(JSON.parse(JSON.stringify(graphData)));
  const g = new Game(graph, CONFIG);
  g.setup({ seed: 99, factionCount: 0 });
  let bad = '';
  const check = () => {
    for (const f of g.factions) {
      const brute = g.regions.filter(r => r.faction === f.id);
      const fast = g.regionsOf(f.id);
      if (brute.length !== fast.length) return `势力 ${f.id} 长度 ${fast.length} ≠ ${brute.length}`;
      for (let i = 0; i < brute.length; i++) if (brute[i] !== fast[i]) return `势力 ${f.id} 第 ${i} 个不同（顺序也要一致）`;
    }
    return '';
  };
  bad = check();
  for (let t = 0; t < 4 && !bad; t++) { g.endTurn(); bad = check(); }
  ok(!bad, `索引与暴力过滤完全一致${bad ? '：' + bad : ''}`);
  ok(g.regionsOf(-123).length === 0, '不存在的势力返回空数组');
}

console.log(fails ? `\n✗ ${fails} 项失败` : '\n✓ 全部通过');
process.exit(fails ? 1 : 0);