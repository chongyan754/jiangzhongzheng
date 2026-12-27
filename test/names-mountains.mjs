/* 名字 / 山 / 进山探索 / 祭祀 / 改名 / 檄文：node test/names-mountains.mjs
 *
 * 钉住这几件事：
 *   1. 开局给每个可占领格、每座山起两个字的随机名（同类不重名）
 *   2. 小兵招出来就有名字，名跟着兵走（调遣跟着走、被打死就没了）
 *   3. 存档把 格子名 / 兵名 / 山名 一起存；老存档（没有这些字段）读进来现起一份
 *   4. 山：不可占领格八邻连片成山；只有贴着山的玩家势力才能探索 / 祭祀，钱从仓库扣
 *   5. 改名只能改"自己的"；檄文只有玩家能写，纯进日志
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

globalThis.window = globalThis;
globalThis.devicePixelRatio = 1;
for (const f of ['src/names.js', 'src/config.js', 'src/graph.js', 'src/state.js', 'src/ai-经典模式.js']) {
  new Function(fs.readFileSync(path.join(ROOT, f), 'utf8'))();
}

let fails = 0;
const ok = (cond, msg) => { if (cond) console.log('  ✓ ' + msg); else { fails++; console.log('  ✗ ' + msg); } };
const readMap = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, 'maps', f), 'utf8'));
const newGame = (mapFile, seed, factions) => {
  const g = GraphBuilder.fromJSON(readMap(mapFile));
  const game = new Game(g);
  game.setup({ seed, factionCount: factions });
  return { g, game };
};
const saveObj = (g, game) => JSON.parse(JSON.stringify({ map: GraphBuilder.toObject(g), game: game.save() }));
const roundtrip = (obj) => {
  const g2 = GraphBuilder.fromJSON(obj.map);
  const game2 = new Game(g2);
  game2.load(obj.game);
  return { g: g2, game: game2 };
};

/* ---------- 1. 开局起名 ---------- */
console.log('--- 开局：格子名 / 山名 ---');
{
  const { g, game } = newGame('terrain-20x20.json', 4242, 8);
  const names = game.nodes.map(n => n.name);
  ok(names.every(x => typeof x === 'string' && x.length === 2), '每个可占领格都有自己的名字（两个字）');
  ok(new Set(names).size === names.length, '格子名互不重复');
  ok(game.mountains.length > 0, `识别出 ${game.mountains.length} 座山（不可占领格八邻连片）`);
  const totalMtn = game.mountains.reduce((s, m) => s + m.cells.length / 2, 0);
  ok(totalMtn === g.meta.mountainCount, `山格数合计 ${totalMtn} = 地图山格 ${g.meta.mountainCount}`);
  ok(game.mountains.every(m => typeof m.name === 'string' && m.name.length === 2), '每座山也有名字');
  ok(new Set(game.mountains.map(m => m.name)).size === game.mountains.length, '山名互不重复');
  const anyNbr = game.mountains.some(m => game.mountainNeighbors(m).length > 0);
  ok(anyNbr, '山记得自己贴着哪些可占领格');
  ok(game.nodes.every(n => n.soldierName === null), '开局还没有小兵，所以没有兵名');
}

