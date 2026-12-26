/* ============================================================
 * ai-复古版.js —— 势力 AI（按 Slay 最高难度规格映射复刻）
 *
 * 来源：《Slay 最高难度 AI 实现规格》。原引擎的地形类型 / 4 兵种槽 / 村庄等级 /
 * 两个预算账户在本项目没有对应物，这里按规格 §9 的移植建议，把可映射的决策
 * 规则落地到本项目规则（[R] 映射），数值后续可微调：
 *
 *   · 无搜索树、无前瞻、不用随机数：同一局面打出同一个动作。
 *   · 全局唯一最优槽：扫完全盘只挑得分最高的那一个动作，执行后整盘重扫，
 *     直到找不到可行动作（每轮落一子，不是每格各走一步）。
 *   · 严格大于才替换：平局保留先到的，按节点索引顺序扫描。
 *   · 通道 B 评分（进攻非己方格，量表照规格 §6.4）：
 *       相邻己方格 +20 / 格；邻格敌兵 1 级 +20、>1 级 +100；
 *       目标格有兵/建筑（类比 type>1）+100，空地（类比平原）+20；
 *       邻格有己方仓库（类比城堡）+50；≥2 个己方邻格 +50；
 *       动作档系数 [100, 90, 80, 70]（按出兵等级 1..4）。
 *   · 保留现金：余额越接近花光，罚分越重（规格 pref_penalty，方向是减分），
 *     所以这套 AI 更攒着钱、不爱乱招高级兵。
 *   · 目标兵力不足惩罚：出兵等级啃不动硬目标时，按敌我强弱扣 10 / 500。
 *
 * AI 不碰规则，只调用 Game 的公共接口 targetsFor / canMove / move / recruit。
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
      this.reserve = 3;   // 保留现金：招兵后至少留这么多铜钱（比经典版更攒着钱）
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

      const s = this.stats, out = [];
      if (s.recruit) out.push('招募' + s.recruit);
      if (s.attack) out.push('进攻' + s.attack);
      if (s.move) out.push('调遣' + s.move);
      if (s.kill) out.push('歼兵' + s.kill);
      if (s.cut) out.push('切断' + s.cut);
      return { summary: out.length ? out.join(' · ') : '按兵不动', stats: s };
    }

    /* ---------------- 阶段二：招兵 ---------------- */
    /** 只在该图"真的需要兵"的时候招：要进攻（有活干/有硬目标）或要防守（边界被压）。
     *  返回 { need, minLevel }：
     *    need    —— 这块图这一回合还想补几个兵（0 = 按兵不动，省军费）
     *    minLevel—— 想啃下硬目标至少需要几级兵（1 = 没硬目标）
     */
    demandOf(r) {
      const g = this.game;
      const cnt = g.upkeepOfRegion(r);
      let myMax = 0, idle = 0;
      for (const id of r.nodes) {
        const s = g.nodes[id].soldier;
        if (s) { myMax = Math.max(myMax, s); if (!g.nodes[id].acted) idle++; }
      }

      // 图边界之外的所有非己方格子
      const frontier = new Set();
      for (const id of r.nodes) {
        for (const nb of g.graph.neighbors(id)) {
          if (g.nodes[nb].owner !== this.fid) frontier.add(nb);
        }
      }
      if (!frontier.size) return { need: 0, minLevel: 1 };   // 被完全包住，没人可打

      let takeable = 0;      // 现在就能吃下来的
      let needLevel = 1;     // 想吃硬目标至少要几级
      for (const t of frontier) {
        const a = g.alertAt(t);
        if (a < myMax) takeable++;
        else needLevel = Math.max(needLevel, Math.min(this.R.maxLevel, a + 1));
      }

      let need = 0;
      let wantMinLevel = 1;
      // 有活干但没人干：能打的目标比可行动的兵还多 → 招得起什么就招什么
      if (takeable > idle) need += Math.min(2, takeable - idle);
      // 只剩打不动的东西（目标警戒都不低于我最高兵级）→ 才要求更高级的兵
      else if (myMax > 0 && needLevel > myMax) {
        need += 1;
        wantMinLevel = needLevel;
      }
      // 一块兵都没有、旁边还有地：至少立个哨兵
      if (!cnt.soldiers) need = Math.max(need, 1);

      // 防守需求：面向敌人的格子挡不住对面的最高兵级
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
        if (!dem.need) continue;                                   // 不需要兵就别招，省下军费
        const cap = Math.max(2, Math.ceil(r.nodes.length / 2));    // 军队规模和领土匹配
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

    /** 选等级：从高往低试，只受"招募价"和"军费"两道账约束（不限名额）
     *  军费：正常情况下，招完之后「库存 + 收入 - 全额军费」不能为负，否则会破产全灭。
     *  余粮豁免：如果仓库余额够全军烧 3 轮军费，就不看军费账了——该上就上。
     *  预算：1 级兵最多吃掉收入的 infantryShare，剩下的攒着换高级兵。
     *  minLevel：这一轮是冲着"啃硬目标"去的，就别拿低级兵充数了。 */
    pickLevel(r, minLevel) {
      const g = this.game, R = this.R;
      const c = g.soldierCounts(r);
      const income = r.nodes.length >= R.incomeMinRegionSize ? r.nodes.length * R.nodeIncome : 0;
      const up = g.upkeepOfRegion(r).upkeep;
      const treasury = r.warehouse.treasury;
      const share = (this.cfg.ai && this.cfg.ai.infantryShare) || 0.7;
      const maxL1 = Math.max(1, Math.floor((income * share) / R.upkeep[1]));
      const runway = (this.cfg.ai && this.cfg.ai.runwayTurns) || 3;   // 够烧几轮就可以无视军费账
      const low = Math.max(1, minLevel || 1);
      // 没硬目标（minLevel 还是 1）就别招 3/4 级：40 铜钱 + 每回合 54 军费，
      // 招出来只会被派去占空地，还容易把仓库拖破产。要啃硬目标时才放开到最高级。
      const top = low > 1 ? R.maxLevel : Math.min(2, R.maxLevel);

      for (let lvl = top; lvl >= low; lvl--) {
        if (lvl === 1 && (c[1] || 0) >= maxL1) continue;                                  // 一级兵预算已用满
        const cost = R.recruitCost[lvl];
        const u = R.upkeep[lvl];
        const reserve = this.reserve;
        if (cost > treasury - reserve) continue;
        const left = treasury - cost;
        const sustainable = left + income - (up + u) >= 0;                                // 军费
        const richEnough = left >= (up + u) * runway;                                     // 够烧 3 轮 → 军费账作废
        if (!sustainable && !richEnough) continue;
        return lvl;
      }
      return 0;
    }

    /** 选落脚点：优先罩住"缺警戒的前线格"，其次躲在己方警戒里（策略 5） */
    pickSpot(r, lvl) {
      const g = this.game;
      const facing = this.frontierFacing(r);
      let best = null, bestScore = -Infinity;
      for (const id of r.nodes) {
        const n = g.nodes[id];
        if (n.soldier || n.building) continue;
        const prot = this.protectionFrom(id);           // 己方警戒覆盖等级
        const ownAdj = this.ownAdjacency(id);
        const enemyAdj = this.enemyAdjacency(id);
        const cover = this.coverageGain(r, id, Math.max(1, lvl), facing);   // 站这里能补几个前线格的警戒
        const score = prot * this.W('protection')
          + cover * this.W('coverGain')
          + ownAdj * this.W('positionOwnAdj')
          - enemyAdj * 1.5;
        if (score > bestScore) { bestScore = score; best = id; }
      }
      return best;
    }

    /* ---------------- 阶段三：动兵（全局最优 · 每轮落一子） ---------------- */
    attackPhase() {
      const g = this.game;
      let guard = 0;
      while (guard++ < 500) {
        // 全盘扫描，只保留全局唯一最优槽；严格大于才替换，平局保留先到的
        let best = null;
        const soldiers = g.nodes
          .filter(n => n.owner === this.fid && n.soldier && !n.acted)
          .sort((a, b) => a.id - b.id);            // 按索引顺序遍历，保证确定性
        for (const s of soldiers) {
          const region = g.regionOf(s.id);
          for (const t of g.targetsFor(s.id)) {
            const internal = !!(region && region.nodes.indexOf(t) >= 0);
            let sc, meta;
            if (internal) {
              sc = this.scorePosition(t);                  // 内部调遣只为求保护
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
        this._splitCache.clear();   // 局面变了，缓存作废
      }
    }

    /** 进攻一个格子的价值（量表照规格 §6.4 通道 B，映射到本项目规则） */
    evaluateTarget(soldierId, targetId) {
      const g = this.game, t = g.nodes[targetId];
      const s = g.nodes[soldierId];
      const meta = { internal: false, kill: 0, cut: 0, wh: false };

      const k = s.soldier;                                   // 动作档 1..4
      const stageCoef = [100, 90, 80, 70][k - 1] || 70;     // 档系数
      let sc = stageCoef;

      const own = this.ownAdjacency(targetId);
      sc += own * 20;                                       // 相邻己方格 +20/格
      if (own >= 2) sc += 50;                               // ≥2 个己方邻格 +50

      // 邻格敌方最高兵级：1 级 +20，>1 级 +100
      const ep = this.enemyPowerAt(targetId);
      if (ep === 1) sc += 20;
      else if (ep > 1) sc += 100;

      // 目标格内容：有兵/建筑（类比 type>1）+100，空地（平原）+20
      if (t.soldier) { meta.kill = t.soldier; sc += 100; }
      else if (t.building === 'warehouse') { meta.wh = true; sc += 100; }
      else if (t.building === 'fortress') { sc += 100; }
      else sc += 20;

      // 邻格有己方仓库（类比城堡）+50
      if (this.ownWarehouseAdj(targetId)) sc += 50;

      // 削弱敌方（规格外的必要映射：歼兵 / 拆仓 / 截断，乘威胁系数，权重减半避免压过量表）
      const threat = t.owner === null ? 1 : this.threatFactor(t.owner);
      if (t.soldier) sc += this.W('killSoldier') * t.soldier * threat * 0.5;
      if (t.building === 'warehouse') sc += this.W('warehouse') * threat * this.warehouseMul(t);
      else if (t.building === 'fortress') sc += this.W('killSoldier') * 2 * threat * 0.5;
      if (t.owner !== null) {
        const cut = this.wouldSplit(targetId);
        if (cut) { meta.cut = cut; sc += this.W('cutRegion') * cut * 0.5; }
      }

      // 目标兵力不足惩罚：出兵等级 < 目标需求等级，敌人弱于我扣 10、强于我扣 500
      const need = g.alertAt(targetId) + 1;
      if (k < need) {
        sc += this.strengthOf(t.owner) < this.strengthOf(this.fid) ? -10 : -500;
      }

      sc += this.scorePosition(targetId) * 0.6;              // 落地后的保护
      return { score: sc, meta };
    }

    /** 邻格是否有己方仓库（类比规格里的"相邻己方城堡"） */
    ownWarehouseAdj(id) {
      const g = this.game;
      for (const nb of g.graph.neighbors(id)) {
        const x = g.nodes[nb];
        if (x.owner === this.fid && x.building === 'warehouse') return true;
      }
      return false;
    }

    /* ---------------- 评估工具 ---------------- */
    ownAdjacency(id) {
      let c = 0;
      for (const nb of this.game.graph.neighbors(id)) {
        if (this.game.nodes[nb].owner === this.fid) c++;
      }
      return c;
    }

    /** 周围有多少个"敌对势力"的格子（度数） */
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

    /** 位置分：保护 + 被己方包围的程度 */
    scorePosition(id) {
      return this.protectionFrom(id) * this.W('protection')
        + this.ownAdjacency(id) * this.W('positionOwnAdj');
    }

    /* ---------------- 评估工具：警戒覆盖 / 威胁 ---------------- */

    /** 该图里"面向敌人"的格子：己方领土，且八邻里有敌对势力的地 */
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

    /** 某格隔壁敌方小兵的最高等级（0 = 这一面暂时没人能威胁它） */
    enemyPowerAt(id) {
      const g = this.game;
      let best = 0;
      for (const nb of g.graph.neighbors(id)) {
        const x = g.nodes[nb];
        if (x.soldier && x.owner !== null && x.owner !== this.fid) best = Math.max(best, x.soldier);
      }
      return best;
    }

    /** 在 candId 放一个"提供 lv 级警戒"的东西（堡垒=2、小兵=等级）之后，
     *  有多少个面向敌人的己方格真正补到了警戒。
     *
     *  只算"提升量"，且最多算到挡线所需的等级：
     *    已有仓库(1)/堡垒(2)/小兵警戒全部记在 alertAt 里，所以
     *    ① 已经被高级兵罩住的格子不会重复加分；
     *    ② 1 级覆盖已经够用的格子再加 2 级也不额外加分。
     *  这样 AI 会倾向于"每条对敌边界都有人管"，而不是把兵堆在一处。 */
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
        if (after > before) gain += 1;                 // 按"格"算，不按等级算，避免刷分
      }
      return gain;
    }

    /** 各势力综合实力（用于"强敌优先"） */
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

    /** 0.6 ~ 1.5：对手越强，系数越大 */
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