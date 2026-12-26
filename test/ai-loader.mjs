/* AI 脚本选择器测试：node test/ai-loader.mjs
 *
 * 钉住三件事：
 *   1. 清单里每个 path 都真实存在（改了文件名而没改清单 = 开局直接报错）；
 *   2. 每个 ai-*.js 都真的能独立定义 AIPlayer 类（不是空壳、不互相依赖）；
 *   3. 混合模式下每个势力稳定分到一个类，且不同势力会分到不同脚本。
 */
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/* 极简假 DOM：只够 ai-loader 用 */
function makeCtx() {
  const ctx = { console, Math, JSON, Set, Map, Array, Object, Number, String, Promise, Error };
  ctx.window = ctx; ctx.globalThis = ctx;
  ctx.encodeURI = encodeURI;
  const listeners = [];
  // 模拟浏览器：<script> 一插进去就异步执行那个文件，然后触发 onload
  const head = {
    appendChild: (el) => {
      listeners.push(el);
      setTimeout(() => {
        const rel = decodeURI(el.src);
        try {
          vm.runInContext(fs.readFileSync(path.join(ROOT, rel), 'utf8'), ctx, { filename: rel });
        } catch (e) {
          if (el.onerror) el.onerror(e);
          return;
        }
        if (el.onload) el.onload();
      }, 0);
    }
  };
  const body = { appendChild: () => {} };
  ctx.document = {
    head, body,
    createElement: (tag) => ({ tag, className: '', textContent: '', style: {}, children: [], appendChild(c) { this.children.push(c); }, addEventListener() {}, removeChild() {}, parentNode: null }),
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'src/ai-loader.js'), 'utf8'), ctx, { filename: 'src/ai-loader.js' });
  return ctx;
}

let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };

const ctx = makeCtx();
const { AILoader, AI_SCRIPTS } = ctx;

console.log('\n▶ 清单');
ok(Array.isArray(AI_SCRIPTS) && AI_SCRIPTS.length >= 2, `清单里有 ${AI_SCRIPTS.length} 个脚本可选`);
for (const s of AI_SCRIPTS) {
  ok(fs.existsSync(path.join(ROOT, s.path)), `${s.name} 的文件存在：${s.path}`);
}
// id 重复会让"随机混合"里某个脚本占两个坑、另一个永远抽不到（概率也不相等）
{
  const ids = AI_SCRIPTS.map(s => s.id), paths = AI_SCRIPTS.map(s => s.path);
  ok(new Set(ids).size === ids.length, `id 没有重复：${ids.join(', ')}`);
  ok(new Set(paths).size === paths.length, 'path 没有重复');
}

console.log('\n▶ 每个脚本都能独立定义 AIPlayer');
for (const s of AI_SCRIPTS) {
  const c = makeCtx();
  delete c.AIPlayer;
  await c.AILoader._load(s);
  const cls = c.AILoader.classes[s.id];
  ok(typeof cls === 'function' && cls.name === 'AIPlayer', `${s.name} 载入成功（${cls && cls.name}）`);
  ok(typeof cls.prototype.playTurn === 'function' && typeof cls.prototype.recruitPhase === 'function',
    `${s.name} 的行为方法齐全`);
}

console.log('\n▶ 混合模式：每个势力稳定分到一个脚本');
{
  const c = makeCtx();
  await c.AILoader._start(AI_SCRIPTS.slice());
  const L = c.AILoader;
  ok(L.mode === 'mix', `模式 = ${L.mode}`);
  const wantLen = AI_SCRIPTS.reduce((a, s) => a + L.defaultWeight(s.id), 0);
  ok(L._order.length === wantLen, `分配表长度 = ${L._order.length}（出厂配比 ${wantLen} 个坑）`);
  const seen = new Set();
  let stable = true;
  for (let fid = 0; fid < wantLen; fid++) {
    const a = L.classFor(fid), b = L.classFor(fid);
    if (a !== b) stable = false;
    seen.add(AI_SCRIPTS.filter(s => L.classes[s.id] === a)[0].id);
    const nm = L.nameFor(fid);
    if (!nm) stable = false;
  }
  ok(stable, '同一势力每次问都拿到同一个类、有名字');
  const active = AI_SCRIPTS.filter(s => L.weightOf(s.id) > 0);   // 权重 0 的脚本这一局不出场，不要求覆盖
  ok(seen.size === active.length, `${wantLen} 个势力覆盖了 ${seen.size} 种脚本（权重 0 的不出场）`);
  const names = [];
  for (let fid = 0; fid < 5; fid++) names.push(`${fid}:${L.nameFor(fid)}`);
  console.log('    ' + names.join('  '));
}

console.log('\n▶ 单一模式');
{
  const c = makeCtx();
  await c.AILoader._start([AI_SCRIPTS[0]]);
  const L = c.AILoader;
  ok(L.mode === 'single', `模式 = ${L.mode}`);
  ok(L.classFor(0) === L.classes[AI_SCRIPTS[0].id], '所有势力用同一个类');
  ok(L.nameFor(7) === AI_SCRIPTS[0].name, `名字 = ${L.nameFor(7)}`);
}