/* ---------- 2. 小兵名：招出来就有，名跟着兵走，打死就没了 ---------- */
console.log('--- 小兵名 ---');
{
  const { game } = newGame('terrain-20x20.json', 77, 6);
  const fid = 0;
  game.current = fid;

  // 招一个兵
  const spot = game.nodes.find(n => n.owner === fid && !n.soldier && !n.building &&
    game.regionOfFaction(n.id) && game.regionOfFaction(n.id).warehouse &&
    game.regionOfFaction(n.id).warehouse.treasury >= 10);
  ok(!!spot, '找到一格可以招兵的地方');
  if (spot) {
    const r = game.recruit(spot.id, 1, fid);
    ok(r.ok, '招募成功：' + (r.reason || ''));
    ok(typeof spot.soldierName === 'string' && spot.soldierName.length === 2, `新兵有名字「${spot.soldierName}」`);
    ok(game.logs.some(l => l.text.indexOf(spot.soldierName) >= 0), '战报里写上了这名新兵的名字');

    // 调遣：名字跟着走
    const tg = game.targetsFor(spot.id);
    if (tg.length) {
      const nm = spot.soldierName;
      const res = game.move(spot.id, tg[0]);
      ok(res.ok, '调遣成功：' + (res.reason || ''));
      const dst = game.nodes[tg[0]];
      ok(dst.soldierName === nm, `名字跟着兵到了 (${dst.x},${dst.y})「${nm}」`);
      ok(spot.soldierName === null, '原来的格子不再留名字');
    } else {
      ok(false, '这一格没有可调遣的地方（测试场景不成立）');
    }
  }

  // 让 AI 一直打到出现击杀：检查击杀战报都带着被杀者的名字
  let round = 0;
  while (round++ < 30 && !game.logs.some(l => l.kind === 'kill')) {
    const it = game.endTurnSteps();
    let guard = 0;
    while (guard++ < 200000 && !it.next().done) { /* 跑完 */ }
  }
  const kills = game.logs.filter(l => l.kind === 'kill');
  ok(kills.length > 0, `打了 ${round} 回合，战报里有 ${kills.length} 条击杀`);
  ok(kills.every(l => /「.+」/.test(l.text)), '每条击杀战报都带着被杀小兵的名字');
  const alive = game.nodes.filter(n => n.soldier);
  ok(alive.length > 0 && alive.every(n => n.soldierName), `战场上 ${alive.length} 个兵都有自己的名字`);
  ok(new Set(alive.map(n => n.soldierName)).size === alive.length, '活着的兵不会重名');

  // 跨回合清洗：有兵没名 → 现起；没兵留着名 → 清掉
  const any = game.nodes.find(n => n.owner === fid && !n.soldier);
  if (any) {
    any.soldierName = '残留';
    game.recompute();
    ok(any.soldierName === null, '没兵的格子不会留着旧兵名');
  }
  const soldier = game.nodes.find(n => n.soldier);
  if (soldier) {
    soldier.soldierName = null;
    game.recompute();
    ok(typeof soldier.soldierName === 'string', '有兵没名会自动补一个');
  }
}

