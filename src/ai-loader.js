/* ============================================================
 * ai-loader.js —— 开局选择用哪个 AI 脚本
 *
 * 浏览器里没法列目录，所以可选脚本写死在下面的 AI_SCRIPTS 里。
 * 加一个 AI、或者改了文件名 → 在这里改一行就行。
 *
 * 玩法：
 *   页面加载时弹一个选择框，选中之后才去 <script> 加载那个文件，
 *   然后把它的 AIPlayer 类登记下来。
 *   选"随机混合"时，四个（或更多）脚本全部加载，每个势力按 fid
 *   固定分到其中一个 —— A 势力用经典模式、B 势力用恃强凌弱，互不干扰。
 *
 * 注意：每个 ai-*.js 都是自己定义 global.AIPlayer，谁最后加载谁占坑。
 * 所以这里每加载一个就立刻把类抓走，避免被下一个覆盖。
 * ============================================================ */
(function (global) {
  'use strict';

  /* 可选脚本清单（顺序就是选择框里的顺序）
   *   id   内部标识（也是存档/日志里显示的名字来源）
   *   name 选择框上显示的标题
   *   desc 一句话说明打法
   *   path 相对 index.html 的路径 */
  const AI_SCRIPTS = [
    {
      id: 'classic',
      name: '经典模式',
      desc: '先铺地盘，有钱才升到 2 级；前期稳，不冒进',
      path: 'src/ai-经典模式.js'
    },
    {
      id: 'builder',
      name: '经典模式 · 筑堡',
      desc: '和经典模式一样，只多一条：所有行动结束后，在"贴着敌人"的格子上修堡垒（直接接敌优先，没有空位才退一格）（每回合最多 1 座）',
      path: 'src/ai-经典模式-筑堡.js'
    },
    {
      id: 'swarm',
      name: '经典模式 · 筑堡爆兵',
      desc: '会修堡垒；只招"这回合招出来就能打下对面格子"的兵，仓库够烧 10 回合军费就一直招',
      path: 'src/ai-经典模式-筑堡爆兵.js'
    },
    {
      id: 'knight',
      name: '经典模式 · 骑士',
      desc: '最早的一版：有钱就上高级兵、高级兵先出手（会拿大王去占空地）',
      path: 'src/ai-经典模式-骑士.js'
    },
    {
      id: 'mass',
      name: '经典模式 · 海量小兵',
      desc: '攻坚兵和铺地盘分两笔账算，兵更多、更爱推线',
      path: 'src/ai-经典模式-海量小兵.js'
    },
    {
      id: 'bully',
      name: '恃强凌弱',
      desc: '优先挑最弱的邻国下手，硬骨头躲着走',
      path: 'src/ai-恃强凌弱.js'
    },
    {
      id: 'bullyfort',
      name: '恃强凌弱 · 筑堡',
      desc: '恃强凌弱（挑软柿子捏）+ 收尾修堡垒（贴着敌人的格子，每回合最多 1 座）',
      path: 'src/ai-恃强凌弱-筑堡.js'
    },
    {
      id: 'retro',
      name: '复古版',
      desc: '按 Slay 最高难度规格复刻：主动扩张、挑弱敌歼兵破仓，养兵之后用余钱在前线修堡垒',
      path: 'src/ai-复古版.js'
    },
    {
      id: 'supreme',
      name: '至尊版',
      desc: '占位脚本（暂照搬经典模式，权重 0 不出场）；后续只换这个 js 里的逻辑即可',
      path: 'src/ai-至尊版.js'
    }
  ];

  /* 混合模式的出厂配比：主力几套（尤其「海量小兵」占大头），两套"筑堡"各留 1 个坑。
     合计 10+1+1+10+10+10+1+0+0 = 43 个坑位（复古版、至尊版出厂不出场）。
     刷新页面 / aichance reset 都回到这套。 */
  const DEFAULT_WEIGHTS = {
    classic: 10,
    builder: 1,
    swarm: 1,
    knight: 10,
    mass: 10,
    bully: 10,
    bullyfort: 1,
    retro: 0,        // 复古版：暂时出场概率 0（想让它回来：aichance 复古 1）
    supreme: 0       // 至尊版：占位，暂不出场
  };

  const MIX = {
    id: '__mix',
    name: '随机混合',
    desc: '每个势力随机分到一个脚本，各打各的（同一势力整局不变）'
  };

  const AILoader = {
    scripts: AI_SCRIPTS,
    classes: {},        // id → AIPlayer 类
    mode: 'single',     // 'single' | 'mix'
    weights: {},        // id → 出场权重（没写就用 DEFAULT_WEIGHTS；0 = 这一局不出场。只存内存，刷新即恢复默认）
    _applied: {},       // 当前这一局实际用的权重（aichance 用它判断"有没有待生效的改动"）
    _order: null,       // mix 模式：fid % _order.length 取脚本（按权重铺开的坑位表）
    _list: null,        // mix 模式：这张坑位表是按哪些脚本铺的（reshuffle 用）
    _orderOnly: null,   // single 模式：选中的那一条
    _overlay: null,
    _done: null,

    /* ---------------- 启动：先弹选择框 ---------------- */
    boot(done) {
      this._done = done || function () {};
      this._buildPanel();
    },

    /* ---------------- 选择框 ---------------- */
    _buildPanel() {
      const mk = (tag, cls, txt) => {
        const el = global.document.createElement(tag);
        if (cls) el.className = cls;
        if (txt != null) el.textContent = txt;
        return el;
      };

      const overlay = mk('div', 'ai-pick');
      const box = mk('div', 'box');
      box.appendChild(mk('h2', null, '用哪个 AI？'));
      box.appendChild(mk('div', 'sub', '选一个脚本，或者让每个势力随机分一个。以后想换，刷新页面重选。'));

      const list = mk('div', 'list');
      const options = AI_SCRIPTS.concat([MIX]);
      for (const opt of options) {
        const btn = mk('button', 'opt' + (opt.id === MIX.id ? ' mix' : ''));
        btn.type = 'button';
        const b = mk('b', null, opt.name);
        const sp = mk('span', null, opt.desc);
        btn.appendChild(b);
        btn.appendChild(sp);
        if (opt.id !== MIX.id) {
          // 权重视角：改过权重的脚本在选择框上直接标出来（0 = 混合模式下不会出场）
          const w = this.weightOf(opt.id);
          if (w !== this.defaultWeight(opt.id)) btn.appendChild(mk('em', 'wtag', w === 0 ? '权重 0 · 混合模式不出场' : `权重 ${w}`));
        }
        btn.addEventListener('click', () => {
          this._start(opt.id === MIX.id ? AI_SCRIPTS.slice() : [opt]);
        });
        list.appendChild(btn);
      }
      box.appendChild(list);

      const err = mk('div', 'err');
      box.appendChild(err);

      overlay.appendChild(box);
      global.document.body.appendChild(overlay);
      this._overlay = overlay;
      this._err = err;
    },

    _fail(msg) {
      if (this._err) this._err.textContent = msg;
      if (this._overlay) this._overlay.classList.remove('busy');
    },

    /* ---------------- 真正加载 ---------------- */
    async _start(list) {
      if (this._overlay) this._overlay.classList.add('busy');
      // 经典模式永远要加载：玩家点「AI 托管」把势力交给 AI 时，固定用它接手
      const must = AI_SCRIPTS[0];
      const loadList = [must].concat(list.filter(e => e.id !== must.id));
      try {
        for (const entry of loadList) await this._load(entry);
      } catch (e) {
        this._fail(e.message + '（检查文件名有没有改）');
        return;
      }

      if (list.length > 1) {
        this.mode = 'mix';
        this._orderOnly = null;
        this._list = list;
        this._order = this._buildOrder(list);
      } else {
        this.mode = 'single';
        this._order = null;
        this._list = null;
        this._orderOnly = list[0];
        this._applied = this._snapshotWeights();
      }

      // 兜底：window.AIPlayer 指向第一个加载的类（纯 single 时就是唯一那个）
      global.AIPlayer = this.classes[list[0].id];

      if (this._overlay && this._overlay.parentNode) this._overlay.parentNode.removeChild(this._overlay);
      this._overlay = null;
      const go = this._done;
      this._done = null;
      if (go) go();
    },

    /** 加载一个脚本：注入 <script>，等它执行完把 AIPlayer 抓走 */
    _load(entry) {
      if (this.classes[entry.id]) return Promise.resolve(this.classes[entry.id]);
      return new Promise((resolve, reject) => {
        const el = global.document.createElement('script');
        el.src = global.encodeURI ? global.encodeURI(entry.path) : entry.path;
        el.async = false;                       // 按插入顺序执行
        el.onload = () => {
          const cls = global.AIPlayer;
          if (typeof cls !== 'function') {
            reject(new Error(entry.path + ' 里没定义 AIPlayer'));
            return;
          }
          this.classes[entry.id] = cls;
          global.AIPlayer = null;               // 清掉，别让下一个文件以外的东西误用
          resolve(cls);
        };
        el.onerror = () => reject(new Error('加载失败：' + entry.path));
        global.document.head.appendChild(el);
      });
    },

    /* ---------------- 给 Game.runAI 用 ---------------- */
    /** 这个势力该用哪个 AIPlayer 类
     *  forceId：势力被玩家「AI 托管」接管时写死的脚本 id（比如 'classic'） */
    classFor(fid, forceId) {
      if (forceId && this.classes[forceId]) return this.classes[forceId];
      if (this.mode !== 'mix' || !this._order || !this._order.length) return global.AIPlayer;
      const id = this._order[Math.abs(fid | 0) % this._order.length];
      return this.classes[id] || global.AIPlayer;
    },

    /** 这个势力的 AI 脚本 id（存档保存 / 读档恢复用）。
     *  forceId：势力被玩家「AI 托管」接管时写死的脚本 id（比如 'classic'） */
    idFor(fid, forceId) {
      if (forceId) return forceId;
      if (this.mode !== 'mix' || !this._order || !this._order.length) {
        return this._orderOnly ? this._orderOnly.id : null;
      }
      return this._order[Math.abs(fid | 0) % this._order.length] || null;
    },

    /** 这个势力的 AI 叫什么（写进战报用），没选过就返回 null */
    nameFor(fid, forceId) {
      const id = this.idFor(fid, forceId);
      if (!id) return null;
      const hit = AI_SCRIPTS.filter(s => s.id === id)[0];
      return hit ? hit.name : null;
    },

    /* ---------------- 出场权重（控制台 aichance 用） ---------------- */

    /** 某一套脚本的出厂权重（没显式配过的脚本按 1） */
    defaultWeight(id) {
      const w = DEFAULT_WEIGHTS[id];
      return w == null ? 1 : w;
    },

    /** 某个脚本的权重：没改过就是出厂权重，0 = 不出场，上限 99（防止手滑打成 1000） */
    weightOf(id) {
      const w = this.weights[id];
      return w == null ? this.defaultWeight(id) : Math.max(0, Math.min(99, w | 0));
    },

    /** 按权重铺一张坑位表：权重 3 = 表里占 3 个坑，出场概率就是 3 / Σ权重。
     *  坑位表洗牌后仍然是 `fid % 长度` 分人，所以每个坑的概率依旧相等。 */
    _buildOrder(list) {
      const src = (list && list.length) ? list : AI_SCRIPTS;
      const ids = [];
      for (const e of src) {
        const w = this.weightOf(e.id);
        for (let i = 0; i < w; i++) ids.push(e.id);
      }
      if (!ids.length) ids.push(AI_SCRIPTS[0].id);        // 全部设成 0 的兜底
      for (let i = ids.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const t = ids[i]; ids[i] = ids[j]; ids[j] = t;
      }
      this._applied = this._snapshotWeights();              // 记下"这一局用的是哪套权重"
      return ids;
    },

    /** 把当前权重全部解析成 id → 数字（aichance 判断"有没有改动"用） */
    _snapshotWeights() {
      const m = {};
      for (const s of AI_SCRIPTS) m[s.id] = this.weightOf(s.id);
      return m;
    },

    /** 改权重（只改数值，不重开；`apply` 之后才按它重新洗牌）
     *  只存在内存里：刷新页面就回到出厂配比，不留任何持久状态 */
    setWeight(id, w) {
      const n = Math.max(0, Math.min(99, w | 0));
      this.weights[id] = n;
      return n;
    },

    /** 全部改回出厂配比 */
    resetWeights() {
      this.weights = {};
    },

    /** 有没有"改了但还没生效"的权重 */
    pending() {
      const a = this._applied || {};
      return AI_SCRIPTS.some(s => {
        const was = a[s.id] == null ? this.defaultWeight(s.id) : Math.max(0, Math.min(99, a[s.id] | 0));
        return this.weightOf(s.id) !== was;
      });
    },

    /** 每个脚本当前的出场概率（混合模式） */
    odds() {
      const rows = AI_SCRIPTS.map(s => ({ id: s.id, name: s.name, w: this.weightOf(s.id) }));
      const total = rows.reduce((a, r) => a + r.w, 0);
      for (const r of rows) r.p = total ? r.w / total : 0;
      return rows;
    },

    /** 重开一局时重新洗牌（单一模式不动） */
    reshuffle() {
      if (this.mode !== 'mix') return;
      this._order = this._buildOrder(this._list);
    },

    /** 控制台用：当前状态 */
    status() {
      const anyWeight = AI_SCRIPTS.some(s => this.weightOf(s.id) !== this.defaultWeight(s.id));
      if (this.mode === 'mix') {
        const list = '混合：' + this._order.map(id => (AI_SCRIPTS.filter(s => s.id === id)[0] || { name: id }).name).join(' / ');
        return list + (anyWeight ? '\n权重：' + this.odds().map(o => `${o.name} ${o.w}（${(o.p * 100).toFixed(0)}%）`).join('  ') : '');
      }
      const only = this._orderOnly;
      return '单一：' + (only ? only.name : '未选择') + (anyWeight ? '（权重已改，切到混合才生效）' : '');
    }
  };

  global.AILoader = AILoader;
  global.AI_SCRIPTS = AI_SCRIPTS;
  global.AI_DEFAULT_WEIGHTS = DEFAULT_WEIGHTS;
})(typeof window !== 'undefined' ? window : globalThis);