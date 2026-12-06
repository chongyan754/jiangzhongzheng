/* 渲染压力测试：不画真像素（没有 canvas 库），只统计"每帧要发多少次绘制指令"，
 * 外加 JS 侧耗时。用它判断 5 万格的地图在浏览器里大概要多久。
 * 注意：故意不用 vm 沙箱——vm 里跑 TypedArray 会慢十几倍，测出来的数字没意义。
 * 用法： node test/perf.mjs */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeStub() {
  const n = { fillRect: 0, fillText: 0, strokeText: 0, stroke: 0, fill: 0, arc: 0, strokeRect: 0, moveTo: 0, lineTo: 0 };
  const ctx = new Proxy({
    canvas: null,
    setTransform() {}, clearRect() {}, fillRect() { n.fillRect++; }, beginPath() {}, closePath() {},
    moveTo() { n.moveTo++; }, lineTo() { n.lineTo++; }, arcTo() {}, arc() { n.arc++; }, rect() {},
    fill() { n.fill++; }, stroke() { n.stroke++; },
    strokeRect() { n.strokeRect++; },
    setLineDash() {}, save() {}, restore() {}, translate() {}, scale() {},
    fillText() { n.fillText++; }, strokeText() { n.strokeText++; }
  }, {
    get(t, k) { if (k in t) return t[k]; if (typeof k === 'string') return t[k] = function () {}; return undefined; },
    set(t, k, v) { t[k] = v; return true; }
  });
  return { ctx, n };
}

function fakeCanvas(w, h) {
  return {
    width: 0, height: 0, style: {},
    parentElement: { clientWidth: w, clientHeight: h },
    getContext() { return this._ctx || (this._ctx = makeStub().ctx); },
    getBoundingClientRect() { return { left: 0, top: 0, width: w, height: h }; }
  };
}

// 直接在真实 context 里跑源码
globalThis.window = globalThis;
globalThis.devicePixelRatio = 2;
for (const f of ['src/names.js', 'src/config.js', 'src/graph.js', 'src/state.js', 'src/render.js', 'src/render-graph.js']) {
  new Function(fs.readFileSync(path.join(ROOT, f), 'utf8'))();
}
const { GraphBuilder, Game, GridRenderer, GraphRenderer } = globalThis;

const VIEW = [1600, 900];

function bench(label, mapFile, zoomList) {
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, mapFile), 'utf8'));
  const t0 = performance.now();
  const g = GraphBuilder.fromJSON(raw);
  const tLoad = performance.now() - t0;

  const game = new Game(g, CONFIG);
  const t1 = performance.now();
  game.setup({ seed: 7 });
  const tSetup = performance.now() - t1;

  const isGrid = g.meta.type === 'grid';
  const canvas = fakeCanvas(VIEW[0], VIEW[1]);
  const R = isGrid ? new GridRenderer(canvas, CONFIG) : new GraphRenderer(canvas, CONFIG);

  const t2 = performance.now();
  R.attach(game);
  const tAttach = performance.now() - t2;

  console.log(`\n=== ${label} ===`);
  console.log(`节点 ${g.nodeCount}，边 ${g.edges.length}，山 ${g.meta.mountainCount || 0}`);
  console.log(`建图 ${tLoad.toFixed(0)}ms，开局 ${tSetup.toFixed(0)}ms，attach ${tAttach.toFixed(0)}ms`);

  for (const z of zoomList) {
    R.view.zoom = z;
    R.fit();
    const stub = makeStub();
    R.ctx = stub.ctx;
    const a = performance.now();
    R.draw();
    const ms = performance.now() - a;
    const c = stub.n;
    console.log(`  zoom=${String(z).padStart(4)}  单位=${R.scale.toFixed(2)}px  一帧 ${ms.toFixed(1)}ms  ` +
      `fillRect ${c.fillRect}  fillText ${c.fillText}  stroke ${c.stroke}  arc ${c.arc}`);
  }
}

bench('20×20 带地形（网格模式）', 'maps/terrain-20x20.json', [1, 3, 8]);
bench('224×224 = 50176 格（网格模式）', 'maps/huge-224x224.json', [1, 4, 12]);
bench('400 点随机图（节点模式）', 'maps/random-400.json', [1, 2, 4]);