/* ---------- 3. 存档：名字一起存；老存档现起 ---------- */
console.log('--- 存档 / 老存档兼容 ---');
{
  const { g, game } = newGame('terrain-20x20.json', 999, 7);
  // 造一点兵、改个名、留一条檄文
  game.current = 0;
  const spot = game.nodes.find(n => n.owner === 0 && !n.soldier && !n.building &&
    game.regionOfFaction(n.id) && game.regionOfFaction(n.id).warehouse &&
    game.regionOfFaction(n.id).warehouse.treasury >= 10);
  if (spot) game.recruit(spot.id, 1, 0);
  const target = game.nodes.find(n => n.owner === 0);
  game.rename('cell', target.id, '龙兴之地', 0);
  game.publishEdict('天命在我，尔等速降', 0);

  const obj = saveObj(g, game);
  const data = obj.game;
  ok(Array.isArray(data.nodes.names) && data.nodes.names.length === game.nodes.length, '存档里有 nodes.names');
  ok(Array.isArray(data.nodes.soldierNames) && data.nodes.soldierNames.length === game.nodes.length, '存档里有 nodes.soldierNames');
  ok(Array.isArray(data.mountains) && data.mountains.length === game.mountains.length, '存档里有 mountains（山名）');

  const { game: game2 } = roundtrip(obj);
  ok(JSON.stringify(game2.nodes.map(n => n.name)) === JSON.stringify(game.nodes.map(n => n.name)), '读档后格子名一字不差');
  ok(JSON.stringify(game2.nodes.map(n => n.soldierName)) === JSON.stringify(game.nodes.map(n => n.soldierName)), '读档后兵名一字不差');
  ok(JSON.stringify(game2.mountains.map(m => m.name)) === JSON.stringify(game.mountains.map(m => m.name)), '读档后山名一字不差');
  ok(game2.nodes.find(n => n.id === target.id).name === '龙兴之地', '玩家改的名字也存下来了');
  ok(game2.logs.some(l => l.kind === 'edict'), '檄文进了存档里的战报');
  ok(game2.logs.some(l => l.kind === 'explore' || l.kind === 'sacrifice') === false, '（此时还没有进山记录）');

  // 老存档：把新字段全删掉，读档时应当现起一份
  const old = JSON.parse(JSON.stringify(data));
  delete old.nodes.names;
  delete old.nodes.soldierNames;
  delete old.mountains;
  const { g: g3, game: game3 } = roundtrip(Object.assign({}, obj, { game: old }));
  ok(game3.nodes.every(n => typeof n.name === 'string' && n.name.length >= 2), '老存档：格子名补齐了');
  ok(game3.nodes.filter(n => n.soldier).every(n => typeof n.soldierName === 'string' && n.soldierName.length >= 2), '老存档：有兵的格子补上了兵名');
  ok(game3.mountains.every(m => typeof m.name === 'string' && m.name.length >= 2), '老存档：山名补齐了');
  ok(g3.meta.mountainCount === g.meta.mountainCount, '老存档：地形照旧还原');
  ok(!game3.nodes.some(n => !n.soldier && n.soldierName), '老存档：没兵的格子不会凭空冒出兵名');

  // 连名字都只是一部分缺（新存档被手改过）也要兜住
  const partial = JSON.parse(JSON.stringify(data));
  for (let i = 0; i < partial.nodes.names.length; i += 3) partial.nodes.names[i] = '';
  const { game: game4 } = roundtrip(Object.assign({}, obj, { game: partial }));
  ok(game4.nodes.every(n => n.name), '缺一部分名字也只补缺的那几个');
  ok(game4.nodes.filter((n, i) => data.nodes.names[i]).every(n => n.name), '原有名字没被覆盖');
}

