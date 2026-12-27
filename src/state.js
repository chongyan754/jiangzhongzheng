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

  // 八方向（山连片、山贴着的格子都按它算）
  const D8 = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

  /* ---------------- 进山 / 祭祀的事件表 ----------------
   * 只有玩家会碰这些（AI 不进山、不祭祀），所以文案写足一点，别写成干巴巴的数值。
   * {山} 会被替换成那座山的名字。copper 是这个事件额外给的铜钱。 */
  const EXPLORE_EVENTS = [
    {
      name: '不归',
      text: '{山}的山道上起了雾。探索队进去之后就再没出来。第三天，风从谷口吹回来，卷着一片认不出是谁的衣角。',
      copper: 0
    },
    {
      name: '珍宝',
      text: '探索队从{山}深处掘出一件稀世珍宝，连夜献于大王阶前。满座失声，大王抚掌大笑，别的赏赐并没有。',
      copper: 0
    },
    {
      name: '沉船',
      text: '{山}背阴处露出一截船骨，舱底散着十五串铜钱，还带着海水的腥气。',
      copper: 15
    },
    {
      // 这条是钩子：不写"打道回府"，写"里面还有"，让大王自己接着掏钱
      name: '更深',
      text: '探索队自{山}的云雾里折回，人人脸色发白，眼里却压不住光。他们在山腹撞见一道石门，门缝里透出金光，' +
        '风从门后涌出来，像潮水。领队跪在阶前只说了六个字——大王，里面还深。再拨一回钱粮，臣愿再往里走一程。',
      copper: 0
    },
    {
      name: '祥瑞',
      text: '山顶有白鹿踏云而过，探索队伏地叩首。回来都说这是祥瑞，主风调雨顺、国泰民安。',
      copper: 0
    }
  ];

  const SACRIFICE_EVENTS = [
    {
      name: '圆满',
      text: '{山}脚下筑起三层土坛，三牲齐备。香烟直直地升上去，一丝风也没有，祭祀圆满完成。',
      copper: 0
    },
    {
      name: '金陨',
      text: '祭祀刚毕，天色骤暗，一块黑石砸进坛前，砸出半尺深的坑。众人近前一瞧——竟是块金子铸的陨石。',
      copper: 50
    },
    {
      name: '不满',
      text: '祭火忽然全灭了。风向倒转，祭品滚落泥里，谁也不敢出声。上天对你，似乎很不满意。',
      copper: 0
    }
  ];

  /* ---------------- 外交（纯摆设）：劝降 / 羞辱 ----------------
   * 只有玩家用得着，AI 一律硬气：不管写什么，都会拒绝，还要骂回来。
   * {敌} = 对方势力名，{首领} = 对方首领名，{我} = 自己势力名。 */
  const DIPLO_DEFAULT = {
    persuade: '将军据一处孤仓，四面皆敌，守得了一时，守不了一世。何不弃暗投明，共图大业？',
    humiliate: '汝等鼠辈，也配占这一方水土？速速开门来降，尚可留个全尸。'
  };

  const DIPLO_REFUSE = {
    persuade: [
      '{敌}的{首领}把劝降书就着灯火看完，抬手扔进火盆：「你我之间，只有刀说话。' +
        '回去告诉{我}——下次见面，我请他看自己的头挂在城门上。」',
      '{首领}笑了很久。笑完，他叫人取来纸笔，回信上只写了六个字：「明日午时，城下。」',
      '{首领}没有回信。他叫厨子把使者留下，汤盛在漆盘里，托人原样送回{我}的营帐，' +
        '盘底压着那张劝降书，一个字没改。',
      '{首领}当着满营将士把劝降书一条一条念出来，念一句，底下笑一声。念完他把纸点上火：' +
        '「{我}的脑子，怕是让山里的雾给泡烂了。」',
      '{首领}让人在城头挂起一面白旗。使者驰回营报喜，半路上才看清——白旗上绣着{我}的名字，' +
        '旗杆底下挂着一排人头。'
    ],
    humiliate: [
      '{首领}听罢，把杯中酒泼在地上：「{我}这号人物，也配在我檐下骂街？回去说一声，' +
        '他家的祖坟我看过了，风水不错，正缺个伴。」',
      '骂声未落，城头一排弓手就抬了手。{首领}在垛口后面慢条斯理地喊：「再骂大声点，' +
        '我好听清是哪个村的口音。」',
      '{首领}没生气。他叫人取来一面铜镜，举到使者面前：「看看你们家{我}那张脸——' +
        '骂人的时候，比挨骂的还难看。」',
      '使者骂完，{首领}亲自击掌三声：「好！骂得痛快！赏他一瓢马尿润润嗓子，再让他原话带回去。」',
      '{首领}听完只问了一句：「{我}家里还剩几口人？」使者不敢答。{首领}摆摆手：' +
        '「那就都留着吧，将来好有个人替他收尸。」'
    ]
  };

  /* ---------------- 灭国：敌首的两种下场 ----------------
   * 50% 死于乱军（只念一段，没有选项）；50% 被俘（三条路：招降 / 处决 / 收入后宫）。
   * {敌} = 敌势力名，{首领} = 敌首领名，{我} = 我方势力名，{首领我} = 我方首领名。 */
  const FATE_KILLED = [
    '城破时{首领}还在仓库里清点最后一批铜钱。乱军涌进来，一刀砍在他后颈上，人就倒在钱堆里。' +
      '{敌}的旗从城头落下来，盖住他的脸，风一吹，露出半只没闭上的眼睛。',
    '{首领}是在巷战里没的。他带着最后三名亲兵堵在仓库门口，被人从背后捅穿。' +
      '清点战场时谁也没认出他——直到有人翻出他腰上那枚{敌}的印。',
    '{首领}见大势已去，把{敌}的旗亲手烧了，然后一个人走进火里。火烧了半夜，' +
      '第二天从灰里扒出来的东西，认不出是人是甲。'
  ];

  const FATE_CAPTURED_INTRO =
    '{首领}没有跑。他坐在仓库的门槛上，把剑横在膝上，等你的兵进来。' +
    '刀架到脖子上时，他抬头看了你一眼，把剑推到地上：「成王败寇，不劳你们动手。」';

  /** 三条路：玩家说的话（可改）+ 敌首的反应 */
  const FATE_CHOICES = {
    recruit: {
      label: '招降',
      declare: '朕念你也算一方之主，跪下来，往事一笔勾销，仍用你做个前部先锋。',
      react: [
        '{首领}伏在地上，肩膀抖了很久。抬起头时，眼里已经没有火：「{我}不杀我，我就替{我}去杀别人。' +
          '只有一件事——{敌}的旗，能不能别烧？」',
        '{首领}磕了三个头，额上见血。起身时他说：「臣这条命是{我}赏的。{敌}的旧部，臣去替{我}收。」' +
          '说完自己解了甲，跟着兵走了，一次头也没回。'
      ]
    },
    execute: {
      label: '处决',
      declare: '拖下去，斩。',
      react: [
        '{首领}被按在阶下，脖子抵着刀。他没有求饶，只盯着{我}的靴子看了很久，最后说：' +
          '「动手吧，别让我跪着死。」刀落。风把{敌}的旗吹到你脚边。',
        '{首领}自己把头发拢到一边，露出脖子：「我这一生，只求死得体面一点。」' +
          '刀很快。收尸的人说，他脸上是笑的。'
      ]
    },
    harem: {
      label: '收入后宫',
      declare: '这么杀了可惜。摘了冠，带进去。',
      react: [
        '满座哗然。{首领}自己把冠摘了，头发散下来，抬眼看{我}，忽然笑了一下：「大王原来要的不是我的城。」' +
          '他被褫去衣冠，改妆入内，{敌}的国书从此只写一个臣字。',
        '阶下静得能听见香灰落地。{首领}没有挣扎，只把腰间{敌}的旧印解下来放在地上，' +
          '轻声说：「这个，替我埋了。」然后跟着内侍走了进去。'
      ]
    }
  };

  /** 玩家被俘时：敌方首领随机挑一条，并说一句 */
  const FATE_ENEMY_CHOICE = {
    recruit: {
      label: '招降',
      say: '{首领}把刀往地上一插，居高临下看你：「跪吧。跪下来，我不杀你，还让你替我看城门。」',
      default: '你若要我这双膝，拿去便是。只是这座城，我不会替你去守。'
    },
    execute: {
      label: '处决',
      say: '{首领}没多看你一眼，只对身边人说：「留个全的，挂高点，让后面的人看清楚。」',
      default: '给把刀，我自己来。'
    },
    harem: {
      label: '收入后宫',
      say: '{首领}走过来，用刀鞘抬起你的下巴看了半晌：「长得还算齐整，这么杀了，可惜。」',
      default: '……'
    }
  };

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
        regionKey: null,     // 派生：所属「图」
        name: null,          // 这块地叫什么（开局 / 读老存档时现起）
        soldierName: null    // 驻在这格的小兵叫什么（名字跟着兵走）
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

      // 山：不可占领的格子按八邻连成一片 = 一座山（只有"网格 + 地形"的图才有）
      this.mountains = [];
      this.mountainAt = null;   // 扁平表：格子 → 山 id（-1 = 可占领格）
      // 起名字用的独立随机源（不动主 rng，否则同一个种子的 AI 行为会跟以前对不上）
      this._nameRng = null;
      this._pool = null;
      this._usedNames = { cell: new Set(), soldier: new Set(), mountain: new Set() };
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
        n.soldierName = null;
      }

      // 名字：每一局重新起一遍（格子 + 山）。小兵的名字等招出来那一刻再起。
      const seedBase = opts.seed != null ? (opts.seed | 0) : (this.rng.getState ? this.rng.getState() : 20261205);
      this._nameRng = mulberry32((seedBase ^ 0x2f6a1b3d) >>> 0);
      this._pool = null;
      this._usedNames = { cell: new Set(), soldier: new Set(), mountain: new Set(), leader: new Set() };
      this.buildMountains();
      for (const n of this.nodes) n.name = this._pickName('cell');
      for (const m of this.mountains) m.name = this._pickName('mountain');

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

      // 首领名：开局就现起一份（外交、灭国弹窗要用；也保证存档前后字段一致）
      for (const f of this.factions) f.leader = this._pickName('leader');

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
        n.soldierName = null;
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
     * 名字：格子 / 小兵 / 山
     *
     *   · 规则就一条：从字库（names.js）里随机抽两个字拼起来
     *   · 同一类名字一局之内不重复（抽到重的再抽，实在抽不出来才加数字）
     *   · 走独立的随机源，不碰主 rng —— 同一个种子的地图和 AI 行为跟老版本一样
     * ========================================================= */

    /** 字库：优先 FACTION_CHARS（8694 个汉字），没有就退回 config 里的姓名字 */
    _namePool() {
      if (this._pool) return this._pool;
      let s = (typeof global.FACTION_CHARS === 'string') ? global.FACTION_CHARS : '';
      if (!s) s = ((this.cfg && this.cfg.factionNames) || []).join('');
      if (!s) s = '甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥';
      this._pool = Array.from(s);
      return this._pool;
    }

    /** 现起一个名字。kind:'cell' | 'soldier' | 'mountain' */
    _pickName(kind) {
      const pool = this._namePool();
      if (!this._nameRng) {
        const st = this.rng && this.rng.getState ? this.rng.getState() : 20261205;
        this._nameRng = mulberry32((st ^ 0x2f6a1b3d) >>> 0);
      }
      if (!this._usedNames) this._usedNames = { cell: new Set(), soldier: new Set(), mountain: new Set() };
      const used = this._usedNames[kind] || (this._usedNames[kind] = new Set());
      for (let t = 0; t < 400; t++) {
        const name = pool[(this._nameRng() * pool.length) | 0] + pool[(this._nameRng() * pool.length) | 0];
        if (!used.has(name)) { used.add(name); return name; }
      }
      // 兜底：字库太小 / 同名字太多，加个数字，别死循环
      for (let i = 2; i < 99999; i++) {
        const name = pool[i % pool.length] + pool[(i * 7 + 3) % pool.length] + i;
        if (!used.has(name)) { used.add(name); return name; }
      }
      return pool[0] + pool[0];
    }

    /** 补齐所有名字：新开局不用管，老存档（当时还没存过名字）读进来时现起一份。
     *  已经有的名字原样留着，并记进"已用"表，新起的名字不会跟它撞。 */
    ensureNames() {
      this._usedNames = { cell: new Set(), soldier: new Set(), mountain: new Set(), leader: new Set() };
      for (const n of this.nodes) {
        if (n.name) this._usedNames.cell.add(n.name);
        if (n.soldier && n.soldierName) this._usedNames.soldier.add(n.soldierName);
      }
      for (const m of this.mountains) if (m.name) this._usedNames.mountain.add(m.name);
      // 首领名：老存档里没有这一项，读进来时现起一个（外交 / 灭国弹窗要用）
      for (const f of this.factions) {
        if (f.leader) this._usedNames.leader.add(f.leader);
      }
      for (const f of this.factions) if (f && !f.leader) f.leader = this._pickName('leader');
      for (const n of this.nodes) if (!n.name) n.name = this._pickName('cell');
      for (const m of this.mountains) if (!m.name) m.name = this._pickName('mountain');
      this._fixSoldierNames();
      return this;
    }

    /** 小兵名跟着兵走：有兵没名 → 现起；没兵却还留着名 → 清掉。
     *  撤回、读老档、兵被打死之后都靠它对齐（已有的名字一律不动）。 */
    _fixSoldierNames() {
      if (!this._usedNames) this._usedNames = { cell: new Set(), soldier: new Set(), mountain: new Set(), leader: new Set() };
      const used = this._usedNames.soldier || (this._usedNames.soldier = new Set());
      for (const n of this.nodes) {
        if (!n.soldier) { if (n.soldierName) n.soldierName = null; continue; }
        if (!n.soldierName) { n.soldierName = this._pickName('soldier'); continue; }
        used.add(n.soldierName);      // 撤回退回来的名字要占回坑位，免得以后又发一次同样的名
      }
    }

    /* =========================================================
     * 山：不可占领的格子，与其八邻里的同类格子连成一片 = 一座山
     *
     *   · 只有"网格 + 地形"的地图才有山（异形图 / 纯网格没有不可占领格）
     *   · 编号按行优先扫描顺序来，同一张图重建出来永远是同一套 id
     *     —— 存档只存"名字数组"，读档时靠这个顺序对回去
     *   · 山不可占领、不可驻军，只能贴在山的势力去探索 / 祭祀
     * ========================================================= */
    buildMountains() {
      const G = this.graph;
      this.mountains = [];
      this.mountainAt = null;
      if (!G || G.meta.type !== 'grid' || !G.cells) return this.mountains;

      const w = G.meta.width, h = G.meta.height, cells = G.cells;
      const at = new Int32Array(w * h).fill(-1);
      const isMtn = (x, y) => x >= 0 && y >= 0 && x < w && y < h && cells[y * w + x] < 0;

      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          if (!isMtn(x, y) || at[y * w + x] >= 0) continue;
          const id = this.mountains.length;
          const list = [];
          const stack = [x, y];
          at[y * w + x] = id;
          while (stack.length) {
            const cy = stack.pop(), cx = stack.pop();
            list.push(cx, cy);
            for (let d = 0; d < 8; d++) {
              const nx = cx + D8[d][0], ny = cy + D8[d][1];
              if (!isMtn(nx, ny) || at[ny * w + nx] >= 0) continue;
              at[ny * w + nx] = id;
              stack.push(nx, ny);
            }
          }
          this.mountains.push({ id, cells: list, name: null, nbrs: null, cx: 0, cy: 0 });
        }
      }

      // 重心（画名字用）
      for (const m of this.mountains) {
        let sx = 0, sy = 0;
        const cnt = m.cells.length / 2;
        for (let i = 0; i < m.cells.length; i += 2) { sx += m.cells[i]; sy += m.cells[i + 1]; }
        m.cx = sx / cnt + 0.5;
        m.cy = sy / cnt + 0.5;
      }

      this.mountainAt = at;
      return this.mountains;
    }

    /** 这座山贴着的可占领格（八邻），第一次算完缓存在山身上 */
    mountainNeighbors(m) {
      if (!m) return [];
      if (m.nbrs) return m.nbrs;
      const G = this.graph;
      const out = [];
      if (!G || !G.cells) { m.nbrs = out; return out; }
      const w = G.meta.width, h = G.meta.height, cells = G.cells;
      const seen = new Set();
      for (let i = 0; i < m.cells.length; i += 2) {
        const x = m.cells[i], y = m.cells[i + 1];
        for (let d = 0; d < 8; d++) {
          const nx = x + D8[d][0], ny = y + D8[d][1];
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const id = cells[ny * w + nx];
          if (id < 0 || seen.has(id)) continue;
          seen.add(id);
          out.push(id);
        }
      }
      m.nbrs = out;
      return out;
    }

    /** 坐标 → 山（不在山里就返回 null） */
    mountainOf(x, y) {
      if (!this.mountainAt) return null;
      const w = this.graph.meta.width, h = this.graph.meta.height;
      if (x < 0 || y < 0 || x >= w || y >= h) return null;
      const id = this.mountainAt[y * w + x];
      return id >= 0 ? (this.mountains[id] || null) : null;
    }

    /** 这座山贴着哪几家势力 → [{ fid, cells }] */
    mountainFactions(m) {
      const counts = new Map();
      for (const id of this.mountainNeighbors(m)) {
        const o = this.nodes[id].owner;
        if (o === NEUTRAL) continue;
        counts.set(o, (counts.get(o) || 0) + 1);
      }
      return Array.from(counts, pair => ({ fid: pair[0], cells: pair[1] }));
    }

    /** 这家势力的领土是否与这座山直接相接 */
    mountainTouchesFaction(m, fid) {
      if (!m || fid === NEUTRAL) return false;
      for (const id of this.mountainNeighbors(m)) if (this.nodes[id].owner === fid) return true;
      return false;
    }

    /* =========================================================
     * 铜钱：进山探索 / 祭祀这些事按"整家势力"记账
     * ========================================================= */
    copperOfFaction(fid) {
      let sum = 0;
      for (const r of this.regionsOf(fid)) if (r.warehouse) sum += r.warehouse.treasury;
      return sum;
    }

    /** 从这家势力的仓库里扣钱：钱最多的仓先扣。扣不起就一分不动。 */
    payFaction(fid, cost) {
      cost = Math.max(0, cost | 0);
      const regions = this.regionsOf(fid).filter(r => r.warehouse);
      let have = 0;
      for (const r of regions) have += r.warehouse.treasury;
      if (have < cost) return { ok: false, reason: `铜钱不足（需 ${cost}，只有 ${have}）` };
      regions.sort((a, b) => b.warehouse.treasury - a.warehouse.treasury);
      let left = cost;
      for (const r of regions) {
        if (left <= 0) break;
        const take = Math.min(left, r.warehouse.treasury);
        r.warehouse.treasury -= take;
        left -= take;
        this._syncCopper(r);
      }
      return { ok: true, paid: cost, left: have - cost };
    }

    /** 给这家势力进钱：进钱最多的那个仓库 */
    gainFaction(fid, amount) {
      amount = Math.max(0, amount | 0);
      if (!amount) return 0;
      const regions = this.regionsOf(fid).filter(r => r.warehouse);
      if (!regions.length) return 0;
      regions.sort((a, b) => b.warehouse.treasury - a.warehouse.treasury);
      regions[0].warehouse.treasury += amount;
      this._syncCopper(regions[0]);
      return amount;
    }

    /** 玩家能不能对这座山动手：得是"你自己"（不是 AI 托管）且领土直接贴着山 */
    canUseMountain(m, fid) {
      fid = fid == null ? this.current : fid;
      const f = this.factions[fid];
      if (!m) return { ok: false, reason: '这里没有山' };
      if (!f) return { ok: false, reason: '没有这个势力' };
      if (f.ai) return { ok: false, reason: '进山、祭祀只有你自己能下令（AI 不兴这套）' };
      if (!this.mountainTouchesFaction(m, fid)) return { ok: false, reason: '你的势力没有与这座山直接相接' };
      return { ok: true };
    }

    /** 进山探索：先扣铜钱，再随机抽一件事（五件里一件，四件白跑一趟） */
    mountainExplore(mountainId, fid) {
      fid = fid == null ? this.current : fid;
      const m = this.mountains[mountainId];
      const chk = this.canUseMountain(m, fid);
      if (!chk.ok) return chk;
      const cost = this.rules.exploreCost;
      const pay = this.payFaction(fid, cost);
      if (!pay.ok) return pay;

      const ev = EXPLORE_EVENTS[Math.floor(this.rng() * EXPLORE_EVENTS.length)] || EXPLORE_EVENTS[0];
      const mname = m.name || '无名之山';
      const say = ev.text.replace(/\{山\}/g, mname);
      const gain = ev.copper ? this.gainFaction(fid, ev.copper) : 0;
      this.log(`【${this.factionName(fid)}】遣人进「${mname}」探索（-${cost} 铜钱）。${say}` +
        (gain ? `（+${gain} 铜钱）` : ''), 'lore',
        { kind: 'explore', faction: fid, mountain: m.id, cost, event: ev.name, copper: gain });
      return {
        ok: true, cost, gain, event: ev, text: say,
        mountain: { id: m.id, name: mname }, faction: fid, factionName: this.factionName(fid)
      };
    }

    /** 祭祀：先扣一大笔铜钱，再随机抽一件事（三件里一件，多半是白烧） */
    mountainSacrifice(mountainId, fid) {
      fid = fid == null ? this.current : fid;
      const m = this.mountains[mountainId];
      const chk = this.canUseMountain(m, fid);
      if (!chk.ok) return chk;
      const cost = this.rules.sacrificeCost;
      const pay = this.payFaction(fid, cost);
      if (!pay.ok) return pay;

      const ev = SACRIFICE_EVENTS[Math.floor(this.rng() * SACRIFICE_EVENTS.length)] || SACRIFICE_EVENTS[0];
      const mname = m.name || '无名之山';
      const say = ev.text.replace(/\{山\}/g, mname);
      const gain = ev.copper ? this.gainFaction(fid, ev.copper) : 0;
      this.log(`【${this.factionName(fid)}】在「${mname}」设坛祭祀（-${cost} 铜钱）。${say}` +
        (gain ? `（+${gain} 铜钱）` : ''), 'lore',
        { kind: 'sacrifice', faction: fid, mountain: m.id, cost, event: ev.name, copper: gain });
      return {
        ok: true, cost, gain, event: ev, text: say,
        mountain: { id: m.id, name: mname }, faction: fid, factionName: this.factionName(fid)
      };
    }

    /* =========================================================
     * 改名 / 檄文（都只有玩家用得上，AI 不参与）
     * ========================================================= */

    /** 改名。kind：'cell'（格子）| 'soldier'（小兵）| 'mountain'（山）
     *  target：格子/小兵传节点 id，山传山 id。
     *  只能改自己的：自己的格子、自己控制的小兵、与自己相接的山。 */
    rename(kind, target, name, fid) {
      fid = fid == null ? this.current : fid;
      const f = this.factions[fid];
      if (!f) return { ok: false, reason: '没有这个势力' };
      if (f.ai) return { ok: false, reason: '改名只有你自己能改（AI 不识字）' };
      const raw = String(name == null ? '' : name).trim().replace(/\s+/g, ' ');
      if (!raw) return { ok: false, reason: '名字不能是空的' };
      if (raw.length > 12) return { ok: false, reason: '太长了（最多 12 个字）' };

      if (kind === 'mountain') {
        const m = this.mountains[target];
        if (!m) return { ok: false, reason: '没有这座山' };
        if (!this.mountainTouchesFaction(m, fid)) return { ok: false, reason: '这座山没有与你的领土相接' };
        const old = m.name;
        m.name = raw;
        this.log(`【${f.name}】把一座山改名：「${old || '无名'}」→「${raw}」`, 'sys',
          { kind: 'rename', faction: fid, mountain: m.id, from: old, to: raw });
        return { ok: true, from: old, to: raw };
      }

      const n = this.nodes[target];
      if (!n) return { ok: false, reason: '没有这个格子' };
      if (n.owner !== fid) return { ok: false, reason: '这块地不是你的' };

      if (kind === 'soldier') {
        if (!n.soldier) return { ok: false, reason: '这格没有小兵' };
        const old = n.soldierName;
        n.soldierName = raw;
        this.log(`【${f.name}】在 (${n.x},${n.y}) 给麾下小兵赐名：「${old || '无名'}」→「${raw}」`, 'sys',
          { kind: 'rename', faction: fid, node: n.id, x: n.x, y: n.y, from: old, to: raw });
        return { ok: true, from: old, to: raw };
      }

      const old = n.name;
      n.name = raw;
      this.log(`【${f.name}】把 (${n.x},${n.y}) 改名：「${old || '无名'}」→「${raw}」`, 'sys',
        { kind: 'rename', faction: fid, node: n.id, x: n.x, y: n.y, from: old, to: raw });
      return { ok: true, from: old, to: raw };
    }

    /** 张布檄文：写什么都行，向全图公示，纯摆设（不改任何数值），进日志 */
    publishEdict(text, fid) {
      fid = fid == null ? this.current : fid;
      const f = this.factions[fid];
      if (!f) return { ok: false, reason: '没有这个势力' };
      if (f.ai) return { ok: false, reason: '檄文只有你自己能写（AI 不识字）' };
      // 保留换行：一行一行地收拾（去掉行首尾空白、多空格压成一个），空行不要
      const lines = String(text == null ? '' : text)
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map(l => l.replace(/[ \t\u3000]+/g, ' ').trim())
        .filter(Boolean);
      if (!lines.length) return { ok: false, reason: '檄文不能是空的' };
      const body = lines.join('\n');   // 不设字数上限：这是一套连服务器都没有的单机，随你写
      // 战报只有一行，把换行压成「／」；弹窗和横幅里照样按原样分行走
      const flat = body.replace(/\n/g, ' ／ ');
      // 注意：data 里别用 text 这个键 —— log() 会把 data 的字段盖到日志条目上，text 会被顶掉
      this.log(`【${f.name}】张布檄文，遍示全图：「${flat}」`, 'lore',
        { kind: 'edict', faction: fid, edict: body });
      return { ok: true, text: body, lines: lines.length };
    }

    /* =========================================================
     * 外交（纯摆设）：劝降 / 羞辱
     *   · 只走仓库：点敌方的仓库格子才谈得上"遣使"
     *   · 文案玩家自定义，AI 一律拒绝并骂回来 —— 一个字的数值都不改
     * ========================================================= */

    /** 首领名：第一次用到时现起一个，之后固定（存档里也带着） */
    leaderName(fid) {
      const f = this.factions[fid];
      if (!f) return '无名之首';
      if (!f.leader) f.leader = this._pickName('leader');
      return f.leader;
    }

    diplomacy(kind, nodeId, text, fid) {
      fid = fid == null ? this.current : fid;
      const me = this.factions[fid];
      if (!me) return { ok: false, reason: '没有这个势力' };
      if (me.ai) return { ok: false, reason: '只有你自己能遣使（AI 不办外交）' };
      const n = this.nodes[nodeId];
      if (!n) return { ok: false, reason: '没有这个格子' };
      const tgt = n.owner;
      if (tgt == null) return { ok: false, reason: '这块地没有主人，骂给谁听' };
      if (tgt === fid) return { ok: false, reason: '对着自己的仓库骂街，成何体统' };
      if (n.building !== 'warehouse') return { ok: false, reason: '外交只走仓库：点敌方的仓库格子再遣使' };

      const k = kind === 'humiliate' ? 'humiliate' : 'persuade';
      const say = String(text == null ? '' : text).replace(/\s+/g, ' ').trim() || DIPLO_DEFAULT[k];
      const reply = pick(this.rng, DIPLO_REFUSE[k])
        .replace(/\{敌\}/g, this.factionName(tgt))
        .replace(/\{首领\}/g, this.leaderName(tgt))
        .replace(/\{我\}/g, me.name);

      const head = k === 'humiliate' ? '遣使羞辱' : '遣使劝降';
      this.log(`【${me.name}】${head}「${this.factionName(tgt)}」（${n.x},${n.y}）：${say} ／ ${reply}`, 'lore',
        { kind: 'diplomacy', mode: k, faction: fid, target: tgt, node: n.id, diplomacyText: say, reply });
      return {
        ok: true, kind: k, by: fid, text: say, reply,
        target: { id: tgt, name: this.factionName(tgt), leader: this.leaderName(tgt) },
        me: { id: fid, name: me.name, leader: this.leaderName(fid) }
      };
    }

    /** 外交的默认文案（玩家点开弹窗时预填的那段） */
    diplomacyDefault(kind) {
      return DIPLO_DEFAULT[kind === 'humiliate' ? 'humiliate' : 'persuade'];
    }

    /* =========================================================
     * 灭国：势力被吃掉之后的结算
     *   50% 敌首死于乱军（只念一段）
     *   50% 敌首被俘（招降 / 处决 / 收入后宫，各有一句话 + 一段反应）
     * 玩家自己被打掉时走同一套，只是角色对调
     * ========================================================= */

    /** 掷一次：谁死了、谁被俘，文案一并给全（不改任何数值，纯叙事） */
    fateStart(victimId, byId) {
      const v = this.factions[victimId];
      if (!v) return { ok: false, reason: '没有这个势力' };
      const by = this.factions[byId == null ? this.current : byId];
      const captured = this.rng() < 0.5;
      const fill = (s) => String(s)
        .replace(/\{敌\}/g, v.name)
        .replace(/\{首领\}/g, this.leaderName(victimId))
        .replace(/\{我\}/g, by ? by.name : '你')
        .replace(/\{首领我\}/g, by ? this.leaderName(by.id) : '你');
      if (!captured) {
        return {
          ok: true, mode: 'killed', victim: { id: victimId, name: v.name, leader: this.leaderName(victimId) },
          by: by ? { id: by.id, name: by.name } : null,
          text: fill(pick(this.rng, FATE_KILLED))
        };
      }
      return {
        ok: true, mode: 'captured', victim: { id: victimId, name: v.name, leader: this.leaderName(victimId) },
        by: by ? { id: by.id, name: by.name } : null,
        text: fill(FATE_CAPTURED_INTRO),
        choices: ['recruit', 'execute', 'harem'].map(k => ({
          key: k, label: FATE_CHOICES[k].label, declare: fill(FATE_CHOICES[k].declare)
        }))
      };
    }

    /** 玩家选了某一条：给出敌首的反应（并且记一笔战报） */
    fateDecide(choice, victimId, byId, declare) {
      const v = this.factions[victimId];
      const by = this.factions[byId == null ? this.current : byId];
      const c = FATE_CHOICES[choice];
      if (!v || !c) return { ok: false, reason: '没有这条路' };
      const fill = (s) => String(s)
        .replace(/\{敌\}/g, v.name)
        .replace(/\{首领\}/g, this.leaderName(victimId))
        .replace(/\{我\}/g, by ? by.name : '你')
        .replace(/\{首领我\}/g, by ? this.leaderName(by.id) : '你');
      const say = String(declare == null ? '' : declare).replace(/\s+/g, ' ').trim() || fill(c.declare);
      const react = fill(pick(this.rng, c.react));
      this.log(`【${by ? by.name : '你'}】破${v.name}，擒其首领${this.leaderName(victimId)}，择「${c.label}」。` +
        `曰：${say} ／ ${react}`, 'lore',
        { kind: 'fate', role: 'captor', choice, victim: victimId, by: by ? by.id : null, fateText: say, reply: react });
      return { ok: true, choice, label: c.label, text: say, reply: react };
    }

    /** 玩家被打掉、而且是被俘：敌方随机挑一条，配一句敌首的原话 + 你可以接的一句 */
    fateEnemyDecide(victimId, byId) {
      const v = this.factions[victimId];
      const by = this.factions[byId];
      const keys = ['recruit', 'execute', 'harem'];
      const key = pick(this.rng, keys);
      const c = FATE_ENEMY_CHOICE[key];
      if (!v || !by) return { ok: false, reason: '没有这条线' };
      const line = c.say.replace(/\{首领\}/g, this.leaderName(byId)).replace(/\{我\}/g, v.name);
      this.log(`【${by.name}】破{我}，生擒${this.leaderName(victimId)}，择「${c.label}」。${line}`, 'lore',
        { kind: 'fate', role: 'captive', choice: key, victim: victimId, by: byId });
      return { ok: true, choice: key, label: c.label, text: line, default: c.default };
    }

    /** 玩家被俘后自己接的一句话（记战报就行，不剩任何数值） */
    fatePlayerSay(victimId, byId, choice, say) {
      const v = this.factions[victimId];
      const by = this.factions[byId];
      const c = FATE_ENEMY_CHOICE[choice];
      if (!v || !by || !c) return { ok: false, reason: '没有这条线' };
      const body = String(say == null ? '' : say).replace(/\s+/g, ' ').trim() || c.default;
      this.log(`【${v.name}】${this.leaderName(victimId)}应曰：${body}`, 'lore',
        { kind: 'fate', role: 'captive-say', choice, victim: victimId, by: byId, fateText: body });
      return { ok: true, text: body };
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
            n.soldierName = null;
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
              this.nodes[victim].soldierName = null;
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
      this._fixSoldierNames();     // 撤回 / 断图撤兵之后，把"小兵名"跟兵对齐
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

    /** 玩家亲手操控的那一家（AI 托管时就是 null）。
     *  注意别用 this.current 代替：回合推进时它会被改成"正在行动的 AI"，
     *  拿它当玩家用，AI 的每一仗都会被当成你打的（灭国误弹的老根子）。 */
    playerFaction() {
      const f = this.factions.find(x => x && !x.ai);
      return f ? f.id : null;
    }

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
        nodes: this.nodes.map(n => ({
          owner: n.owner, building: n.building, soldier: n.soldier, acted: n.acted, treasury: n.treasury,
          // 小兵名必须一起快照：名字是跟着兵走的，只回滚 soldier 就会留下"兵回去了、名字还在原地"
          soldierName: n.soldierName || null
        })),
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
          leader: f.leader || undefined,   // 首领名（外交 / 灭国弹窗用），老存档没有就现起
          forceAI: f.forceAI || undefined,
          aiId: (global.AILoader && global.AILoader.idFor && global.AILoader.idFor(i, f.forceAI)) || undefined
        })),
        nodes: {
          owner: this.nodes.map(x => x.owner),
          building: this.nodes.map(x => B[x.building] || 0),
          soldier: this.nodes.map(x => x.soldier),
          acted: this.nodes.map(x => (x.acted ? 1 : 0)),
          treasury: this.nodes.map(x => x.treasury),
          // 名字：格子名 + 驻军的小兵名。老存档没有这两个字段，读档时现起
          names: this.nodes.map(x => x.name || ''),
          soldierNames: this.nodes.map(x => x.soldierName || '')
        },
        // 山名：按山 id（行优先扫描顺序）排；同一张图重建出来顺序永远一样
        mountains: this.mountains.map(m => m.name || ''),
        graves: this.graves.map(g => ({ id: g.id, faction: g.faction, round: g.round })),
        // 折线图数据：每回合各势力格数 / 兵力折算
        stats: this.stats.map(s => ({ round: s.round, cells: s.cells.slice(), power: s.power.slice() })),
        // 日志整份带走（结构化字段一并保留，读档后战报能原样接着看）
        logs: this.logs.map(l => Object.assign({}, l)),
        history: hist.map(s => ({
          // 快照压成"每节点几个数/串"，5 万格的大图也不会把存档撑到几十 MB
          // 第 6 项是小兵名（1.7.3 起）：没有它就撤回后名字会错位
          k: s.nodes.map(x => [x.owner, x.building, x.soldier, x.acted ? 1 : 0, x.treasury, x.soldierName || '']),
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

      // 名字：存档里有就用存档的；老存档（没有 names / soldierNames）留空，下面现起
      const nm = N.names || [];
      const snm = N.soldierNames || [];
      for (let i = 0; i < n; i++) {
        const nd = this.nodes[i];
        nd.name = (typeof nm[i] === 'string' && nm[i]) ? nm[i] : null;
        nd.soldierName = (typeof snm[i] === 'string' && snm[i]) ? snm[i] : null;
      }
      // 山：先按地形重建（编号顺序固定），再把存档里的山名按 id 对回来
      this.buildMountains();
      const mn = data.mountains || [];
      this.mountains.forEach((m, i) => {
        const s = mn[i];
        m.name = (typeof s === 'string' && s) ? s : null;
      });
      // 起名字用的随机源跟存档里的 rng 状态挂上，名字才可复现；缺的都现起一份
      this._nameRng = mulberry32(((data.rngState | 0) ^ 0x2f6a1b3d) >>> 0);
      this._pool = null;
      this.ensureNames();

      this.factions = (data.factions || []).map((f, i) => ({
        id: i,
        name: f.name || ('势力' + pad2(i + 1)),
        color: f.color || '#888',
        alive: f.alive !== false,
        ai: !!f.ai,
        leader: f.leader || null,             // 首领名：老存档没存，下面 ensureNames 会现起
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
            nodes: s.k.map(a => ({
              owner: a[0] == null ? null : a[0], building: a[1] || null, soldier: a[2] || 0,
              acted: !!a[3], treasury: a[4] || 0,
              soldierName: a[5] || null        // 老存档没这一项 → null，撤回时由 _fixSoldierNames 补
            })),
            current: s.current, round: s.round, graves: s.graves || [], faction: s.faction, turnId: s.turnId
          };
        }
        return {
          nodes: (s.nodes || []).map(n => Object.assign({ soldierName: null }, n)),
          current: s.current, round: s.round, graves: s.graves || [], faction: s.faction, turnId: s.turnId
        };
      });
      if (this.rng && this.rng.setState) this.rng.setState(data.rngState | 0);

      this._recoverAiIdsFromLogs();
      // 首领名：上面那次 ensureNames 跑在 factions 赋值之前，这里补一次（老存档没存过）
      for (const f of this.factions) if (!f.leader) f.leader = this._pickName('leader');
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
        // 名字也一起退回去（老存档的历史快照里没有这一项 → 交给 _fixSoldierNames 补）
        n.soldierName = o.soldierName || null;
      });
      this.current = s.current;
      this.round = s.round;
      this.graves = (s.graves || []).slice();
      this._fixSoldierNames();   // 只有"有兵没名"才会现起，已有的名字原样不动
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
              this.nodes[id].soldierName = null;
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
      const sName = s.soldierName;
      const fromName = this.factionName(s.owner);
      const toName = t.owner === NEUTRAL ? '无主' : this.factionName(t.owner);
      const victim = t.owner;
      // 打之前对面还有没有仓库 —— 灭国判定要用（"从有仓变成没仓"才算亡）
      const victimHadWh = (victim != null && this.factions[victim])
        ? this.regionsOf(victim).some(r => !!r.warehouse) : false;
      let killedLevel = 0, brokeWarehouse = false, lostCopper = 0;

      if (chk.kind === 'move') {
        this.log(`${fromName} 调遣：(${s.x},${s.y}) → (${t.x},${t.y})`, 'info', {
          kind: 'move', node: to, x: t.x, y: t.y, fromNode: from, by: s.owner, level: lvl
        });
      } else {
        // 跨出图界的进攻/占领：一条主记录，细节（拆仓、破垒、击杀）另记
        this.log(`${fromName} 进攻 ${toName} 的 (${t.x},${t.y})${t.name ? '「' + t.name + '」' : ''}：` +
          `${lvl} 级兵「${sName || '无名'}」破警戒 ${chk.alert}`, 'war', {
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
          this.log(`${fromName} 击杀了 ${toName} 的 ${killedLevel} 级小兵「${t.soldierName || '无名'}」（${t.x},${t.y}）`, 'war', {
            kind: 'kill', node: to, x: t.x, y: t.y, by: s.owner, against: victim, level: killedLevel,
            soldierName: t.soldierName
          });
          t.soldier = 0;
          t.soldierName = null;
        }
      }

      t.owner = s.owner;
      t.soldier = lvl;
      t.soldierName = sName;      // 名字跟着兵走
      // 图内调遣不消耗行动（可以反复挪），跨图进攻才消耗这一回合的行动
      t.acted = chk.kind === 'move' ? false : true;
      s.soldier = 0;
      s.soldierName = null;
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

      // 灭国：只在"跟你有关"的进攻里判 —— 你打别人，或者别人打你。
      // 这里必须用 playerFaction()，不能用 this.current：
      // 回合推进中 current 会被改成"正在行动的那家 AI"，用它判定就等于把 AI 的仗都算成你打的，
      // 于是每回合结束都莫名弹灭国卡（1.7.1 修的那个坑，这次是真根子）。
      // 「亡」的口径只有两种：一格不剩；或者打之前还有仓库、这一下最后一个仓库没了。
      // 光是被切成一块块孤格（孤格按规则不建仓）不算亡。
      const eliminated = [];
      const player = this.playerFaction();
      const involved = player != null && (s.owner === player || victim === player);
      if (chk.kind !== 'move' && victim != null && victim !== s.owner && involved) {
        const regions = this.regionsOf(victim);
        const hasCells = regions.length > 0;
        const hasWh = regions.some(r => !!r.warehouse);
        const vf = this.factions[victim];
        const wiped = !hasCells || (victimHadWh && !hasWh);
        if (vf && !vf.doomed && wiped) {
          vf.doomed = true;
          eliminated.push({ faction: victim, by: s.owner, reason: hasCells ? 'nowarehouse' : 'nocells' });
        }
      }
      if (eliminated.length) {
        if (!this.elimQueue) this.elimQueue = [];   // UI 每帧来取一次（drainElim）
        for (const e of eliminated) this.elimQueue.push(e);
      }
      return { ok: true, eliminated };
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
      n.soldierName = this._pickName('soldier');
      n.acted = !this.rules.newUnitsCanAct;
      if (this.onEvent) this.onEvent({ type: 'recruit', faction: n.owner, level });
      this.log(`${this.factionName(n.owner)} 在 (${n.x},${n.y})「${n.name || '无名之地'}」招募 ${level} 级小兵「${n.soldierName}」（-${chk.cost}）`, 'info', {
        kind: 'recruit', node: nodeId, x: n.x, y: n.y, faction: n.owner, level, cost: chk.cost,
        soldierName: n.soldierName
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