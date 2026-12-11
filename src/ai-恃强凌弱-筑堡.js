/* ============================================================
 * ai-恃强凌弱-筑堡.js —— 势力 AI（恃强凌弱 + 收尾筑堡）
 *
 * 和 src/ai-恃强凌弱.js **完全一样**，只加了一件事：
 *   所有行动（招募 / 调遣 / 进攻）全部结束后，再单独跑一段「筑堡阶段」——
 *   · 只挑**挨着敌国**的空格建堡垒，评分 = 敌边×10 + 隔一格接敌×4 + 己方包围度
 *     （敌边 = 直接通往敌对节点的边；"隔一格"= 中间隔一格自家的地就到敌国，最多算一层）
 *     （对面必须是别人的图、且不是 1 格的孤岛残据；前后都不挨敌的后方格子不修）
 *   · 同分时选同势力邻居多的
 *   · 每回合最多 ai.fortressPerTurn 座（默认 1，设 0 就退化成纯恃强凌弱）
 *   · 钱不够、或者建完会交不起军费，就不建
 *
 * 为什么放在最后：堡垒会改警戒（自身 + 相邻己方格 +2），
 * 如果在行动中间修，前面已经算好的进攻/站位判断就跟场上不一样了；
 * 放到最后，这一回合的打法与恃强凌弱**逐字节一致**，只是收尾多修一座堡。
 *
 * 原版说明（保留）：
 *   五条策略：进攻优先连自己、削弱有生力量、恃强凌弱、警戒覆盖、低级兵靠保护
 *   AI 不碰规则，只调用 targetsFor / canMove / move / recruit / buildFortress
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
      this.fortressPhase();          // ← 唯一改动：所有行动都结束之后，才考虑修堡垒

      const s = this.stats, out = [];
      if (s.recruit) out.push('招募' + s.recruit);
      if (s.attack) out.push('进攻' + s.attack);
      if (s.move) out.push('调遣' + s.move);
      if (s.kill) out.push('歼兵' + s.kill);
      if (s.cut) out.push('切断' + s.cut);
      if (s.build) out.push('筑堡' + s.build);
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
      const base = (this.cfg.ai && this.cfg.ai.reserve) || 0;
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
        const reserve = base;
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

    /* ---------------- 阶段四：收尾筑堡 ---------------- */
    /** 所有行动结束后才跑：只挑**紧贴敌国领土**的空格修堡垒。
     *
     *  怎么挑：数这个格子有几条边直接通向敌国领土（对面是别人家的图、且不是 1 格孤岛），
     *  边数越多越优先 —— 堡垒的 +2 警戒只罩自身和相邻己方格，砌在后方纯属浪费。
     *  同分时优先"周围己方格多"的（自家腹地的前沿，不容易被反手夺走）。
     *
     *  限制：
     *    · 每回合最多 ai.fortressPerTurn 座（默认 1，设 0 = 退化成纯恃强凌弱）
     *    · 不碰还有兵/已有建筑的格子（规则本来也禁止）
     *    · 建完不能把仓库拖破产：留 reserve，且「库存 − 造价 + 收入 − 军费 ≥ 0」
     *      （余额够烧 runwayTurns 轮军费时直接豁免）
     */
    fortressPhase() {
      const g = this.game;
      // 0 是合法值（= 完全不修），所以不能写 `|| 1`
      const rawMax = this.cfg.ai ? this.cfg.ai.fortressPerTurn : undefined;
      const maxPer = rawMax == null ? 1 : Math.max(0, rawMax | 0);
      let built = 0;

      for (let k = 0; k < maxPer; k++) {
        // 两档：先看"直接接敌"的格子（foe>0），一个都没有才退到"隔一格接敌"的（near>0）
        let best = null, bestScore = -Infinity;
        let bestNear = null, bestNearScore = -Infinity;
        for (const r of g.regionsOf(this.fid)) {
          if (!r.warehouse) continue;
          if (r.nodes.length < 3) continue;               // 1~2 格的图修堡没意义（也不够钱）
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

    /** 这块图现在修一座堡垒会不会把军费账拖崩 */
    canAffordFortress(r) {
      const g = this.game, R = this.R;
      const cost = R.fortressCost;
      const treasury = r.warehouse ? r.warehouse.treasury : 0;
      const base = (this.cfg.ai && this.cfg.ai.reserve) || 0;
      if (treasury - cost < base) return false;
      const income = r.nodes.length >= R.incomeMinRegionSize ? r.nodes.length * R.nodeIncome : 0;
      const up = g.upkeepOfRegion(r).upkeep;
      const left = treasury - cost;
      const runway = (this.cfg.ai && this.cfg.ai.runwayTurns) || 3;
      if (left >= up * runway) return true;              // 够烧几轮 → 军费账作废
      return left + income - up >= 0;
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

      const prey = t.owner === null ? 1 : this.preyFactor(t.owner);  // 策略 4：恃强凌弱

      if (t.soldier) {                                               // 策略 3：消灭有生力量
        meta.kill = t.soldier;
        sc += this.W('killSoldier') * t.soldier * prey;
      }
      if (t.building === 'warehouse') {                              // 打仓库：钱蒸发 + 断图
        meta.wh = true;
        meta.whMul = this.warehouseMul(t);
        sc += this.W('warehouse') * prey * meta.whMul;
      } else if (t.building === 'fortress') {
        // 拆堡垒 = 干掉一个 2 级小兵的价值（同一套 killSoldier × 软柿子系数 公式，兵级固定 2）
        sc += this.W('killSoldier') * 2 * prey;
      }
      if (t.owner !== null) {
        const cut = this.wouldSplit(targetId);                        // 策略 3：截断
        if (cut) { meta.cut = cut; sc += this.W('cutRegion') * cut; }
        sc += this.W('weakEnemy') * prey;                              // 策略 4：捏软柿子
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

    /** 各势力综合实力（越弱越好吃，用于"恃强凌弱"） */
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

    /** 0.45 ~ 1.65：我比对手强多少，就多想去打它（恃强凌弱 / 欺软怕硬）。
     *  自己远强于对方 → 1.65，势均力敌 → 1.05，对方远强于我 → 0.45，
     *  一来一回差 3.7 倍，所以会先挑软柿子，硬骨头躲着走。
     *  每回合算一次就缓存（strengthOf 要遍历全图）。 */
    preyFactor(enemyFid) {
      if (!this._strengthCache) {
        this._strengthCache = new Map();
        this._myStrength = this.strengthOf(this.fid);
      }
      let theirs = this._strengthCache.get(enemyFid);
      if (theirs == null) {
        theirs = this.strengthOf(enemyFid);
        this._strengthCache.set(enemyFid, theirs);
      }
      const ratio = this._myStrength / (this._myStrength + theirs + 1e-9);
      const lo = (this.cfg.ai && this.cfg.ai.preyMin) || 0.3;
      const hi = (this.cfg.ai && this.cfg.ai.preyMax) || 1.9;
      return lo + (hi - lo) * ratio;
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