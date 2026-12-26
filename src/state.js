/* ============================================================
 * state.js —— 游戏状态与全部规则
 *
 * 关键设计：
 *   1. 「图」（region）= 同势力连通块，纯派生数据，每次状态变化都整表重算。
 *   2. 铜钱不挂在 region 上，而是挂在"仓库节点"上（node.treasury）。
 *      → 图被切断时，铜钱天然跟着仓库走，另一半自动 0 启动。
 *      → 仓库被攻破时，铜钱随节点一起蒸发，新仓库重新 0 启动。
 *   3. 「图」的 id 由仓库节点 id 决定（R<nodeId>），天然稳定、可读、可追溯。
 * ============================================================ */
(function (global) {
  'use strict';

  /* ---------------- 工具 ---------------- */
  /** 可存档的随机数发生器：同一个种子 + 同一个 state 一定给出同一串数。
   *  存档时把 getState() 存下来，读档时 setState() 回去，随机序列就接得上。 */
  function makeRng(seed) {
    let a = seed | 0;
    const f = function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    f.getState = () => a;
    f.setState = (v) => { a = v | 0; };
    return f;
  }
  function mulberry32(a) { return makeRng(a); }
  function randInt(rng, n) { return Math.floor(rng() * n); }
  function pick(rng, arr) { return arr[randInt(rng, arr.length)]; }
  function pad2(n) { return n < 10 ? '0' + n : '' + n; }

  /* ---------------- 常量 ---------------- */
  const NEUTRAL = null;   // 无主势力 = owner 为 null
  const EMPTY_REGIONS = [];   // regionsOf 查不到时的返回值（共享，不许改）

  class Game {
    /**
     * @param {Graph} graph
     * @param {object} config 默认 window.CONFIG
     */
    constructor(graph, config) {
      this.cfg = config || (global.CONFIG);
      this.graph = graph;
      this.nodes = graph.nodes.map(n => ({
        id: n.id, x: n.x, y: n.y,
        owner: NEUTRAL,      // 势力 id，null = 无主
        building: null,      // null | 'warehouse' | 'fortress'
        soldier: 0,          // 0 = 无，1..4 级
        acted: false,        // 该节点小兵本回合是否已行动
        treasury: 0,         // 仅仓库节点有效
        regionKey: null      // 派生：所属「图」
      }));
      this.factions = [];
      this.regions = [];
      this.regionMap = new Map();
      this.regionsByFaction = new Map();   // 势力 → 它的「图」列表（recompute 时建好，查询 O(1)）
      this._consistent = false;            // 上一次 recompute 之后局面有没有被动过（见 _invalidate）
      this.current = 0;
      this.round = 1;
      this.history = [];
      this.logs = [];
      this.stats = [];   // 每回合一行：格数 / 兵力折算（折线图用）
      this.graves = [];   // 上回合因欠军费溃散的位置：[{ id, faction, round }]，只影响显示
      this.over = false;
      this.turnId = 0;    // 每 beginTurn +1，用来限制撤回只在"本回合内"生效
      this.onEvent = null; // 可选钩子：{ type:'arrive'|'kill'|'warehouse'|'recruit', faction, level }
      this.rng = mulberry32(20261205);
    }

    get rules() { return this.cfg.rules; }

    /* =========================================================
     * 初始化
     * ========================================================= */
    setup(opts) {
      opts = opts || {};
      if (opts.seed != null) this.rng = mulberry32(opts.seed | 0);

      const R = this.rules;

      // 初始势力数：opts.factionCount > rules.factionCount > 自动（节点数 / nodesPerFaction）
      const autoCount = Math.max(1, Math.floor(this.nodes.length / (R.nodesPerFaction || 8)));
      let total = opts.factionCount != null ? (opts.factionCount | 0)
        : (R.factionCount > 0 ? (R.factionCount | 0) : autoCount);
      total = Math.max(1, Math.min(total, this.nodes.length));

      // 重置节点
      for (const n of this.nodes) {
        n.owner = NEUTRAL; n.building = null; n.soldier = 0;
        n.acted = false; n.treasury = 0; n.regionKey = null;
      }

      // 势力表
      this.factions = [];
      const aiCfg = this.cfg.ai || {};
      const humans = new Set(aiCfg.humanFactions || [0]);
      // 配色：整局一次性随机出一批互不相撞的 RGB（重开一局就换一批）
      const palette = (this.cfg.makeFactionColors || (n => Array.from({ length: n }, (_, i) => this.cfg.factionColor(i))))(total);
      // 名字：从字库里洗牌抽 total 个单字（每局都不一样，一局之内绝不重复）
      // 单独派生一个随机源，不动主 rng —— 同一个 seed 的地图布局和以前完全一致
      const nameRng = mulberry32(((this.rng.getState ? this.rng.getState() : 20261205) ^ 0x5bf03635) >>> 0);
      const names = (this.cfg.makeFactionNames || ((r, n) => this.cfg.factionNames.slice(0, n)))(nameRng, total);
      for (let i = 0; i < total; i++) {
        this.factions.push({
          id: i,
          name: names[i] || ('势力' + pad2(i + 1)),
          color: palette[i] || this.cfg.factionColor(i),
          alive: true,
          ai: aiCfg.enabled !== false && !humans.has(i)
        });
      }

      // 随机撒若干组"相邻 N 格"——地图挤不下时能撒多少撒多少
      const pairs = this._placeStartingPairs(total, R.startNodesPerFaction);

      // 撒不满就真的这么多家：多余的空势力直接不要（否则会一开局就被判"消灭"）
      if (pairs.length < this.factions.length) {
        this.factions = this.factions.slice(0, pairs.length);
      }

      pairs.forEach((cells, fid) => {
        for (const id of cells) this.nodes[id].owner = fid;
        const whId = pick(this.rng, cells);
        this.nodes[whId].building = 'warehouse';
        this.nodes[whId].treasury = R.startCopper;
      });

      this.current = 0;
      this.round = 1;
      this.history = [];
      this.logs = [];
      this.graves = [];
      this.turnId = 0;
      this.over = false;
      this.stats = [];   // 每回合一行：各势力的格数 / 兵力折算（折线图的数据源）

      this.recompute();
      this.log(`地图载入：${this.nodes.length} 节点 / ${this.graph.edges.length} 条边`, 'sys');
      if (pairs.length < total) {
        this.log(`地图只放得下 ${pairs.length} 组相邻起点，实际开局 ${pairs.length} 家（请求 ${total} 家）`, 'warn');
      }
      this.log(`初始化：${pairs.length} 个势力，各占 ${R.startNodesPerFaction} 格，铜钱 ${R.startCopper}`, 'sys');
      this.beginTurn(true);
    }

    /** 全面内战：清空整张地图，所有可占领格随机分给「黑」「白」两家。
     *  纯色全黑 / 全白、名字就叫「黑」「白」、初始库存铜钱 0；仓库由 recompute 兜底自动补。
     *  黑（0 号）由玩家操控，白（1 号）交 AI。 */
    startCivilWar() {
      for (const n of this.nodes) {
        n.owner = NEUTRAL; n.building = null; n.soldier = 0;
        n.acted = false; n.treasury = 0; n.regionKey = null;
      }
      this.factions = [
        { id: 0, name: '黑', color: '#000000', alive: true, ai: false },
        { id: 1, name: '白', color: '#ffffff', alive: true, ai: true }
      ];
      for (const n of this.nodes) {
        n.owner = this.rng() < 0.5 ? 0 : 1;
      }
      this.current = 0;
      this.round = 1;
      this.history = [];
      this.logs = [];
      this.stats = [];
      this.graves = [];
      this.turnId = 0;
      this.over = false;
      this.recompute();
      this.log(`全面内战：全图随机分给「黑」「白」两家，初始铜钱 0`, 'sys');
      this.beginTurn(true);
    }

    /** 随机取若干组互不重叠的相邻格 */
    _placeStartingPairs(count, size) {
      const used = new Set();
      const result = [];
      let guard = 0;
      const limit = this.nodes.length * 200;

      while (result.length < count && guard++ < limit) {
        const a = randInt(this.rng, this.nodes.length);
        if (used.has(a)) continue;
        // 从 a 出发做小范围随机游走，凑够 size 格
        const cells = [a];
        const local = new Set([a]);
        let ok = true;
        for (let k = 1; k < size; k++) {
          const cand = [];
          for (const c of cells) {
            for (const nb of this.graph.neighbors(c)) {
              if (!local.has(nb) && !used.has(nb)) cand.push(nb);
            }
          }
          if (!cand.length) { ok = false; break; }
          const nx = pick(this.rng, cand);
          cells.push(nx); local.add(nx);
        }
        if (!ok) continue;
        for (const c of cells) used.add(c);
        result.push(cells);
      }
      return result;
    }

    /* =========================================================
     * 核心：重算全部「图」
     * ========================================================= */
    recompute(opts) {
      this._rcCount = (this._rcCount || 0) + 1;   // 只用于 perf 统计，不影响规则
      const silent = !!(opts && opts.silent);
      const n = this.nodes.length;
      const comp = new Array(n).fill(-1);
      const regions = [];
      // 留一份"上一次的图"用来对比：谁被切断了、谁连成了一片（旧数组不会被改，直接引用即可）
      const prev = (!silent && this.regions && this.regions.length) ? this.regions : null;

      // 1. 同势力连通块
      for (let i = 0; i < n; i++) {
        if (comp[i] >= 0) continue;
        const owner = this.nodes[i].owner;
        const idx = regions.length;
        const ids = [i];
        comp[i] = idx;
        const stack = [i];
        while (stack.length) {
          const cur = stack.pop();
          for (const nb of this.graph.neighbors(cur)) {
            if (comp[nb] >= 0) continue;
            if (this.nodes[nb].owner !== owner) continue;
            comp[nb] = idx;
            ids.push(nb);
            stack.push(nb);
          }
        }
        regions.push({ faction: owner, nodes: ids });
      }

      // 2. 补仓库 / 绑定铜钱
      //    铁律：任何一个属于自己的「图」都必须有仓库，1 格也要有。
      for (const r of regions) {
        if (r.faction === NEUTRAL) {
          r.key = 'N' + Math.min.apply(null, r.nodes);
          r.warehouse = null;
          r.copper = 0;
          continue;
        }

        const fname = this.factionName(r.faction);

        // 2.0) 只剩 1 格的残存据点：既不建仓库，也不许驻军。
        //      仓库拆掉（铜钱蒸发），兵撤走（留十字架），这格变成一个光秃秃的己方格。
        if (r.nodes.length < 2) {
          const id = r.nodes[0];
          const n = this.nodes[id];
          if (n.building === 'warehouse') {
            this.log(`【${fname}】残存据点 (${n.x},${n.y}) 失去仓库（只剩 1 格）`, 'warn');
            n.building = null;
            n.treasury = 0;
          }
          if (n.soldier) {
            const lv = n.soldier;
            n.soldier = 0;
            n.acted = false;
            this.graves.push({ id, faction: r.faction, round: this.round });
            this.log(`【${fname}】残存据点 (${n.x},${n.y}) 的 ${lv} 级小兵撤走（只剩 1 格，不许驻军）`, 'warn');
          }
          r.warehouse = null;
          r.copper = 0;
          r.key = 'R-' + id;
          continue;
        }

        // 2.1) 合并：一个图只能有一个仓库。
        //      两块地连起来之后，保留铜钱多的那个（同额随机），另一个拆掉、钱并进去。
        let whNodes = r.nodes.map(id => this.nodes[id]).filter(x => x.building === 'warehouse');
        if (whNodes.length > 1) {
          const maxC = Math.max.apply(null, whNodes.map(x => x.treasury));
          const keep = pick(this.rng, whNodes.filter(x => x.treasury === maxC));
          let moved = 0;
          for (const w of whNodes) {
            if (w === keep) continue;
            moved += w.treasury;
            w.building = null;
            w.treasury = 0;
          }
          keep.treasury += moved;
          this.log(`【${fname}】两块领土合并，仓库并作一处（转移 ${moved} 铜钱）`, 'sys');
          whNodes = [keep];
        }

        let wh = whNodes[0] || null;

        // 2.2) 本图没有仓库 → 立刻补一个。
        //      一格空位都没有时分两步腾地方，都不许"无仓图"存在：
        //      ① 先随机撤一个小兵（留十字架）；
        //      ② 还是没空位（整张图全是堡垒，刚被切断的典型场面）→ 随机拆一座堡垒。
        if (!wh) {
          let free = r.nodes.filter(id => !this.nodes[id].soldier && !this.nodes[id].building);
          if (!free.length) {
            const occupied = r.nodes.filter(id => this.nodes[id].soldier);
            if (occupied.length) {
              const victim = pick(this.rng, occupied);
              const lv = this.nodes[victim].soldier;
              this.nodes[victim].soldier = 0;
              this.nodes[victim].acted = false;
              this.graves.push({ id: victim, faction: r.faction, round: this.round });
              this.log(`【${fname}】挤不出空位建仓：撤走 (${this.nodes[victim].x},${this.nodes[victim].y}) 的 ${lv} 级小兵`, 'warn');
              free = [victim];
            }
          }
          if (!free.length) {
            // 全是堡垒：拆掉随机一座，把地方让给仓库（钱跟着仓库一起蒸发，等于白拆）
            const forts = r.nodes.filter(id => this.nodes[id].building === 'fortress');
            if (forts.length) {
              const victim = pick(this.rng, forts);
              const n2 = this.nodes[victim];
              n2.building = null;
              this.log(`【${fname}】整张图全是堡垒：拆掉 (${n2.x},${n2.y}) 的堡垒改建成仓库`, 'warn');
              free = [victim];
            }
          }
          if (free.length) {
            const hostNode = this.nodes[pick(this.rng, free)];
            hostNode.building = 'warehouse';
            hostNode.treasury = 0;
            wh = hostNode;
            this.log(`【${fname}】新图补建仓库（0 铜钱）`, 'sys');
          }
        }

        r.warehouse = wh;
        r.copper = wh ? wh.treasury : 0;
        r.key = wh ? 'R' + wh.id : 'R-' + Math.min.apply(null, r.nodes);
      }

      // 3. 写回节点
      this.regions = regions;
      this.regionMap = new Map();
      this.regionsByFaction = new Map();
      for (const n2 of this.nodes) n2.regionKey = null;
      for (const r of regions) {
        this.regionMap.set(r.key, r);
        if (r.faction !== NEUTRAL) {
          const list = this.regionsByFaction.get(r.faction);
          if (list) list.push(r); else this.regionsByFaction.set(r.faction, [r]);
        }
        for (const id of r.nodes) this.nodes[id].regionKey = r.key;
      }

      // 4. 势力存活
      const alive = new Map();
      for (const r of regions) if (r.faction !== NEUTRAL) alive.set(r.faction, (alive.get(r.faction) || 0) + 1);
      for (const f of this.factions) {
        const was = f.alive;
        f.alive = alive.has(f.id);
        if (was && !f.alive) this.log(`【${f.name}】已被消灭：最后一格也丢了`, 'war',
          { kind: 'eliminate', faction: f.id });
      }

      // 5. 十字架清理：有兵踩上来就消失；势力已经没了也一并清掉
      if (this.graves && this.graves.length) {
        this.graves = this.graves.filter(gv => {
          const n = this.nodes[gv.id];
          if (!n || n.soldier) return false;
          const f = this.factions[gv.faction];
          return !!(f && f.alive);
        });
      }
      if (prev) this._reportRegionChanges(prev, regions);
      this._consistent = true;
      return regions;
    }

    /** 局面被改动过：下次需要时再重算（不等于立刻要算） */
    _invalidate() { this._consistent = false; }

    /** 只把某个「图」的铜钱读数跟仓库对齐（不重算整张图）。
     *  用于"没有改变领土形状"的动作（招募 / 建堡垒 / 图内调遣）。 */
    _syncCopper(r) {
      if (r) r.copper = r.warehouse ? r.warehouse.treasury : 0;
    }

    /** 对比"上一次的图"与"这一次的图"：报出「被切断成几块」和「连成一片」。
     *  只在真正发生变化时报，所以连续多次 recompute 不会刷屏。 */
    _reportRegionChanges(prev, now) {
      const group = (list) => {
        const m = new Map();
        for (const r of list) {
          if (r.faction === NEUTRAL) continue;
          let arr = m.get(r.faction);
          if (!arr) { arr = []; m.set(r.faction, arr); }
          arr.push(r);
        }
        return m;
      };
      const before = group(prev);
      const after = group(now);
      for (const [fid, bs] of before) {
        const as = after.get(fid) || [];
        if (as.length === bs.length) continue;
        const fname = this.factionName(fid);

        if (as.length > bs.length) {
          // 找"被切开"的那一块：它原来那些节点现在散落在 >=2 个新图里
          for (const b of bs) {
            const set = new Set(b.nodes);
            const pieces = as.filter(r => r.nodes.some(id => set.has(id)));
            if (pieces.length < 2) continue;
            const sizes = pieces.map(p => p.nodes.length).sort((x, y) => y - x);
            const cut = pieces.map(p => p.warehouse).filter(Boolean)[0];
            this.log(`【${fname}】一块 ${b.nodes.length} 格的图被切断成 ${pieces.length} 块（${sizes.join(' / ')} 格）`,
              'war', {
                kind: 'split', faction: fid, from: b.nodes.length, pieces: pieces.length,
                sizes, x: cut ? cut.x : null, y: cut ? cut.y : null
              });
            break;
          }
        } else {
          // 图数变少：原来几块连成了一片
          const touched = new Set();
          for (const b of bs) {
            const set = new Set(b.nodes);
            for (const r of as) if (r.nodes.some(id => set.has(id))) touched.add(r);
          }
          const uniq = Array.from(touched);
          if (uniq.length === 1) {
            this.log(`【${fname}】两块领土连成一片，现在共 ${uniq[0].nodes.length} 格`, 'sys',
              { kind: 'merge', faction: fid, size: uniq[0].nodes.length });
          }
        }
      }
    }

    /* =========================================================
     * 查询工具
     * ========================================================= */
    factionName(id) {
      if (id === NEUTRAL) return '无主';
      const f = this.factions[id];
      return f ? f.name : '势力' + id;
    }
    factionColor(id) {
      if (id === NEUTRAL) return this.cfg.render.neutralFill;
      const f = this.factions[id];
      return f ? f.color : '#888';
    }
    regionOf(nodeId) {
      const key = this.nodes[nodeId] && this.nodes[nodeId].regionKey;
      return key ? this.regionMap.get(key) : null;
    }
    regionOfFaction(nodeId) {
      const r = this.regionOf(nodeId);
      return r && r.faction !== NEUTRAL ? r : null;
    }
    regionsOf(fid) { return this.regionsByFaction.get(fid) || EMPTY_REGIONS; }

    /** 某节点的警戒等级（只由该节点所属势力提供） */
    alertAt(id) {
      const owner = this.nodes[id].owner;
      if (owner === NEUTRAL) return 0;
      const R = this.rules;
      const value = (x) => {
        if (x.building === 'warehouse') return R.alert.warehouse;
        if (x.building === 'fortress') return R.alert.fortress;
        if (x.soldier) return R.alert.soldier[x.soldier] || 0;
        return 0;
      };
      let best = 0;
      const self = this.nodes[id];
      if (self.owner === owner) best = Math.max(best, value(self));
      for (const nb of this.graph.neighbors(id)) {
        const x = this.nodes[nb];
        if (x.owner !== owner) continue;
        best = Math.max(best, value(x));
      }
      return best;
    }

    /** 该势力在某图上的军费 */
    upkeepOfRegion(r) {
      let up = 0, cnt = 0;
      for (const id of r.nodes) {
        const s = this.nodes[id].soldier;
        if (s) { up += this.rules.upkeep[s]; cnt++; }
      }
      return { upkeep: up, soldiers: cnt };
    }

    /** 该「图」各级小兵的数量 {1:n,2:n,3:n,4:n} */
    soldierCounts(r) {
      const c = { 1: 0, 2: 0, 3: 0, 4: 0 };
      if (!r) return c;
      for (const id of r.nodes) {
        const s = this.nodes[id].soldier;
        if (s) c[s] = (c[s] || 0) + 1;
      }
      return c;
    }

    /* =========================================================
     * 统计：每回合各势力的「格数」与「兵力折算」
     *
     *   格数 = 该势力占领的节点数
     *   兵力 = 小兵等级之和（1 级 = 1、2 级 = 2、3 级 = 3、4 级 = 4）
     *
     *   一个 round 只记一行（记的是这一轮第一家门口、还没动手时的局面），
     *   折线图的 x 轴就是 round。撤回不回滚统计（统计是"观测记录"，不是局面）。
     * ========================================================= */
    recordStats() {
      const last = this.stats[this.stats.length - 1];
      if (last && last.round === this.round) return last;
      const n = this.factions.length;
      const cells = new Array(n).fill(0);
      const power = new Array(n).fill(0);
      for (const nd of this.nodes) {
        const f = nd.owner;
        if (f === null || f < 0 || f >= n) continue;
        cells[f]++;
        if (nd.soldier) power[f] += nd.soldier;
      }
      const rec = { round: this.round, cells, power };
      this.stats.push(rec);
      // 只在内存里留最近 2000 行（约 2000 回合），再老的折线图也画不出来
      if (this.stats.length > 2000) this.stats.splice(0, this.stats.length - 2000);
      return rec;
    }

    /** 某一势力在某一回合的统计值（metric: 'cells' | 'power'） */
    statAt(round, fid, metric) {
      const rec = this.stats.find(s => s.round === round);
      if (!rec) return 0;
      const arr = rec[metric] || rec.cells || [];
      return arr[fid] || 0;
    }

    /** 全场的统计序列，喂给折线图：[{round, cells:[], power:[]}, ...] */
    statSeries() { return this.stats; }

    /* =========================================================
     * 撤回
     * ========================================================= */
    snapshot() {
      return {
        nodes: this.nodes.map(n => ({ owner: n.owner, building: n.building, soldier: n.soldier, acted: n.acted, treasury: n.treasury })),
        current: this.current,
        round: this.round,
        graves: this.graves.slice()
      };
    }

    /* =========================================================
     * 存档 / 读档
     * ========================================================= */

    /** 序列化整局状态。地图不含在内（由调用方一起写进存档文件）。
     *  history 里存的是整盘快照，很大，所以按"总格数预算"截断：
     *  400 节点的小图能留住完整撤回栈，5 万格的大图只留最近几步。 */
    save() {
      const n = this.nodes.length;
      const budget = 200000;
      const keep = Math.max(0, Math.min(this.history.length, Math.floor(budget / Math.max(1, n))));
      const hist = this.history.slice(this.history.length - keep);
      const B = { warehouse: 1, fortress: 2 };
      return {
        v: 1,
        round: this.round,
        current: this.current,
        turnId: this.turnId,
        over: this.over,
        rngState: this.rng && this.rng.getState ? this.rng.getState() : 0,
        // 每个势力本局绑定的 AI 脚本 id（混合模式分配结果也一起存，读档后不再被重新洗牌改掉）
        factions: this.factions.map((f, i) => ({
          name: f.name, color: f.color, alive: f.alive, ai: f.ai,
          forceAI: f.forceAI || undefined,
          aiId: (global.AILoader && global.AILoader.idFor && global.AILoader.idFor(i, f.forceAI)) || undefined
        })),
        nodes: {
          owner: this.nodes.map(x => x.owner),
          building: this.nodes.map(x => B[x.building] || 0),
          soldier: this.nodes.map(x => x.soldier),
          acted: this.nodes.map(x => (x.acted ? 1 : 0)),
          treasury: this.nodes.map(x => x.treasury)
        },
        graves: this.graves.map(g => ({ id: g.id, faction: g.faction, round: g.round })),
        // 折线图数据：每回合各势力格数 / 兵力折算
        stats: this.stats.map(s => ({ round: s.round, cells: s.cells.slice(), power: s.power.slice() })),
        // 日志整份带走（结构化字段一并保留，读档后战报能原样接着看）
        logs: this.logs.map(l => Object.assign({}, l)),
        history: hist.map(s => ({
          // 快照压成"每节点 5 个数的数组"，5 万格的大图也不会把存档撑到几十 MB
          k: s.nodes.map(x => [x.owner, x.building, x.soldier, x.acted ? 1 : 0, x.treasury]),
          current: s.current, round: s.round,
          graves: s.graves || [], faction: s.faction, turnId: s.turnId
        }))
      };
    }

    /** 把 save() 的结果套回本局；this.graph 必须和存档里那张图是同一张，
     *  格数对不上就直接报错，绝不"尽力猜"（半个档比报错更糟）。 */
    load(data) {
      if (!data || data.v !== 1) throw new Error('存档版本不支持');
      const n = this.nodes.length;
      const N = data.nodes || {};
      if (!N.owner || N.owner.length !== n) {
        throw new Error(`存档与本局地图不匹配（存档 ${N.owner ? N.owner.length : '?'} 格，地图 ${n} 格）`);
      }
      const BN = [null, 'warehouse', 'fortress'];
      const fcount = (data.factions || []).length;
      for (let i = 0; i < n; i++) {
        const nd = this.nodes[i];
        const o = N.owner[i];
        nd.owner = o == null || o < 0 || o >= fcount ? NEUTRAL : (o | 0);
        nd.building = BN[N.building ? N.building[i] : 0] || null;
        nd.soldier = Math.max(0, (N.soldier && N.soldier[i]) | 0);
        nd.acted = !!(N.acted && N.acted[i]);
        nd.treasury = Math.max(0, (N.treasury && N.treasury[i]) | 0);
        nd.regionKey = null;
      }

      this.factions = (data.factions || []).map((f, i) => ({
        id: i,
        name: f.name || ('势力' + pad2(i + 1)),
        color: f.color || '#888',
        alive: f.alive !== false,
        ai: !!f.ai,
        forceAI: f.forceAI || undefined,      // 玩家点「AI 托管」接管的势力：固定用这套 AI
        aiId: f.aiId || undefined             // 本局分配到的 AI 脚本 id（老存档没有时再从日志兜底解析）
      }));
      this.round = (data.round | 0) || 1;
      this.current = Math.min(Math.max(0, data.current | 0), Math.max(0, this.factions.length - 1));
      this.turnId = data.turnId | 0;
      this.over = !!data.over;
      this.graves = (data.graves || []).map(g => ({ id: g.id | 0, faction: g.faction, round: g.round | 0 }));
      this.stats = (data.stats || []).map(s => ({
        round: s.round | 0,
        cells: (s.cells || []).slice(),
        power: (s.power || []).slice()
      }));
      this.logs = (data.logs || []).map(l => Object.assign(
        { text: String(l.text == null ? '' : l.text), type: l.type || 'sys', kind: l.kind || l.type || 'sys', round: l.round | 0 },
        l));
      this.history = (data.history || []).map(s => {
        if (s.k) {
          return {
            nodes: s.k.map(a => ({ owner: a[0] == null ? null : a[0], building: a[1] || null, soldier: a[2] || 0, acted: !!a[3], treasury: a[4] || 0 })),
            current: s.current, round: s.round, graves: s.graves || [], faction: s.faction, turnId: s.turnId
          };
        }
        return { nodes: s.nodes, current: s.current, round: s.round, graves: s.graves || [], faction: s.faction, turnId: s.turnId };
      });
      if (this.rng && this.rng.setState) this.rng.setState(data.rngState | 0);

      this._recoverAiIdsFromLogs();
      this.recompute();
      return this;
    }

    /** 老存档兼容：旧版没存 AI 脚本 id，这里从战报日志里的 `[AI·<脚本名>] <势力名>：…`
     *  反查每家用的是哪套 AI，尽量补回来；解析不出的保持原样（回退到当前页面的分配结果）。
     *  已经被玩家托管（forceAI）的势力不覆盖。 */
    _recoverAiIdsFromLogs() {
      const scripts = global.AI_SCRIPTS || [];
      if (!scripts.length || !this.logs.length) return;
      const nameToId = new Map(scripts.map(s => [s.name, s.id]));
      const nameToFid = new Map(this.factions.map((f, i) => [f.name, i]));
      const re = /^\[AI·(.+?)\]\s+(.+?)(?:[：:]| 出错)/;
      for (const l of this.logs) {
        const m = re.exec(l.text || '');
        if (!m) continue;
        const aiId = nameToId.get(m[1].trim());
        const fid = nameToFid.get(m[2].trim());
        if (aiId == null || fid == null) continue;
        const f = this.factions[fid];
        if (f && f.ai && !f.forceAI && !f.aiId) f.aiId = aiId;
      }
    }

    /** 记一步历史。faction / turnId 用于限制"只能撤回本回合自己的操作"。
     *  批量拖拽期间（_batch）整笔只压一条：第一次动作前压，之后都跳过。 */
    pushHistory(fid) {
      if (this._batch) {
        if (this._batch.pushed) return;
        this._batch.pushed = true;
      }
      const s = this.snapshot();
      s.faction = fid == null ? this.current : fid;
      s.turnId = this.turnId;
      this.history.push(s);
      if (this.history.length > this.rules.historyLimit) this.history.shift();
    }

    /** 能不能撤回：只允许撤回自己本回合的操作，AI 的动作和跨回合的一律拒绝 */
    canUndo(fid) {
      const s = this.history[this.history.length - 1];
      if (!s) return { ok: false, reason: '没有可撤回的操作' };
      const who = fid == null ? this.current : fid;
      if (s.turnId !== this.turnId) return { ok: false, reason: '只能撤回本回合的操作' };
      if (s.faction !== who) return { ok: false, reason: '只能撤回自己的操作' };
      return { ok: true };
    }

    undo(fid) {
      const chk = this.canUndo(fid);
      if (!chk.ok) {
        this.log('撤回失败：' + chk.reason, 'warn');
        return chk;
      }
      const s = this.history.pop();
      this.nodes.forEach((n, i) => {
        const o = s.nodes[i];
        n.owner = o.owner; n.building = o.building; n.soldier = o.soldier;
        n.acted = o.acted; n.treasury = o.treasury;
      });
      this.current = s.current;
      this.round = s.round;
      this.graves = (s.graves || []).slice();
      this.recompute();
      this.log('已撤回一步', 'sys');
      return { ok: true };
    }

    /* =========================================================
     * 回合
     * ========================================================= */
    beginTurn(silent) {
      // 局面自上次重算以来没被动过就不用再算一遍（recompute 是幂等的，跳过不影响任何结果）
      if (!this.rules.safeSkips || !this._consistent) this.recompute();
      const fid = this.current;
      this.turnId++;   // 新回合：之前的历史不能再撤回
      // 阵亡十字架只保留一轮：轮到这个势力自己行动时清掉
      this.graves = (this.graves || []).filter(gv => gv.faction !== fid);
      const R = this.rules;
      const mine = this.regionsOf(fid);

      let income = 0, spent = 0;

      // 1) 产出：每个节点 1 铜钱，但孤岛（<2 格）不产
      for (const r of mine) {
        if (!r.warehouse) continue;
        if (r.nodes.length < R.incomeMinRegionSize) continue;
        const gain = r.nodes.length * R.nodeIncome;
        r.warehouse.treasury += gain;
        income += gain;
      }

      // 2) 军费
      for (const r of mine) {
        if (!r.warehouse) continue;
        const up = this.upkeepOfRegion(r).upkeep;
        if (!up) continue;
        r.warehouse.treasury -= up;
        spent += up;
      }

      // 3) 破产：铜钱为负 → 该图小兵全灭
      const broke = [];
      for (const r of mine) {
        if (!r.warehouse) continue;
        if (r.warehouse.treasury >= 0) continue;
        broke.push(r);
        if (R.debtWipesSoldiers) {
          let killed = 0;
          const levels = { 1: 0, 2: 0, 3: 0, 4: 0 };
          const spots = [];
          for (const id of r.nodes) {
            if (this.nodes[id].soldier) {
              levels[this.nodes[id].soldier] = (levels[this.nodes[id].soldier] || 0) + 1;
              spots.push(id);
              this.graves.push({ id, faction: fid, round: this.round });   // 留个十字架，下回合自动消失
              this.nodes[id].soldier = 0;
              this.nodes[id].acted = false;
              killed++;
            }
          }
          if (R.resetCopperAfterDebt) r.warehouse.treasury = 0;
          const byLevel = Object.keys(levels).filter(k => levels[k])
            .map(k => `${k}级×${levels[k]}`).join('、');
          this.log(`【${this.factionName(fid)}】图 ${r.key} 破产：${killed} 个兵溃散（${byLevel || '无兵'}）`, 'bad', {
            kind: 'rout', node: r.warehouse.id, x: r.warehouse.x, y: r.warehouse.y,
            faction: fid, killed, levels, spots
          });
        } else {
          this.log(`【${this.factionName(fid)}】图 ${r.key} 拖欠军费`, 'warn',
            { kind: 'debt', faction: fid, node: r.warehouse.id });
        }
      }

      // 收钱、扣军费、溃散都没改变领土形状 → 只把每块图的铜钱读数对齐，不必全图重算
      if (R.safeSkips) {
        for (const r of mine) this._syncCopper(r);
      } else {
        this.recompute();
      }

      // 记一行"这回合开局时各家的格数与兵力"，折线图直接读它（同一回合只记一次）
      this.recordStats();

      // 4) 重置行动标记
      for (const r of this.regionsOf(fid)) {
        for (const id of r.nodes) {
          if (this.nodes[id].soldier) this.nodes[id].acted = false;
        }
      }

      if (!silent) {
        const total = this.regionsOf(fid).reduce((a, r) => a + r.copper, 0);
        this.log(`—— 第 ${this.round} 回合 · ${this.factionName(fid)} —— 收入 +${income} / 军费 -${spent} / 库存 ${total}`, 'turn',
          { kind: 'turn', faction: fid, income, upkeep: spent, stock: total });
      }
      return { income, spent };
    }

    endTurn() {
      if (this.over) return false;
      // 同步版：一口气把中间所有 AI 势力跑完（测试 / 控制台 `end fast` 用）
      const it = this.endTurnSteps();
      let guard = 0;
      while (guard++ < 5000) {
        if (it.next().done) break;
      }
      return true;
    }

    /** 分步版 endTurn：每处理完一个势力就 yield 一次，前端可以据此做节奏控制
     *  （比如每个 AI 行动完停顿 1 秒再轮到下一个）。
     *  yield 出 { faction, ai, phase:'begin'|'done' }：
     *    phase='begin' —— 该势力回合开始、收入已结算、还没行动；
     *    phase='done'  —— 该 AI 已经行动完毕（手操势力不会 yield done）。
     *  整个推进过程仍然只 pushHistory 一次，所以撤回是"一步退回回合开始"。 */
    *endTurnSteps() {
      if (this.over) return;
      this.pushHistory();
      const total = this.factions.length;
      let steps = 0;
      // 最多绕两圈（防呆，正常情况下"一圈走满"就退出了）
      const limit = total * 2 + 4;
      const passed = new Set();          // 这一趟已经行动过的势力：再遇到就说明转完一圈了

      while (steps++ < limit) {
        let next = this.current;
        let found = false;
        for (let i = 0; i < total; i++) {
          next = next + 1;
          if (next >= total) { next = 0; this.round++; this.decayFortresses(); }
          if (this.regionsOf(next).length > 0) { found = true; break; }
        }
        if (!found) break;

        // 一圈走回已经动过的势力 → 这一回合结束，等玩家再点，绝不自己往前推
        //（用 Set 而不是跟 start 比，是为了"起点势力已经被灭"时也能准确收住）
        if (passed.has(next)) return;
        passed.add(next);

        this.current = next;
        this.beginTurn(false);
        yield { faction: next, ai: !!this.factions[next].ai, phase: 'begin' };

        if (!this.factions[next].ai) return;    // 轮到手操势力，停（必须由玩家再点一次）
        this.runAI(next);
        yield { faction: next, ai: true, phase: 'done' };
        if (this.checkVictory()) return;        // 打完了就停
      }

      this.checkVictory();
    }

    /** 简单胜负判定：只剩一个势力 */
    checkVictory() {
      if (this.over) return true;
      const alive = this.factions.filter(f => f.alive);
      if (alive.length === 1 && this.factions.length > 1) {
        this.over = true;
        this.log(`【${alive[0].name}】统一了全图！`, 'turn', { kind: 'win', faction: alive[0].id });
        return true;
      }
      return false;
    }

    /** 让 AI 跑一个回合（出错也不影响主流程）
     *  混合模式下，每个势力用到的 AIPlayer 类由 AILoader 决定（fid 固定分配）。 */
    runAI(fid) {
      const L = global.AILoader;
      const f = this.factions[fid];
      // 托管绑定（forceAI）优先；否则用存档/本局分配的 aiId，都没有再回退 loader 的当前分配
      const bound = (f && (f.forceAI || f.aiId)) || undefined;
      const Cls = (L && L.classFor && L.classFor(fid, bound)) || global.AIPlayer;
      if (!Cls) return null;
      const tag = (L && L.nameFor && L.nameFor(fid, bound)) || 'AI';
      try {
        const ai = new Cls(this, fid);
        const res = ai.playTurn();
        if (res && res.summary) this.log(`[AI·${tag}] ${this.factionName(fid)}：${res.summary}`, 'ai');
        return res;
      } catch (e) {
        this.log(`[AI·${tag}] ${this.factionName(fid)} 出错：${e.message}`, 'bad');
        return null;
      }
    }

    /* =========================================================
     * 行动：移动 / 招募 / 建堡垒
     *
     * 调遣规则（按"图"为单位，而不是按格子）：
     *   一个小兵可以
     *     1) 在**当前「图」内部**任意空格之间调遣（无视警戒，己方领土）；
     *     2) 进攻当前「图」的**任意一个相邻节点**（即图的边缘之外的格子），
     *        要求目标警戒 < 自身等级。
     *   注意：不是"只能打自己周围八格"，是一整个「图」的边界都能打。
     * ========================================================= */

    /** 该节点是否紧邻某个「图」（图的边界外侧） */
    isFrontierOf(region, nodeId) {
      if (!region) return false;
      if (region.nodes.indexOf(nodeId) >= 0) return false;
      for (const nb of this.graph.neighbors(nodeId)) {
        if (region.nodes.indexOf(nb) >= 0) return true;
      }
      return false;
    }

    /** 某小兵本回合所有合法落点（渲染高亮 / AI 都走这个接口） */
    targetsFor(from) {
      const out = [];
      const s = this.nodes[from];
      if (!s || !s.soldier || s.acted) return out;
      const r = this.regionOf(from);
      if (!r || r.faction !== s.owner) return out;

      // 1) 图内空格：自由调遣
      for (const id of r.nodes) {
        const t = this.nodes[id];
        if (t.soldier || t.building) continue;
        out.push(id);
      }

      // 2) 图的所有相邻节点：按警戒判定能否打下来
      const seen = new Set(r.nodes);
      const cand = [];
      for (const id of r.nodes) {
        for (const nb of this.graph.neighbors(id)) {
          if (seen.has(nb)) continue;
          seen.add(nb);
          cand.push(nb);
        }
      }
      for (const id of cand) {
        if (this.alertAt(id) < s.soldier) out.push(id);
      }
      return out;
    }

    canMove(from, to) {
      const s = this.nodes[from], t = this.nodes[to];
      if (!s || !t) return { ok: false, reason: '节点不存在' };
      if (from === to) return { ok: false, reason: '小兵已经在这里' };
      if (!s.soldier) return { ok: false, reason: '该节点没有小兵' };
      if (s.acted) return { ok: false, reason: '该小兵本回合已行动' };
      if (s.soldier > this.rules.maxLevel) return { ok: false, reason: '等级异常' };

      const r = this.regionOf(from);
      if (!r || r.faction !== s.owner) return { ok: false, reason: '该小兵不在有效的「图」上' };

      // 1) 图内调遣
      if (r.nodes.indexOf(to) >= 0) {
        if (t.soldier) return { ok: false, reason: '己方节点已有小兵' };
        if (t.building) return { ok: false, reason: '仓库/堡垒节点禁止驻军' };
        return { ok: true, kind: 'move' };
      }

      // 2) 跨出图界：必须是本图的相邻节点
      if (!this.isFrontierOf(r, to)) {
        return { ok: false, reason: '目标既不在此「图」内，也不与它相邻' };
      }

      const atk = this.alertAt(to);
      if (atk >= s.soldier) {
        return { ok: false, reason: `目标警戒 ${atk} ≥ 小兵等级 ${s.soldier}` };
      }
      return { ok: true, kind: t.soldier ? 'attack' : 'occupy', alert: atk };
    }

    move(from, to) {
      const chk = this.canMove(from, to);
      if (!chk.ok) return chk;

      const s = this.nodes[from], t = this.nodes[to];
      this.pushHistory(s.owner);
      const lvl = s.soldier;
      const fromName = this.factionName(s.owner);
      const toName = t.owner === NEUTRAL ? '无主' : this.factionName(t.owner);
      const victim = t.owner;
      let killedLevel = 0, brokeWarehouse = false, lostCopper = 0;

      if (chk.kind === 'move') {
        this.log(`${fromName} 调遣：(${s.x},${s.y}) → (${t.x},${t.y})`, 'info', {
          kind: 'move', node: to, x: t.x, y: t.y, fromNode: from, by: s.owner, level: lvl
        });
      } else {
        // 跨出图界的进攻/占领：一条主记录，细节（拆仓、破垒、击杀）另记
        this.log(`${fromName} 进攻 ${toName} 的 (${t.x},${t.y})：${lvl} 级兵破警戒 ${chk.alert}`, 'war', {
          kind: 'attack', node: to, x: t.x, y: t.y, fromNode: from, by: s.owner,
          against: victim, level: lvl, alert: chk.alert, took: !t.soldier
        });

        if (t.building === 'warehouse') {
          brokeWarehouse = true;
          lostCopper = t.treasury;
          this.log(`${fromName} 摧毁了 ${toName} 的仓库（${t.x},${t.y}）：${lostCopper} 铜钱蒸发`, 'war', {
            kind: 'warehouse', node: to, x: t.x, y: t.y, by: s.owner, against: victim, copper: lostCopper
          });
          t.building = null; t.treasury = 0;
        } else if (t.building === 'fortress') {
          this.log(`${fromName} 摧毁了 ${toName} 的堡垒（${t.x},${t.y}）`, 'war', {
            kind: 'fortress', node: to, x: t.x, y: t.y, by: s.owner, against: victim
          });
          t.building = null;
          if (this.onEvent) this.onEvent({ type: 'fortress', faction: s.owner });   // 堡垒被拆音效钩子
        }
        if (t.soldier) {
          killedLevel = t.soldier;
          this.log(`${fromName} 击杀了 ${toName} 的 ${killedLevel} 级小兵（${t.x},${t.y}）`, 'war', {
            kind: 'kill', node: to, x: t.x, y: t.y, by: s.owner, against: victim, level: killedLevel
          });
          t.soldier = 0;
        }
      }

      t.owner = s.owner;
      t.soldier = lvl;
      // 图内调遣不消耗行动（可以反复挪），跨图进攻才消耗这一回合的行动
      t.acted = chk.kind === 'move' ? false : true;
      s.soldier = 0;
      s.acted = false;

      if (this.onEvent) {
        this.onEvent({ type: 'arrive', faction: t.owner, kind: chk.kind });
        if (brokeWarehouse) this.onEvent({ type: 'warehouse', faction: t.owner });
        if (killedLevel) this.onEvent({ type: 'kill', faction: t.owner, level: killedLevel });
      }

      if (chk.kind === 'move' && this.rules.safeSkips) {
        // 图内调遣：只是两个格子的兵换了位置，领土形状没变 → 不用重算整张图
        this._syncCopper(this.regionOfFaction(to));
        // 和目标格上的十字架处理保持一致（有兵踩上来就消失）
        if (this.graves.length) this.graves = this.graves.filter(gv => gv.id !== to);
      } else {
        this.recompute();   // 跨图进攻会改归属，这里会顺带报出"图被切断 / 连成一片"
      }
      return { ok: true };
    }

    canRecruit(nodeId, level, fid) {
      fid = fid == null ? this.current : fid;
      const n = this.nodes[nodeId];
      if (!n) return { ok: false, reason: '节点不存在' };
      if (n.owner !== fid) return { ok: false, reason: '不是本势力领土' };
      if (n.soldier) return { ok: false, reason: '该节点已有小兵' };
      if (n.building) return { ok: false, reason: '建筑节点禁止驻军' };
      if (level < 1 || level > this.rules.maxLevel) return { ok: false, reason: '等级越界' };
      const r = this.regionOfFaction(nodeId);
      if (!r) return { ok: false, reason: '该节点不属于任何「图」' };
      if (!r.warehouse) return { ok: false, reason: '该「图」还没有仓库' };

      const cost = this.rules.recruitCost[level];
      if (r.copper < cost) return { ok: false, reason: `铜钱不足（需 ${cost}，有 ${r.copper}）` };
      return { ok: true, cost };
    }

    recruit(nodeId, level, fid) {
      const chk = this.canRecruit(nodeId, level, fid);
      if (!chk.ok) return chk;
      this.pushHistory(fid);
      const r = this.regionOfFaction(nodeId);
      r.warehouse.treasury -= chk.cost;
      const n = this.nodes[nodeId];
      n.soldier = level;
      n.acted = !this.rules.newUnitsCanAct;
      if (this.onEvent) this.onEvent({ type: 'recruit', faction: n.owner, level });
      this.log(`${this.factionName(n.owner)} 在 (${n.x},${n.y}) 招募 ${level} 级小兵（-${chk.cost}）`, 'info', {
        kind: 'recruit', node: nodeId, x: n.x, y: n.y, faction: n.owner, level, cost: chk.cost
      });
      // 招募不改变领土形状（能招募的格本来就没有建筑、且所在图 >= 2 格），只需对齐铜钱
      if (this.rules.safeSkips) {
        this._syncCopper(r);
        // 这一格原来若有十字架，recompute 会清掉；这里做同样的事
        if (this.graves.length) this.graves = this.graves.filter(gv => gv.id !== nodeId);
      } else {
        this.recompute();
      }
      return { ok: true };
    }

    /* =========================================================
     * 批量调遣（鼠标划过一片格子，挨个派 1 级兵过去）
     *
     *   · 只用 1 级兵；一个格子上没有现成的 1 级兵，就当场招一个（花钱）
     *   · 从哪一格开始拖都行，兵源看目标旁边是哪块自己的「图」
     *   · 每个动作照样走 move / recruit，规则判定、战报、音效都不绕过
     *   · 整笔拖拽只压一条历史 —— 撤回一次全还原
     * ========================================================= */
    batchStart(fid, anchorId) {
      this._batch = {
        fid: fid == null ? this.current : fid,
        home: anchorId == null ? null : anchorId,
        pushed: false,
        count: 0,
        used: new Set()      // 这一笔里已经派过兵的格子（别把同一个兵来回挪）
      };
      return this._batch;
    }

    batchActive() { return !!this._batch; }

    /** 结束一笔批量。返回这次成功了几格。 */
    batchEnd() {
      const b = this._batch;
      this._batch = null;
      if (!b) return 0;
      if (b.count) {
        this.log(`批量调遣 ${b.count} 次`, 'sys', { kind: 'batch', faction: b.fid, count: b.count });
      }
      return b.count;
    }

    /** 往这一格派一个 1 级兵（不改就返回原因，改了返回 {ok:true, how}）
     *
     * 兵源不再看"你从哪一格开始拖"，而是看目标旁边是哪块自己的「图」——
     * 反正 1 级兵只能从相邻格打出去，能出兵的就那么几块。
     * 现成的兵用完了就现招（花钱），这两步在一笔里连着做，不用分两次拖。
     */
    batchCell(targetId) {
      const b = this._batch;
      if (!b) return { ok: false, reason: '没有开始批量操作' };
      const fid = b.fid;
      const t = this.nodes[targetId];
      if (!t) return { ok: false, reason: '节点不存在' };
      if (t.soldier || t.building) return { ok: false, reason: '这格放不下小兵' };

      // 跨图的目标：1 级兵只能吃警戒 0 的格子，先挡掉白费功夫的
      const foreign = t.owner !== fid;
      if (foreign && this.alertAt(targetId) >= 1) return { ok: false, reason: '警戒太高，1 级兵打不动' };

      const regions = this._sourceRegions(fid, targetId);
      if (!regions.length) return { ok: false, reason: '这里没有能出兵的图' };

      // ① 现成的 1 级兵（这一笔里还没派过的），兵在图里任何位置都能直接出手
      for (const r of regions) {
        for (const from of this._lvl1Of(r)) {
          if (from === targetId) continue;
          if (!this.move(from, targetId).ok) continue;
          b.used.add(from); b.used.add(targetId);
          b.count++;
          return { ok: true, how: 'move', from };
        }
      }

      // ② 没兵了 → 现招一个。招在哪里都行：图内任意格，只要这块图挨着目标，招完直接打过去
      if (!foreign) {
        if (this.recruit(targetId, 1, fid).ok) {
          b.used.add(targetId); b.count++;
          return { ok: true, how: 'recruit' };
        }
        return { ok: false, reason: '招不出 1 级兵（钱不够或这块图没仓库）' };
      }
      let why = '没有可派的 1 级兵';
      for (const r of regions) {
        for (const id of this._emptyCells(r)) {
          const rc = this.recruit(id, 1, fid);
          if (!rc.ok) { why = rc.reason; continue; }
          if (!this.move(id, targetId).ok) { why = '招出来了，但这块图挨不到目标'; continue; }
          b.used.add(id); b.used.add(targetId);
          b.count++;
          return { ok: true, how: 'recruit', from: id };
        }
      }
      return { ok: false, reason: why };
    }

    /** 这块图里能落兵的空格（没兵、没建筑、自己的） */
    _emptyCells(r) {
      const out = [];
      for (const id of r.nodes) {
        const n = this.nodes[id];
        if (n.owner !== r.faction || n.soldier || n.building) continue;
        out.push(id);
      }
      return out;
    }

    /** 谁能往这一格出兵：目标自己所在的图，或与它相邻的自己的图。
     *  1 级兵只能从相邻格打出去，所以能出兵的就这几块；有现成 1 级兵的排前面。
     */
    _sourceRegions(fid, targetId) {
      const out = [], seen = new Set();
      const push = (nodeId) => {
        const n = this.nodes[nodeId];
        if (!n || n.owner !== fid) return;
        const r = this.regionOfFaction(nodeId);
        if (!r || r.faction !== fid || seen.has(r.key)) return;
        seen.add(r.key);
        out.push(r);
      };
      push(targetId);
      for (const nb of this.graph.neighbors(targetId)) push(nb);
      out.sort((a, b2) => this._lvl1Of(b2).length - this._lvl1Of(a).length);
      return out;
    }

    /** 这一块图里"还能动、这一笔还没派过"的 1 级兵 */
    _lvl1Of(r) {
      const out = [];
      if (!r) return out;
      const used = (this._batch && this._batch.used) || null;
      for (const id of r.nodes) {
        const n = this.nodes[id];
        if (n.soldier !== 1 || n.acted) continue;
        if (used && used.has(id)) continue;
        out.push(id);
      }
      return out;
    }

    canBuild(nodeId, fid) {
      fid = fid == null ? this.current : fid;
      const n = this.nodes[nodeId];
      if (!n) return { ok: false, reason: '节点不存在' };
      if (n.owner !== fid) return { ok: false, reason: '不是本势力领土' };
      if (n.soldier) return { ok: false, reason: '该节点有小兵，无法施工' };
      if (n.building) return { ok: false, reason: '该节点已有建筑' };
      const r = this.regionOfFaction(nodeId);
      if (!r) return { ok: false, reason: '该节点不属于任何「图」' };
      if (!r.warehouse) return { ok: false, reason: '该「图」还没有仓库' };
      if (r.copper < this.rules.fortressCost) return { ok: false, reason: `铜钱不足（需 ${this.rules.fortressCost}）` };
      return { ok: true, cost: this.rules.fortressCost };
    }

    buildFortress(nodeId, fid) {
      const chk = this.canBuild(nodeId, fid);
      if (!chk.ok) return chk;
      this.pushHistory(fid);
      const r = this.regionOfFaction(nodeId);
      r.warehouse.treasury -= chk.cost;
      this.nodes[nodeId].building = 'fortress';
      this.log(`${this.factionName(fid)} 在 (${this.nodes[nodeId].x},${this.nodes[nodeId].y}) 建成堡垒（-${chk.cost}）`, 'info', {
        kind: 'build', node: nodeId, x: this.nodes[nodeId].x, y: this.nodes[nodeId].y, faction: fid, cost: chk.cost
      });
      if (this.onEvent) this.onEvent({ type: 'build', faction: fid });   // 建堡垒音效钩子
      // 建堡垒同样不改变领土形状，只影响警戒（警戒是即算的）
      if (this.rules.safeSkips) this._syncCopper(r);
      else this.recompute();
      return { ok: true };
    }

    /** 每回合开始：所有堡垒各掷一次骰子，有 rules.fortressDecay（默认 0.03）的概率年久失修塌掉。
     *  用 game.rng 掷，所以同一个种子 + 同一串操作 → 塌的是同一批（存档/复现都对得上）。 */
    decayFortresses() {
      const p = this.rules.fortressDecay;
      if (!p || p <= 0) return 0;
      let lost = 0;
      for (const n of this.nodes) {
        if (n.building !== 'fortress') continue;
        if (this.rng() >= p) continue;
        n.building = null;
        lost++;
        this.log(`【${this.factionName(n.owner)}】(${n.x},${n.y}) 的堡垒年久失修，塌了`, 'warn', {
          kind: 'decay', node: n.id, x: n.x, y: n.y, faction: n.owner, chance: p
        });
      }
      // 堡垒只影响警戒，而警戒是即算的；但个别快路径会缓存，标脏最省事
      if (lost) this._invalidate();
      return lost;
    }

    /* =========================================================
     * 日志
     * ========================================================= */
    /** 记一条日志。text 是给人看的整句，type 决定配色，data 里放结构化字段
     *  （kind / node / x / y / by / against / level / copper …）供筛选和存档使用。 */
    log(text, type, data) {
      const entry = {
        text,
        type: type || 'info',
        kind: (data && data.kind) || type || 'info',
        round: this.round,
        faction: this.current
      };
      if (data) {
        for (const k in data) if (k !== 'kind' && data[k] !== undefined) entry[k] = data[k];
      }
      this.logs.push(entry);
      // logLimit = 0 → 不限条数（全部留着，可整份导出成 txt）
      const cap = this.cfg.rules.logLimit || 0;
      if (cap > 0 && this.logs.length > cap) this.logs.splice(0, this.logs.length - cap);
      if (this.onLog) this.onLog(entry);
    }

    /** 只保留最近 n 条（存档时用不到，但导出成文本时有用） */
    recentLogs(n) { return this.logs.slice(-(n || 200)); }
  }

  global.Game = Game;
  global.RNG = { mulberry32 };
})(typeof window !== 'undefined' ? window : globalThis);