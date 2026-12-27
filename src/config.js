/* ============================================================
 * config.js —— 全局配置 / 规则常量
 * 所有"数值规则"集中在这里，后续改玩法优先动这个文件。
 * ============================================================ */
(function (global) {
  'use strict';

  // 每局随机给各势力配色：最纯粹的 random —— 每个势力一个 rgb(0~255, 0~255, 0~255)，
// 不加任何亮度/饱和度/去重限制。重开一局就是另一批颜色。
  function makeFactionColors(count) {
    const out = [];
    for (let i = 0; i < count; i++) {
      const r = (Math.random() * 256) | 0;
      const g = (Math.random() * 256) | 0;
      const b = (Math.random() * 256) | 0;
      out.push(`rgb(${r}, ${g}, ${b})`);
    }
    return out;
  }

  // 兼容旧接口：只按序号要一个颜色（不保证与别的势力不撞，初始化请用 makeFactionColors）
  function factionColor(i) {
    const h = (i * 137.508) % 360;
    const s = 55 + ((i * 17) % 3) * 9;
    const l = 48 + ((i * 7) % 3) * 6;
    return `hsl(${h.toFixed(1)}, ${s}%, ${l}%)`;
  }

  /* 势力名：一个字一个势力。字库来自 8000.o（src/names.js，8694 个不重复汉字），
   * 开局把这堆字洗一次牌，所以每局名字都不一样，一局之内也绝不会撞名。
   * 只有当势力数超过字库长度时才退回"字+数字"的后备方案。 */
  function makeFactionNames(rng, count) {
    const pool = (typeof FACTION_CHARS !== 'undefined' && FACTION_CHARS) ? FACTION_CHARS.split('') : [];
    const rand = rng || Math.random;
    const names = [];
    const arr = pool.slice();
    for (let i = 0; i < count && i < arr.length; i++) {
      const j = i + Math.floor(rand() * (arr.length - i));   // 部分 Fisher-Yates
      const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
      names.push(arr[i]);
    }
    const fallback = CONFIG.factionNames;
    for (let i = names.length; i < count; i++) {
      names.push(fallback[i % fallback.length] + Math.floor(i / fallback.length));
    }
    return names;
  }

  const CONFIG = {
    /* ---------- 势力名（旧接口；names.js 没加载时兜底用） ---------- */
    factionNames: ('赵钱孙李周吴郑王冯陈卫蒋沈韩杨朱秦尤许吕张孔曹严华金魏陶姜' +
      '谢邹喻苏潘葛范彭鲁韦马苗方俞任袁柳鲍唐薛雷').split(''),
    makeFactionNames,

    /* ---------- 地图 ---------- */
    map: {
      width: 20,
      height: 20,
      diagonal: true,      // 八方向连接
      defaultFile: 'maps/grid-20x20.json'
    },

    /* ---------- 规则 ---------- */
    rules: {
      factionCount: 0,            // 初始势力数；0 = 自动（总节点数 / nodesPerFaction）
      nodesPerFaction: 8,        // 自动模式：每个势力平均分到多少节点（400 格 → 50 家）
      startCopper: 10,           // 每个势力初始铜钱
      startNodesPerFaction: 2,   // 每个势力初始占据的相邻格子数

      nodeIncome: 1,             // 每节点每回合产出
      incomeMinRegionSize: 2,    // 「图」小于该节点数则不产钱（孤岛作废）
      logLimit: 0,               // 战报最多留多少条；0 = 不限（全部留着，可整份导出成 txt）

      maxLevel: 4,               // 小兵最高等级
      recruitCost: { 1: 10, 2: 20, 3: 30, 4: 40 },   // 招募花费
      upkeep: { 1: 2, 2: 6, 3: 18, 4: 54 },          // 每回合军费
      fortressCost: 15,          // 堡垒造价
      fortressDecay: 0.01,       // 每回合开始，每座堡垒有 3% 概率年久失修塌掉（0 = 不腐坏）

      // 山（不可占领格连成的一片）：只有玩家会碰，先扣钱再抽事件
      exploreCost: 10,           // 进山探索：花 10 铜钱，抽到沉船宝藏多 15
      sacrificeCost: 100,        // 祭祀：花 100 铜钱，抽到金陨石多 50

      // 警戒值：仓库/堡垒/小兵 向 自身节点 + 相邻己方节点 提供的警戒
      alert: {
        warehouse: 1,
        fortress: 2,
        soldier: { 1: 1, 2: 2, 3: 3, 4: 4 }
      },

      newUnitsCanAct: true,      // 新招募的小兵当回合能否行动
      debtWipesSoldiers: true,   // 军费结算后铜钱为负 → 该「图」小兵全灭
      resetCopperAfterDebt: true,// 破产后铜钱归零（false 则保留负数）
      historyLimit: 400,         // 撤回栈上限
      safeSkips: true            // 允许"确定不改变领土形状"的动作跳过全图重算（关掉=退回每次都全量重算的旧行为，用于对拍验证）
    },

    /* ---------- AI ---------- */
    ai: {
      enabled: true,
      humanFactions: [0],   // 人类玩家的势力；其余默认交给 AI
      verbose: false,       // true = 每个小动作都写日志
      reserve: 1,           // 招兵/修堡后至少留这么多铜钱（另外还要留够一轮军费）
      maxRecruitsPerRegion: 6,
      stepDelayMs: 1000,    // 每个 AI 势力行动完停顿多久（毫秒），方便观察；设 0 = 一口气跑完
      infantryShare: 0.7,   // 收入中用于养 1 级兵的比例，剩下的攒着换高级兵
      fortressPerTurn: 2,   // 「经典模式 · 筑堡」每回合最多修几座堡垒（1 = 削弱版，0 = 等于纯经典模式）
      recruitReserveTurns: 10, // 「筑堡爆兵」的军费护栏：扣掉造价后，仓库要能"零收入"烧这么多轮**当前**军费，才允许招
      recruitOnlyEnemy: false, // true = 只招"能打敌对势力格子"的兵；false = 无主荒地也算可占目标

      // 各项权重，改这里就能改 AI 性格
      weights: {
        take: 10,             // 占地基础分
        ownAdjacency: 6,      // 与自身领土相连的程度（策略 2）
        killSoldier: 20,      // 消灭一个兵：分 × 等级 × 敌人强度（策略 3）
        cutRegion: 30,        // 切断敌方领土：分 × 切出的块数（策略 3）
        warehouse: 30,        // 打仓库（钱蒸发 + 断图）：还会乘一个"仓库有多少钱"的系数，见下面两行
        warehouseCopperRef: 80, // 仓库攒到这么多铜钱，就按全额定值（warehouse × 1.0）
        warehouseFloor: 0.2,  // 仓库是空仓（0 铜钱）时的最低系数（warehouse × 0.2）
        fortressTarget: 15,   // 拆堡垒：**已停用**（七套 AI 都改成按"干掉 1 级小兵"计分）；键保留，删了会让老存档/老脚本静默少一项
        weakEnemy: 12,        // 恃强凌弱：对手越弱加成越高（策略 4）
        preyMin: 0.3,         // 对手远强于我时，打法系数（越小越怕硬骨头）
        preyMax: 1.9,         // 我远强于对手时，打法系数（越大越爱捏软柿子）
        strongEnemy: 12,      // 老版 AI（经典模式 / 骑士 / 海量小兵）用的"对强敌加成"，别删，删了它们会静默少这一项
        protection: 6,        // 站位受己方警戒保护（策略 5）
        positionOwnAdj: 2,    // 站位被己方领土包围
        leaveProtection: 7,   // 低级兵离开警戒区去远征的代价（策略 5）

        coverGain: 5,         // 小兵站位：覆盖到"缺警戒的前线格"加分（只算提升量，不重复计分）
        gruntPenalty: 8,      // 高级兵去抢"空无一物"的格子：每高一级扣这么多分（别拿大王当小兵用）
        minMoveGain: 1.5      // 收益不到这个值就不动（避免来回抖动）
      }
    },

    /* ---------- 渲染 ---------- */
    render: {
      cell: 30,        // 格子边长(px)
      gap: 3,          // 格子间隙
      padding: 14,
      neutralFill: '#2a2f3a',
      neutralStroke: '#3a4150',
      font: 'system-ui, "Microsoft YaHei", sans-serif',

      /* 节点模式（GraphRenderer）的粗细，都是"相对节点半径 R"的比例 */
      graphRadiusAvg: 0.54,    // R ≤ 平均点距 × 0.54
      graphRadiusMin: 0.50,    // R ≤ 最近点距 × 0.50（直径正好等于最近点距，不会叠在一起）
      graphRadiusMax: 200,     // 放大时 R 的上限(px)
      graphEdgeOwned: 0.90,    // 同一势力内部的边：宽 = 0.9R，夹在 6~48px
      graphEdgeNeutral: 0.65   // 无主的边：宽 = 0.65R，夹在 4.5~34px
    },

    /* ---------- 显示开关 ---------- */
    flags: {
      showLinks: false,   // 显示无向图连边
      showRegionTag: true // 显示「图」编号
    },

    factionColor: factionColor,          // 旧的按序号取色（不一定互不相撞）
    makeFactionColors: makeFactionColors  // 开局用：整局一次性随机出互不相撞的 RGB
  };

  global.CONFIG = CONFIG;
})(window);