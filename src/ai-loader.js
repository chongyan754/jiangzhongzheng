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
      id: 'knight',
      name: '经典模式 · 骑士',
      desc: '最早的一版：有钱就上高级兵、高级兵先出手（会拿大王去占空地）',
      path: 'src/ai-经典模式-骑士.js'
    },
    {
      id: 'swarm',
      name: '经典模式 · 海量小兵',
      desc: '攻坚兵和铺地盘分两笔账算，兵更多、更爱推线',
      path: 'src/ai-经典模式-海量小兵.js'
    },
    {
      id: 'bully',
      name: '恃强凌弱',
      desc: '优先挑最弱的邻国下手，硬骨头躲着走',
      path: 'src/ai-恃强凌弱.js'
    }
  ];

  const MIX = {
    id: '__mix',
    name: '随机混合',
    desc: '每个势力随机分到一个脚本，各打各的（同一势力整局不变）'
  };

  const AILoader = {
    scripts: AI_SCRIPTS,
    classes: {},        // id → AIPlayer 类
    mode: 'single',     // 'single' | 'mix'
    _order: null,       // mix 模式：fid % _order.length 取脚本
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
      try {
        for (const entry of list) await this._load(entry);
      } catch (e) {
        this._fail(e.message + '（检查文件名有没有改）');
        return;
      }

      if (list.length > 1) {
        this.mode = 'mix';
        this._orderOnly = null;
        // 洗牌：每个势力分到哪个脚本，在这局开始时定死
        const ids = list.map(e => e.id);
        for (let i = ids.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          const t = ids[i]; ids[i] = ids[j]; ids[j] = t;
        }
        this._order = ids;
      } else {
        this.mode = 'single';
        this._order = null;
        this._orderOnly = list[0];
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
    /** 这个势力该用哪个 AIPlayer 类 */
    classFor(fid) {
      if (this.mode !== 'mix' || !this._order || !this._order.length) return global.AIPlayer;
      const id = this._order[Math.abs(fid | 0) % this._order.length];
      return this.classes[id] || global.AIPlayer;
    },

    /** 这个势力的 AI 叫什么（写进战报用），没选过就返回 null */
    nameFor(fid) {
      if (this.mode !== 'mix' || !this._order || !this._order.length) {
        const only = this._orderOnly;
        return only ? only.name : null;
      }
      const id = this._order[Math.abs(fid | 0) % this._order.length];
      const hit = AI_SCRIPTS.filter(s => s.id === id)[0];
      return hit ? hit.name : null;
    },

    /** 重开一局时重新洗牌（单一模式不动） */
    reshuffle() {
      if (this.mode !== 'mix' || !this._order) return;
      const ids = this._order.slice();
      for (let i = ids.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const t = ids[i]; ids[i] = ids[j]; ids[j] = t;
      }
      this._order = ids;
    },

    /** 控制台用：当前状态 */
    status() {
      if (this.mode === 'mix') {
        return '混合：' + this._order.map(id => (AI_SCRIPTS.filter(s => s.id === id)[0] || { name: id }).name).join(' / ');
      }
      const only = this._orderOnly;
      return '单一：' + (only ? only.name : '未选择');
    }
  };

  global.AILoader = AILoader;
  global.AI_SCRIPTS = AI_SCRIPTS;
})(typeof window !== 'undefined' ? window : globalThis);