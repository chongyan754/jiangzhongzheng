/* 战报 / 名字测试：node test/log.mjs
 * 覆盖：单字不重名、进攻/拆仓/击杀/切断/溃散 五类事件、存档往返不丢日志 */
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeCtx() {
  const ctx = { console, Math, JSON, Date, Set, Map, Array, Object, Number, String, isNaN, parseInt, parseFloat };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  for (const f of ['src/names.js', 'src/config.js', 'src/graph.js', 'src/state.js', 'src/ai-恃强凌弱.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
  }
  return ctx;
}

const ctx = makeCtx();
const { GraphBuilder, Game, CONFIG, FACTION_CHARS } = ctx;

let fails = 0;
const ok = (c, m) => { if (c) console.log('  ✓ ' + m); else { fails++; console.log('  ✗ ' + m); } };

/* ---------- 1. 名字：字库里来，单字，一局之内不重复 ---------- */
console.log('\n=== 1. 势力名 ===');
{
  const pool = new Set(FACTION_CHARS.split(''));
  ok(pool.size >= 7000, `字库 ${pool.size} 个互不重复的字`);
  const g = GraphBuilder.grid(40, 40, true);   // 1600 格 → 200 家
  const game = new Game(g, CONFIG);
  game.setup({ seed: 424242, factionCount: 200 });
  const names = game.factions.map(f => f.name);
  ok(names.length === 200, `开了 ${names.length} 家`);
  ok(names.every(n => n.length === 1), '每个名字都是单字');
  ok(names.every(n => pool.has(n)), '每个名字都来自字库');
  ok(new Set(names).size === names.length, '200 家名字互不重复');

  // 换一局（换种子）名字要变，但仍然不重复
  const g2 = GraphBuilder.grid(40, 40, true);
  const game2 = new Game(g2, CONFIG);
  game2.setup({ seed: 999, factionCount: 200 });
  const names2 = game2.factions.map(f => f.name);
  ok(new Set(names2).size === 200, '第二局 200 家也不重复');
  const overlap = names2.filter(n => names.includes(n)).length;
  ok(overlap < 60, `两局重名 ${overlap} 个（洗牌所以远小于 200）`);
}

/* ---------- 2. 进攻 / 拆仓 / 击杀 ---------- */
console.log('\n=== 2. 进攻一条龙 ===');
{
  // 3×3（只有上下左右）：甲占左列，乙占右边
  const g = GraphBuilder.grid(3, 3, false);
  const game = new Game(g, CONFIG);
  game.factions = [
    { id: 0, name: '甲', color: '#ff0000', alive: true, ai: false },
    { id: 1, name: '乙', color: '#00ff00', alive: true, ai: false }
  ];
  game.nodes.forEach(n => { n.owner = null; n.building = null; n.soldier = 0; n.treasury = 0; });
  // grid(3,3) id: 0=(0,0) 1=(1,0) 2=(2,0) 3=(0,1) 4=(1,1) 5=(2,1) 6=(0,2) 7=(1,2) 8=(2,2)
  [0, 3].forEach(id => { game.nodes[id].owner = 0; });
  game.nodes[3].building = 'warehouse'; game.nodes[3].treasury = 10;
  [1, 4].forEach(id => { game.nodes[id].owner = 1; });
  game.nodes[1].building = 'warehouse'; game.nodes[1].treasury = 7;
  game.nodes[0].soldier = 3;
  game.round = 5;
  game.recompute({ silent: true });

  const before = game.logs.length;
  const res = game.move(0, 1);          // 甲从 (0,0) 打乙的仓库 (1,0)
  ok(res.ok, '进攻成功（' + (res.reason || 'ok') + '）');

  const fresh = game.logs.slice(before);
  const find = k => fresh.filter(e => e.kind === k);
  const atk = find('attack')[0];
  ok(!!atk, '有 attack 记录');
  ok(atk && atk.x === 1 && atk.y === 0, `attack 记录了坐标 (${atk && atk.x},${atk && atk.y})`);
  ok(atk && atk.level === 3 && atk.by === 0 && atk.against === 1, 'attack 记了攻方/守方/等级');
  const wh = find('warehouse')[0];
  ok(!!wh && wh.copper === 7, `有 warehouse 记录，铜钱蒸发 ${wh && wh.copper}`);
  ok(fresh.some(e => /甲/.test(e.text)) && fresh.some(e => /乙/.test(e.text)), '文字里带双方名字');

  // 击杀：乙退到右列，(2,0) 上站 1 级兵，仓库在 (2,1)
  game.nodes[4].owner = null; game.nodes[4].building = null;
  [2, 5].forEach(id => { game.nodes[id].owner = 1; });
  game.nodes[2].soldier = 1;
  game.nodes[5].building = 'warehouse'; game.nodes[5].treasury = 3;
  game.recompute({ silent: true });
  game.nodes[1].acted = false;         // 让它这一回合还能再动一次
  const b2 = game.logs.length;
  const res2 = game.move(1, 2);        // 甲从 (1,0) 打 (2,0)，上面站 1 级兵
  const fresh2 = game.logs.slice(b2);
  ok(res2.ok, '第二次进攻成功（' + (res2.reason || 'ok') + '）');
  const kill = fresh2.filter(e => e.kind === 'kill')[0];
  ok(!!kill && kill.level === 1, `有 kill 记录，打掉 ${kill && kill.level} 级兵`);
  ok(kill && kill.x === 2 && kill.y === 0, `kill 记了坐标 (${kill && kill.x},${kill && kill.y})`);
}

/* ---------- 3. 图被切断 ---------- */
console.log('\n=== 3. 切断 ===');
{
  const g = GraphBuilder.fromJSON({
    type: 'generic',
    nodes: [0, 1, 2, 3, 4].map(i => ({ id: i, x: i, y: 0 })),
    edges: [[0, 1], [1, 2], [2, 3], [3, 4]]
  });
  const game = new Game(g, CONFIG);
  game.factions = [
    { id: 0, name: '甲', color: '#f00', alive: true, ai: false },
    { id: 1, name: '乙', color: '#0f0', alive: true, ai: false }
  ];
  game.nodes.forEach(n => { n.owner = 0; n.building = null; n.soldier = 0; });
  game.nodes[2].building = 'warehouse'; game.nodes[2].treasury = 4;
  game.round = 8;
  game.recompute({ silent: true });
  ok(game.regionsOf(0).length === 1, '切断前是 1 块');

  const b = game.logs.length;
  game.nodes[2].owner = 1;      // 中间被打掉
  game.recompute();
  const split = game.logs.slice(b).filter(e => e.kind === 'split')[0];
  ok(!!split, '报出了 split');
  ok(split && split.pieces === 2, `切成 ${split && split.pieces} 块`);
  ok(split && Array.isArray(split.sizes) && split.sizes.join('/') === '2/2', `两块大小 ${split && split.sizes && split.sizes.join('/')}`);
  ok(game.regionsOf(0).length === 2, '确实变成 2 块');

  // 再 recompute 一次不该重复报
  const b2 = game.logs.length;
  game.recompute();
  ok(game.logs.slice(b2).filter(e => e.kind === 'split').length === 0, '重复 recompute 不会重复报切断');
}

/* ---------- 4. 破产溃散 ---------- */
console.log('\n=== 4. 溃散 ===');
{
  const g = GraphBuilder.fromJSON({
    type: 'generic',
    nodes: [0, 1, 2].map(i => ({ id: i, x: i, y: 0 })),
    edges: [[0, 1], [1, 2]]
  });
  const game = new Game(g, CONFIG);
  game.factions = [{ id: 0, name: '甲', color: '#f00', alive: true, ai: false }];
  game.nodes.forEach(n => { n.owner = 0; n.building = null; n.soldier = 0; });
  game.nodes[0].building = 'warehouse'; game.nodes[0].treasury = 0;
  game.nodes[1].soldier = 3;      // 军费 18/回合，怎么都付不起
  game.round = 3;
  game.current = 0;
  game.recompute({ silent: true });

  const b = game.logs.length;
  game.beginTurn(false);
  const rout = game.logs.slice(b).filter(e => e.kind === 'rout')[0];
  ok(!!rout, '报出了 rout');
  ok(rout && rout.killed === 1, `溃散 ${rout && rout.killed} 个兵`);
  ok(rout && rout.levels && rout.levels[3] === 1, '按等级统计正确（3 级 ×1）');
  ok(game.nodes[1].soldier === 0, '兵确实没了');
  ok(game.graves.some(gv => gv.id === 1), '留了十字架');
}

/* ---------- 5. 存档带上日志 ---------- */
console.log('\n=== 5. 存档里的日志 ===');
{
  const g = GraphBuilder.grid(20, 20, true);
  const game = new Game(g, CONFIG);
  game.setup({ seed: 31337, factionCount: 8 });
  const it = game.endTurnSteps();
  let guard = 0, done = false;
  while (guard++ < 3000 && !done) done = it.next().done;

  ok(game.logs.length > 10, `跑了 ${game.logs.length} 条日志`);
  const payload = JSON.parse(JSON.stringify({
    format: 'tugraph-save/1',
    map: GraphBuilder.toObject(g),
    game: game.save()
  }));
  ok(payload.game.logs.length === game.logs.length, `全部日志进存档（${payload.game.logs.length} 条）`);

  const g2 = GraphBuilder.fromJSON(payload.map);
  const game2 = new Game(g2, CONFIG);
  game2.load(payload.game);
  const a = JSON.stringify(game.logs);
  const b = JSON.stringify(game2.logs);
  ok(a === b, '读回来的日志逐字段一致');
  ok(game2.logs.some(e => e.kind === 'turn'), '读回来还认得回合/事件类型');
  const before = game2.logs.length;
  game2.log('读档后新写一条', 'sys');
  ok(game2.logs.length === before + 1 && game2.logs[before].round === game2.round, '读档后继续追加日志正常');
}

console.log(fails ? `\n${fails} 项失败 ❌` : '\n战报冒烟通过 ✅');
process.exit(fails ? 1 : 0);
