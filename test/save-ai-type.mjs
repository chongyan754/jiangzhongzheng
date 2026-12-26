/* 存档 AI 类型回归：node test/save-ai-type.mjs
 *
 * 钉住两件事：
 *   1. 存档把每个势力本局绑定的 AI 脚本 id（aiId）一起存下来，读档后原样恢复，
 *      不再被页面当前的混合分配表重新洗牌改掉；
 *   2. 老存档没有 aiId 字段时，从战报日志里的 `[AI·<脚本名>] <势力名>：…` 反查兜底补回；
 *      解析不出的保持原样，已被托管（forceAI）的势力不覆盖。
 */
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/* 极简假 DOM：只够 ai-loader 用，结构参考 ai-loader.mjs */
function makeCtx() {
  const ctx = { console, Math, JSON, Set, Map, Array, Object, Number, String, Promise, Error, Date };
  ctx.window = ctx; ctx.globalThis = ctx;
  ctx.encodeURI = encodeURI;
  const head = {
    appendChild: (el) => {
      setTimeout(() => {
        const rel = decodeURI(el.src);
        try {
          vm.runInContext(fs.readFileSync(path.join(ROOT, rel), 'utf8'), ctx, { filename: rel });
        } catch (e) { if (el.onerror) el.onerror(e); return; }
        if (el.onload) el.onload();
      }, 0);
    }
  };
  ctx.document = {
    head, body: { appendChild() {} },
    createElement: () => ({ className: '', textContent: '', style: {}, children: [], appendChild(c) { this.children.push(c); }, addEventListener() {}, removeChild() {}, parentNode: null })
  };
  vm.createContext(ctx);
  for (const f of ['src/ai-loader.js', 'src/names.js', 'src/config.js', 'src/graph.js', 'src/state.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
  }
  return ctx;
}

let fails = 0;
const ok = (c, m) => { if (c) console.log('  ✓ ' + m); else { fails++; console.log('  ✗ ' + m); } };

const c = makeCtx();
const { AILoader, AI_SCRIPTS } = c;

await AILoader._start(AI_SCRIPTS.slice());   // 随机混合模式

const map = JSON.parse(fs.readFileSync(path.join(ROOT, 'maps/grid-20x20.json'), 'utf8'));
const N = AI_SCRIPTS.reduce((a, s) => a + AILoader.defaultWeight(s.id), 0);
const game = new c.Game(c.GraphBuilder.fromJSON(map), c.CONFIG);
game.setup({ seed: 7, factionCount: N });
game.factions.forEach(f => { f.ai = true; });

// 跑一轮，攒出带 `[AI·<脚本名>]` 的战报日志
for (const f of game.factions) { try { game.runAI(f.id); } catch (e) { /* 不影响断言 */ } }

/* ---------- 1. 新存档：aiId 随存档一起保存 ---------- */
console.log('--- 新存档保存 AI 类型 ---');
const saved = game.save();
let allSaved = true;
const expectId = game.factions.map((f, i) => AILoader.idFor(i, f.forceAI) || undefined);
game.factions.forEach((f, i) => {
  const got = saved.factions[i].aiId;
  if (got !== expectId[i]) allSaved = false;
});
ok(allSaved, `每个势力的 aiId 都进了存档（${expectId.filter(Boolean).length}/${game.factions.length} 家有绑定）`);
const byName = new Map(AI_SCRIPTS.map(s => [s.name, s.id]));
const logged = new Set(game.logs.filter(l => /^\[AI·/.test(l.text)).map(l => byName.get(l.text.match(/^\[AI·(.+?)\]/)[1])));
ok(logged.size >= 2, `日志里出现了 ${logged.size} 种 AI 脚本（兜底解析有料可吃）`);

/* ---------- 2. 老存档：删掉 aiId，从日志兜底补回 ---------- */
console.log('--- 老存档从日志兜底解析 ---');
const oldObj = JSON.parse(JSON.stringify({ map: c.GraphBuilder.toObject(game.graph), game: saved }));
oldObj.game.factions.forEach(f => { delete f.aiId; });   // 模拟旧版存档：根本没存这个字段
ok(oldObj.game.factions.every(f => !f.aiId), '已模拟成无 aiId 的老存档');

const game2 = new c.Game(c.GraphBuilder.fromJSON(oldObj.map), c.CONFIG);
game2.load(oldObj.game);

let recovered = true, match = true;
game2.factions.forEach((f, i) => {
  if (!f.ai) return;
  if (!f.aiId) recovered = false;
  if (expectId[i] && f.aiId !== expectId[i]) match = false;
});
ok(recovered, '兜底解析把日志里能识别的 AI 类型都补回来了');
ok(match, '补回的 aiId 与开局分配的脚本一致');

// 兜底后实际拿到的类，和 aiId 对得上
let classMatch = true;
game2.factions.forEach(f => {
  if (!f.ai || !f.aiId) return;
  if (AILoader.classFor(f.id, f.aiId) !== AILoader.classes[f.aiId]) classMatch = false;
});
ok(classMatch, '读档后 runAI 按补回的 aiId 取对应脚本');

/* ---------- 3. 托管势力不被日志覆盖 ---------- */
console.log('--- 托管绑定优先 ---');
{
  const f0 = game2.factions[0];
  f0.forceAI = 'classic'; f0.aiId = undefined;
  game2._recoverAiIdsFromLogs();
  ok(f0.forceAI === 'classic', '已托管（forceAI）的势力保留经典模式，不被日志改写');
}

console.log(fails ? `\n${fails} 项失败 ❌` : '\n存档 AI 类型测试通过 ✅');
process.exit(fails ? 1 : 0);
