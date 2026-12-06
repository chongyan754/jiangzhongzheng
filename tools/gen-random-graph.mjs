/* 生成一张"只有 edges"的随机图：400 个节点，每点度数 1~8，保证连通。
 * 用法： node tools/gen-random-graph.mjs [节点数] [随机种子] [输出文件]
 * 输出默认写到 maps/random-400.json */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const N = +(process.argv[2] || 400);
const SEED = +(process.argv[3] || 20261206);
const OUT = process.argv[4] || path.join(ROOT, 'maps', `random-${N}.json`);
const MAXD = 8;

// 确定性随机数（同一个种子永远同一张图）
let s = SEED >>> 0;
function rnd() {
  s ^= s << 13; s >>>= 0;
  s ^= s >> 17;
  s ^= s << 5; s >>>= 0;
  return s / 4294967296;
}
const ri = n => Math.floor(rnd() * n);

const deg = new Array(N).fill(0);
const has = new Set();
const key = (a, b) => (a < b ? a + '_' + b : b + '_' + a);
const edges = [];
function add(a, b) {
  if (a === b) return false;
  if (has.has(key(a, b))) return false;
  if (deg[a] >= MAXD || deg[b] >= MAXD) return false;
  has.add(key(a, b));
  edges.push([a, b]);
  deg[a]++; deg[b]++;
  return true;
}

// 1) 随机树：保证连通、且每个点度数至少 1（除了 N=1）
for (let i = 1; i < N; i++) {
  let p = ri(i);
  let guard = 0;
  while (deg[p] >= MAXD && guard++ < 50) p = ri(i);
  if (deg[p] >= MAXD) {                       // 极端情况：往前找一个还有空位的
    for (let k = i - 1; k >= 0; k--) if (deg[k] < MAXD) { p = k; break; }
  }
  add(i, p);
}

// 2) 加随机"多余的边"，直到平均度数接近 3.6 或加不动
const target = Math.floor(N * 3.6 / 2);
let guard = 0, tries = target * 40;
while (edges.length < target && guard++ < tries) {
  const a = ri(N), b = ri(N);
  add(a, b);
}

// 3) 校验：连通、度数都在 1..MAXD
const adj = Array.from({ length: N }, () => []);
for (const [a, b] of edges) { adj[a].push(b); adj[b].push(a); }
const seen = new Uint8Array(N);
const stack = [0];
seen[0] = 1;
let reached = 0;
while (stack.length) {
  const v = stack.pop(); reached++;
  for (const w of adj[v]) if (!seen[w]) { seen[w] = 1; stack.push(w); }
}
const maxDeg = Math.max(...deg), minDeg = Math.min(...deg);

const map = {
  format: 'tugraph/1',
  name: `随机图 ${N} 点（度数 1~${MAXD}）`,
  type: 'generic',
  edges
};
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(map, null, 0).replace(/\],\[/g, '],\n[').replace('"edges":[', '"edges":[\n'));

console.log(`写出 ${OUT}`);
console.log(`节点 ${N}，边 ${edges.length}，平均度数 ${(edges.length * 2 / N).toFixed(2)}，度数范围 ${minDeg}~${maxDeg}，连通 ${reached}/${N} ${reached === N ? '✅' : '❌'}`);