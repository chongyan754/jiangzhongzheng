/* UI 冒烟测试：用最小的假 DOM 跑 App.init() + 载入两种地图 + 拖拽/缩放/选中/结束回合，
 * 目的是抓"渲染器换了之后 UI 还在调老接口"这类运行时错误。
 * 用法： node test/ui-smoke.mjs */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/* ---------------- 假 canvas 上下文 ---------------- */
function makeCtx() {
  const n = { fillRect: 0, fillText: 0, stroke: 0, fill: 0, moveTo: 0, strokeRect: 0 };
  return new Proxy({
    canvas: null,
    setTransform() {}, clearRect() {}, fillRect() { n.fillRect++; }, beginPath() {}, closePath() {},
    moveTo() { n.moveTo++; }, lineTo() {}, arcTo() {}, arc() {}, rect() {},
    fill() { n.fill++; }, stroke() { n.stroke++; }, strokeRect() { n.strokeRect++; },
    setLineDash() {}, save() {}, restore() {}, translate() {}, scale() {},
    fillText() { n.fillText++; }, strokeText() {},
    _counts: n
  }, {
    get(t, k) { if (k in t) return t[k]; if (typeof k === 'string') return t[k] = function () {}; return undefined; },
    set(t, k, v) { t[k] = v; return true; }
  });
}

/* ---------------- 假 DOM ---------------- */
class El {
  constructor(tag = 'div', id = '') {
    this.tagName = tag.toUpperCase();
    this.id = id;
    this.style = {};
    this.dataset = {};
    this.className = '';
    this.textContent = '';
    this.innerHTML = '';
    this.value = '';
    this.children = [];
    this.childNodes = this.children;
    this._listeners = {};
    this.width = 0; this.height = 0;
    this.clientWidth = 1200; this.clientHeight = 800;
    this._ctx = null;
  }
  addEventListener(type, fn) { (this._listeners[type] = this._listeners[type] || []).push(fn); }
  removeEventListener() {}
  appendChild(c) { this.children.push(c); return c; }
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
  'hudRound', 'hudSoldiers', 'viewActions', 'nodeBlock', 'nodeCoord', 'nodeInfo',
  'mtnActions', 'loreActions',
  'factionTag', 'factionInfo'];
const els = {};
for (const id of ids) els[id] = new El(id === 'board' ? 'canvas' : 'div', id);
els.boardWrap.clientWidth = 1200;
els.boardWrap.clientHeight = 800;
els.board.parentElement = els.boardWrap;

const documentStub = {
  getElementById: (id) => els[id] || null,
  querySelectorAll: () => [],
  querySelector: () => null,
  createElement: (t) => new El(t),
  addEventListener() {},
  body: new El('body')
};

globalThis.document = documentStub;
globalThis.window = globalThis;
globalThis.devicePixelRatio = 2;
globalThis.performance = globalThis.performance || { now: () => Number(process.hrtime.bigint()) / 1e6 };
globalThis.setTimeout = (fn) => { /* AI 逐家行动的动画，测试里直接吃掉 */ return 0; };
globalThis.clearTimeout = () => {};
globalThis.requestAnimationFrame = (fn) => { fn(0); return 0; };
globalThis.Audio = function () { return { play() {}, pause() {}, volume: 0, currentTime: 0, addEventListener() {} }; };
// window 上的事件注册一律忽略（ui.js 末尾会挂 DOMContentLoaded）
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};

for (const f of ['src/names.js', 'src/config.js', 'src/graph.js', 'src/map-default.js', 'src/state.js', 'src/ai-恃强凌弱.js', 'src/render.js',
  'src/render-graph.js', 'src/audio.js', 'src/console.js', 'src/ui.js']) {
  new Function(fs.readFileSync(path.join(ROOT, f), 'utf8'))();
}

let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };

