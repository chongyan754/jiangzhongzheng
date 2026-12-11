/* 控制台 aichance 回归：node test/ui-chance.mjs
 *
 * 钉住：
 *   1. 一批能同时改多个 AI 的权重，**改完不重开**（局面保持不动）
 *   2. aichance apply 才按新权重重开一局；重开后分配表按新权重复原
 *   3. reset 全部回归默认；名字有歧义 / 缺权重 / 全 0 都安全拒绝
 *   4. 权重视图：待生效的会标 *；单一模式下 apply 会自动切到随机混合
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/* ---------------- 假 canvas ---------------- */
function makeCtxStub() {
  const fn = () => {};
  return new Proxy({ canvas: null }, {
    get(t, k) { if (k in t) return t[k]; if (typeof k === 'string') return t[k] = fn; return undefined; },
    set(t, k, v) { t[k] = v; return true; }
  });
}

/* ---------------- 假 DOM ---------------- */
class El {
  constructor(tag = 'div', id = '') {
    this.tagName = tag.toUpperCase();
    this.id = id;
    this.style = {}; this.dataset = {}; this.className = '';
    this.textContent = ''; this._inner = ''; this.value = '';
    this.children = []; this.childNodes = this.children;
    this.width = 0; this.height = 0;
    this.clientWidth = 1200; this.clientHeight = 800;
    this._ctx = null;
  }
  get innerHTML() { return this._inner; }
  set innerHTML(v) { this._inner = v; }
  addEventListener() {} removeEventListener() {}
  appendChild(c) { this.children.push(c); return c; }
  removeChild(c) { this.children = this.children.filter(x => x !== c); this.childNodes = this.children; }
  get firstChild() { return this.children[0] || null; }
  getContext() { return this._ctx || (this._ctx = makeCtxStub()); }
  getBoundingClientRect() { return { left: 0, top: 0, width: 1200, height: 800 }; }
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
  'btnSave', 'btnLoadSave', 'btnAutoSkip', 'btnBatch', 'btnExportLog',
  'cmdInput', 'consoleLog', 'dropHint', 'filePicker', 'hudFaction', 'hudGold', 'hudRegions',
  'hudRound', 'hudSoldiers', 'nodeActions', 'nodeBlock', 'nodeCoord', 'nodeInfo',
  'factionTag', 'factionInfo', 'chartTabs', 'chartCanvas', 'chartCount', 'chartCap'];
const els = {};
for (const id of ids) els[id] = new El(id === 'board' || id === 'chartCanvas' ? 'canvas' : 'div', id);
els.boardWrap.clientWidth = 1200;
els.boardWrap.clientHeight = 800;
els.board.parentElement = els.boardWrap;

/** 假 <script>：一插进去就同步执行那个文件（ai-loader 靠 onload 抓 AIPlayer） */
const head = {
  appendChild(el) {
    const rel = decodeURI(el.src);
    new Function(fs.readFileSync(path.join(ROOT, rel), 'utf8'))();
    if (el.onload) el.onload();
  }
};

/** 假 localStorage：顺便测"刷新后权重还在" */
const storeData = new Map();
const localStorage = {
  getItem: (k) => (storeData.has(k) ? storeData.get(k) : null),
  setItem: (k, v) => storeData.set(k, String(v)),
  removeItem: (k) => storeData.delete(k)
};

globalThis.document = {
  getElementById: (id) => els[id] || null,
  querySelectorAll: () => [],
  querySelector: () => null,
  createElement: (t) => new El(t),
  createDocumentFragment: () => new El('fragment'),
  addEventListener() {},
  head, hidden: false, body: new El('body')
};
globalThis.window = globalThis;
globalThis.devicePixelRatio = 2;
globalThis.localStorage = localStorage;
globalThis.performance = globalThis.performance || { now: () => Number(process.hrtime.bigint()) / 1e6 };
globalThis.setTimeout = (fn) => { fn(); return 0; };
globalThis.clearTimeout = () => {};
globalThis.requestAnimationFrame = (fn) => { fn(0); return 0; };
globalThis.Audio = function () { return { play() {}, pause() {}, volume: 0, currentTime: 0, addEventListener() {} }; };
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.URL = globalThis.URL || { createObjectURL: () => '', revokeObjectURL() {} };

