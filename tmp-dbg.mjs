import fs from "node:fs"; import vm from "node:vm";
const ctx = { console, Math, JSON, Date, Set, Map, Array, Object, Number, String };
ctx.window = ctx; ctx.globalThis = ctx; ctx.devicePixelRatio = 1; vm.createContext(ctx);
for (const f of ["src/config.js","src/graph.js","src/state.js","src/ai.js"]) vm.runInContext(fs.readFileSync(f,"utf8"), ctx, {filename:f});
const { GraphBuilder, Game, CONFIG } = ctx;
CONFIG.ai.humanFactions = [];
const g = GraphBuilder.grid(20,20,true);
const game = new Game(g, CONFIG); game.setup({seed:2026});
for (let i=0;i<10;i++) game.endTurn();
const alive = game.factions.filter(f=>f.alive).sort((a,b)=>game.strengthOf?0:0);
const big = game.factions.map(f=>({f, n: game.regionsOf(f.id).reduce((a,r)=>a+r.nodes.length,0)}))
  .sort((a,b)=>b.n-a.n).slice(0,5);
for (const {f,n} of big) {
  const rs = game.regionsOf(f.id);
  console.log(f.name, "节点",n,"图数",rs.length, rs.map(r=>`[${r.key} 格${r.nodes.length} 钱${r.copper} 兵${game.upkeepOfRegion(r).soldiers} 费${game.upkeepOfRegion(r).upkeep} 仓${r.warehouse?"有":"无"}]`).join(" "));
}
