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
  ok(L._order.length === AI_SCRIPTS.length, `分配表长度 = ${L._order.length}`);
  const seen = new Set();
  let stable = true;
  for (let fid = 0; fid < 40; fid++) {
    const a = L.classFor(fid), b = L.classFor(fid);
    if (a !== b) stable = false;
    seen.add(AI_SCRIPTS.filter(s => L.classes[s.id] === a)[0].id);
    const nm = L.nameFor(fid);
    if (!nm) stable = false;
  }
  ok(stable, '同一势力每次问都拿到同一个类、有名字');
  ok(seen.size === AI_SCRIPTS.length, `40 个势力覆盖了全部 ${seen.size} 个脚本`);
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
  game.setup({ seed: 7, factionCount: 6 });
  game.factions.forEach(f => { f.ai = true; });

  const used = new Set();
  let err = null;
  for (const f of game.factions) {
    const cls = c.AILoader.classFor(f.id);
    used.add(AI_SCRIPTS.filter(s => c.AILoader.classes[s.id] === cls)[0].id);
    try { game.runAI(f.id); } catch (e) { err = e; }
  }
  ok(!err, '六个势力各跑一回合没有抛错' + (err ? '：' + err.message : ''));
  ok(used.size === AI_SCRIPTS.length, `六个势力用到了 ${used.size} 种不同的 AI`);
  const tags = new Set(game.logs.filter(l => /^\[AI·/.test(l.text)).map(l => l.text.slice(0, l.text.indexOf(']') + 1)));
  ok(tags.size >= 2, `战报里能看出是哪套 AI：${Array.from(tags).join(' ')}`);
}

console.log('\n' + (fails === 0 ? 'AI 选择器测试通过 ✅' : `失败 ${fails} 项 ❌`));
process.exit(fails ? 1 : 0);