const App = globalThis.App;
try {
  App.init();
  ok(!!App.game, `内置地图开局成功：${App.graph.nodeCount} 节点，${App.game.factions.length} 势力`);
  ok(App.renderer && App.renderer.draw === 'undefined' || typeof App.renderer.draw === 'function', '渲染器已就绪');

  // 网格 + 地形
  const terrain = JSON.parse(fs.readFileSync(path.join(ROOT, 'maps/terrain-20x20.json'), 'utf8'));
  App.loadGraph(globalThis.GraphBuilder.fromJSON(terrain), { seed: 5 });
  ok(App.renderer instanceof globalThis.GridRenderer, '地形图 → GridRenderer');
  ok(App.renderer.scale > 0 && App.renderer.cssW > 0, `相机就绪：${App.renderer.scale.toFixed(2)}px/格，画布 ${App.renderer.cssW}×${App.renderer.cssH}`);
  ok(App.renderer.hitTest(10, 10) === null || typeof App.renderer.hitTest(10, 10) === 'number', '山/格命中测试可调用');

  const mountainCell = (() => {
    const g = App.graph;
    for (let y = 0; y < g.meta.height; y++) for (let x = 0; x < g.meta.width; x++) if (!g.passable(x, y)) return { x, y };
    return null;
  })();
  if (mountainCell) {
    const s = App.renderer.scale;
    const px = App.renderer.tx + (mountainCell.x + 0.5) * s;
    const py = App.renderer.ty + (mountainCell.y + 0.5) * s;
    ok(App.renderer.hitTest(px, py) === null, `点山 (${mountainCell.x},${mountainCell.y}) 返回 null`);
  }

  // 批量模式：点到山 / 点到自己 2 级以上的小兵 → 自动退出批量
  {
    const fire = (type, ev) => (els.board._listeners[type] || []).forEach(fn => fn(ev));
    const at = (nx, ny) => ({ clientX: App.renderer.tx + (nx + 0.5) * App.renderer.scale,
                              clientY: App.renderer.ty + (ny + 0.5) * App.renderer.scale,
                              button: 0, preventDefault() {} });

    App.setBatchMode(true);
    ok(App.batchMode === true, '批量模式可以打开');

    if (mountainCell) {
      fire('mousedown', at(mountainCell.x, mountainCell.y));
      ok(App.batchMode === false && App._paint == null, '点到山：自动退出批量，没留下半笔');
    }

    App.setBatchMode(true);
    const mine2 = App.game.nodes.find(n => n.owner === App.game.current);
    mine2.soldier = 2;
    const gx = mine2.x, gy = mine2.y;
    fire('mousedown', at(gx, gy));
    ok(App.batchMode === false, '点到自己 2 级小兵：自动退出批量');
    ok(App.renderer.view.selected === mine2.id, '并且顺手选中了那个兵');

    // 点自己的空格：正常进入涂抹
    const empty = App.game.nodes.find(n => n.owner === App.game.current && !n.soldier && !n.building);
    if (empty) {
      App.setBatchMode(true);
      fire('mousedown', at(empty.x, empty.y));
      ok(App.batchMode === true && App._paint != null, '点自己的空格：正常开始涂抹');
      App.endPaint();
    }
    App.setBatchMode(false);
  }

  // 山：点山 → 右侧面板变成"山的详情 + 进山探索 / 祭祀 / 改名"
  {
    const m = App.game.mountains[0];
    if (m) {
      App.selectMountain(m.id);
      ok(App.renderer.view.selectedMountain === m.id && App.renderer.view.selected === null, '选中山：与选中格子互斥');
      ok(String(els.nodeInfo.innerHTML).indexOf(m.name) >= 0, `面板里写着山名「${m.name}」`);
      ok(els.mtnActions.hidden === false, '山的选项亮出来');
      ok(String(els.nodeInfo.innerHTML).indexOf('<details') >= 0 &&
        String(els.nodeInfo.innerHTML).indexOf('接壤') >= 0, '「接壤」收进了可以折叠的 details 里');
      ok(App._btnExplore && App._btnSacrifice && App._btnMtnRename && els.mtnActions.children.length === 3,
        '进山探索 / 祭祀 / 为山命名 三个按钮都在');
      const touch = App.game.mountainTouchesFaction(m, App.game.current);
      ok(App._btnExplore.disabled === !touch, `只有贴着山的势力才能点进山探索（现在${touch ? '能' : '不能'}）`);
      App.selectNode(App.game.nodes.find(n => n.owner === App.game.current).id);
      ok(App.renderer.view.selectedMountain === null && els.mtnActions.hidden === true, '选回格子：山的选择被清掉、按钮收起来');
    } else {
      ok(false, '地形图上应当有山');
    }
  }

  // 山的两个选项：贴着了就能点，点一下真扣钱、真进战报
  {
    const m = App.game.mountains[0];
    const nb = App.game.mountainNeighbors(m)[0];
    const n = App.game.nodes[nb];
    n.owner = App.game.current;
    App.game.recompute();
    const regs = App.game.regionsOf(App.game.current).filter(r => r.warehouse);
    if (regs.length) { regs[0].warehouse.treasury = 120; App.game._syncCopper(regs[0]); }
    App.selectMountain(m.id);
    ok(App._btnExplore.disabled === false, '领土贴上这座山之后，「进山探索」可以点');
    ok(App._btnSacrifice.disabled === false, '「祭祀」也可以点');
    const before = App.game.copperOfFaction(App.game.current);
    App.doMountain('explore');
    const after = App.game.copperOfFaction(App.game.current);
    ok(after !== before, `点了进山：铜钱 ${before} → ${after}`);
    ok(App.game.logs.some(l => l.kind === 'explore'), '进山这件事进了战报');
    ok(String(els.nodeInfo.innerHTML).indexOf('山体') >= 0, '刷完面板还是那座山（没被顺手清掉）');

    // 结果要开弹窗，不能只躺在日志里
    const body = globalThis.document.body;
    const modal = body.children[body.children.length - 1];
    ok(modal && /omen-modal/.test(modal.className), '进山的结果开了一个弹窗');
    const card = modal && modal.children[0];
    const flat = card ? card.children.map(c => c.textContent || '').join('｜') : '';
    ok(flat.indexOf(m.name) >= 0, '弹窗里写着山名');
    ok(flat.indexOf('铜钱') >= 0, '弹窗里写着这笔钱');
    ok(flat.length > 40, '弹窗里有整段文案（不是空壳）');
    const dlg = App.showMountainEvent(App.game.mountainExplore(m.id), 'explore');
    ok(!!dlg, '铜钱够的话还能再开一次（explore 也能弹）');
    if (dlg) {
      const txts = dlg.card.children.map(c => c.textContent || '').join('｜');
      ok(txts.indexOf('·') >= 0 || txts.length > 10, '弹窗里有事件名与收尾提示');
      dlg.close();
      ok(globalThis.document.body.children.indexOf(dlg.mask) < 0, 'close() 之后弹窗从页面上摘掉');
    }
  }

  // 「名称」按钮（1.7 起改成"钉住这一格的地名"）+ 控制台三档仍然可用
  {
    ok(App._btnNames && String(App._btnNames.textContent).indexOf('钉住') >= 0,
      `右侧「名称」按钮就位：${App._btnNames && App._btnNames.textContent}`);
    const mine = App.game.nodes.find(n => n.owner === App.game.current);
    App.selectNode(mine.id);
    const on = App.togglePin();
    ok(on === true && App.pinnedNames.has(mine.id) && App.renderer.view.pinnedNames.has(mine.id),
      '点一下 → 这一格地名钉住（渲染器同步）');
    ok(String(App._btnNames.textContent).indexOf('松开') >= 0, '按钮变成「松开此格地名」');
    const off = App.togglePin();
    ok(off === false && !App.pinnedNames.has(mine.id), '再点一下 → 这一格恢复默认');
    App.selectNode(null);
    ok(String(App.console.dispatch('names', ['全显'])).indexOf('全显') >= 0 && App.nameMode === 'all' &&
      App.renderer.view.nameMode === 'all', '控制台 names 全显 也能切（渲染器跟着走）');
    App.setNamesMode('default');

    // 1.7.5：山名单独一个开关，跟「钉住地名」并排
    ok(App._btnMtnNames && String(App._btnMtnNames.textContent).indexOf('山名') >= 0,
      `右侧「山名」按钮就位：${App._btnMtnNames && App._btnMtnNames.textContent}`);
    ok(App.showMtnNames === true && App.renderer.view.showMtnNames === true, '山名默认是开着的');
    ok(App.toggleMtnNames() === false && App.renderer.view.showMtnNames === false &&
      String(App._btnMtnNames.textContent).indexOf('关') >= 0, '点一下 → 山名收起（渲染器同步）');
    ok(App.toggleMtnNames() === true && App.renderer.view.showMtnNames === true, '再点一下 → 山名放回');
    App.toggleMtnNames(true);
    ok(String(App.console.dispatch('mtn', ['关'])).indexOf('关') >= 0 && App.showMtnNames === false,
      '控制台 mtn 关 也能收');
    App.toggleMtnNames(true);
  }

  // 檄文：多行文本框，换行保留，空行去掉，战报里压成一行
  {
    const f = App.game.factions[App.game.current];
    if (f) f.ai = false;
    const dlg = App.openEdictDialog();
    ok(dlg && dlg.ta && dlg.ta.tagName === 'TEXTAREA', '檄文弹窗用的是多行文本框');
    dlg.ta.value = '  第一行  \r\n第二行\n\n  第三行  ';
    dlg.submit();
    const e = App.game.logs[App.game.logs.length - 1];
    ok(e && e.kind === 'edict', '张布之后进了战报');
    ok(e && e.edict === '第一行\n第二行\n第三行', `换行保留、空行去掉：${JSON.stringify(e && e.edict)}`);
    ok(e && e.text.indexOf('\n') < 0 && e.text.indexOf(' ／ ') > 0, '战报那一行用 ／ 代替换行');
  }

  // 外交按钮：点敌方仓库时，"改地名/改小兵名"的位置让给"劝降/羞辱"
  {
    const f = App.game.factions[App.game.current];
    if (f) f.ai = false;
    const wh = App.game.nodes.find(n => n.owner != null && n.owner !== App.game.current && n.building === 'warehouse');
    if (wh) {
      App.selectNode(wh.id);
      App.refreshPanel();
      ok(App._btnCellName.hidden === true && App._btnSoldierName.hidden === true,
        '选中敌方仓库：改地名 / 改小兵名 收起来了');
      ok(App._btnPersuade && App._btnPersuade.hidden === false &&
        App._btnHumiliate && App._btnHumiliate.hidden === false, '劝降 / 羞辱 顶到原来的位置上');
      const dlg = App.openDiplomacyDialog('persuade', wh.id);
      ok(dlg && dlg.mask && dlg.acts, '外交弹窗能开（有输入框和「遣使」）');
      if (dlg) dlg.close();
      App.selectNode(null);
    }
    // 灭国弹窗（两种下场都开一次，保证不抛错）
    const m1 = App.showVictoryFate({ faction: 1, by: App.game.current });
    ok(m1 && m1.card, '灭国弹窗能开');
    if (m1) m1.close();
    const m2 = App.showPlayerFate({ faction: App.game.current, by: 1 });
    ok(m2 && m2.card, '玩家被灭的弹窗能开');
    if (m2) m2.close();
  }

  // 招募/建堡垒的按钮砍掉之后，自己的地盘上得写着怎么招兵
  {
    const mine = App.game.nodes.find(n => n.owner === App.game.current);
    if (mine) {
      App.selectNode(mine.id);
      const txt = String(els.factionInfo.innerHTML);
      ok(txt.indexOf('1–4') >= 0 && txt.indexOf('建堡垒') >= 0, '势力面板里提示「按 1–4 招兵、B 建堡垒」');
    }
    App.selectNode(null);
  }

  // 交互：拖动、缩放、选中、结束回合
  App.renderer.panBy(40, -30);
  App.renderer.zoomAt(600, 400, 1.2);
  App.renderer.fit();
  ok(true, '拖动 / 缩放 / 自适应都没抛异常');

  const mine = App.game.nodes.find(n => n.owner === App.game.current);
  App.selectNode(mine.id);
  ok(App.renderer.view.selected === mine.id, `选中节点 ${mine.id}`);
  App.selectNode(null);
  App.refreshAll();
  ok(true, '刷新面板正常');

  // 节点模式
  const random = JSON.parse(fs.readFileSync(path.join(ROOT, 'maps/random-400.json'), 'utf8'));
  App.loadGraph(globalThis.GraphBuilder.fromJSON(random), { seed: 9 });
  ok(App.renderer instanceof globalThis.GraphRenderer, '只有 edges 的随机图 → GraphRenderer');
  App.renderer.panBy(10, 10);
  App.renderer.zoomAt(600, 400, 1.2);
  App.renderer.fit();
  ok(true, '节点模式 拖动/缩放/自适应 正常');

  // 切回网格
  App.loadGraph(globalThis.GraphBuilder.fromJSON(terrain), { seed: 5 });
  ok(App.renderer instanceof globalThis.GridRenderer, '切回网格模式正常');

  // 超大图：50176 格
  const huge = JSON.parse(fs.readFileSync(path.join(ROOT, 'maps/huge-224x224.json'), 'utf8'));
  const t0 = performance.now();
  App.loadGraph(globalThis.GraphBuilder.fromJSON(huge), { seed: 3 });
  App.renderer.fit();
  const ms = performance.now() - t0;
  ok(App.renderer.scale > 0, `50176 格：载入 + 首帧 ${ms.toFixed(0)}ms，${App.renderer.scale.toFixed(2)}px/格`);
} catch (e) {
  fails++;
  console.log('  ✗ 抛异常：' + e.stack);
}

console.log('\n' + (fails === 0 ? 'UI 冒烟通过 ✅' : `失败 ${fails} 项 ❌`));
