/* ============================================================
 * ai-经典模式-筑堡爆兵.js —— 势力 AI（筑堡 + 爆兵）
 *
 * 底子是「经典模式 · 筑堡」：行动全结束后，在**挨着敌国、敌边最多**的格子上修堡垒（评分 =
 * 敌边×10 + 隔一格接敌×4 + 己方包围；每回合最多 ai.fortressPerTurn 座）。这一版只把**招兵**
 * 换了一套逻辑，其余（进攻打分、站位、筑堡）原样照搬。
 *
 * 招兵规则（全部围绕"钱够不够养"和"招出来能不能马上打"）：
 *   ① 只看仓库铜钱：扣掉这次造价之后，剩下的钱要能在**完全无产出**的情况下，
 *      按"招之前那支军队"的军费规模烧满 ai.recruitReserveTurns（默认 10）回合。
 *      够就继续招，不够就停 —— 所以它是"钱多才爆兵"，不会把自己养死。
 *      （第一条兵不受限：那时军费本来就是 0。）
 *   ② 只招"这一回合招出来就能攻占对面格子"的兵：
 *      先扫本图边界上所有非己方格子，取"能破它们所需的最低等级"（警戒 + 1，封顶 4 级）。
 *      1 级能占就招 1 级，只有 3 级能占就招 3 级；一个能占的都没有就不招。
 *      新兵在 rules.newUnitsCanAct = true 时可以当回合行动，所以招完立刻就能打。
 *   ③ 招到招不动为止（钱见底 / 图里没有空格 / 边界再没有打得下的格子）。
 *
 * 与「经典模式」相同的部分：进攻打分、等级升序出手、图内调遣、经济账。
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
    }

    W(k) { const v = this.w[k]; return v == null ? 0 : v; }

    /** 打仓库的价值系数：对方仓库 0 铜钱 → warehouseFloor 倍；攒到 warehouseCopperRef 铜钱 → 1.0 倍 */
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
      this.fortressPhase();          // 和「经典模式 · 筑堡」一样：所有行动结束之后才修堡垒

      const s = this.stats, out = [];
      if (s.recruit) out.push('招募' + s.recruit);
      if (s.attack) out.push('进攻' + s.attack);
      if (s.move) out.push('调遣' + s.move);
      if (s.kill) out.push('歼兵' + s.kill);
      if (s.cut) out.push('切断' + s.cut);
      if (s.build) out.push('筑堡' + s.build);
      return { summary: out.length ? out.join(' · ') : '按兵不动', stats: s };
    }

    /* ---------------- 阶段一：爆兵 ----------------
     *
     *  每个图独立算账。一轮招一个，招完重新读一次图（铜钱、军费都变了），
     *  直到某个条件不满足为止：
     *    · 边界上再也找不到"4 级以内能破"的格子
     *    · 图里没有空格放兵
     *    · 招完剩下的钱不够烧 recruitReserveTurns 轮军费
     *  最多循环 100 次（防止异常情况原地打转）。
     */
    recruitPhase() {
      const g = this.game, R = this.R;
      const reserveTurns = (this.cfg.ai && this.cfg.ai.recruitReserveTurns != null)
        ? this.cfg.ai.recruitReserveTurns : 10;
      const onlyEnemy = !!(this.cfg.ai && this.cfg.ai.recruitOnlyEnemy);

      for (const first of g.regionsOf(this.fid)) {
        if (!first.warehouse) continue;
        const wid = first.warehouse.id;
        let guard = 0;

        while (guard++ < 100) {
          // 每次都用最新的图对象：招兵会改铜钱和军费，旧的引用可能已经过期
          const r = g.regionOf(wid);
          if (!r || !r.warehouse) break;
          if (r.nodes.length < 2) break;                       // 孤格没有仓库、也不产钱

          const lvl = this.attackableLevel(r, onlyEnemy);
          if (!lvl) break;                                     // 现在一块能占的都没有 → 不招

          const spot = this.pickSpot(r, lvl);
          if (spot == null) break;                             // 图里没有空格了

          const chk = g.canRecruit(spot, lvl, this.fid);
          if (!chk.ok) break;

          // 关键检查：扣掉这次造价之后，仓库剩下的钱要够"完全没有收入"地烧 N 轮**当前**军费
          // （当前 = 招之前那支军队的军费；所以第一条兵不受这条限制，那时军费本来就是 0）
          const upkeepBefore = g.upkeepOfRegion(r).upkeep;
          const runway = reserveTurns * upkeepBefore;
          if (r.copper - chk.cost < runway) break;

          const res = g.recruit(spot, lvl, this.fid);
          if (!res.ok) break;

          this.stats.recruit++;
          if (this.cfg.ai && this.cfg.ai.verbose) {
            g.log(`  AI 在 #${spot} 爆 ${lvl} 级兵（钱 ${r.copper}→${r.copper - chk.cost}，当前军费 ${upkeepBefore}/回合，护栏 ${runway}）`, 'ai');
          }
        }
      }
    }

    /** 本图边界上"现在就能打下来"的目标，最低需要几级兵？
     *  返回 0 = 一个都打不下来（就别招了）；否则返回 1~4。
     *  onlyEnemy = true 时只算敌对势力的格子（无主荒地不算）。 */
    attackableLevel(r, onlyEnemy) {
      const g = this.game, R = this.R;
      let need = 0;
      for (const id of r.nodes) {
        for (const nb of g.graph.neighbors(id)) {
          const t = g.nodes[nb];
          if (t.owner === this.fid) continue;
          if (onlyEnemy && t.owner === null) continue;      // 只打真人（不含无主地）
          const lv = g.alertAt(nb) + 1;                     // 警戒严格小于攻方等级
          if (lv > R.maxLevel) continue;                    // 4 级都打不动，直接放弃
          if (!need || lv < need) need = lv;
        }
      }
      return need;
    }

    /* ---------------- 阶段二：动兵 ---------------- */
    attackPhase() {
      const g = this.game;
      const ids = g.nodes
        .filter(n => n.owner === this.fid && n.soldier && !n.acted)
        // 从低级到高级动：小兵先去捡空地/软柿子，把硬目标、仓库留给高级兵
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
        if (this.cfg.ai && this.cfg.ai.verbose) {
          g.log(`  AI #${id} → #${pick.id}（${pick.score.toFixed(0)} 分${pick.meta.internal ? '，内部调遣' : ''}${pick.meta.kill ? '，歼 ' + pick.meta.kill + ' 兵' : ''}${pick.meta.cut ? '，切 ' + pick.meta.cut + ' 块' : ''}）`, 'ai');
        }
        this._splitCache.clear();   // 局面变了，缓存作废
      }
    }

    /* ---------------- 阶段三：筑堡（跑在所有行动之后） ----------------
     *  和「经典模式 · 筑堡」完全一致：
     *    · 只修在**直接通往敌国领土**的格子上：这种边越多越先修，同分看周围己方格数
     *    · 每回合最多 ai.fortressPerTurn 座（默认 1，设 0 = 不修）
     *    · 建完不能把仓库拖破产
     */
    fortressPhase() {
      const g = this.game;
      const rawMax = this.cfg.ai ? this.cfg.ai.fortressPerTurn : undefined;
      const maxPer = rawMax == null ? 1 : Math.max(0, rawMax | 0);
      let built = 0;

      for (let k = 0; k < maxPer; k++) {
        // 两档：先看"直接接敌"的格子（foe>0），一个都没有才退到"隔一格接敌"的（near>0）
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
            if (!foe && !near) continue;                 // 前后都不挨敌的格子不修
            const own = this.ownAdjacency(id);
            if (foe) {
              const sc = foe * 10 + own;                 // 第一档：敌边为主
              if (sc > bestScore) { bestScore = sc; best = id; }
            } else {
              const sc = near * 2 + own;                 // 第二档：隔一格
              if (sc > bestNearScore) { bestNearScore = sc; bestNear = id; }
            }
          }
        }
        if (best == null) best = bestNear;               // 前线实在没空位，才往后退一格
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

    /** 这个格子有几条边**直接通向敌国领土**（别人家的图，且不是 1 格孤岛） */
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

    /** "隔一格接敌"的格数：先走一步**自己的地**，再一步就踩到敌人的地（只算间接一格） */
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
        if (hostile(nb)) continue;                     // 直接接敌的已经在 enemyEdges 里算过
        if (g.nodes[nb].owner !== this.fid) continue;  // 中间这一格必须是自己家
        for (const nb2 of g.graph.neighbors(nb)) {
          if (seen.has(nb2)) continue;
          if (hostile(nb2)) c++;
        }
      }
      return c;
    }

    /** 这块图现在修一座堡垒会不会把军费账拖崩
     *  这一版比「经典模式 · 筑堡」多一条：**先让招兵用钱**。
     *  扣掉 15 之后，仓库还得剩下「recruitReserveTurns 轮军费 + 一个 1 级兵的造价」，
     *  否则堡垒会把钱吃干、永远攒不到招兵门槛 —— 实测会出现"每回合修一座堡、
     *  但全场永远只有 1 个兵"的怪局面。 */
    canAffordFortress(r) {
      const g = this.game, R = this.R;
      const cost = R.fortressCost;
      const treasury = r.warehouse ? r.warehouse.treasury : 0;
      const base = (this.cfg.ai && this.cfg.ai.reserve) || 0;
      if (treasury - cost < base) return false;

      const up = g.upkeepOfRegion(r).upkeep;
      const turns = (this.cfg.ai && this.cfg.ai.recruitReserveTurns != null)
        ? this.cfg.ai.recruitReserveTurns : 10;
      const recruitFloor = turns * up;
      if (treasury - cost < recruitFloor) return false;

      const income = r.nodes.length >= R.incomeMinRegionSize ? r.nodes.length * R.nodeIncome : 0;
      const left = treasury - cost;
      const runway = (this.cfg.ai && this.cfg.ai.runwayTurns) || 3;
      if (left >= up * runway) return true;
      return left + income - up >= 0;
    }

    /* ---------------- 评估工具 ---------------- */
    bestAction(soldierId) {
      const g = this.game;
      const cur = this.scorePosition(soldierId);
      let best = { id: null, score: cur, meta: { internal: true } };
      const region = g.regionOf(soldierId);

      for (const t of g.targetsFor(soldierId)) {
        const internal = !!(region && region.nodes.indexOf(t) >= 0);
        let sc, meta;
        if (internal) {
          sc = this.scorePosition(t);                  // 内部调遣只为求保护，不加占地分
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

    /** 进攻一个格子的价值 */
    evaluateTarget(soldierId, targetId) {
      const g = this.game, t = g.nodes[targetId];
      const s = g.nodes[soldierId];
      const meta = { internal: false, kill: 0, cut: 0, wh: false };

      let sc = this.W('take');
      sc += this.ownAdjacency(targetId) * this.W('ownAdjacency');

      const threat = t.owner === null ? 1 : this.threatFactor(t.owner);

      if (t.soldier) {
        meta.kill = t.soldier;
        sc += this.W('killSoldier') * t.soldier * threat;
      }
      if (t.building === 'warehouse') {
        meta.wh = true;
        meta.whMul = this.warehouseMul(t);
        sc += this.W('warehouse') * threat * meta.whMul;
      } else if (t.building === 'fortress') {
        // 拆堡垒 = 干掉一个 2 级小兵的价值（同一套 killSoldier × 威胁 公式，兵级固定 2）
        sc += this.W('killSoldier') * 2 * threat;
      }
      if (t.owner !== null) {
        const cut = this.wouldSplit(targetId);
        if (cut) { meta.cut = cut; sc += this.W('cutRegion') * cut; }
        sc += this.W('strongEnemy') * threat;
      }

      sc += this.scorePosition(targetId) * 0.6;
      sc += (s.soldier - 1) * 0.5;

      if (!t.soldier && !t.building && g.alertAt(targetId) === 0) {
        sc -= this.W('gruntPenalty') * (s.soldier - 1);
      }

      if (s.soldier <= 2) {
        const curProt = this.protectionFrom(soldierId);
        const newProt = this.protectionFrom(targetId);
        if (curProt >= s.soldier && newProt < curProt) {
          sc -= this.W('leaveProtection') * (curProt - newProt);
        }
      }
      return { score: sc, meta };
    }

    /** 选落脚点：优先罩住"缺警戒的前线格"，其次躲在己方警戒里 */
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

    enemyPowerAt(id) {
      const g = this.game;
      let best = 0;
      for (const nb of g.graph.neighbors(id)) {
        const x = g.nodes[nb];
        if (x.soldier && x.owner !== null && x.owner !== this.fid) best = Math.max(best, x.soldier);
      }
      return best;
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