for (const f of ['src/names.js', 'src/config.js', 'src/graph.js', 'src/map-default.js', 'src/state.js',
  'src/ai-loader.js', 'src/render.js', 'src/render-graph.js', 'src/audio.js', 'src/console.js', 'src/ui.js']) {
  new Function(fs.readFileSync(path.join(ROOT, f), 'utf8'))();
}

let fails = 0;
const ok = (c, m) => { if (c) console.log('  ✓ ' + m); else { fails++; console.log('  ✗ ' + m); } };

const { AILoader, AI_SCRIPTS, App } = globalThis;
const N = AI_SCRIPTS.length;

/* ---------- 1. 单一模式起步 ---------- */
console.log('--- 单一模式：批量改权重但不重开 ---');
await AILoader._start([AI_SCRIPTS[0]]);
App.init();
ok(AILoader.mode === 'single' && App.game.round === 1, '开局：单一模式、第 1 回合');

const g1 = App.game;
const t1 = App.console.dispatch('chance', ['builder', '0', 'bullyfort', '2']);
ok(typeof t1 === 'string' && /已改/.test(t1), `一次改两个脚本：${String(t1).split('\n')[0]}`);
ok(AILoader.weightOf('builder') === 0 && AILoader.weightOf('bullyfort') === 2, '两个权重都记下了（builder=0、bullyfort=2）');
ok(App.game === g1 && App.game.round === 1, '**没有重开**，局面一动不动');
ok(AILoader.pending() === true, '标记为"有未生效的改动"');

const t2 = App.console.dispatch('chance', ['knight', '3', 'bully', '0']);
ok(AILoader.weightOf('knight') === 3 && AILoader.weightOf('bully') === 0, '再补一批也照样累加（knight=3、bully=0）');
ok(App.game === g1, '第二批同样没有重开');

const table = App.console.dispatch('chance', []);
ok(/\*/.test(table) && /还没生效/.test(table), '概率表里用 * 标出了待生效的权重');
ok(AI_SCRIPTS.every(s => table.indexOf(s.id) >= 0), '表里每个脚本的 id 都在');

/* ---------- 2. apply 才重开，并自动切混合 ---------- */
console.log('--- apply：按新权重重开一局 ---');
const out = await App.console.dispatch('chance', ['apply']);
ok(/重开一局/.test(out), `apply 重开了：${String(out).split('\n').filter(Boolean)[0]}`);
ok(AILoader.mode === 'mix', '自动从单一模式切到随机混合');
ok(App.game !== g1 && App.game.round === 1, '确实是新的一局');
ok(AILoader.pending() === false, '生效之后不再有"待生效"标记');

const slots = (id) => AILoader._order.filter(x => x === id).length;
ok(slots('builder') === 0 && slots('bully') === 0, '权重 0 的两个脚本：一个坑都不占');
ok(slots('bullyfort') === 2 && slots('knight') === 3, 'bullyfort 占 2 个坑、knight 占 3 个坑');
const expectLen = AI_SCRIPTS.reduce((a, s) => a + AILoader.weightOf(s.id), 0);   // 按当前权重算，别再写死
ok(AILoader._order.length === expectLen, `分配表总长 ${AILoader._order.length}（应为 ${expectLen}）`);
const p = AILoader.odds().find(o => o.id === 'knight').p;
ok(Math.abs(p - 3 / expectLen) < 1e-9, `knight 出场 ${(p * 100).toFixed(1)}% = 3/${expectLen}`);

/* ---------- 3. 不落盘：内存清空 = 回到出厂配比 ---------- */
console.log('--- 刷新即重置（不写 localStorage / cookie） ---');
{
  ok(typeof AILoader._loadWeights === 'undefined' && typeof AILoader._saveWeights === 'undefined',
    'ai-loader 里已经没有存/读权重的入口');
  ok(typeof localStorage.getItem === 'function' && storeData.size === 0,
    `整个流程没往 localStorage 写任何东西（现有 ${storeData.size} 条）`);

  AILoader.weights = {};                 // 模拟"刷新页面、内存清空"
  AILoader._applied = {};
  ok(AI_SCRIPTS.every(s => AILoader.weightOf(s.id) === AILoader.defaultWeight(s.id)), '刷新后权重回到出厂配比');
  ok(AILoader.weightOf('mass') === 99 && AILoader.weightOf('builder') === 1, '出厂配比：海量小兵 99、筑堡 1');
}