console.log('\n▶ 每个脚本用到的权重都在 config 里');
{
  const c = makeCtx();
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'src/config.js'), 'utf8'), c, { filename: 'src/config.js' });
  const keys = new Set(Object.keys(c.CONFIG.ai.weights));
  for (const s of AI_SCRIPTS) {
    const src = fs.readFileSync(path.join(ROOT, s.path), 'utf8');
    const used = new Set(Array.from(src.matchAll(/W\('([a-zA-Z]+)'\)/g)).map(m => m[1]));
    const missing = Array.from(used).filter(k => !keys.has(k));
    ok(missing.length === 0, `${s.name} 的 ${used.size} 项权重齐全` + (missing.length ? `（缺 ${missing.join('、')}，会被当成 0）` : ''));
  }
}

console.log('\n▶ 接进游戏：混合模式下每个势力真的跑不同的类');
{
  // 这次把规则层也一起装进来，跑真实的 runAI
  const c = makeCtx();
  for (const f of ['src/names.js', 'src/config.js', 'src/graph.js', 'src/state.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), c, { filename: f });
  }
  await c.AILoader._start(AI_SCRIPTS.slice());

  const map = JSON.parse(fs.readFileSync(path.join(ROOT, 'maps/grid-20x20.json'), 'utf8'));
  const game = new c.Game(c.GraphBuilder.fromJSON(map), c.CONFIG);
  const N = AI_SCRIPTS.reduce((a, s) => a + c.AILoader.defaultWeight(s.id), 0);   // 坑位数：每个势力占一个坑
  game.setup({ seed: 7, factionCount: N });
  game.factions.forEach(f => { f.ai = true; });

  const used = new Set();
  let err = null;
  for (const f of game.factions) {
    const cls = c.AILoader.classFor(f.id);
    used.add(AI_SCRIPTS.filter(s => c.AILoader.classes[s.id] === cls)[0].id);
    try { game.runAI(f.id); } catch (e) { err = e; }
  }
  ok(!err, `${N} 个势力各跑一回合没有抛错` + (err ? '：' + err.message : ''));
  const active2 = AI_SCRIPTS.filter(s => c.AILoader.weightOf(s.id) > 0);
  ok(used.size === active2.length, `${N} 个势力用到了 ${used.size} 种不同的 AI（权重 0 的不出场）`);
  const tags = new Set(game.logs.filter(l => /^\[AI·/.test(l.text)).map(l => l.text.slice(0, l.text.indexOf(']') + 1)));
  ok(tags.size >= 2, `战报里能看出是哪套 AI：${Array.from(tags).join(' ')}`);
}

console.log('\n▶ 出场权重（控制台 aichance）');
{
  const c = makeCtx();
  await c.AILoader._start(AI_SCRIPTS.slice());
  const L = c.AILoader;
  const slots = (id) => L._order.filter(x => x === id).length;
  const defLen = AI_SCRIPTS.reduce((a, s) => a + L.defaultWeight(s.id), 0);

  ok(AI_SCRIPTS.every(s => L.weightOf(s.id) === L.defaultWeight(s.id)), '默认权重 = 出厂配比（10/10/99/10/1/1/1）');
  ok(L._order.length === defLen, `默认坑位共 ${L._order.length} 个（出厂配比 ${defLen}）`);
  ok(slots('mass') === 99, `海量小兵默认占 ${slots('mass')} 个坑`);

  L.setWeight('bullyfort', 3);
  L.reshuffle();
  ok(slots('bullyfort') === 3, `权重 3 → 占 ${slots('bullyfort')} 个坑`);
  ok(L._order.length === defLen + 2, `坑位总数 ${L._order.length}（原来 ${defLen}，多出来的 2 个都给了它）`);
  const p = L.odds().find(o => o.id === 'bullyfort').p;
  ok(Math.abs(p - 3 / (defLen + 2)) < 1e-9, `出场概率 ${(p * 100).toFixed(1)}%（3/${defLen + 2}）`);

  L.setWeight('bullyfort', 0);
  L.reshuffle();
  ok(slots('bullyfort') === 0, '权重 0 → 一个坑都不占（这一局不出场）');
  let hit = false;
  for (let fid = 0; fid < 200; fid++) {
    if (AI_SCRIPTS.filter(s => L.classes[s.id] === L.classFor(fid))[0].id === 'bullyfort') hit = true;
  }
  ok(!hit, '200 个 fid 都抽不到权重 0 的脚本');

  L.setWeight('bullyfort', 1);
  L.reshuffle();
  ok(L._order.length === defLen && slots('bullyfort') === 1, '改回 1 → 回到出厂配比');

  for (const s of AI_SCRIPTS) L.setWeight(s.id, 0);
  L.reshuffle();
  ok(L._order.length >= 1 && L._order[0] === AI_SCRIPTS[0].id, '全部设 0 时兜底用经典模式（不至于开不出局）');
}

console.log('\n' + (fails === 0 ? 'AI 选择器测试通过 ✅' : `失败 ${fails} 项 ❌`));
process.exit(fails ? 1 : 0);