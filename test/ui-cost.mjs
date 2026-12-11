/* 前端额外开销的计数测试：node test/ui-cost.mjs
 *
 * 回答一个问题："浏览器里比我用 Node 测的多算了什么？"
 * 这里不开真 canvas（画一帧的成本测不出来），只数**次数**：
 *   一回合里画布重绘几次、面板重排几次、控制台往 DOM 里塞多少条。
 * 有了次数，再乘上真实浏览器里的一帧耗时（node test/perf.mjs 会给量级），
 * 就知道"跳过等待"该省掉多少。
 *
 * 计数口径：
 *   draw      renderer.draw() 被调用次数
 *   panel     面板重排次数（refreshPanel / refreshHud / refreshFactionInfo）
 *   console   控制台 DOM 追加的 div 条数（每条以前都会触发一次同步重排）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/* ---------------- 假 canvas ---------------- */
function makeCtx() {
  const fn = () => {};
  return new Proxy({ canvas: null }, {
    get(t, k) { if (k in t) return t[k]; if (typeof k === 'string') return t[k] = fn; return undefined; },
    set(t, k, v) { t[k] = v; return true; }
  });
}

/* ---------------- 假 DOM（会数 appendChild） ---------------- */
const counters = { console: 0, factionInfo: 0, nodeInfo: 0 };
class El {
  constructor(tag = 'div', id = '') {
    this.tagName = tag.toUpperCase();
    this.id = id;
    this.style = {}; this.dataset = {}; this.className = '';
    this.textContent = ''; this._inner = '';
    this.value = '';
    this.children = []; this.childNodes = this.children;
    this._listeners = {};
    this.width = 0; this.height = 0;
    this.clientWidth = 1200; this.clientHeight = 800;
    this._ctx = null;
  }
  get innerHTML() { return this._inner; }
  set innerHTML(v) { this._inner = v; if (this.id === 'factionInfo' && v === '') counters.factionInfo++; }
  addEventListener() {} removeEventListener() {}
  appendChild(c) {
    if (this.id === 'consoleLog' && c.children === undefined) counters.console++;
    if (this.tagName === 'FRAGMENT') counters.console++;      // 批量刷控制台时真正的行数在这里
    if (this.id === 'factionInfo') counters.factionInfo++;
    this.children.push(c); return c;
  }
  removeChild(c) { this.children = this.children.filter(x => x !== c); this.childNodes = this.children; }
  get firstChild() { return this.children[0] || null; }
  getContext() { return this._ctx || (this._ctx = makeCtx()); }
  getBoundingClientRect() { return { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight }; }
  querySelectorAll() { return []; }
  querySelector() { return null; }
  classList = { add() {}, remove() {}, toggle() {}, contains() { return false; } };
  scrollTo() {}
  set scrollTop(v) { this._st = v; } get scrollTop() { return this._st || 0; }
  set scrollLeft(v) { this._sl = v; } get scrollLeft() { return this._sl || 0; }
  set scrollHeight(v) { this._sh = v; } get scrollHeight() { return this._sh || 0; }
  focus() {}
}

const ids = ['board', 'boardWrap', 'btnAI', 'btnEndTurn', 'btnFit', 'btnLoad', 'btnSound', 'btnUndo',
  'cmdInput', 'consoleLog', 'dropHint', 'filePicker', 'hudFaction', 'hudGold', 'hudRegions',
  'hudRound', 'hudSoldiers', 'nodeActions', 'nodeBlock', 'nodeCoord', 'nodeInfo',
  'factionTag', 'factionInfo', 'evlog', 'logCount', 'logFilter', 'gameName'];
const els = {};
for (const id of ids) els[id] = new El(id === 'board' ? 'canvas' : 'div', id);
els.boardWrap.clientWidth = 1200;
els.boardWrap.clientHeight = 800;
els.board.parentElement = els.boardWrap;

globalThis.document = {
  getElementById: (id) => els[id] || null,
  querySelectorAll: () => [],
  querySelector: () => null,
  createElement: (t) => new El(t),
  createDocumentFragment: () => new El('fragment'),
  addEventListener() {},
  hidden: false,
  body: new El('body')
};
globalThis.window = globalThis;
globalThis.devicePixelRatio = 2;
globalThis.performance = globalThis.performance || { now: () => Number(process.hrtime.bigint()) / 1e6 };
globalThis.setTimeout = (fn) => { fn(); return 0; };
globalThis.clearTimeout = () => {};
globalThis.requestAnimationFrame = (fn) => { fn(0); return 0; };
globalThis.Audio = function () { return { play() {}, pause() {}, volume: 0, currentTime: 0, addEventListener() {} }; };
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};

for (const f of ['src/names.js', 'src/config.js', 'src/graph.js', 'src/map-default.js', 'src/state.js', 'src/ai-恃强凌弱.js',
  'src/render.js', 'src/render-graph.js', 'src/audio.js', 'src/console.js', 'src/ui.js']) {
  new Function(fs.readFileSync(path.join(ROOT, f), 'utf8'))();
}

