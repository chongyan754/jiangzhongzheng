/* ============================================================
 * ui.js —— 界面装配：地图加载、选中交互、面板刷新
 * ============================================================ */
(function (global) {
  'use strict';

  const App = {
    /* ---------------- 初始化 ---------------- */
    init() {
      this.cfg = global.CONFIG;
      this.canvas = document.getElementById('board');
      this.wrap = document.getElementById('boardWrap');
      this.hint = document.getElementById('dropHint');
      this.renderer = new global.GridRenderer(this.canvas, this.cfg);
      this.game = null;
      this.graph = null;
      this.busy = false;
      this.skipPace = false;
      this.autoSkip = true;      // 「结束回合自动跳过」：默认开，结束回合直接跑完（顶栏按钮可关）
      this.batchMode = false;     // 「批量」：按住左键划过格子，1 级兵挨个派过去
      this._paint = null;         // 正在拖的那一笔（{x, y, seen}）
      // 镜头是否跟随程序自动移动：用户一旦自己缩放/拖动就关掉，免得把视角抢回去
      this.cameraFollow = true;
      // 每个 AI 行动完停顿多久（毫秒），config.ai.stepDelayMs 可调，控制台 delay 可临时改
      this.aiDelay = this.cfg.ai && this.cfg.ai.stepDelayMs != null ? this.cfg.ai.stepDelayMs : 1000;

      this.buildActionButtons();
      this.bindEvents();
      this.console = new global.GameConsole(this);
      if (global.SFX) global.SFX.init();

      if (global.DEFAULT_MAP) {
        try {
          this.loadGraph(global.GraphBuilder.fromJSON(global.DEFAULT_MAP), { seed: 20261205 });
        } catch (e) {
          this.console.print('内置地图不可用：' + e.message, 'bad');
        }
      } else {
        this.hint.classList.remove('hidden');
      }
    },

    /* ---------------- 地图 / 对局装载 ---------------- */
    loadGraph(graph, opts) {
      opts = opts || {};
      if (!graph || !graph.nodeCount) throw new Error('空地图');
      this.graph = graph;

      // 网格图用方格渲染器，其余（异形/只有 edges/自动布局）用通用图渲染器
      const wantGrid = graph.meta.type === 'grid';
      const isGrid = this.renderer && this.renderer.constructor === global.GridRenderer;
      if (!this.renderer || wantGrid !== isGrid) {
        this.renderer = wantGrid
          ? new global.GridRenderer(this.canvas, this.cfg)
          : new global.GraphRenderer(this.canvas, this.cfg);
      }

      this.game = new global.Game(graph, this.cfg);
      this.renderer.attach(this.game);
      this.renderer.view.selected = null;
      this.renderer.view.targets.clear();

      if (opts.save) {
        // 读档：不重新开局，直接把存档套进来（地图已经按存档里的定义重建过）
        this.game.load(opts.save);
      } else {
        this.game.setup({ seed: opts.seed, factionCount: opts.factionCount });
      }
      this.console.clear();
      this.game.logs.forEach(l => this.console.print(l.text, l.type));
      this.game.onLog = (entry) => {
        // 快进时战报条数可能有几百条，逐条写 DOM（每条都要重排）纯属白费；
        // 结束时 refreshAll 会一次性把战报面板刷新好，内容一条不少。
        if (this._quietLog) return;
        this.console.print(entry.text, entry.type);
        this.scheduleLogRefresh();
      };
      this.game.onEvent = (ev) => this.playSfx(ev);

      // 地图体检：孤立节点（没有任何相邻）永远分不到势力，也永远打不下来
      if (opts.save) {
        this.console.print(`已读取存档：第 ${this.game.round} 回合，` +
          `${this.game.factions.length} 家势力（${this.graph.nodeCount} 节点）`, 'sys');
      } else {
      if (this.graph.meta && this.graph.meta.autoLayout) {
        this.console.print('这份地图没给坐标（或坐标无效），已自动布局：' +
          (this.graph.meta.autoLayout === 'grid' ? '按 id 排成网格' : '用力导向算法摆放'), 'sys');
      }
      if (this.graph.meta && this.graph.meta.coordFixed) {
        this.console.print('地图文件里的节点坐标有重复或越界，已按 id 自动排成 ' +
          `${this.graph.meta.width}×${this.graph.meta.height} 网格（检查生成脚本的 nodes.x/y）`, 'warn');
      }
      if (this.graph.meta && this.graph.meta.terrain) {
        this.console.print(`地形图：${this.graph.meta.width}×${this.graph.meta.height} 共 ` +
          `${this.graph.meta.width * this.graph.meta.height} 格，可占领 ${this.graph.nodeCount} 格，` +
          `山 ${this.graph.meta.mountainCount} 格（山不可占领、不可点击）`, 'sys');
      }
      const isolated = this.graph.nodes.filter(n => this.graph.neighbors(n.id).length === 0);
      if (isolated.length) {
        this.console.print(`注意：地图里有 ${isolated.length} 个孤立节点（没有任何相邻），它们不会被占领`, 'warn');
      }
      }

      this.hint.classList.add('hidden');
      this.refreshAll();
      this.cameraFollow = true;     // 新开局回到"自动跟随"
      this.focusCurrent();
    },

    loadMapText(text) {
      try {
        const g = global.GraphBuilder.parseText(text);
        this.loadGraph(g, { seed: (Math.random() * 1e9) | 0 });
        this.game.log(`已载入地图：${g.meta.name || '未命名'}（${g.nodeCount} 节点）`, 'sys');
      } catch (e) {
        this.console.print('地图解析失败：' + e.message, 'bad');
        if (!this.game) this.hint.classList.remove('hidden');
      }
    },

    restart(seed, factionCount) {
      if (!this.graph) return;
      // 混合 AI 模式下，新的一局重新抽一次"谁用哪套脑子"
      if (global.AILoader && global.AILoader.reshuffle) global.AILoader.reshuffle();
      this.loadGraph(this.graph, {
        seed: seed == null ? ((Math.random() * 1e9) | 0) : seed,
        factionCount: factionCount == null ? null : factionCount
      });
    },

    /* ---------------- 存档 / 读档 ---------------- */

    /** 把整局导出成一个自包含的 JSON 文件：地图（含坐标/地形/边）+ 全部状态 + 撤回栈。
     *  只要留着这个文件 + 游戏本体，随时能原样接着打。 */
    saveGame() {
      if (!this.game) return null;
      const payload = {
        format: 'tugraph-save/1',
        savedAt: new Date().toISOString(),
        title: `第 ${this.game.round} 回合 · ${this.game.factionName(this.game.current)}`,
        map: global.GraphBuilder.toObject(this.graph),
        game: this.game.save()
      };
      const text = JSON.stringify(payload);
      const d = new Date();
      const p2 = n => String(n).padStart(2, '0');
      const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}`;
      const name = `图-第${this.game.round}回合-${stamp}.json`;
      try {
        const blob = new Blob([text], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 4000);
        this.console.print(`已导出存档：${name}（${(text.length / 1024).toFixed(0)} KB）`, 'sys');
      } catch (e) {
        this.console.print('导出存档失败：' + e.message, 'bad');
      }
      return text;
    },

    /** 读一个文件：先看是不是存档（format=tugraph-save/1），不是就当普通地图 */
    loadAnyText(text) {
      let obj = null;
      try { obj = JSON.parse(text); } catch (e) { obj = null; }
      if (obj && obj.format === 'tugraph-save/1') return this.applySave(obj);
      return this.loadMapText(text);
    },

    applySave(obj) {
      if (this.busy) { this.console.print('AI 正在行动，等它跑完再读档', 'warn'); return false; }
      try {
        const graph = global.GraphBuilder.fromJSON(obj.map);
        this.loadGraph(graph, { save: obj.game });
        if (obj.ui && this.renderer.view && obj.ui.zoom != null && this.renderer.setZoom) {
          this.renderer.setZoom(obj.ui.zoom);
        }
        return true;
      } catch (e) {
        this.console.print('读档失败：' + e.message, 'bad');
        return false;
      }
    },

    /* ---------------- 交互 ---------------- */
    bindEvents() {
      const cv = this.canvas;

      cv.addEventListener('mousemove', (e) => {
        if (this._dragging) return;
        const id = this.renderer.hitTest(e.clientX, e.clientY);
        if (id !== this.renderer.view.hover) {
          this.renderer.view.hover = id;
          this.redraw();
        }
      });
      cv.addEventListener('mouseleave', () => {
        this.renderer.view.hover = null;
        this.redraw();
      });

      // 点击 = 选中/移动；按住左键拖动 = 平移地图（拖动超过 4px 就不算点击）
      let drag = null;
      cv.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        if (this.batchMode) { e.preventDefault(); this.beginPaint(e); return; }
        drag = { x: e.clientX, y: e.clientY, moved: false };
        this._dragging = false;
      });
      window.addEventListener('mousemove', (e) => {
        if (this._paint) { this.paintTo(e.clientX, e.clientY); return; }
        if (!drag) return;
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        if (!drag.moved && Math.abs(dx) + Math.abs(dy) > 4) { drag.moved = true; this._dragging = true; cv.style.cursor = 'grabbing'; }
        if (drag.moved) {
          this.cameraFollow = false;   // 自己拖动过，就别自动跳走
          this.renderer.panBy(dx, dy);
          drag.x = e.clientX;
          drag.y = e.clientY;
        }
      });
      window.addEventListener('mouseup', (e) => {
        if (this._paint) { this.endPaint(); return; }
        if (!drag) return;
        const moved = drag.moved;
        drag = null;
        this._dragging = false;
        cv.style.cursor = this.batchMode ? 'crosshair' : '';
        if (!moved) this.onCanvasClick(e);
      });
      // 拖到窗口外面松手 / 切走标签页：别把一笔批量挂在那儿
      window.addEventListener('blur', () => { if (this._paint) this.endPaint(); });

      // 滚轮缩放（以光标为中心）
      this.wrap.addEventListener('wheel', (e) => {
        e.preventDefault();
        this.cameraFollow = false;      // 自己缩放 = 自己掌镜，回合切换时不再被拉走
        this.renderer.zoomAt(e.clientX, e.clientY, e.deltaY < 0 ? 1.15 : 1 / 1.15);
      }, { passive: false });

      document.getElementById('btnFit').addEventListener('click', () => {
        this.cameraFollow = true;
        this.renderer.fit();
        this.focusCurrent();
      });

      // 战报：筛选 + 点条目定位到那个节点
      const lf = document.getElementById('logFilter');
      if (lf) {
        lf.addEventListener('click', (e) => {
          const b = e.target.closest('.lf');
          if (!b) return;
          this.logFilter = b.dataset.f;
          lf.querySelectorAll('.lf').forEach(x => x.classList.toggle('on', x === b));
          this.refreshLog(true);
        });
      }
      const ev = document.getElementById('evlog');
      if (ev) {
        ev.addEventListener('click', (e) => {
          const row = e.target.closest('.ev[data-node]');
          if (!row || !this.game) return;
          const id = +row.dataset.node;
          if (!this.game.nodes[id]) return;
          this.selectNode(id);
          if (this.renderer.centerOnNode) this.renderer.centerOnNode(id);
        });
      }

      // 用户自己滚动（拖滚动条/触摸板）——节点模式下才有滚动条，同样算"自己掌镜"
      this.wrap.addEventListener('scroll', () => {
        if (Date.now() - (this._autoScrollAt || 0) > 500) this.cameraFollow = false;
      });

      document.getElementById('btnEndTurn').addEventListener('click', () => {
        if (this.busy) {   // 动画期间再点一下 = 跳过等待
          this.skipPace = true;
          const b = document.getElementById('btnEndTurn');
          if (b) b.textContent = '跑完中…';
          return;
        }
        this.endTurn();
      });
      document.getElementById('btnAI').addEventListener('click', () => this.toggleAI());
      const btnBatch = document.getElementById('btnBatch');
      if (btnBatch) btnBatch.addEventListener('click', () => this.setBatchMode(!this.batchMode));
      const btnSkip = document.getElementById('btnAutoSkip');
      if (btnSkip) {
        btnSkip.addEventListener('click', () => this.toggleAutoSkip());
        this.syncAutoSkipButton();   // 默认就是开的，标签要跟上
      }
      document.getElementById('btnUndo').addEventListener('click', () => this.undo());
      const btnRestart = document.getElementById('btnRestart');   // 重开按钮已隐藏，玩家自己刷新页面
      if (btnRestart) btnRestart.addEventListener('click', () => this.restart());
      const btnSound = document.getElementById('btnSound');
      if (btnSound) {
        btnSound.addEventListener('click', () => {
          const muted = global.SFX ? global.SFX.toggle() : true;
          btnSound.textContent = muted ? '🔇' : '🔊';
          btnSound.title = muted ? '音效已关闭' : '音效已开启';
        });
      }
      document.getElementById('btnLoad').addEventListener('click', () => {
        document.getElementById('filePicker').click();
      });
      const btnSave = document.getElementById('btnSave');
      if (btnSave) btnSave.addEventListener('click', () => this.saveGame());
      const btnLoadSave = document.getElementById('btnLoadSave');
      if (btnLoadSave) btnLoadSave.addEventListener('click', () => {
        document.getElementById('filePicker').click();
      });
      document.getElementById('filePicker').addEventListener('change', (e) => {
        const f = e.target.files && e.target.files[0];
        if (!f) return;
        f.text().then(t => this.loadAnyText(t));   // 存档和地图共用同一个选择框，按内容自动分辨
        e.target.value = '';
      });

      // 拖拽地图
      ['dragenter', 'dragover'].forEach(ev => {
        window.addEventListener(ev, (e) => { e.preventDefault(); this.wrap.classList.add('dragover'); });
      });
      ['dragleave', 'dragend'].forEach(ev => {
        window.addEventListener(ev, (e) => {
          if (e.target === document || e.relatedTarget === null) this.wrap.classList.remove('dragover');
        });
      });
      window.addEventListener('drop', (e) => {
        e.preventDefault();
        this.wrap.classList.remove('dragover');
        const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
        if (!f) return;
        f.text().then(t => this.loadAnyText(t));
      });

      window.addEventListener('resize', () => this.renderer.fit());

      window.addEventListener('keydown', (e) => {
        const tag = (e.target.tagName || '').toLowerCase();
        if (tag === 'input' || tag === 'textarea') return;

        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); this.undo(); return; }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); this.saveGame(); return; }
        if (e.key === 'Escape') { this.selectNode(null); return; }
        if (e.key.toLowerCase() === 'x') { this.setBatchMode(!this.batchMode); return; }
        if (e.key === 'Enter') { e.preventDefault(); if (this.busy) this.skipPace = true; else this.endTurn(); return; }
        if (e.key >= '1' && e.key <= '4') {
          const lvl = +e.key;
          if (lvl <= this.cfg.rules.maxLevel) this.tryRecruit(lvl);
        }
        if (e.key.toLowerCase() === 'b') this.tryBuild();
      });
    },

    /* ---------------- 批量调遣（拖拽涂抹） ---------------- */

    setBatchMode(on) {
      this.batchMode = !!on;
      const btn = document.getElementById('btnBatch');
      if (btn) {
        btn.textContent = '批量：' + (this.batchMode ? '开' : '关');
        btn.classList.toggle('on', this.batchMode);
      }
      if (this.canvas) this.canvas.style.cursor = this.batchMode ? 'crosshair' : '';
      if (this.console) {
        this.console.print(this.batchMode
          ? '批量模式：按住左键划过格子，1 级兵会挨个派过去（从哪一格起手都行；现成的兵不够就当场招，钱会自动接上）；整笔拖拽可以一步撤回'
          : '批量模式：关', 'sys');
      }
    },

    /** 从哪一格开始拖都行，兵源由目标旁边的图自己决定 */
    beginPaint(e) {
      const g = this.game;
      if (!g || this.busy) return;
      const id = this.renderer.hitTest(e.clientX, e.clientY);
      // 点在山 / 地图外这种不可占领的地方：不当操作，直接退出批量
      if (id == null) { this.setBatchMode(false); return; }
      const n = g.nodes[id];
      // 点到自己 1 级以上的小兵：那是要指挥它，不是要涂格子，退出批量并选中
      if (n.owner === g.current && n.soldier >= 2) {
        this.setBatchMode(false);
        this.selectNode(id);
        return;
      }
      g.batchStart(g.current, id);
      this._paint = { x: e.clientX, y: e.clientY, seen: new Set() };
      this.paintAt(id);
    },

    paintAt(id) {
      const p = this._paint;
      if (!p || p.seen.has(id)) return;
      p.seen.add(id);
      const res = this.game.batchCell(id);
      if (res.ok) {
        if (global.SFX) global.SFX.play('down');
        this.redraw();
      }
    },

    /** 鼠标可能一帧跨好几格：沿线段采样，把中间划过的格子都补上 */
    paintTo(x, y) {
      const p = this._paint;
      if (!p) return;
      const dx = x - p.x, dy = y - p.y;
      const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / 4));
      for (let i = 1; i <= steps; i++) {
        const id = this.renderer.hitTest(p.x + (dx * i) / steps, p.y + (dy * i) / steps);
        if (id != null) this.paintAt(id);
      }
      p.x = x; p.y = y;
    },

    endPaint() {
      if (this._paint) {
        const p = this._paint;
        this._paint = null;
        const n = this.game ? this.game.batchEnd() : 0;
        this.afterAction();
        this.refreshLog();
        if (this.console && n) this.console.print(`批量调遣 ${n} 格（按 Ctrl+Z 可整笔撤回）`, 'sys');
      }
      if (this.canvas) this.canvas.style.cursor = this.batchMode ? 'crosshair' : '';
    },

    onCanvasClick(e) {
      const id = this.renderer.hitTest(e.clientX, e.clientY);
      const v = this.renderer.view;
      if (id == null) { this.selectNode(null); return; }
      if (v.selected != null && v.targets.has(id)) {
        const res = this.game.move(v.selected, id);
        if (res.ok) { this.afterAction(); this.selectNode(id); return; }
      }
      this.selectNode(id);
    },

    selectNode(id) {
      const v = this.renderer.view;
      const changed = id !== v.selected;
      v.selected = id;
      v.targets.clear();
      if (id != null && this.game) {
        const n = this.game.nodes[id];
        // 选中任意一个小兵都来一声
        if (changed && n.soldier && global.SFX) global.SFX.play('select');
        if (n.soldier && n.owner === this.game.current && !n.acted) {
          this.fillTargets(id);
        }
      }
      this.refreshPanel();
      this.redraw();
    },

    /** 游戏事件 → 音效（只给玩家自己的操作配音，AI 的动作不响） */
    playSfx(ev) {
      if (!global.SFX || !ev) return;
      const f = this.game && this.game.factions[ev.faction];
      if (!f || f.ai) return;
      if (ev.type === 'recruit' || ev.type === 'arrive') global.SFX.play('down');
      else if (ev.type === 'warehouse') global.SFX.play('killVillage');
      else if (ev.type === 'kill') global.SFX.killByLevel(ev.level);
    },

    /** 把 targetsFor 的结果转成 Set/Map：图内 = move，图外 = attack */
    fillTargets(from) {
      const v = this.renderer.view;
      v.targets.clear();
      const r = this.game.regionOf(from);
      for (const t of this.game.targetsFor(from)) {
        v.targets.set(t, r && r.nodes.indexOf(t) >= 0 ? 'move' : 'attack');
      }
    },

    tryRecruit(level) {
      const sel = this.renderer.view.selected;
      if (sel == null || !this.game) return;
      const res = this.game.recruit(sel, level);
      if (!res.ok) this.console.print('招募失败：' + res.reason, 'warn');
      else this.afterAction(true);
    },

    tryBuild() {
      const sel = this.renderer.view.selected;
      if (sel == null || !this.game) return;
      const res = this.game.buildFortress(sel);
      if (!res.ok) this.console.print('建造失败：' + res.reason, 'warn');
      else this.afterAction(true);
    },

    async endTurn(opts) {
      if (!this.game || this.busy) return;
      if (this.game.over) { this.console.print('对局已结束，点「重开」再来一局', 'warn'); return; }
      this.busy = true;
      // opts.fast（控制台 `end fast`）或开着「自动跳过」= 一开始就按快进跑；
      // 否则先正常播放，等着用户点「跳过等待 ▸」
      this.skipPace = !!(opts && opts.fast) || this.autoSkip;
      const btn = document.getElementById('btnEndTurn');
      const hud = document.getElementById('hudFaction');
      if (btn) { btn.dataset.idle = btn.textContent; btn.textContent = this.skipPace ? '跑完中…' : '跳过等待 ▸'; }
      hud.textContent = '结算中…';

      const perf = { game: 0, ui: 0, frames: 0, fast: false, recompute: 0, logs: 0, wall: 0 };
      const tTurn = Date.now();
      const rc0 = this.game._rcCount || 0;
      const log0 = this.game.logs.length;

      try {
        const it = this.game.endTurnSteps();
        let guard = 0;
        let lastYield = Date.now();
        while (guard++ < 5000) {
          const t0 = Date.now();
          const step = it.next();
          perf.game += Date.now() - t0;
          if (step.done) break;

          // ── 快进模式：用户已经点了「跳过等待」，接下来他不想看过程 ──
          // 所以这一段既不重绘画布、也不刷面板、也不逐条打控制台，只推进逻辑。
          // 5 万格一帧要 8~10ms，几十家 AI 光是白白重绘就是几百毫秒。
          if (this.skipPace) {
            if (!perf.fast) { perf.fast = true; this._quietLog = true; }
            // 隔一会儿让出一次主线程，页面不会假死、按钮状态也能更新
            if (Date.now() - lastYield > 80) {
              await new Promise(r => global.setTimeout(r, 0));
              lastYield = Date.now();
            }
            continue;
          }

          const info = step.value || {};
          const t1 = Date.now();
          // 轮到某个 AI：标出它的领土，让他看清是谁在动（镜头只在"自动跟随"时才挪）
          if (info.phase === 'begin') {
            this.renderer.view.actingFaction = info.faction;
            if (info.ai) {
              const f = this.game.factions[info.faction];
              hud.textContent = `${f.name}（AI）行动中`;
              this.focusCurrent();
            }
          }
          // 页面在后台（切了标签页）时没人看，别画
          if (!this.isHidden()) this.renderer.draw();
          perf.frames++;
          perf.ui += Date.now() - t1;

          if (info.phase === 'done') {
            const t2 = Date.now();
            this.refreshPanel();          // 内部已经带着 refreshRegionList
            this.refreshHud();
            perf.ui += Date.now() - t2;
            const ms = this.aiDelay;                    // 停顿 1 秒，方便观察（快进时上面已经短路了）
            if (ms > 0) await new Promise(r => global.setTimeout(r, ms));
            this.renderer.view.actingFaction = null;
          }
        }
      } finally {
        this._quietLog = false;
        this.renderer.view.selected = null;
        this.renderer.view.targets.clear();
        this.renderer.view.actingFaction = null;
        if (btn) { btn.textContent = btn.dataset.idle || '结束回合'; delete btn.dataset.idle; }
        this.busy = false;
        const t3 = Date.now();
        this.refreshAll();
        perf.ui += Date.now() - t3;
        this.focusCurrent();

        perf.recompute = (this.game._rcCount || 0) - rc0;
        perf.logs = this.game.logs.length - log0;
        perf.wall = Date.now() - tTurn;
        this.lastTurnPerf = perf;
        if (perf.fast) {
          this.console.print(`已跳过等待：这一回合没画中间过程，只跑了逻辑（${perf.game}ms）。` +
            `新增 ${perf.logs} 条战报，见右侧「战报」。输入 perf 看明细。`, 'sys');
        }
      }
    },

    /** 页面/标签页不可见时不用画（requestAnimationFrame 也会停，但 draw 本来还会被调） */
    isHidden() {
      const d = global.document;
      return !!(d && (d.hidden || d.visibilityState === 'hidden'));
    },

    /** 调试/观察用：设成 0 就恢复"一口气跑完"的旧行为 */
    setAiDelay(ms) {
      this.aiDelay = Math.max(0, Number(ms) || 0);
      return this.aiDelay;
    },

    toggleAI() {
      const g = this.game;
      if (!g) return;
      const f = g.factions[g.current];
      f.ai = !f.ai;
      this.console.print(`${f.name} 改为${f.ai ? ' AI 托管' : ' 手动操作'}`, 'sys');
      this.refreshHud();
    },

    /** 「结束回合自动跳过」开关：开着的时候，每次点结束回合都直接跑完、不播过程。
     *  注意：它只是省掉动画，**不会**自己往下推回合——哪怕全场都是 AI，
     *  也仍然要玩家点一次「结束回合」才走一回合。 */
    toggleAutoSkip() {
      this.autoSkip = !this.autoSkip;
      this.syncAutoSkipButton();
      this.console.print(this.autoSkip
        ? '「结束回合自动跳过」已开：以后每次结束回合都一口气跑完（想看清过程就关掉它）'
        : '「结束回合自动跳过」已关：结束回合会逐家停顿播放', 'sys');
      return this.autoSkip;
    },

    /** 把按钮文字/高亮同步成当前 autoSkip 状态（默认开，所以启动时也要刷一次） */
    syncAutoSkipButton() {
      const btn = document.getElementById('btnAutoSkip');
      if (!btn) return;
      btn.textContent = `自动跳过：${this.autoSkip ? '开' : '关'}`;
      btn.classList.toggle('on', this.autoSkip);
    },

    undo() {
      if (!this.game) return;
      if (this.busy) { this.console.print('AI 正在行动，先等它跑完', 'warn'); return; }
      const res = this.game.undo();
      if (res && res.ok) {
        if (global.SFX) global.SFX.play('undo');
        this.renderer.view.selected = null;
        this.renderer.view.targets.clear();
        this.refreshAll();
      } else {
        this.console.print('撤回失败：' + ((res && res.reason) || '未知原因'), 'warn');
      }
    },

    afterAction() {
      this.refreshHud();
      this.refreshTargets();
      this.refreshPanel();
    },

    refreshTargets() {
      const v = this.renderer.view;
      v.targets.clear();
      const id = v.selected;
      if (id == null || !this.game) { this.redraw(); return; }
      const n = this.game.nodes[id];
      if (n.soldier && n.owner === this.game.current && !n.acted) this.fillTargets(id);
      this.redraw();
    },

    /* ---------------- 面板 ---------------- */
    buildActionButtons() {
      const box = document.getElementById('nodeActions');
      box.innerHTML = '';
      const R = this.cfg.rules;
      for (let lvl = 1; lvl <= R.maxLevel; lvl++) {
        const b = document.createElement('button');
        b.dataset.act = 'recruit';
        b.dataset.lvl = String(lvl);
        b.textContent = `招募 Lv${lvl} · ${R.recruitCost[lvl]}`;
        b.addEventListener('click', () => this.tryRecruit(lvl));
        box.appendChild(b);
      }
      const fb = document.createElement('button');
      fb.dataset.act = 'build';
      fb.textContent = `建堡垒 · ${R.fortressCost}`;
      fb.addEventListener('click', () => this.tryBuild());
      box.appendChild(fb);
    },

    refreshAll() {
      this.refreshHud();
      this.refreshPanel();
      this.refreshLog(true);
      // 不是 AI 跑动中时，把"当前该谁动"的领土也用金边标出来
      if (!this.busy && this.game) this.renderer.view.actingFaction = this.game.current;
      this.redraw();
    },

    /* ---------------- 战报面板 ---------------- */
    logFilter: 'all',

    /** 一条日志归到哪个筛选页：战事 / 经营 / 系统 */
    logGroup(e) {
      const k = e.kind || e.type;
      if (['attack', 'warehouse', 'fortress', 'kill', 'split', 'eliminate', 'win', 'war'].indexOf(k) >= 0) return 'war';
      if (['recruit', 'build', 'rout', 'debt', 'turn', 'merge', 'income'].indexOf(k) >= 0) return 'econ';
      return 'sys';
    },

    /** 战报刷新做一帧合并：AI 一口气打十几条也只重画一次 */
    scheduleLogRefresh() {
      if (!global.requestAnimationFrame) { this.refreshLog(false); return; }
      if (this._logRaf) return;
      this._logRaf = global.requestAnimationFrame(() => {
        this._logRaf = 0;
        this.refreshLog(false);
      });
    },

    /** 重画战报。force=false 时只在用户没往上翻的情况下滚到底 */
    refreshLog(force) {
      const box = document.getElementById('evlog');
      const g = this.game;
      if (!box || !g) return;
      const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 48;
      const f = this.logFilter;
      const pool = g.logs.filter(e => f === 'all' || this.logGroup(e) === f);
      const show = pool.slice(-400);   // 面板只画最近 400 条，全部内容仍在 game.logs 和存档里
      const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
      box.innerHTML = show.map(e => {
        const col = e.faction != null ? g.factionColor(e.faction) : '#3b465a';
        const cls = (e.type || 'info') + (e.kind === 'split' || e.kind === 'warehouse' ? ' hl' : '');
        const clickable = e.node != null;
        return `<div class="ev ${cls}"${clickable ? ` data-node="${e.node}" title="点击定位到这个节点"` : ''}>` +
          `<span class="r">R${e.round == null ? '-' : e.round}</span>` +
          `<i class="dot" style="background:${col}"></i>` +
          `<span class="tx">${esc(e.text)}</span></div>`;
      }).join('');
      const cnt = document.getElementById('logCount');
      if (cnt) cnt.textContent = `共 ${g.logs.length} 条` + (f === 'all' ? '' : ` · 选中 ${pool.length} 条`);
      if (force || atBottom) box.scrollTop = box.scrollHeight;
    },

    refreshHud() {
      const g = this.game;
      if (!g) return;
      const mine = g.regionsOf(g.current);
      const gold = mine.reduce((a, r) => a + r.copper, 0);
      const men = mine.reduce((a, r) => a + g.upkeepOfRegion(r).soldiers, 0);
      const f = g.factions[g.current];
      document.getElementById('hudRound').textContent = g.round;
      document.getElementById('hudFaction').innerHTML =
        `<span class="swatch" style="display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:5px;background:${g.factionColor(g.current)}"></span>` +
        `${g.factionName(g.current)}${f.ai ? ' <span class="muted">AI</span>' : ''}`;
      document.getElementById('hudGold').textContent = gold;
      document.getElementById('hudRegions').textContent = mine.length;
      document.getElementById('hudSoldiers').textContent = men;
    },

    refreshPanel() {
      const g = this.game;
      if (!g) return;
      const box = document.getElementById('nodeInfo');
      const coord = document.getElementById('nodeCoord');
      const id = this.renderer.view.selected;

      // 按钮可用性
      const btns = document.querySelectorAll('#nodeActions button');
      btns.forEach(b => {
        if (b.dataset.act === 'recruit') {
          const lvl = +b.dataset.lvl;
          const chk = id != null ? g.canRecruit(id, lvl) : { ok: false, reason: '先选中一个己方空格' };
          b.disabled = !chk.ok;
          b.title = chk.ok ? `花费 ${g.rules.recruitCost[lvl]}` : chk.reason;
        } else {
          const chk = id != null ? g.canBuild(id) : { ok: false, reason: '先选中一个己方空格' };
          b.disabled = !chk.ok;
          b.title = chk.ok ? `花费 ${g.rules.fortressCost}` : chk.reason;
        }
      });

      if (id == null) {
        coord.textContent = '—';
        box.innerHTML = '<span class="muted">点击地图格子查看详情</span>';
      } else {
        const n = g.nodes[id];
        const r = g.regionOf(id);
        coord.textContent = `(${n.x}, ${n.y}) · #${n.id}`;
        const rows = [];
        rows.push(`<span class="k">归属</span> <span class="swatch" style="background:${g.factionColor(n.owner)}"></span>${g.factionName(n.owner)}`);
        if (r) {
          rows.push(`<span class="k">图</span> <code>${r.key}</code> · 格${r.nodes.length} · 铜钱${r.copper}` +
            (r.faction !== null ? ` · 警戒${g.alertAt(id)}` : '') +
            (r.faction !== null && !r.warehouse ? ' <span style="color:var(--warn)">（无仓·暂不产钱）</span>' : ''));
        }
        if (r && r.faction !== null) {
          const c = g.soldierCounts(r);
          rows.push(`<span class="k">兵种</span> 1×${c[1]} 2×${c[2]} 3×${c[3]} 4×${c[4]}`);
        }
        if (n.building === 'warehouse') rows.push(`<span class="k">建筑</span> 仓库（库存 ${n.treasury}）`);
        else if (n.building === 'fortress') rows.push(`<span class="k">建筑</span> 堡垒`);
        if (n.soldier) rows.push(`<span class="k">小兵</span> ${n.soldier} 级 ${n.acted ? '<span class="muted">（已行动）</span>' : '<span style="color:var(--good)">（可行动）</span>'}`);
        if (n.soldier && n.owner === g.current && !n.acted) {
          let mv = 0, atk = 0;
          for (const [, kind] of this.renderer.view.targets) kind === 'move' ? mv++ : atk++;
          rows.push(`<span class="k">可调遣</span> ${mv} 格（蓝） · <span class="k">可打击</span> ${atk} 处（绿）`);
        }
        box.innerHTML = rows.join('<br>');
      }

      this.refreshRegionList();
    },

    refreshRegionList() {
      const g = this.game;
      const list = document.getElementById('regionList');
      const cnt = document.getElementById('regionCount');
      const mine = g.regionsOf(g.current);
      cnt.textContent = mine.length ? `共 ${mine.length}` : '';
      list.innerHTML = '';
      if (!mine.length) {
        list.innerHTML = '<div class="muted" style="font-size:11px">本势力已无领土</div>';
        return;
      }
      for (const r of mine) {
        const u = g.upkeepOfRegion(r);
        const inc = r.nodes.length >= g.rules.incomeMinRegionSize ? r.nodes.length * g.rules.nodeIncome : 0;
        const div = document.createElement('div');
        div.className = 'ritem';
        div.innerHTML =
          `<span class="rid">${r.key}</span>` +
          `<span class="tag">格${r.nodes.length}</span>` +
          (r.warehouse ? `<b>${r.copper}</b>` : '<span class="tag" style="color:var(--warn)">无仓</span>') +
          `<span class="spacer"></span>` +
          `<span class="tag">兵${u.soldiers}/费${u.upkeep}</span>` +
          `<span class="tag" style="color:${inc - u.upkeep >= 0 ? 'var(--good)' : 'var(--bad)'}">${inc - u.upkeep >= 0 ? '+' : ''}${inc - u.upkeep}</span>`;
        div.title = r.warehouse ? '点击定位仓库' : '该图暂无仓库（地块被占满）';
        div.style.cursor = 'pointer';
        div.addEventListener('click', () => {
          this.renderer.view.selected = r.warehouse ? r.warehouse.id : r.nodes[0];
          this.refreshPanel();
          this.refreshTargets();
          this.scrollToNode(this.renderer.view.selected);
        });
        list.appendChild(div);
      }
    },

    /* ---------------- 视图 ---------------- */
    redraw() { this.renderer.draw(); },

    scrollToNode(id) {
      this._autoScrollAt = Date.now();     // 标记这次移动是程序干的，别当成用户操作
      if (this.renderer.centerOnNode) this.renderer.centerOnNode(id);
    },

    focusCurrent() {
      const g = this.game;
      if (!g) return;
      if (!this.cameraFollow) return;   // 用户自己调过视角，就别抢镜头
      const mine = g.regionsOf(g.current);
      if (!mine.length) return;
      // 定位到最大的一块「图」
      const big = mine.slice().sort((a, b) => b.nodes.length - a.nodes.length)[0];
      this.scrollToNode(big.warehouse ? big.warehouse.id : big.nodes[0]);
    }
  };

  global.App = App;
  // 先选 AI（ai-loader 会弹选择框、动态加载脚本），选完再启动游戏
  window.addEventListener('DOMContentLoaded', () => {
    if (global.AILoader && global.AILoader.boot) global.AILoader.boot(() => App.init());
    else App.init();
  });
})(typeof window !== 'undefined' ? window : globalThis);