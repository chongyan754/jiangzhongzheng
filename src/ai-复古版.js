/* ============================================================
 * ai-复古版.js —— 势力 AI（按《Slay 最高难度 AI 实现规格》映射复刻）
 *
 * 移植到"任意无向图 + 无树/岩石/野兵/主城"版本（规格第 10 节）：
 *   · 邻居用邻接表；树(3)/岩石(4)/野兵(9)/主城(5) 相关分支直接省略。
 *   · 骨架保留（规格第 10 节强调不要动）：
 *       - 主循环"每执行一步就整盘重扫"，不是先排序再依次执行；
 *       - 招兵从高到低试，第一条通过资金/军费校验的等级即定案；
 *       - 保留现金罚分（规格 5④）：越贴近花光、现金越少，罚得越重；
 *       - 没有支撑点的孤立平地，不砸钱招兵（规格 6.1 末 -9999 短路）；
 *       - 打不动的目标重罚（规格 6.2⑩）。
 *
 * 本项目与原版的对应关系：
 *   · 兵等级 1..4，造价 10/20/30/40，军费 2/6/18/54（与文档 WAGE 一致）；
 *   · 没有"手里兵 / 合并点数"，招兵 = recruit 花钱造一个新兵；
 *   · 没有主城，财务记在仓库上；堡垒仍由玩家建，AI 不修堡垒。
 *
 * AI 只调用 Game 的公共接口 targetsFor / canMove / move / recruit，不碰规则。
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
      this.stats = { recruit: 0, move: 0, attack: 0, cut: 0, kill: 0 };
      this._strengthCache = null;
      this._splitCache = new Map();
      this.reserve = 6;   // 招兵后仓库至少留这么多铜钱（保留现金，比经典版更攒钱）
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

      const s = this.stats, out = [];
      if (s.recruit) out.push('招募' + s.recruit);
      if (s.attack) out.push('进攻' + s.attack);
      if (s.move) out.push('调遣' + s.move);
      if (s.kill) out.push('歼兵' + s.kill);
      if (s.cut) out.push('切断' + s.cut);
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
      if (takeable > idle) need += Math.min(1, takeable - idle);   // 保守：每图每回合最多补 1 个进攻兵
      else if (myMax > 0 && needLevel > myMax) { need += 1; wantMinLevel = needLevel; }
      if (!cnt.soldiers) need = Math.max(need, 1);

      let exposed = 0;
      for (const id of this.frontierFacing(r)) {
        const threat = this.enemyPowerAt(id);
        if (threat && g.alertAt(id) < threat) exposed++;
      }
      need += Math.min(1, exposed);                                // 防守缺口最多补 1 个

      return { need: Math.max(0, need), minLevel: wantMinLevel };
    }

    recruitPhase() {
      const g = this.game;
      for (const r of g.regionsOf(this.fid)) {
        if (!r.warehouse) continue;
        const dem = this.demandOf(r);
        if (!dem.need) continue;
        const cap = Math.max(2, Math.ceil(r.nodes.length / 2));
        if (g.upkeepOfRegion(r).soldiers >= cap) continue;
        const lvl = this.pickLevel(r, dem.minLevel);
        if (!lvl) continue;
        const spot = this.pickSpot(r, lvl);
        if (spot == null) continue;
        const res = g.recruit(spot, lvl);
        if (!res.ok) continue;
        this.stats.recruit++;
        if (this.cfg.ai && this.cfg.ai.verbose) {
          g.log(`  AI 在 #${spot} 招募 ${lvl} 级兵（需求 ${dem.need}，硬目标需 ${dem.minLevel} 级）`, 'ai');
        }
      }
    }

    /** 选等级：从高到低试，第一条通过"造价 + 军费 + 保留现金罚分"校验的即定案。
     *  无硬目标（minLevel=1）只招 1 级；有硬目标才放开到所需等级。 */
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
      // 没硬目标就别招 3/4 级：保守经营，先把 1 级兵堆稳
      const top = low > 1 ? R.maxLevel : 1;

      for (let lvl = top; lvl >= low; lvl--) {
        if (lvl === 1 && (c[1] || 0) >= maxL1) continue;
        const cost = R.recruitCost[lvl];
        const u = R.upkeep[lvl];
        if (cost > treasury - this.reserve) continue;             // 留现金：招完不能把仓库掏光
        const leftCash = treasury - cost;
        const netAfter = (income - up) - u;                       // 招完这笔兵后的每回合净收入
        const sustainable = leftCash + income - (up + u) >= 0;
        const richEnough = leftCash >= (up + u) * runway;
        if (!sustainable && !richEnough) continue;                // 军费会拖破产 → 放弃

        // 规格 5④ 保留现金罚分：净收入贴地、现金又薄，就压掉更贵的等级（映射到本项目铜钱量级）
        if (netAfter < 10 && leftCash < 20) continue;
        if (netAfter < 15 && leftCash < 40) continue;
        return lvl;
      }
      return 0;
    }

    /** 选落脚点：必须有支撑点（邻格已有己方兵/建筑），孤立平地不砸钱（6.1 末短路）。
     *  评分：受己方警戒保护 + 覆盖缺警戒的前线 + 被己方包围，少贴敌人。 */
    pickSpot(r, lvl) {
      const g = this.game;
      const facing = this.frontierFacing(r);
      let best = null, bestScore = -Infinity;
      for (const id of r.nodes) {
        const n = g.nodes[id];
        if (n.soldier || n.building) continue;
        if (this.supportNeighbors(id) === 0) continue;              // 孤立平地：否掉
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
      let guard = 0;
      while (guard++ < 500) {
        // 全盘扫描，只保留全局唯一最优槽；严格大于才替换，平局保留先到的
        let best = null;
        const soldiers = g.nodes
          .filter(n => n.owner === this.fid && n.soldier && !n.acted)
          .sort((a, b) => a.id - b.id);
        for (const s of soldiers) {
          const region = g.regionOf(s.id);
          for (const t of g.targetsFor(s.id)) {
            const internal = !!(region && region.nodes.indexOf(t) >= 0);
            let sc, meta;
            if (internal) {
              sc = this.evalOwn(s.id, t);
              meta = { internal: true };
            } else {
              const ev = this.evaluateTarget(s.id, t);
              sc = ev.score; meta = ev.meta;
            }
            if (!best || sc > best.score) best = { from: s.id, to: t, score: sc, meta };
          }
        }
        if (!best) break;

        const res = g.move(best.from, best.to);
        if (!res.ok) { best = null; continue; }
        if (best.meta.internal) this.stats.move++;
        else {
          this.stats.attack++;
          if (best.meta.kill) this.stats.kill += best.meta.kill;
          if (best.meta.cut) this.stats.cut += best.meta.cut;
        }
        this._splitCache.clear();
      }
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

    /** 通道 B：进攻别人的地 / 中立格（规格 6.2 量表，映射到本项目规则） */
    evaluateTarget(soldierId, targetId) {
      const g = this.game, t = g.nodes[targetId];
      const s = g.nodes[soldierId];
      const meta = { internal: false, kill: 0, cut: 0, wh: false };

      const k = s.soldier;
      const stageCoef = [100, 90, 80, 70][k - 1] || 70;        // 6.2② 档系数
      let sc = stageCoef;

      const own = this.ownAdjacency(targetId);
      sc += own * 20;                                          // 6.2③ 周围自己的格子 +20/格
      if (own >= 2) sc += 50;                                  // 6.2⑥ 己方邻格 ≥2 +50（无主城）

      const ep = this.enemyPowerAt(targetId);                  // 6.2④ 邻格敌兵：1 个 +20，多个 +100
      if (ep === 1) sc += 20;
      else if (ep > 1) sc += 100;

      if (t.soldier) {                                         // 6.2① 歼兵按等级计价
        meta.kill = t.soldier;
        sc += 100 + t.soldier * 100;
      } else if (t.building === 'warehouse') {
        meta.wh = true; sc += 100;
        sc += this.W('warehouse') * this.warehouseMul(t);
      } else if (t.building === 'fortress') {
        sc += 100;
      } else sc += 20;                                         // 空地（平原）+20

      if (this.ownWarehouseAdj(targetId)) sc += 50;            // 6.2⑤ 旁边自己的仓库（类比堡垒）+50

      // 6.2⑧ 欺负弱者：对方地盘比我小多少，按档位加
      if (t.owner !== null) {
        const mine = this.territoryCount(this.fid), theirs = this.territoryCount(t.owner);
        if (theirs * 4 < mine) sc += 20;
        else if (theirs * 2 < mine) sc += 10;
        else if (theirs < mine) sc += 5;
      }

      // 6.2⑨ 打下来之后还能继续往前推的支撑格 +8
      let push = 0;
      for (const nb of g.graph.neighbors(targetId)) if (this.isSupporting(nb)) push++;
      if (push > 0) sc += 8;

      // 截断领土（规格外的必要映射，乘威胁系数，权重压到量表之下）
      if (t.owner !== null) {
        const cut = this.wouldSplit(targetId);
        if (cut) { meta.cut = cut; sc += this.W('cutRegion') * cut * 0.5; }
      }

      // 6.2⑩ 打不动重罚：我方最高兵级也压不住它 → -250×兵级；否则按强弱轻罚
      const need = g.alertAt(targetId) + 1;
      if (k < need) {
        const myMax = this.myMaxLevel();
        if (myMax <= need) sc -= 250 * k;
        else sc -= this.strengthOf(t.owner) < this.strengthOf(this.fid) ? 10 : 500;
      }

      sc += this.scorePosition(targetId) * 0.6;                // 落地后的保护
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