const App = globalThis.App;
const GB = globalThis.GraphBuilder;

let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };

App.init();
App.setAiDelay(0);          // 停顿不算在内，只数界面工作
// 「自动跳过」的默认值是**开**（见 README），要先关掉，下面的"正常播放"才是真的逐家播放
if (App.autoSkip) App.toggleAutoSkip();

/* 把计数器挂到 App 上 */
let counts = { draw: 0, panel: 0 };
App.renderer.draw = () => { counts.draw++; };
for (const m of ['refreshPanel', 'refreshHud', 'refreshFactionInfo']) {
  const orig = App[m].bind(App);
  App[m] = (...a) => { counts.panel++; return orig(...a); };
}

async function measure(label, mapFile, factionCount, opts) {
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, mapFile), 'utf8'));
  App.loadGraph(GB.fromJSON(raw), { seed: 11, factionCount });
  App.game.factions.forEach(f => { f.ai = true; });   // 全托管，一回合能把一圈 AI 都跑完
  App.game.factions[0].ai = false;                     // 留一家手操，回合才会停
  counts = { draw: 0, panel: 0 };
  counters.console = 0; counters.factionInfo = 0;
  const t0 = Date.now();
  await App.endTurn(opts);
  const ms = Date.now() - t0;
  const per = App.lastTurnPerf || {};
  console.log(`\n▶ ${label}（${App.graph.nodeCount} 格 / ${App.game.factions.length} 家，${ms}ms）`);
  console.log(`   画布重绘 ${counts.draw} 次 · 面板重排 ${counts.panel} 次 · 控制台追加 ${counters.console} 条`);
  if (per.wall != null) console.log(`   perf: 逻辑 ${per.game}ms / 界面 ${per.ui}ms / recompute ${per.recompute} 次 / 战报 ${per.logs} 条`);
  return { draw: counts.draw, panel: counts.panel, console: counters.console, perf: per };
}

const paced = await measure('正常播放（每家停一下、逐条打控制台）', 'maps/grid-20x20.json', 50, null);
const fast = await measure('点了「跳过等待」', 'maps/grid-20x20.json', 50, { fast: true });

ok(fast.draw <= 2, `快进时不画中间过程（整回合只画 ${fast.draw} 帧：收尾那一帧）`);
ok(fast.console < paced.console, `快进时不逐条写控制台（${fast.console} 条 vs 正常播放 ${paced.console} 条）`);
ok(fast.panel <= 4, `快进时不反复重排面板（${fast.panel} 次，只在收尾刷一次）`);
ok(paced.draw > fast.draw * 20, `正常播放确实比快进多画很多（${paced.draw} vs ${fast.draw}）`);
ok(!!fast.perf && fast.perf.fast === true, 'perf 统计认得出这是快进回合');

/* 5 万格 */
const huge = await measure('5 万格 · 点「跳过等待」', 'maps/huge-224x224.json', 8, { fast: true });
ok(huge.draw <= 2, `5 万格快进：中间过程重绘 ${huge.draw} 次（原本每家两次，每次约 8~10ms）`);

/* 「结束回合自动跳过」开关：开着时点结束回合就等于快进，关掉就恢复逐家播放 */
{
  ok(App.autoSkip === false, '默认不自动跳过');
  const on = App.toggleAutoSkip();
  ok(on === true && App.autoSkip === true, '「自动跳过」能打开');
  const a = await measure('自动跳过：开', 'maps/grid-20x20.json', 50, null);
  ok(a.draw <= 2, `自动跳过开启后，直接结束回合也只画 ${a.draw} 帧（不用再点一次「跳过等待」）`);
  App.toggleAutoSkip();
  ok(App.autoSkip === false, '「自动跳过」能关掉');
  const b = await measure('自动跳过：关', 'maps/grid-20x20.json', 50, null);
  ok(b.draw > a.draw * 20, `关掉之后恢复逐家播放（${b.draw} 帧 vs 快进 ${a.draw} 帧）`);
}

/* 全场 AI 托管：也必须玩家点一次才走一回合，且一次只走一圈 */
{
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'maps/grid-20x20.json'), 'utf8'));
  App.loadGraph(GB.fromJSON(raw), { seed: 4, factionCount: 6 });
  App.game.factions.forEach(f => { f.ai = true; });
  const r0 = App.game.round;
  await App.endTurn({ fast: true });
  ok(App.game.round - r0 === 1, `全场 AI 托管：点一次结束回合只推进 ${App.game.round - r0} 回合（应恒为 1）`);
  const r1 = App.game.round;
  ok(!App.busy && App.game.round === r1, '结束后不在"自动跑"状态：没人点按钮，回合不会自己往前跑');
}

console.log('\n' + (fails === 0 ? '界面开销计数通过 ✅' : `失败 ${fails} 项 ❌`));
process.exit(fails ? 1 : 0);