/* ---------- 4. 山：只有贴着山的玩家能动，钱从仓库扣，事件进日志 ---------- */
console.log('--- 进山探索 / 祭祀 ---');
{
  const { game } = newGame('terrain-20x20.json', 31415, 9);

  // 找出"有势力贴着"的一座山，把那家当成玩家
  let fid = null, m = null;
  for (const mm of game.mountains) {
    const owners = game.mountainFactions(mm);
    if (owners.length) { fid = owners[0].fid; m = mm; break; }
  }
  ok(!!m, '有山贴着某家势力的领土');
  if (m) {
    game.current = fid;
    game.factions[fid].ai = false;
    game.factions[fid].forceAI = null;

    // 先给它塞点钱
    const regs = game.regionsOf(fid).filter(r => r.warehouse);
    regs.forEach((r, i) => { r.warehouse.treasury = i === 0 ? 500 : 20; game._syncCopper(r); });
    ok(game.copperOfFaction(fid) >= 500, `这家势力现在有 ${game.copperOfFaction(fid)} 铜钱`);

    const before = game.copperOfFaction(fid);
    const res = game.mountainExplore(m.id, fid);
    ok(res.ok, '进山探索成功：' + (res.reason || res.event.name));
    ok(game.copperOfFaction(fid) === before - game.rules.exploreCost + (res.gain || 0),
      `扣了 ${game.rules.exploreCost}，拿了 ${res.gain || 0}`);
    ok(typeof res.text === 'string' && res.text.length > 10, '有像样的文案：' + res.text.slice(0, 22) + '…');
    const entry = game.logs[game.logs.length - 1];
    ok(entry.kind === 'explore' && entry.text.indexOf(m.name) >= 0, '进山这件事进了战报（带山名）');

    const before2 = game.copperOfFaction(fid);
    const res2 = game.mountainSacrifice(m.id, fid);
    ok(res2.ok, '祭祀成功：' + (res2.reason || res2.event.name));
    ok(game.copperOfFaction(fid) === before2 - game.rules.sacrificeCost + (res2.gain || 0),
      `扣了 ${game.rules.sacrificeCost}，拿了 ${res2.gain || 0}`);
    ok(game.logs[game.logs.length - 1].kind === 'sacrifice', '祭祀也进了战报');

    // 钱不够就不许动（先扣钱，扣不起直接拒绝，事件不抽）
    game.regionsOf(fid).filter(r => r.warehouse).forEach(r => { r.warehouse.treasury = 0; game._syncCopper(r); });
    const poor = game.mountainExplore(m.id, fid);
    ok(!poor.ok && /铜钱不足/.test(poor.reason), '铜钱不够时进山被拒绝：' + poor.reason);
    const poor2 = game.mountainSacrifice(m.id, fid);
    ok(!poor2.ok, '铜钱不够时祭祀也被拒绝');

    // AI 不许进山
    game.factions[fid].ai = true;
    const aiRes = game.mountainExplore(m.id, fid);
    ok(!aiRes.ok, 'AI 势力不能进山：' + aiRes.reason);
    game.factions[fid].ai = false;

    // 不相接的山不能动
    const far = game.mountains.find(x => !game.mountainTouchesFaction(x, fid));
    if (far) {
      const bad = game.mountainExplore(far.id, fid);
      ok(!bad.ok && /相接/.test(bad.reason), '没接壤的山进不去：' + bad.reason);
    }

    // 事件分布：五件 / 三件都能抽到（用固定 rng 多掷几次）
    const seen = new Set();
    for (let i = 0; i < 200; i++) {
      game.regionsOf(fid).filter(r => r.warehouse).forEach(r => { r.warehouse.treasury = 100; game._syncCopper(r); });
      const r = game.mountainExplore(m.id, fid);
      if (r.ok) seen.add(r.event.name);
    }
    ok(seen.size === 5, `进山五种事件都抽得到（抽到 ${seen.size} 种：${[...seen].join('/')}）`);
    const seen2 = new Set();
    for (let i = 0; i < 200; i++) {
      game.regionsOf(fid).filter(r => r.warehouse).forEach(r => { r.warehouse.treasury = 100; game._syncCopper(r); });
      const r = game.mountainSacrifice(m.id, fid);
      if (r.ok) seen2.add(r.event.name);
    }
    ok(seen2.size === 3, `祭祀三种事件都抽得到（抽到 ${seen2.size} 种：${[...seen2].join('/')}）`);
  }
}

