/* ============================================================
 * ai-复古版.js —— 势力 AI（按《Slay 最高难度 AI 实现规格》映射复刻）
 *
 * 移植到"任意无向图 + 无树/岩石/野兵/主城"版本（规格第 10 节）：
 *   · 邻居用邻接表；树(3)/岩石(4)/野兵(9)/主城(5) 相关分支直接省略。
 *   · 骨架保留（规格第 10 节强调不要动）：
 *       - 招兵从高到低试，第一条通过资金/军费校验的等级即定案；
 *       - 没有支撑点的孤立平地，不砸钱招兵（规格 6.1 末 -9999 短路）；
 *       - 动手前对每块图做招兵需求 / 防守缺口判断，不盲目堆兵。
 *
 * 本项目与原版的对应关系：
 *   · 兵等级 1..4，造价 10/20/30/40，军费 2/6/18/54（与文档 WAGE 一致）；
 *   · 没有"手里兵 / 合并点数"，招兵 = recruit 花钱造一个新兵；
 *   · 没有主城，财务记在仓库上；行动结束后用余钱修堡垒（规格第 9 节）。
 *
 * AI 只调用 Game 的公共接口 targetsFor / canMove / move / recruit / buildFortress，不碰规则。
 * ============================================================ */
(function (global) {
  'use strict';

  class AIPlayer {
    constructor(game, fid) {
      this.game = game;
      this.fid = fid;
      this.cfg = game.cfg;
      this.R = game.rules;
      this.w = (this.cfg.ai && this.cfg.ai.weights) || {};
      this.stats = { recruit: 0, move: 0, attack: 0, cut: 0, kill: 0, build: 0 };
      this._strengthCache = null;
      this._splitCache = new Map();
      // 招兵/修堡后仓库至少留这么多铜钱（保留现金）。沿用全局 ai.reserve，不抬高护栏，
      // 否则开局 10 铜钱连 1 级兵（10）都招不出，兵出不去、地盘扩张不了。
      this.reserve = (this.cfg.ai && this.cfg.ai.reserve) || 1;
    }

    W(k) { const v = this.w[k]; return v == null ? 0 : v; }

    /** 打仓库的价值系数：空仓 floor 倍，攒到 warehouseCopperRef 铜钱到 1.0 */
    warehouseMul(t) {
      const ref = this.W('warehouseCopperRef') || 1;
      const floor = this.W('warehouseFloor');
      const copper = Math.max(0, (t && t.treasury) || 0);
      return floor + Math.min(1, copper / ref) * (1 - floor);
    }

    /* ---------------- 主流程 ---------------- */
    playTurn() {
      if (!this.game.regionsOf(this.fid).length) return { summary: '无领土' };
      this.recruitPhase();
      this.attackPhase();
      this.fortressPhase();

      const s = this.stats, out = [];
      if (s.recruit) out.push('招募' + s.recruit);
      if (s.attack) out.push('进攻' + s.attack);
      if (s.move) out.push('调遣' + s.move);
      if (s.kill) out.push('歼兵' + s.kill);
      if (s.cut) out.push('切断' + s.cut);
      if (s.build) out.push('筑堡' + s.build);
      return { summary: out.length ? out.join(' · ') : '按兵不动', stats: s };
    }

    /* ================= 招兵阶段（规格 5：方案校验 + 保留现金罚分） ================= */

    /** 这块图这回合想补几个兵、需要几级：
     *  need —— 还想补几个（0 = 按兵不动，省军费）
     *  minLevel —— 啃硬目标至少要几级（1 = 没硬目标） */
    demandOf(r) {
      const g = this.game;
      const cnt = g.upkeepOfRegion(r);
      let myMax = 0, idle = 0;
      for (const id of r.nodes) {
        const s = g.nodes[id].soldier;
        if (s) { myMax = Math.max(myMax, s); if (!g.nodes[id].acted) idle++; }
      }

      const frontier = new Set();
      for (const id of r.nodes) {
        for (const nb of g.graph.neighbors(id)) {
          if (g.nodes[nb].owner !== this.fid) frontier.add(nb);
        }
      }
      if (!frontier.size) return { need: 0, minLevel: 1 };

      let takeable = 0, needLevel = 1;
      for (const t of frontier) {
        const a = g.alertAt(t);
        if (a < myMax) takeable++;
        else needLevel = Math.max(needLevel, Math.min(this.R.maxLevel, a + 1));
      }

      let need = 0, wantMinLevel = 1;
      if (takeable > idle) need += Math.min(2, takeable - idle);   // 有活干没人干：补进攻兵
      else if (myMax > 0 && needLevel > myMax) { need += 1; wantMinLevel = needLevel; }
      if (!cnt.soldiers) need = Math.max(need, 1);

      let exposed = 0;
      for (const id of this.frontierFacing(r)) {
        const threat = this.enemyPowerAt(id);
        if (threat && g.alertAt(id) < threat) exposed++;
      }
      need += Math.min(2, exposed);

      return { need: Math.max(0, need), minLevel: wantMinLevel };
    }

    recruitPhase() {
      const g = this.game;
      const maxPer = (this.cfg.ai && this.cfg.ai.maxRecruitsPerRegion) || 4;
      for (const r of g.regionsOf(this.fid)) {
        if (!r.warehouse) continue;
        const dem = this.demandOf(r);
        if (!dem.need) continue;
        const cap = Math.max(2, Math.ceil(r.nodes.length / 2));
        let got = 0;
        for (let k = 0; k < maxPer && got < dem.need; k++) {
          if (g.upkeepOfRegion(r).soldiers >= cap) break;
          const lvl = this.pickLevel(r, dem.minLevel);
          if (!lvl) break;
          const spot = this.pickSpot(r, lvl);
          if (spot == null) break;
          const res = g.recruit(spot, lvl);
          if (!res.ok) break;
          this.stats.recruit++;
          got++;
          if (this.cfg.ai && this.cfg.ai.verbose) {
            g.log(`  AI 在 #${spot} 招募 ${lvl} 级兵（需求 ${dem.need}，硬目标需 ${dem.minLevel} 级）`, 'ai');
          }
        }
      }
    }

    /** 选等级：从高到低试，第一条通过"造价 + 军费"校验的即定案。
     *  1 级兵数量受收入预算约束，满了之后自然逼出 2 级（主力破局兵），不堆一堆低级兵。 */
    pickLevel(r, minLevel) {
      const g = this.game, R = this.R;
      const c = g.soldierCounts(r);
      const income = r.nodes.length >= R.incomeMinRegionSize ? r.nodes.length * R.nodeIncome : 0;
      const up = g.upkeepOfRegion(r).upkeep;
      const treasury = r.warehouse.treasury;
      const share = (this.cfg.ai && this.cfg.ai.infantryShare) || 0.7;
      const maxL1 = Math.max(1, Math.floor((income * share) / R.upkeep[1]));
      const runway = (this.cfg.ai && this.cfg.ai.runwayTurns) || 3;
      const low = Math.max(1, minLevel || 1);
      // 没硬目标（minLevel 还是 1）最多招到 2 级；要啃硬目标时才放开到最高级
      const top = low > 1 ? R.maxLevel : Math.min(2, R.maxLevel);

      for (let lvl = top; lvl >= low; lvl--) {
        if (lvl === 1 && (c[1] || 0) >= maxL1) continue;              // 1 级兵预算已用满
        const cost = R.recruitCost[lvl];
        const u = R.upkeep[lvl];
        if (cost > treasury - this.reserve) continue;
        const left = treasury - cost;
        const sustainable = left + income - (up + u) >= 0;          // 军费可持续
        const richEnough = left >= (up + u) * runway;               // 余粮够烧几轮 → 军费账作废
        if (!sustainable && !richEnough) continue;
        return lvl;
      }
      return 0;
    }

    /** 选落脚点：优先罩住"缺警戒的前线格"，其次躲在己方警戒里，被己方包围加分、少贴敌人。 */
    pickSpot(r, lvl) {
      const g = this.game;
      const facing = this.frontierFacing(r);
      let best = null, bestScore = -Infinity;
      for (const id of r.nodes) {
        const n = g.nodes[id];
        if (n.soldier || n.building) continue;
        const prot = this.protectionFrom(id);
        const ownAdj = this.ownAdjacency(id);
        const enemyAdj = this.enemyAdjacency(id);
        const cover = this.coverageGain(r, id, Math.max(1, lvl), facing);
        const score = prot * this.W('protection')
          + cover * this.W('coverGain')
          + ownAdj * this.W('positionOwnAdj')
          - enemyAdj * 1.5;
        if (score > bestScore) { bestScore = score; best = id; }
      }
      return best;
    }

    /* ================= 动兵阶段（规格 4 / 6.2：全局最优 · 每步重扫） ================= */

    attackPhase() {
      const g = this.game;
      const ids = g.nodes
        .filter(n => n.owner === this.fid && n.soldier && !n.acted)
        // 从低级到高级动：小兵先捡空地/软柿子，硬目标留给高级兵
        .sort((a, b) => a.soldier - b.soldier)
        .map(n => n.id);

      this._splitCache.clear();
      let guard = 0;

      for (const id of ids) {
        if (guard++ > 200) break;
        const n = g.nodes[id];
        if (!n.soldier || n.acted || n.owner !== this.fid) continue;

        const pick = this.bestAction(id);
        if (!pick || pick.id == null) continue;

        const res = g.move(id, pick.id);
        if (!res.ok) continue;

        if (pick.meta.internal) this.stats.move++;
        else {
          this.stats.attack++;
          if (pick.meta.kill) this.stats.kill += pick.meta.kill;
          if (pick.meta.cut) this.stats.cut += pick.meta.cut;
        }
        this._splitCache.clear();   // 局面变了，缓存作废
      }
    }

    /** 比较"原地不动"和所有可行动作，返回最优。
     *  带原地不动基准 + 收益门槛：避免兵在自己图的空格之间反复横跳出不去。 */
    bestAction(soldierId) {
      const g = this.game;
      const cur = this.scorePosition(soldierId);
      let best = { id: null, score: cur, meta: { internal: true } };
      const region = g.regionOf(soldierId);

      for (const t of g.targetsFor(soldierId)) {
        const internal = !!(region && region.nodes.indexOf(t) >= 0);
        let sc, meta;
        if (internal) {
          sc = this.evalOwn(soldierId, t);
          meta = { internal: true };
        } else {
          const ev = this.evaluateTarget(soldierId, t);
          sc = ev.score; meta = ev.meta;
        }
        if (sc > best.score) best = { id: t, score: sc, meta };
      }

      if (best.id != null && best.score - cur < this.W('minMoveGain')) {
        return { id: null, score: cur, meta: { internal: true } };
      }
      return best;
    }

    /* ================= 阶段四：修堡垒（规格第 9 节：余钱换成堡垒） ================= */

    fortressPhase() {
      const g = this.game;
      const maxPer = (this.cfg.ai && this.cfg.ai.fortressPerTurn) || 2;
      let built = 0;

      for (let k = 0; k < maxPer; k++) {
        let best = null, bestScore = -Infinity;
        let bestNear = null, bestNearScore = -Infinity;
        for (const r of g.regionsOf(this.fid)) {
          if (!r.warehouse) continue;
          if (r.nodes.length < 3) continue;
          if (!this.canAffordFortress(r)) continue;
          for (const id of r.nodes) {
            const n = g.nodes[id];
            if (n.soldier || n.building) continue;
            const foe = this.enemyEdges(id), near = this.nearEdges(id);
            if (!foe && !near) continue;
            const own = this.ownAdjacency(id);
            if (foe) {
              const sc = foe * 10 + own;
              if (sc > bestScore) { bestScore = sc; best = id; }
            } else {
              const sc = near * 2 + own;
              if (sc > bestNearScore) { bestNearScore = sc; bestNear = id; }
            }
          }
        }
        if (best == null) best = bestNear;
        if (best == null) break;
        const res = g.buildFortress(best, this.fid);
        if (!res.ok) break;
        built++;
        if (this.cfg.ai && this.cfg.ai.verbose) {
          g.log(`  AI 在 #${best} 修堡垒（敌边 ${this.enemyEdges(best)}·隔一格 ${this.nearEdges(best)}）`, 'ai');
        }
      }
      this.stats.build = built;
      return built;
    }

    /** 几条边直接通向敌国领土（对面是别家 ≥2 格的图） */
    enemyEdges(id) {
      const g = this.game, minSize = this.R.incomeMinRegionSize || 2;
      let c = 0;
      for (const nb of g.graph.neighbors(id)) {
        const x = g.nodes[nb];
        if (x.owner == null || x.owner === this.fid) continue;
        const r = g.regionOf(nb);
        if (!r || r.nodes.length < minSize) continue;
        c++;
      }
      return c;
    }

    /** 隔一格接敌：先走一步自己的地，再一步踩到敌人的地 */
    nearEdges(id) {
      const g = this.game, minSize = this.R.incomeMinRegionSize || 2;
      const hostile = (nid) => {
        const x = g.nodes[nid];
        if (x.owner == null || x.owner === this.fid) return false;
        const r = g.regionOf(nid);
        return !!r && r.nodes.length >= minSize;
      };
      const seen = new Set([id]);
      let c = 0;
      for (const nb of g.graph.neighbors(id)) {
        seen.add(nb);
        if (hostile(nb)) continue;
        if (g.nodes[nb].owner !== this.fid) continue;
        for (const nb2 of g.graph.neighbors(nb)) {
          if (seen.has(nb2)) continue;
          if (hostile(nb2)) c++;
        }
      }
      return c;
    }

    /** 这块图现在修一座堡垒会不会把军费账拖崩。
     *  招兵优先：修完堡后仓库还得留够一个 1 级兵造价 + 当前一轮军费，剩下的才是"余钱"可以砌墙，
     *  避免现金全砸成堡垒、攒不出升级兵的钱，导致兵一直停在低级、啃不动前线。 */
    canAffordFortress(r) {
      const g = this.game, R = this.R;
      const cost = R.fortressCost;
      const treasury = r.warehouse ? r.warehouse.treasury : 0;
      const income = r.nodes.length >= R.incomeMinRegionSize ? r.nodes.length * R.nodeIncome : 0;
      const up = g.upkeepOfRegion(r).upkeep;
      const keep = (R.recruitCost[1] || 10) + up;             // 留一个兵 + 一轮军费的招兵储备
      if (treasury - cost < keep) return false;
      const left = treasury - cost;
      const runway = (this.cfg.ai && this.cfg.ai.runwayTurns) || 3;
      if (left >= up * runway) return true;
      return left + income - up >= 0;
    }

    /** 通道 A：己方格内部调遣（规格 6.1）。无支撑点的孤立平地直接否掉。 */
    evalOwn(soldierId, targetId) {
      const g = this.game;
      // 邻格有己方支撑点才考虑（6.1 末：孤立平地不砸钱/不空挪）
      if (this.supportNeighbors(targetId) === 0) return -9999;
      let sc = this.scorePosition(targetId) * 0.6;
      // 支撑点邻格：等级不高于当前兵级 +4，否则 +1
      const k = g.nodes[soldierId].soldier;
      for (const nb of g.graph.neighbors(targetId)) {
        if (!this.isSupporting(nb)) continue;
        const lv = this.supportLevel(nb);
        sc += lv <= k ? 4 : 1;
      }
      return sc;
    }

    /** 通道 B：进攻别人的地 / 中立格。
     *  打分以经典基线的活跃框架为底（占地 / 歼兵 / 破仓 / 截断 / 强敌主动），
     *  叠加规格量表的弱敌档与推进支撑分；不做"打不动就 -250"的重罚，避免兵缩在家里不敢出门。 */
    evaluateTarget(soldierId, targetId) {
      const g = this.game, t = g.nodes[targetId];
      const s = g.nodes[soldierId];
      const meta = { internal: false, kill: 0, cut: 0, wh: false };

      let sc = this.W('take');
      sc += this.ownAdjacency(targetId) * this.W('ownAdjacency');

      const threat = t.owner === null ? 1 : this.threatFactor(t.owner);

      if (t.soldier) {                                          // 消灭有生力量
        meta.kill = t.soldier;
        sc += this.W('killSoldier') * t.soldier * threat;
      }
      if (t.building === 'warehouse') {                         // 打仓库：钱蒸发 + 断图
        meta.wh = true;
        meta.whMul = this.warehouseMul(t);
        sc += this.W('warehouse') * threat * meta.whMul;
      } else if (t.building === 'fortress') {
        sc += this.W('killSoldier') * 2 * threat;
      }

      if (t.owner !== null) {
        const cut = this.wouldSplit(targetId);                   // 截断领土
        if (cut) { meta.cut = cut; sc += this.W('cutRegion') * cut; }
        sc += this.W('strongEnemy') * threat;

        // 规格 6.2⑧ 欺负弱者：对方地盘比我小多少，按档位加
        const mine = this.territoryCount(this.fid), theirs = this.territoryCount(t.owner);
        if (theirs * 4 < mine) sc += 20;
        else if (theirs * 2 < mine) sc += 10;
        else if (theirs < mine) sc += 5;
      }

      sc += this.scorePosition(targetId) * 0.6;                  // 落地后的保护
      sc += (s.soldier - 1) * 0.5;                              // 高级兵多做点事

      // 高级兵别去捡空地
      if (!t.soldier && !t.building && g.alertAt(targetId) === 0) {
        sc -= this.W('gruntPenalty') * (s.soldier - 1);
      }
      // 低级兵已经很安全，就别为鸡毛蒜皮离开警戒区
      if (s.soldier <= 2) {
        const curProt = this.protectionFrom(soldierId);
        const newProt = this.protectionFrom(targetId);
        if (curProt >= s.soldier && newProt < curProt) {
          sc -= this.W('leaveProtection') * (curProt - newProt);
        }
      }

      // 规格 6.2⑨ 打下来之后还能继续往前推的支撑格 +8
      let push = 0;
      for (const nb of g.graph.neighbors(targetId)) if (this.isSupporting(nb)) push++;
      if (push > 0) sc += 8;

      return { score: sc, meta };
    }

    /** 邻格是否有己方仓库（类比规格里"相邻己方堡垒"） */
    ownWarehouseAdj(id) {
      for (const nb of this.game.graph.neighbors(id)) {
        const x = this.game.nodes[nb];
        if (x.owner === this.fid && x.building === 'warehouse') return true;
      }
      return false;
    }

    /* ================= 评估工具 ================= */

    ownAdjacency(id) {
      let c = 0;
      for (const nb of this.game.graph.neighbors(id)) {
        if (this.game.nodes[nb].owner === this.fid) c++;
      }
      return c;
    }

    enemyAdjacency(id) {
      const g = this.game;
      let c = 0;
      for (const nb of g.graph.neighbors(id)) {
        const o = g.nodes[nb].owner;
        if (o !== null && o !== this.fid) c++;
      }
      return c;
    }

    /** 这一格能否作为支撑点：己方且上面有兵或建筑 */
    isSupporting(id) {
      const x = this.game.nodes[id];
      return x.owner === this.fid && (x.soldier || x.building);
    }

    /** 邻格中有几个己方支撑点 */
    supportNeighbors(id) {
      let c = 0;
      for (const nb of this.game.graph.neighbors(id)) if (this.isSupporting(nb)) c++;
      return c;
    }

    /** 支撑点的等级：兵=兵级，仓库=1，堡垒=2 */
    supportLevel(id) {
      const x = this.game.nodes[id];
      if (x.soldier) return x.soldier;
      if (x.building === 'fortress') return 2;
      return 1;
    }

    /** 站在这个格子上能吃到的己方警戒（不含自己） */
    protectionFrom(id) {
      const g = this.game, R = this.R;
      let best = 0;
      const val = (x) => x.building === 'warehouse' ? R.alert.warehouse
        : x.building === 'fortress' ? R.alert.fortress
          : (x.soldier ? R.alert.soldier[x.soldier] : 0);
      for (const nb of g.graph.neighbors(id)) {
        const x = g.nodes[nb];
        if (x.owner !== this.fid) continue;
        best = Math.max(best, val(x));
      }
      return best;
    }

    scorePosition(id) {
      return this.protectionFrom(id) * this.W('protection')
        + this.ownAdjacency(id) * this.W('positionOwnAdj');
    }

    frontierFacing(r) {
      const g = this.game;
      const out = [];
      for (const id of r.nodes) {
        for (const nb of g.graph.neighbors(id)) {
          const o = g.nodes[nb].owner;
          if (o !== null && o !== this.fid) { out.push(id); break; }
        }
      }
      return out;
    }

    /** 某格隔壁敌方小兵的最高等级（0 = 暂时没人能威胁它） */
    enemyPowerAt(id) {
      const g = this.game;
      let best = 0;
      for (const nb of g.graph.neighbors(id)) {
        const x = g.nodes[nb];
        if (x.soldier && x.owner !== null && x.owner !== this.fid) best = Math.max(best, x.soldier);
      }
      return best;
    }

    /** 己方当前最高兵级（0 = 无兵） */
    myMaxLevel() {
      let mx = 0;
      for (const r of this.game.regionsOf(this.fid)) {
        for (const id of r.nodes) mx = Math.max(mx, this.game.nodes[id].soldier || 0);
      }
      return mx;
    }

    coverageGain(r, candId, lv, facing) {
      const g = this.game;
      facing = facing || this.frontierFacing(r);
      if (!facing.length) return 0;
      const affected = [candId];
      for (const nb of g.graph.neighbors(candId)) {
        if (g.nodes[nb].owner === this.fid) affected.push(nb);
      }
      let gain = 0;
      for (const id of affected) {
        if (facing.indexOf(id) < 0) continue;
        const need = this.enemyPowerAt(id);
        if (!need) continue;
        const before = Math.min(g.alertAt(id), need);
        const after = Math.min(Math.max(g.alertAt(id), lv), need);
        if (after > before) gain += 1;
      }
      return gain;
    }

    /** 某势力领地格数（规格 6.2⑧ 用地盘大小比强弱） */
    territoryCount(fid) {
      let c = 0;
      for (const n of this.game.nodes) if (n.owner === fid) c++;
      return c;
    }

    strengthOf(fid) {
      const g = this.game;
      let nodes = 0, soldiers = 0, copper = 0;
      for (const r of g.regionsOf(fid)) {
        nodes += r.nodes.length;
        copper += r.copper;
        for (const id of r.nodes) if (g.nodes[id].soldier) soldiers++;
      }
      return nodes + soldiers * 3 + copper / 10;
    }

    threatFactor(enemyFid) {
      if (!this._strengthCache) {
        let max = 1;
        this._strengthCache = new Map();
        for (const f of this.game.factions) {
          if (!f.alive || f.id === this.fid) continue;
          const s = this.strengthOf(f.id);
          this._strengthCache.set(f.id, s);
          if (s > max) max = s;
        }
        this._strengthMax = max;
      }
      const s = this._strengthCache.get(enemyFid) || 0;
      return 0.6 + 0.9 * Math.min(1, s / (this._strengthMax || 1));
    }

    /** 打掉这个格子会把对方领土切成几块（>0 表示会断） */
    wouldSplit(nodeId) {
      if (this._splitCache.has(nodeId)) return this._splitCache.get(nodeId);
      const g = this.game;
      const n = g.nodes[nodeId];
      let result = 0;
      if (n.owner !== null) {
        const r = g.regionOf(nodeId);
        if (r && r.nodes.length >= 3) {
          const rest = new Set(r.nodes);
          rest.delete(nodeId);
          let comps = 0;
          while (rest.size) {
            comps++;
            const start = rest.values().next().value;
            const stack = [start];
            rest.delete(start);
            while (stack.length) {
              const c = stack.pop();
              for (const nb of g.graph.neighbors(c)) {
                if (rest.has(nb)) { rest.delete(nb); stack.push(nb); }
              }
            }
          }
          result = comps >= 2 ? comps - 1 : 0;
        }
      }
      this._splitCache.set(nodeId, result);
      return result;
    }
  }

  global.AIPlayer = AIPlayer;
})(typeof window !== 'undefined' ? window : globalThis);
