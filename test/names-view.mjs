/* 名字显示规则测试（1.5）：
 *   1. 默认：地图上只写"无主"的地名；有主的地名不写（选中的那一格例外）
 *   2. 默认：1 级小兵的名字不写，2 级及以上写
 *   3. 全显：所有地名 + 所有兵名；全隐：一个字都不写（山名也一样）
 *   4. 檄文保留换行、去掉空行、战报里压成一行、200 字上限
 * 做法：假 canvas 把 fillText 记下来，直接看"这次重绘里到底写了哪些字"。
 * 用法： node test/names-view.mjs */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/* ---------------- 假 canvas：把画出来的字全记下来 ---------------- */
function makeCtx() {
  const texts = [];
  return new Proxy({
    canvas: null,
    texts,
    fillText(t, x, y) { texts.push({ t: String(t), x, y }); },
    strokeText() {},
    measureText(t) { return { width: String(t).length * 9 }; }
  }, {
    get(o, k) { if (k in o) return o[k]; if (typeof k === 'string') return o[k] = function () {}; return undefined; },
    set(o, k, v) { o[k] = v; return true; }
  });
}

function makeCanvas(w, h) {
  const ctx = makeCtx();
  return {
    width: 0, height: 0,
    style: {},
    _ctx: ctx,
    parentElement: { clientWidth: w, clientHeight: h },
    getContext: () => ctx,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: w, height: h }),
    addEventListener() {}
  };
}

globalThis.devicePixelRatio = 1;
globalThis.window = globalThis;

for (const f of ['src/names.js', 'src/config.js', 'src/icons.js', 'src/graph.js', 'src/map-default.js',
  'src/state.js', 'src/render.js']) {
  new Function(fs.readFileSync(path.join(ROOT, f), 'utf8'))();
}

let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };

const Game = globalThis.Game;
const CONFIG = globalThis.CONFIG;
const g = new Game(globalThis.GraphBuilder.fromJSON(globalThis.MAP_TERRAIN), CONFIG);
g.setup({ seed: 20261205 });

const canvas = makeCanvas(1200, 800);
const r = new globalThis.GridRenderer(canvas, CONFIG);
r.attach(g);      // attach 里会 fit() 一帧，先冲掉
ok(r.scale >= 30, `相机够大（${r.scale.toFixed(1)}px/格，字才画得出来）`);

/* 想在图上看到三种名字，先安排几个样本 */
const unowned = g.nodes.find(n => n.owner === null && n.name);
const owned = g.nodes.find(n => n.owner !== null && n.name && n.id !== (unowned && unowned.id));
ok(!!unowned && !!owned, `样本：无主「${unowned && unowned.name}」 有主「${owned && owned.name}」`);

const lv1 = g.nodes.find(n => n.owner !== null && n.id !== owned.id && n.id !== unowned.id);
const lv2 = g.nodes.find(n => n.owner !== null && n.soldier === 0 && n.id !== owned.id &&
  n.id !== unowned.id && n.id !== lv1.id);
lv1.soldier = 1; lv1.soldierName = '壹号兵甲';
lv2.soldier = 2; lv2.soldierName = '贰号兵乙';
const mtn = g.mountains[0];
ok(!!mtn && !!mtn.name, `样本：山「${mtn && mtn.name}」`);

const drawWith = (mode, selected) => {
  r.view.nameMode = mode;
  r.view.selected = selected == null ? null : selected;
  canvas._ctx.texts.length = 0;
  r.draw();
  return new Set(canvas._ctx.texts.map(o => o.t));
};

console.log('--- 默认：无主地名写、有主地名不写 ---');
{
  const has = drawWith('default', null);
  ok(has.has(unowned.name), `无主的「${unowned.name}」写出来了`);
  ok(!has.has(owned.name), `有主的「${owned.name}」默认不写`);
  const hasSel = drawWith('default', owned.id);
  ok(hasSel.has(owned.name), '选中的那格就算有主也写出来（方便核对名字）');
}

console.log('--- 默认：1 级兵不写名字，2 级写 ---');
{
  const has = drawWith('default', null);
  ok(!has.has(lv1.soldierName), `1 级小兵「${lv1.soldierName}」默认不写`);
  ok(has.has(lv2.soldierName), `2 级小兵「${lv2.soldierName}」默认写`);
  ok(has.has(mtn.name), `山名「${mtn.name}」照旧写`);
}