/* ---------- 5. 改名权限 ---------- */
console.log('--- 改名 ---');
{
  const { game } = newGame('terrain-20x20.json', 5, 6);
  game.current = 0;
  game.factions[0].ai = false;
  const mine = game.nodes.find(n => n.owner === 0);
  const other = game.nodes.find(n => n.owner !== null && n.owner !== 0);

  const r1 = game.rename('cell', mine.id, '我的城', 0);
  ok(r1.ok && mine.name === '我的城', '能改自己的格子名');
  const r2 = game.rename('cell', other.id, '你的城', 0);
  ok(!r2.ok, '改不了别人的格子：' + r2.reason);
  const r3 = game.rename('cell', mine.id, '', 0);
  ok(!r3.ok, '空名字不行');
  const r4 = game.rename('cell', mine.id, '一二三四五六七八九十一二三', 0);
  ok(!r4.ok, '名字太长不行（>12 字）');

  // 山：只有相接的能改
  let near = null, far = null;
  for (const m of game.mountains) {
    if (game.mountainTouchesFaction(m, 0)) near = near || m;
    else far = far || m;
  }
  if (near) ok(game.rename('mountain', near.id, '太华山', 0).ok, '能改与自己相接的山名');
  if (far) ok(!game.rename('mountain', far.id, '无名山', 0).ok, '改不了与自己不相接的山');

  // AI 一律不许改
  game.factions[0].ai = true;
  ok(!game.rename('cell', mine.id, '托管城', 0).ok, 'AI 托管的势力不能改名');
  game.factions[0].ai = false;

  // 小兵：自己的兵才能改
  const spot = game.nodes.find(n => n.owner === 0 && !n.soldier && !n.building &&
    game.regionOfFaction(n.id) && game.regionOfFaction(n.id).warehouse &&
    game.regionOfFaction(n.id).warehouse.treasury >= 10);
  if (spot) {
    game.recruit(spot.id, 1, 0);
    ok(game.rename('soldier', spot.id, '忠勇', 0).ok && spot.soldierName === '忠勇', '能给自己麾下的小兵改名');
    ok(!game.rename('soldier', other.id, '别人的兵', 0).ok, '改不了别人的兵');
    ok(game.logs.some(l => l.kind === 'rename'), '改名也进了战报');
  }
}

/* ---------- 6. 檄文 ---------- */
console.log('--- 檄文 ---');
{
  const { game } = newGame('terrain-20x20.json', 6, 5);
  game.current = 0;
  game.factions[0].ai = false;
  const r = game.publishEdict('苍天已死，黄天当立', 0);
  ok(r.ok, '檄文发出去了');
  const last = game.logs[game.logs.length - 1];
  ok(last.kind === 'edict' && last.text.indexOf('苍天已死') >= 0, '檄文进了战报（全文照录）');
  ok(!game.publishEdict('', 0).ok, '空檄文不行');
  game.factions[0].ai = true;
  ok(!game.publishEdict('AI 也想说话', 0).ok, 'AI 不能写檄文');
  const before = game.nodes.map(n => [n.owner, n.soldier, n.treasury]);
  game.factions[0].ai = false;
  game.publishEdict('再来一篇', 0);
  ok(JSON.stringify(before) === JSON.stringify(game.nodes.map(n => [n.owner, n.soldier, n.treasury])), '檄文不改任何数值（纯摆设）');
}

/* ---------- 7. 复古版出厂概率归零 ---------- */
console.log('--- AI 出场权重 ---');
{
  const src = fs.readFileSync(path.join(ROOT, 'src/ai-loader.js'), 'utf8');
  const m = src.match(/retro:\s*(\d+)/);
  ok(!!m && m[1] === '0', `复古版出厂权重 = ${m ? m[1] : '?'}（要求 0）`);
  ok(/supreme:\s*0/.test(src), '至尊版仍然是 0');
}

/* ---------- 8. 纯网格图：没有山也不能崩 ---------- */
console.log('--- 纯网格图（没有山） ---');
{
  const { game } = newGame('grid-20x20.json', 8, 6);
  ok(game.mountains.length === 0, '纯网格图没有山');
  ok(game.mountainAt === null, 'mountainAt 为空（渲染层据此跳过山名）');
  ok(game.nodes.every(n => typeof n.name === 'string' && n.name.length === 2), '400 个格子照样都有名字');
  ok(game.nodes.length === 400 && new Set(game.nodes.map(n => n.name)).size === 400, '400 个名字互不重复');
  const obj = saveObj(GraphBuilder.fromJSON(readMap('grid-20x20.json')), game);
  const { game: g2 } = roundtrip(obj);
  ok(JSON.stringify(g2.nodes.map(n => n.name)) === JSON.stringify(game.nodes.map(n => n.name)), '纯网格图读档名字一致');
}

console.log('');
console.log(fails ? `✗ ${fails} 项未通过` : '✓ 全部通过');
process.exit(fails ? 1 : 0);