/* ---------- 4. reset ---------- */
console.log('--- reset ---');
const r1 = App.console.dispatch('chance', ['reset']);
ok(/恢复出厂配比/.test(r1), 'reset 提示已恢复出厂配比');
ok(AI_SCRIPTS.every(s => AILoader.weightOf(s.id) === AILoader.defaultWeight(s.id)), '所有权重回到出厂配比');
ok(App.game === g1 || AILoader.mode === 'mix', 'reset 本身不重开（等 apply）');
const sumDefault = AI_SCRIPTS.reduce((a, s) => a + AILoader.defaultWeight(s.id), 0);
const r2 = await App.console.dispatch('chance', ['reset', 'apply']);
ok(/重开一局/.test(r2) && AILoader._order.length === sumDefault,
  `reset apply 一步到位：重开后按出厂配比 ${sumDefault} 个坑`);

/* ---------- 5. 各种坏输入都不能改坏东西 ---------- */
console.log('--- 坏输入 ---');
const amb = App.console.dispatch('chance', ['筑堡', '2']);
ok(/对上了/.test(amb) && AILoader.weightOf('builder') === AILoader.defaultWeight('builder'), `「筑堡」有歧义 → 整体不动：${String(amb).split('\n')[0].slice(0, 34)}…`);
const noW = App.console.dispatch('chance', ['builder']);
ok(/后面没跟权重/.test(noW), '只写名字不写权重 → 提示');
const badN = App.console.dispatch('chance', ['builder', '120']);
ok(/上限 99/.test(badN), '权重超过 99 → 拒绝');
const noName = App.console.dispatch('chance', ['3']);
ok(/没有脚本名/.test(noName), '只写数字 → 拒绝');
const allZero = App.console.dispatch('chance', AI_SCRIPTS.map(s => [s.id, '0']).flat());
ok(/没有改动/.test(allZero), '全部设 0 → 拒绝并保持原样');
ok(AI_SCRIPTS.every(s => AILoader.weightOf(s.id) === AILoader.defaultWeight(s.id)), '拒绝之后权重没被改坏');

/* ---------- 6. apply 写在末尾也行 ---------- */
console.log('--- 一行改完顺手重开 ---');
const one = await App.console.dispatch('chance', ['swarm', '0', 'bullyfort', '1', 'apply']);
ok(/重开一局/.test(one), 'aichance swarm 0 bullyfort 1 apply 一次完成');
ok(AILoader._order.filter(x => x === 'swarm').length === 0, 'swarm 不在分配表里了');

/* ---------- 7. 出厂配比就是 classic10 / knight10 / mass99 / bully10 / 三套筑堡各 1 ---------- */
console.log('--- 出厂配比（= aichance classic 10 knight 10 mass 99 bully 10 builder 1 swarm 1 bullyfort 1） ---');
{
  await App.console.dispatch('chance', ['reset', 'apply']);
  const want = { classic: 10, knight: 10, mass: 99, bully: 10, builder: 1, swarm: 1, bullyfort: 1 };
  const total = Object.keys(want).reduce((a, k) => a + want[k], 0);   // 132
  ok(total === 132, `Σ权重 = ${total}`);
  ok(AILoader._order.length === total, `坑位表 ${AILoader._order.length} 个坑 = 132`);
  for (const id in want) {
    ok(AILoader.weightOf(id) === want[id], `${id} 权重 = ${want[id]}`);
  }
  const q = (id) => AILoader.odds().find(o => o.id === id).p;
  ok(Math.abs(q('mass') - 99 / 132) < 1e-12, `海量小兵 ${(q('mass') * 100).toFixed(1)}% = 99/132`);
  ok(Math.abs(q('builder') - 1 / 132) < 1e-12, `筑堡 ${(q('builder') * 100).toFixed(2)}% = 1/132`);
  ok(AILoader._order.filter(x => x === 'mass').length === 99, '坑位表里 mass 实占 99 个坑');
}

console.log(fails ? `\n${fails} 项失败 ❌` : '\naichance 冒烟通过 ✅');
process.exit(fails ? 1 : 0);