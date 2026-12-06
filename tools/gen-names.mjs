/* 从 8000.o（字库）生成 src/names.js
 * 用法：node tools/gen-names.mjs
 * 产物是一个全局字符串 global.FACTION_CHARS，每个字只出现一次。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, '8000.o');

const raw = fs.readFileSync(SRC, 'utf8');
// 去掉空白、控制字符，以及会破坏字符串 / HTML 的字符
const BAD = new Set(['"', "'", '\\', '<', '>', '&', '\u0000', '\u200b', '\ufeff', '\u00a0']);
const seen = new Set();
const out = [];
for (const ch of raw) {
  if (/\s/.test(ch)) continue;
  if (BAD.has(ch)) continue;
  if (seen.has(ch)) continue;
  seen.add(ch);
  out.push(ch);
}
const s = out.join('');

const header = `/* ============================================================\n` +
  ` * names.js —— 势力名单字库（由 8000.o 生成，${out.length} 个互不重复的汉字）\n` +
  ` * 每个势力一个单字；开局洗一次牌，所以每局名字都不一样、且一局之内绝不重复。\n` +
  ` * 重新生成：node tools/gen-names.mjs\n` +
  ` * ============================================================ */\n`;

fs.writeFileSync(path.join(ROOT, 'src/names.js'),
  header + `(function (global) {\n  'use strict';\n  global.FACTION_CHARS = ` + JSON.stringify(s) + `;\n})(typeof window !== 'undefined' ? window : globalThis);\n`);

console.log(`src/names.js 写好：${out.length} 个不重复的字，${(fs.statSync(path.join(ROOT, 'src/names.js')).size / 1024).toFixed(0)} KB`);