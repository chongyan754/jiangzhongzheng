/* ============================================================
 * ai.js —— 势力 AI
 *
 * 设计要点：AI 不碰规则，只调用 Game 的公共接口
 *   targetsFor / canMove / move / recruit
 * （AI 不修堡垒，堡垒只有玩家能建）
 * 所以规则怎么改，AI 都会自动跟着变。
 *
 * 五条策略（对应需求）：
 *   1. 进攻：越"连自己"的格子越优先（已有的己方邻居数）
 *   2. 削弱敌方有生力量：截断领土、消灭士兵 权重大
 *   3. 强敌优先：对更强的势力下手权重更高
 *   4. 警戒：把兵摊到"缺警戒的对敌边界"上，不让某一段裸奔
 *   5. 保护：低级兵尽量待在高级兵/建筑的警戒覆盖下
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
     *  返回 { need, upgradeLevel }：
     *    need         —— 这块图这一回合还想补几个"铺地盘"的兵（0 = 不缺）
     *    upgradeLevel —— 想啃下现在打不动的目标，**最省一级**要几级（0 = 没有这种目标）
     *  这两件事分开算：以前是 if/else，只要还有软柿子就永远不升级，
     *  结果后期满场只有低级兵，2/3/4 级绝迹。 */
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
      if (!frontier.size) return { need: 0, upgradeLevel: 0 };   // 被完全包住，没人可打

      let takeable = 0;         // 现在就能吃下来的
      let upgradeLevel = 0;     // 打不动的目标里，"最便宜的那一档"需要几级
      const R = this.R;
      for (const t of frontier) {
        const a = g.alertAt(t);
        if (a < myMax) { takeable++; continue; }
        const want = Math.min(R.maxLevel, a + 1);
        if (want > myMax && want >= 2) {
          upgradeLevel = upgradeLevel ? Math.min(upgradeLevel, want) : want;
        }
      }

      let need = 0;
      // 有活干但没人干：能打的目标比可行动的兵还多 → 补便宜的兵去铺
      if (takeable > idle) need += Math.min(2, takeable - idle);
      // 一块兵都没有、旁边还有地：至少立个哨兵
      if (!cnt.soldiers) need = Math.max(need, 1);

      // 防守需求：面向敌人的格子挡不住对面的最高兵级
      let exposed = 0;
      for (const id of this.frontierFacing(r)) {
        const threat = this.enemyPowerAt(id);
        if (threat && g.alertAt(id) < threat) exposed++;
      }
      need += Math.min(2, exposed);

      return { need: Math.max(0, need), upgradeLevel: upgradeLevel || 0 };
    }

    recruitPhase() {
      const g = this.game;
      const maxPer = (this.cfg.ai && this.cfg.ai.maxRecruitsPerRegion) || 4;
      for (const r of g.regionsOf(this.fid)) {
        if (!r.warehouse) continue;
        const dem = this.demandOf(r);
        if (!dem.need && !dem.upgradeLevel) continue;              // 什么都不缺就别招，省下军费
        const cap = Math.max(2, Math.ceil(r.nodes.length / 2));    // 军队规模和领土匹配
        let got = 0;

        // ① 先换一个"攻坚兵"：场上确实有打不动的目标、而且钱够，才升这一级
        //    （只招"最省一级"，不会一上来就奔着 4 级去）
        if (dem.upgradeLevel) {
          if (g.upkeepOfRegion(r).soldiers < cap) {
            const lvl = this.pickLevel(r, dem.upgradeLevel, true);
            if (lvl) {
              const spot = this.pickSpot(r, lvl);
              if (spot != null) {
                const res = g.recruit(spot, lvl);
                if (res.ok) {
                  this.stats.recruit++;
                  got++;
                  if (this.cfg.ai && this.cfg.ai.verbose) {
                    g.log(`  AI 在 #${spot} 招募 ${lvl} 级攻坚兵（外面有警戒 ${lvl - 1} 的目标）`, 'ai');
                  }
                }
              }
            }
          }
        }

        // ② 再用便宜的兵把地盘铺满（1 级为主，钱多到 1 级预算用满才升 2 级）
        for (let k = 0; k < dem.need && got < maxPer; k++) {
          if (g.upkeepOfRegion(r).soldiers >= cap) break;
          const lvl = this.pickLevel(r, 1, false);
          if (!lvl) break;
          const spot = this.pickSpot(r, lvl);
          if (spot == null) break;
          const res = g.recruit(spot, lvl);
          if (!res.ok) break;
          this.stats.recruit++;
          got++;
          if (this.cfg.ai && this.cfg.ai.verbose) {
            g.log(`  AI 在 #${spot} 招募 ${lvl} 级兵（需求 ${dem.need}，攻坚需 ${dem.upgradeLevel || '-'} 级）`, 'ai');
          }
        }
      }
    }

    /** 选等级：从**够用的最低级**往上试，只受"招募价"和"军费"两道账约束（不限名额）。
     *  为什么是"够用的最低级"而不是"招得起的最高的"：
     *  1 级兵才 10 块钱、军费 2，占地盘就是它干的活；一上来就买高级兵，
     *  后期会变成"满场都是 2/4 级兵、1 级 3 级绝迹"，军费还特别重。
     *  军费：正常情况下，招完之后「库存 + 收入 - 全额军费」不能为负，否则会破产全灭。
     *  余粮豁免：如果仓库余额够全军烧 3 轮军费，就不看军费账了——该上就上。
     *  预算：1 级兵最多吃掉收入的 infantryShare，用满了才往上换 2 级。
     *  exact=true：只招 minLevel 这一级（攻坚用，别拿更贵的替代）
     *  minLevel：这一轮是冲着"啃硬目标"去的，就从那个等级开始试（不拿低级兵充数）。 */
    pickLevel(r, minLevel, exact) {
      const g = this.game, R = this.R;
      const c = g.soldierCounts(r);
      const income = r.nodes.length >= R.incomeMinRegionSize ? r.nodes.length * R.nodeIncome : 0;
      const up = g.upkeepOfRegion(r).upkeep;
      const treasury = r.warehouse ? r.warehouse.treasury : 0;
      const base = (this.cfg.ai && this.cfg.ai.reserve) || 0;
      const share = (this.cfg.ai && this.cfg.ai.infantryShare) || 0.7;
      const maxL1 = Math.max(1, Math.floor((income * share) / R.upkeep[1]));
      const runway = (this.cfg.ai && this.cfg.ai.runwayTurns) || 3;   // 亏得起几轮
      const low = Math.max(1, minLevel || 1);
      const top = exact ? low : R.maxLevel;

      for (let lvl = low; lvl <= top; lvl++) {
        if (lvl === 1 && (c[1] || 0) >= maxL1) continue;                                  // 一级兵预算已用满
        const cost = R.recruitCost[lvl];
        const u = R.upkeep[lvl];
        const reserve = base;
        if (cost > treasury - reserve) continue;
        const left = treasury - cost;
        // 军费要看"每回合净收支"，不是只看余额：余额再多，每回合都在亏也迟早破产溃散。
        //   养得起（up+u <= 收入）→ 随便招
        //   养不起 → 允许轻微赤字（最多亏收入的 50%），且存款要够烧 runway 轮
        const flow = income - (up + u);
        if (flow < 0) {
          if (lvl >= 3) continue;                  // 精锐兵（3/4 级）必须能自己养活自己
          if (left < (up + u) * runway) continue;  // 想打赤字战，存款得够把全军养 runway 轮
        }
        if (flow >= 0 && left < 0) continue;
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

    /* ---------------- 阶段三：动兵 ---------------- */
    attackPhase() {
      const g = this.game;
      const ids = g.nodes
        .filter(n => n.owner === this.fid && n.soldier && !n.acted)
        // 从低级到高级动：小兵先去捡空地/软柿子，把硬目标、仓库留给高级兵
        //（反过来就是"大王被派去占空地"，看着像等级搞反了）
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

    /** 比较"原地不动"和所有可行动作，返回最优 */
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
      sc += this.ownAdjacency(targetId) * this.W('ownAdjacency');   // 策略 2

      const threat = t.owner === null ? 1 : this.threatFactor(t.owner);  // 策略 4

      if (t.soldier) {                                               // 策略 3：消灭有生力量
        meta.kill = t.soldier;
        sc += this.W('killSoldier') * t.soldier * threat;
      }
      if (t.building === 'warehouse') {                              // 打仓库：钱蒸发 + 断图
        meta.wh = true;
        meta.whMul = this.warehouseMul(t);
        sc += this.W('warehouse') * threat * meta.whMul;
      } else if (t.building === 'fortress') {
        // 拆堡垒 = 干掉一个 2 级小兵的价值（同一套 killSoldier × 威胁 公式，兵级固定 2）
        sc += this.W('killSoldier') * 2 * threat;
      }
      if (t.owner !== null) {
        const cut = this.wouldSplit(targetId);                        // 策略 3：截断
        if (cut) { meta.cut = cut; sc += this.W('cutRegion') * cut; }
        sc += this.W('strongEnemy') * threat;                          // 策略 4：强敌优先
      }

      sc += this.scorePosition(targetId) * 0.6;                        // 落地后的保护（策略 5）
      sc += (s.soldier - 1) * 0.5;                                     // 高级兵多做点事

      // 别拿大王当小兵用：一片"空无一物"的无主地，1 级兵去占就够了，
      // 高级兵每高一级扣一份分（4 级兵去捡空地 = -24 分，基本就懒得动了，留着守家/打硬目标）
      if (!t.soldier && !t.building && g.alertAt(targetId) === 0) {
        sc -= this.W('gruntPenalty') * (s.soldier - 1);
      }

      // 策略 5：低级兵已经很安全了，就别为了鸡毛蒜皮跑出去送死
      if (s.soldier <= 2) {
        const curProt = this.protectionFrom(soldierId);
        const newProt = this.protectionFrom(targetId);
        if (curProt >= s.soldier && newProt < curProt) {
          sc -= this.W('leaveProtection') * (curProt - newProt);
        }
      }
      return { score: sc, meta };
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