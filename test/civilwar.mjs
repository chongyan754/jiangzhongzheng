/* 全面内战命令测试：node test/civilwar.mjs
 *
 * 钉住 startCivilWar：
 *   · 全图清空后随机二分给「黑」「白」两家，纯色黑/白、名字黑/白、初始铜钱 0；
 *   · 两家都存活、各有领地；仓库由兜底规则自动补；节点归属只可能是 0 或 1。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

globalThis.window = globalThis;
globalThis.devicePixelRatio = 1;
for (const f of ['src/names.js', 'src/config.js', 'src/graph.js', 'src/state.js']) {
  new Function(fs.readFileSync(path.join(ROOT, f), 'utf8'))();
}

let fails = 0;
const ok = (cond, msg) => { if (cond) console.log('  ✓ ' + msg); else { fails++; console.log('  ✗ ' + msg); } };

const map = JSON.parse(fs.readFileSync(path.join(ROOT, 'maps/grid-20x20.json'), 'utf8'));
const g = new Game(GraphBuilder.fromJSON(map), CONFIG);
g.setup({ seed: 12345, factionCount: 6 });

console.log('--- 开局先跑几步，再触发内战 ---');
g.endTurnSteps && (() => { const it = g.endTurnSteps(); let n = 0; while (!it.next().done && n++ < 200); })();
const before = g.factions.length;

g.startCivilWar();

ok(g.factions.length === 2, `重置后只剩黑/白两家（原来 ${before} 家）`);
ok(g.factions[0].name === '黑' && g.factions[0].color === '#000000' && g.factions[0].ai === false, '0 号 = 黑（纯黑，玩家操控）');
ok(g.factions[1].name === '白' && g.factions[1].color === '#ffffff' && g.factions[1].ai === true, '1 号 = 白（纯白，AI）');

let badOwner = 0, black = 0, white = 0, soldiers = 0;
for (const n of g.nodes) {
  if (n.owner === 0) black++; else if (n.owner === 1) white++; else badOwner++;
  if (n.soldier) soldiers++;
}
ok(badOwner === 0, '所有可占领格都分给了黑或白（无主/第三方残留 0）');
ok(black > 0 && white > 0, `两家都有领地（黑 ${black} 格 / 白 ${white} 格）`);
ok(soldiers === 0, '初始没有残留小兵');

let copper = 0, warehouses = 0;
for (const r of g.regions) {
  if (r.faction === null) continue;
  if (r.warehouse) { warehouses++; copper += r.copper; }
}
ok(warehouses >= 2, `两家的图都补上了仓库（共 ${warehouses} 处）`);
// 仓库重置时库存清 0（旧局铜钱不带过来）；beginTurn 紧接着结算首回合收入，
// 所以这里的铜钱应 ≤ 格数（每格每回合最多产 1 钱），不允许有旧钱残留。
ok(copper <= black + white, `仓库从 0 起步（当前 ${copper} 铜钱为首回合收入，无旧钱残留）`);
ok(g.factions[0].alive && g.factions[1].alive, '黑、白两家都存活');

// 再来一局内战，随机分配不应每次都同一边
const g2 = new Game(GraphBuilder.fromJSON(map), CONFIG);
g2.setup({ seed: 7, factionCount: 4 });
g2.startCivilWar();
const black2 = g2.nodes.filter(n => n.owner === 0).length;
ok(black2 !== g.nodes.length - black, '两次内战的随机二分结果不同（随机源在起作用）');

console.log(fails ? `\n${fails} 项失败 ❌` : '\n内战测试通过 ✅');
process.exit(fails ? 1 : 0);