console.log('--- 全显 ---');
{
  const has = drawWith('all', null);
  ok(has.has(owned.name), `全显时「${owned.name}」也写`);
  ok(has.has(lv1.soldierName), `全显时 1 级兵「${lv1.soldierName}」也写`);
  ok(has.has(unowned.name) && has.has(mtn.name), '地名、山名都还在');
}

console.log('--- 全隐 ---');
{
  const has = drawWith('off', null);
  const anyName = has.has(owned.name) || has.has(unowned.name) || has.has(lv1.soldierName) ||
    has.has(lv2.soldierName) || has.has(mtn.name);
  ok(!anyName, '全隐：地名 / 兵名 / 山名一个字都不写');
  const hasSel = drawWith('off', owned.id);
  ok(!hasSel.has(owned.name), '全隐时选中也不写（地名去右侧面板看）');
}

console.log('--- 缩到很远也看得见山名（1.6；兵名放大暂时撤销） ---');
{
  r.setZoom(0.45);   // 全图缩到窗口里，一格约 17px
  const s = r.scale;
  ok(s < 22, `缩到 ${s.toFixed(1)}px/格`);
  const has = drawWith('default', null);
  ok(!has.has(lv2.soldierName), `兵名已退回原来的档位：${s.toFixed(1)}px 时不写（要 30px 以上才画）`);
  ok(has.has(mtn.name), `山名「${mtn.name}」还写着`);
  ok(!has.has(unowned.name), '格子名在这个比例下不写（挤不下，交给右侧面板）');
  ok(!has.has(lv1.soldierName), '1 级兵名照旧不写（默认档）');
  r.setZoom(1);
  const back = drawWith('default', null);
  ok(back.has(lv2.soldierName), `放大回去（${r.scale.toFixed(1)}px/格）2 级兵名照常写`);
}

console.log('--- 山名单独开关（1.7.5）：关了只收山名，格子名照旧 ---');
{
  const mtnName = g.mountains[0].name;
  r.view.showMtnNames = false;
  const off = drawWith('default', null);
  ok(!off.has(mtnName), `山名「${mtnName}」收起来了`);
  ok(off.has(unowned.name), `无主的「${unowned.name}」照旧写着（没被连带）`);
  ok(off.has(lv2.soldierName), '2 级兵名也照旧写着');
  const allOff = drawWith('all', null);
  ok(!allOff.has(mtnName) && allOff.has(owned.name), '全显档下山名关掉也照样收（格子名全写）');
  r.view.showMtnNames = true;
  const back = drawWith('default', null);
  ok(back.has(mtnName), `开关打开，山名「${mtnName}」又写回来了`);
}

console.log('--- 檄文：换行保留、空行去掉、字数不设限 ---');
{
  const bad = g.publishEdict('   \n \n  ');
  ok(!bad.ok, '全是空行的檄文发不出去（' + (bad.reason || '') + '）');

  const multi = g.publishEdict('  王师北定  \r\n\r\n 中原日\n\n家祭无忘告乃翁  ');
  ok(multi.ok && multi.text === '王师北定\n中原日\n家祭无忘告乃翁',
    `三行照样分三行：${JSON.stringify(multi.text)}`);
  const e = g.logs[g.logs.length - 1];
  ok(e.kind === 'edict' && e.edict === multi.text, '日志里存的是原始分行');
  ok(e.text.indexOf('\n') < 0 && e.text.indexOf(' ／ ') > 0, '战报正文压成一行（用 ／ 断句）');

  // 1.7：单机游戏，字数不设上限（以前截 200 字，现在原样留着）
  const long = g.publishEdict('甲'.repeat(260));
  ok(long.ok && long.text.length === 260 && !long.text.endsWith('…'), `长檄文不截断：${long.text.length} 字原样留着`);
  const longLog = g.logs[g.logs.length - 1];
  ok(longLog && String(longLog.edict || '').length === 260, '长檄文在战报里也是全文');
}

console.log('\n' + (fails === 0 ? '名字显示规则全部通过 ✅' : `失败 ${fails} 项 ❌`));
if (fails) process.exit(1);
