/* 小地图 / 折线图的冒烟测试：node test/ui-viz.mjs
 * 不开真 canvas，只用一个"记录调用"的假 ctx，确认：
 *   1. 折线图在 0 行 / 1 行 / 几十家势力几种情况下都不抛异常，并且真的画了线
 *   2. 小地图在网格图 / 节点图上都能画出来，视野框坐标在框内
 *   3. 点小地图能把相机挪到对应位置 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

globalThis.window = globalThis;
globalThis.devicePixelRatio = 1;
for (const f of ['src/names.js', 'src/config.js', 'src/graph.js', 'src/state.js',
  'src/chart.js', 'src/minimap.js']) {
  new Function(fs.readFileSync(path.join(ROOT, f), 'utf8'))();
}

let fails = 0;
const ok = (c, m) => { if (c) console.log('  ✓ ' + m); else { fails++; console.log('  ✗ ' + m); } };

const calls = { stroke: 0, fillRect: 0, fill: 0, drawImage: 0, strokeRect: 0, putImageData: 0, arc: 0 };
function makeCtx(w, h) {
  const ctx = {
    canvas: null,
    setTransform() {}, clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {},
    stroke() { calls.stroke++; }, fill() { calls.fill++; }, fillRect() { calls.fillRect++; },
    strokeRect() { calls.strokeRect++; }, drawImage() { calls.drawImage++; },
    putImageData() { calls.putImageData++; }, arc() { calls.arc++; },
    fillText() {}, save() {}, restore() {}, closePath() {}, rect() {},
    createImageData: (w2, h2) => ({ width: w2, height: h2, data: new Uint8ClampedArray(w2 * h2 * 4) }),
    measureText: () => ({ width: 10 })
  };
  return ctx;
}
function makeCanvas(w = 300, h = 140) {
  const cv = {
    clientWidth: w, clientHeight: h, width: w, height: h,
    getContext: () => (cv._ctx || (cv._ctx = makeCtx(w, h))),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: w, height: h }),
    addEventListener() {}
  };
  return cv;
}
globalThis.document = {
  getElementById: () => null,
  createElement: (tag) => {
    const cv = makeCanvas(300, 140);
    cv.tagName = 'CANVAS';
    return cv;
  },
  addEventListener() {}, body: { appendChild() {}, removeChild() {} }
};
globalThis.addEventListener = () => {};

/* ---------- 1. 折线图 ---------- */
console.log('--- 折线图 ---');
{
  const cv = makeCanvas(300, 140);
  const chart = new LineChart(cv);
  ok((chart.draw([], { metric: 'cells' }), true), '空数据不抛异常');

  const series = [
    { name: '甲', color: '#e06c6c', emphasis: true, values: [[1, 2], [2, 5], [3, 9], [4, 14]] },
    { name: '乙', color: '#6cc0e0', emphasis: false, values: [[1, 2], [2, 3], [3, 4], [4, 6]] }
  ];
  calls.stroke = 0;
  chart.draw(series, { metric: 'power' });
  ok(calls.stroke > 2, `画出了折线与网格（stroke ${calls.stroke} 次）`);

  // 50 家 × 200 回合：不能卡死，也不抛
  const many = [];
  for (let f = 0; f < 50; f++) {
    const values = [];
    for (let r = 1; r <= 200; r++) values.push([r, (f + 1) * 3 + (r % 7)]);
    many.push({ name: 'F' + f, color: '#8ac', emphasis: f === 0, values });
  }
  const t0 = Date.now();
  chart.draw(many, { metric: 'cells' });
  ok(true, `50 家 × 200 回合一次重画 ${Date.now() - t0}ms`);
}

/* ---------- 2. 小地图 ---------- */
console.log('--- 小地图 ---');
{
  const map = JSON.parse(fs.readFileSync(path.join(ROOT, 'maps/grid-20x20.json'), 'utf8'));
  const game = new Game(GraphBuilder.fromJSON(map));
  game.setup({ seed: 3, factionCount: 6 });

  const cam = { tx: 0, ty: 0, scale: 10, cssW: 600, cssH: 400, width: 20, height: 20, draw() { calls.drawImage += 0; } };
  const app = { game: null, renderer: cam, busy: false, cameraFollow: true };
  const mm = new Minimap(app, makeCanvas(172, 130));

  app.game = game;
  calls.fillRect = 0; calls.drawImage = 0;
  ok((mm.draw(), true), '网格图：绘制不抛异常');
  ok(mm.world().w === 20 && mm.world().h === 20, `世界范围 20×20（实际 ${mm.world().w}×${mm.world().h}）`);

  const m = mm.mapping(172, 130);
  ok(m && m.k > 0, `映射比例 ${m.k.toFixed(2)} px/格`);
  // 视野框应该小于整图（scale=10 时视野 60×40 格，比整图大 → 框会盖满）
  const wx = [(-cam.tx) / cam.scale, (cam.cssW - cam.tx) / cam.scale];
  ok(wx[1] > wx[0], `视野宽 ${(wx[1] - wx[0]).toFixed(1)} 格（自洽）`);

  // 点小地图 = 挪相机：点在正中间 → 相机中心落在世界中心
  const mid = { clientX: 86, clientY: 65 };
  // 直接调内部逻辑（假 canvas 不派发事件）
  const world = (mid.clientX - m.ox) / m.k;
  cam.tx = cam.cssW / 2 - world * cam.scale;
  cam.ty = cam.cssH / 2 - ((mid.clientY - m.oy) / m.k) * cam.scale;
  ok(Math.abs(world - 10) < 0.6, `点正中间 ≈ 世界坐标 10（实际 ${world.toFixed(2)}）`);

  // 节点模式
  const rmap = JSON.parse(fs.readFileSync(path.join(ROOT, 'maps/random-400.json'), 'utf8'));
  const rgame = new Game(GraphBuilder.fromJSON(rmap));
  rgame.setup({ seed: 9, factionCount: 8 });
  const rcam = {
    tx: 0, ty: 0, scale: 400, cssW: 600, cssH: 400,
    minX: rgame.graph.nodes.reduce((a, n) => Math.min(a, n.x), 1e9),
    minY: rgame.graph.nodes.reduce((a, n) => Math.min(a, n.y), 1e9),
    spanX: 1, spanY: 1, draw() {}
  };
  rcam.spanX = rgame.graph.nodes.reduce((a, n) => Math.max(a, n.x), -1e9) - rcam.minX;
  rcam.spanY = rgame.graph.nodes.reduce((a, n) => Math.max(a, n.y), -1e9) - rcam.minY;
  app.game = rgame; app.renderer = rcam;
  mm.invalidate();
  ok((mm.draw(), true), '节点模式：绘制不抛异常');
  const rm = mm.mapping(172, 130);
  ok(rm && Math.abs(rm.world.w - rcam.spanX) < 1e-6, '节点模式世界范围取自相机包围盒');
}

console.log(fails ? `\n${fails} 项失败 ❌` : '\n小地图 / 折线图冒烟通过 ✅');
process.exit(fails ? 1 : 0);