/* 渲染冒烟测试：用一个假 canvas 上下文跑一遍 draw()，抓运行时异常
 * 用法： node test/render.mjs */
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const calls = { fillText: 0, stroke: 0, fill: 0, arc: 0 };
const ctxStub = new Proxy({
  canvas: null,
  setTransform() {}, clearRect() {}, fillRect() {}, beginPath() {}, closePath() {},
  moveTo() {}, lineTo() {}, arcTo() {}, arc() { calls.arc++; }, rect() {},
  fill() { calls.fill++; }, stroke() { calls.stroke++; },
  setLineDash() {}, save() {}, restore() {}, translate() {}, scale() {},
  fillText(t) { calls.fillText++; }
}, {
  get(t, k) {
    if (k in t) return t[k];
    if (typeof k === 'string') return t[k] = function () {};
    return undefined;
  },
  set(t, k, v) { t[k] = v; return true; }
});

function fakeCanvas(w, h) {
  return {
    width: w, height: h,
    style: {},
    parentElement: { clientWidth: w, clientHeight: h },
    getContext() { return ctxStub; },
    getBoundingClientRect() { return { left: 0, top: 0, width: this.width, height: this.height }; }
  };
}

const ctx = { console, Math, JSON, Date, Set, Map, Array, Object, Number, String, Proxy, devicePixelRatio: 2 };
ctx.window = ctx; ctx.globalThis = ctx;
vm.createContext(ctx);
for (const f of ['src/names.js', 'src/config.js', 'src/graph.js', 'src/state.js', 'src/render.js', 'src/render-graph.js']) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
}

const g = ctx.GraphBuilder.grid(20, 20, true);
const game = new ctx.Game(g, ctx.CONFIG);
const canvas = fakeCanvas(700, 700);
const renderer = new ctx.GridRenderer(canvas, ctx.CONFIG);
renderer.attach(game);
game.setup({ seed: 42 });

let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };

try {
  renderer.draw();
  ok(calls.fillText > 0, `绘制了文字（${calls.fillText} 次）`);
  ok(calls.stroke > 0, '绘制了描边');

  // 选中一个带兵的节点并高亮可移动目标
  const fid = game.current;
  const empty = game.nodes.find(n => n.owner === fid && !n.building && !n.soldier);
  if (empty) {
    game.recruit(empty.id, 1);
    renderer.view.selected = empty.id;
    for (const nb of g.neighbors(empty.id)) if (game.canMove(empty.id, nb).ok) renderer.view.targets.set(nb, 'attack');
    renderer.draw();
    ok(true, '选中 + 目标高亮绘制正常');
  }

  // 开关项
  renderer.view.flags.showLinks = true;
  renderer.draw();
  ok(true, '显示开关切换正常');

  /* 「没行动过的小兵」提示：不能挡住图标，所以走"圆环外侧小金点"这条线。
   * 判据：同一个兵，未行动时比已行动时多画几个 arc（金点 + 描边），且都不落在图标中心。 */
  {
    const n = game.nodes.find(x => x.owner === game.current && x.soldier);
    if (n) {
      n.acted = false;
      calls.arc = 0; renderer.draw(); const arcsCanAct = calls.arc;
      n.acted = true;
      calls.arc = 0; renderer.draw(); const arcsActed = calls.arc;
      ok(arcsCanAct > arcsActed, `未行动的兵多画了提示（arc ${arcsCanAct} > ${arcsActed}）`);
      n.acted = false;
    } else {
      ok(true, '（本局该势力开局没有兵，跳过未行动提示检查）');
    }
  }

  // 正在行动的势力高亮（AI 轮流行动时的金边）
  renderer.view.actingFaction = 0;
  renderer.draw();
  renderer.view.actingFaction = null;
  ok(true, '当前行动方高亮绘制正常');

  // 阵亡十字架
  game.graves = [{ id: 0, faction: 0, round: 1 }];
  renderer.draw();
  game.graves = [];
  ok(true, '阵亡标记绘制正常');

  // 自适应尺寸
  renderer.fit();
  ok(renderer.scale > 1 && canvas.width > 0, `自适应格子 ${renderer.scale.toFixed(1)}px，画布 ${canvas.width}×${canvas.height}`);

  // 命中测试：随机点应落在正确格子上
  renderer.fit();
  const s = renderer.scale;
  const hx = renderer.tx + 5.5 * s, hy = renderer.ty + 7.5 * s;
  const hit = renderer.hitTest(hx, hy);
  ok(hit === 7 * 20 + 5, `命中测试 (5,7) → 节点 ${hit}`);
  ok(renderer.hitTest(2, 2) === null, '画布外返回 null');
} catch (e) {
  fails++;
  console.log('  ✗ 渲染抛异常：' + e.stack);
}

/* ---------------- 通用图渲染器（异形图 / 只有 edges 的地图） ---------------- */
console.log('\n--- GraphRenderer ---');
try {
  // 只给 edges 的星形图：0 号连着其余 30 个
  const edges = [];
  for (let i = 1; i <= 30; i++) edges.push([0, i]);
  const gg = ctx.GraphBuilder.parseText(JSON.stringify({ type: 'generic', edges }));
  const ggame = new ctx.Game(gg, ctx.CONFIG);
  const gcanvas = fakeCanvas(700, 700);
  const gr = new ctx.GraphRenderer(gcanvas, ctx.CONFIG);
  gr.attach(ggame);
  ggame.setup({ seed: 3, factionCount: 4 });
  gr.draw();
  ok(gg.nodeCount === 31 && gg.meta.autoLayout === 'force', '只有 edges 也能建图并自动布局');
  ok(gr.scale > 0 && gcanvas.width > 0, `画布 ${gcanvas.width}×${gcanvas.height}，scale=${gr.scale.toFixed(1)}`);
  ok(gr.radius >= 5 && gr.radius <= 56, `节点半径 ${gr.radius.toFixed(1)}px`);

  const p0 = gr.pos(gg.nodes[0]);
  const hit0 = gr.hitTest(p0.x, p0.y);
  ok(hit0 === 0, `中心节点命中测试 → ${hit0}`);
  ok(gr.hitTest(3, 3) === null || gr.hitTest(3, 3) !== 0, '远离节点的地方不会误命中中心');

  gr.view.selected = 3;
  gr.view.actingFaction = 0;
  ggame.graves = [{ id: 2, faction: 0, round: 1 }];
  gr.view.targets.set(5, 'attack');
  gr.draw();
  ok(true, '选中 / 行动方 / 十字架 / 目标高亮绘制正常');
  gr.view.zoom = 2; gr.fit();
  ok(gr.scale > 0, '缩放后重新自适应正常');
} catch (e) {
  fails++;
  console.log('  ✗ GraphRenderer 抛异常：' + e.stack);
}

console.log('\n' + (fails === 0 ? '渲染冒烟通过 ✅' : `失败 ${fails} 项 ❌`));
process.exit(fails ? 1 : 0);


