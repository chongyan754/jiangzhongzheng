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
      // 名字显示：default = 只写无主地名 + 2 级及以上小兵名 / all = 全写 / off = 全不写
      // （右侧那个「名称」按钮现在不再切档，改成给选中的格子"钉住地名"）
      this.nameMode = 'default';
      this.pinnedNames = new Set();   // 钉住的格子 id：缩到多小都写着它的地名
      this.showMtnNames = true;   // 山名单独一个开关（右侧「山名」按钮 / 控制台 mtnnames）
      this._mtnFoldOpen = false;  // 山面板里「接壤」那一栏展开过没有（刷新面板时记住）
      this._paint = null;         // 正在拖的那一笔（{x, y, seen}）
      // 镜头是否跟随程序自动移动：用户一旦自己缩放/拖动就关掉，免得把视角抢回去
      this.cameraFollow = true;
      // 每个 AI 行动完停顿多久（毫秒），config.ai.stepDelayMs 可调，控制台 delay 可临时改
      this.aiDelay = this.cfg.ai && this.cfg.ai.stepDelayMs != null ? this.cfg.ai.stepDelayMs : 1000;

      this.buildActionButtons();
      this.bindEvents();
      this.console = new global.GameConsole(this);
      if (global.SFX) global.SFX.init();

      // 右侧趋势图 + 地图右上角小地图
      this.chartMode = 'cells';   // 'cells' = 势力（格子数） / 'power' = 兵力（等级折算）
      this.chart = global.LineChart
        ? new global.LineChart(document.getElementById('chartCanvas')) : null;
      this.minimap = global.Minimap
        ? new global.Minimap(this, document.getElementById('minimapCanvas')) : null;

      if (global.DEFAULT_MAP) {
        try {
          this.builtin = (global.DEFAULT_MAP === global.MAP_PLAIN) ? 'plain' : 'terrain';
          this.loadGraph(global.GraphBuilder.fromJSON(global.DEFAULT_MAP), { seed: 20261205 });
        } catch (e) {
          this.console.print('内置地图不可用：' + e.message, 'bad');
        }
      } else {
        this.hint.classList.remove('hidden');
      }
    },

    /** 换一张内置地图（控制台 map grid / map terrain 用）。会重开一局。 */
    loadBuiltinMap(which) {
      const w = String(which || '').toLowerCase();
      let obj = null, tag = '';
      if (w === 'plain' || w === 'grid' || w === '网格' || w === '平地') { obj = global.MAP_PLAIN; tag = '纯网格 20×20（没有山）'; }
      else if (w === 'terrain' || w === '山' || w === '地形') { obj = global.MAP_TERRAIN; tag = '地形 20×20（带山）'; }
      if (!obj) return null;
      this.builtin = (obj === global.MAP_PLAIN) ? 'plain' : 'terrain';
      const g = global.GraphBuilder.fromJSON(obj);
      this.loadGraph(g, { seed: (Math.random() * 1e9) | 0 });
      this.game.log(`已换成内置地图：${tag}`, 'sys');
      return tag;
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
      this.renderer.view.nameMode = this.nameMode;   // 换渲染器 / 换地图后名字显示设置不掉
      this.renderer.view.pinnedNames = this.pinnedNames;
      this.renderer.view.showMtnNames = this.showMtnNames;
      this.wrapRenderer();
      this.renderer.view.selected = null;
      this.renderer.view.selectedMountain = null;
      this.renderer.view.hoverMountain = null;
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
        // 战报 UI 已经砍掉（日志全部留在 game.logs 里，可整份导出），
        // 这里只需要把内容同步到控制台，再顺手刷一下趋势图
        if (this._quietLog) return;
        this.console.print(entry.text, entry.type);
        this.scheduleTrendRefresh();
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
        // 不在格子上就有可能在山里：山单独一条命中路径
        const m = (id == null && this.renderer.mountainAt)
          ? this.renderer.mountainAt(e.clientX, e.clientY) : null;
        const mid = m ? m.id : null;
        if (id !== this.renderer.view.hover || mid !== this.renderer.view.hoverMountain) {
          this.renderer.view.hover = id;
          this.renderer.view.hoverMountain = mid;
          this.redraw();
        }
      });
      cv.addEventListener('mouseleave', () => {
        this.renderer.view.hover = null;
        this.renderer.view.hoverMountain = null;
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

      // 趋势图：势力 / 兵力 两个指标切换
      const tabs = document.getElementById('chartTabs');
      if (tabs) {
        tabs.addEventListener('click', (e) => {
          const b = e.target.closest('.lf');
          if (!b || !b.dataset.m) return;
          this.chartMode = b.dataset.m;
          tabs.querySelectorAll('.lf').forEach(x => x.classList.toggle('on', x === b));
          this.refreshTrend();
        });
      }
      const btnExport = document.getElementById('btnExportLog');
      if (btnExport) btnExport.addEventListener('click', () => this.exportLogs());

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
      const btnIcons = document.getElementById('btnIcons');
      if (btnIcons && global.ICONS) {
        const syncIcons = () => {
          btnIcons.textContent = `${global.ICONS.badge} ${global.ICONS.label}`;
          btnIcons.title = `当前图标：${global.ICONS.label}系 —— 点一下换成${global.ICONS.THEMES[global.ICONS.order[(global.ICONS.order.indexOf(global.ICONS.name) + 1) % global.ICONS.order.length]].label}系（只改显示，不改规则）`;
        };
        syncIcons();
        btnIcons.addEventListener('click', () => {
          global.ICONS.toggle();
          syncIcons();
          this.redraw();                 // 网格/节点两种渲染器都从 ICONS 现取图标，重画一次就全换了
          if (this.minimap) { this.minimap.invalidate(); this.minimap.draw(); }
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
        this.refreshTrend();
        if (this.console && n) this.console.print(`批量调遣 ${n} 格（按 Ctrl+Z 可整笔撤回）`, 'sys');
      }
      if (this.canvas) this.canvas.style.cursor = this.batchMode ? 'crosshair' : '';
    },

    onCanvasClick(e) {
      const id = this.renderer.hitTest(e.clientX, e.clientY);
      const v = this.renderer.view;
      if (id == null) {
        const m = this.renderer.mountainAt ? this.renderer.mountainAt(e.clientX, e.clientY) : null;
        if (m) { this.selectMountain(m.id); return; }
        this.selectNode(null);
        return;
      }
      if (v.selected != null && v.targets.has(id)) {
        const res = this.game.move(v.selected, id);
        if (res.ok) {
          this.afterAction();
          this.selectNode(id);
          this.drainElim();     // 打掉了人家的最后一座仓库 → 走灭国结算
          return;
        }
      }
      this.selectNode(id);
    },

    selectNode(id) {
      const v = this.renderer.view;
      const changed = id !== v.selected;
      v.selected = id;
      v.selectedMountain = null;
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

    /** 选中一座山：和选中格子互斥，右侧面板会变成"山的详情 + 两个选项" */
    selectMountain(id) {
      const v = this.renderer.view;
      v.selected = null;
      v.targets.clear();
      v.selectedMountain = id;
      if (global.SFX) global.SFX.play('select');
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
      else if (ev.type === 'build') global.SFX.play('buyCastle');
      else if (ev.type === 'fortress') global.SFX.play('killCastle');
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
          this.drainElim();   // AI 打掉的势力：该弹的弹（只弹跟你有关的）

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
            this.refreshPanel();          // 内部已经带着 refreshFactionInfo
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
            `新增 ${perf.logs} 条日志（都在 game.logs 里，「导出日志」可整份下载）。输入 perf 看明细。`, 'sys');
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
      // 玩家按「AI 托管」交出去的势力，一律交给经典模式（不跟着开局选的脚本/混合分配走）
      f.forceAI = f.ai ? 'classic' : null;
      this.console.print(`${f.name} 改为${f.ai ? ' AI 托管（经典模式）' : ' 手动操作'}`, 'sys');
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

    /* ---------------- 名字显示：右侧「名称」按钮 = 钉住选中格的地名 ---------------- */

    /** 右侧那个「名称」按钮：不再切档，只管"钉住 / 松开"当前选中的那一格。
     *  钉住之后，这一格的地名不管缩到多小、不管有没有主，一律写着（金色）。 */
    togglePin() {
      const v = this.renderer.view;
      if (v.selected == null || !this.game) {
        this.console.print('先在地图上点一个格子，再点「钉住地名」', 'warn');
        return null;
      }
      const id = v.selected;
      const n = this.game.nodes[id];
      const on = !this.pinnedNames.has(id);
      if (on) this.pinnedNames.add(id); else this.pinnedNames.delete(id);
      v.pinnedNames = this.pinnedNames;
      this.syncPinButton();
      this.redraw();
      this.console.print(on
        ? `「${n.name || '无名之地'}」的地名钉住了：缩到多小都写着它`
        : `「${n.name || '无名之地'}」恢复默认显示`, 'sys');
      return on;
    },

    /** 把「名称」按钮的文字/高亮同步成"这一格钉没钉住" */
    syncPinButton() {
      const b = this._btnNames;
      if (!b) return;
      const v = this.renderer.view;
      const id = v.selected;
      const pinned = id != null && this.pinnedNames.has(id);
      b.textContent = pinned ? '松开此格地名' : '钉住此格地名';
      b.classList.toggle('on', pinned);
      b.disabled = id == null;
      b.title = id == null
        ? '先点一个格子，再点这里把它的地名钉在地图上'
        : (pinned ? '再点一下，这一格恢复按缩放显示' : '钉住：缩到多小、有没有主，都写着这一格的地名');
    },

    /** 山名单独开关：山一大片，字压在图上有时挡事，可以单独关掉，格子名照旧 */
    toggleMtnNames(mode) {
      const next = mode == null ? !this.showMtnNames : !!mode;
      this.showMtnNames = next;
      if (this.renderer && this.renderer.view) this.renderer.view.showMtnNames = next;
      this.syncMtnNamesButton();
      this.redraw();
      this.console.print(next ? '山名重新写上了' : '山名收起来了（格子名照旧）', 'sys');
      return next;
    },

    syncMtnNamesButton() {
      const b = this._btnMtnNames;
      if (!b) return;
      b.textContent = this.showMtnNames ? '山名：开' : '山名：关';
      b.classList.toggle('on', this.showMtnNames);
      b.title = this.showMtnNames
        ? '点一下，把地图上的山名全部收起来'
        : '点一下，把山名重新写回地图上';
    },

    /** 名字显示三档（只留给控制台 `names` 用；右侧按钮已经改成钉地名了） */
    setNamesMode(mode) {
      const ORDER = ['default', 'all', 'off'];
      let next = mode == null ? null : String(mode).toLowerCase();
      const ALIAS = {
        default: 'default', 默认: 'default', d: 'default',
        all: 'all', on: 'all', 全显: 'all', 全部: 'all', 开: 'all',
        off: 'off', none: 'off', 全隐: 'off', 关: 'off'
      };
      if (next != null && ALIAS[next]) next = ALIAS[next];
      if (!next || ORDER.indexOf(next) < 0) {
        next = ORDER[(ORDER.indexOf(this.nameMode) + 1) % ORDER.length];
      }
      this.nameMode = next;
      if (this.renderer && this.renderer.view) this.renderer.view.nameMode = next;
      this.redraw();
      if (this.minimap) { this.minimap.invalidate(); this.minimap.draw(); }
      return next;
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
      if (this.minimap) this.minimap.invalidate();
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
      const R = this.cfg.rules;

      // 「招募 1-4 级 / 建堡垒」的按钮已经砍掉（键盘 1-4 / B 和控制台 recruit、build 照旧），
      // 这一行现在只放"显示"相关的开关
      const vbox = document.getElementById('viewActions');
      if (vbox) {
        vbox.innerHTML = '';
        const nb = document.createElement('button');
        nb.dataset.act = 'pin';
        nb.textContent = '钉住此格地名';
        nb.addEventListener('click', () => this.togglePin());
        vbox.appendChild(nb);
        this._btnNames = nb;
        this.syncPinButton();

        const mb = document.createElement('button');
        mb.dataset.act = 'mtnnames';
        mb.textContent = '山名：开';
        mb.addEventListener('click', () => this.toggleMtnNames());
        vbox.appendChild(mb);
        this._btnMtnNames = mb;
        this.syncMtnNamesButton();
      }

      // 山的两个选项：只有"你的领土直接贴着这座山"时才亮
      const mbox = document.getElementById('mtnActions');
      if (mbox) {
        mbox.innerHTML = '';
        const mk = (label, act, fn) => {
          const b = document.createElement('button');
          b.dataset.act = act;
          b.textContent = label;
          b.addEventListener('click', fn);
          mbox.appendChild(b);
          return b;
        };
        this._btnExplore = mk(`A 进山探索 · ${R.exploreCost}`, 'explore', () => this.doMountain('explore'));
        this._btnSacrifice = mk(`B 祭祀 · ${R.sacrificeCost}`, 'sacrifice', () => this.doMountain('sacrifice'));
        this._btnMtnRename = mk('为山命名', 'rename-mountain', () => this.doRename('mountain'));
      }

      // 改名 / 檄文：只有你自己的东西能改、只有你自己能写
      const lbox = document.getElementById('loreActions');
      if (lbox) {
        lbox.innerHTML = '';
        const mk = (label, act, fn) => {
          const b = document.createElement('button');
          b.dataset.act = act;
          b.textContent = label;
          b.addEventListener('click', fn);
          lbox.appendChild(b);
          return b;
        };
        this._btnCellName = mk('改地名…', 'rename-cell', () => this.doRename('cell'));
        this._btnSoldierName = mk('给小兵改名…', 'rename-soldier', () => this.doRename('soldier'));
        // 点敌方的仓库格子时，这两个按钮顶上"改地名 / 改小兵名"的位置（纯嘴仗，不改数值）
        this._btnPersuade = mk('劝降…', 'persuade', () => this.doDiplomacy('persuade'));
        this._btnHumiliate = mk('羞辱…', 'humiliate', () => this.doDiplomacy('humiliate'));
        this._btnPersuade.hidden = true;
        this._btnHumiliate.hidden = true;
        this._btnEdict = mk('张布檄文…', 'edict', () => this.doEdict());
      }
    },

    /* ---------------- 山：进山探索 / 祭祀 ---------------- */

    /** 点「进山探索」或「祭祀」：先扣铜钱，再抽一件事，文案进日志 */
    doMountain(kind) {
      const g = this.game;
      if (!g) return;
      if (this.busy) { this.console.print('AI 正在行动，等它跑完再下令', 'warn'); return; }
      const mid = this.renderer.view.selectedMountain;
      if (mid == null) return;
      const res = kind === 'explore' ? g.mountainExplore(mid) : g.mountainSacrifice(mid);
      if (!res.ok) {
        this.console.print((kind === 'explore' ? '进山失败：' : '祭祀失败：') + res.reason, 'warn');
        return;
      }
      if (global.SFX) global.SFX.play(kind === 'explore' ? 'down' : 'buyCastle');
      this.refreshAll();
      // 结果开个弹窗念出来（战报里也有一份，别只让它躺在日志里）
      this.showMountainEvent(res, kind);
    },

    /* ---------------- 山：事件的仪式弹窗 ---------------- */

    /** 进山 / 祭祀的结果弹窗。分两段出现：先"焚香"，再落地事件文案与赏金。
     *  回车 / Esc / 点任意处 都能关。 */
    showMountainEvent(res, kind) {
      const d = global.document;
      if (!d || !d.body || !res) return null;
      const isExplore = kind !== 'sacrifice';
      const old = d.querySelector && d.querySelector('.omen-modal');
      if (old && old.parentNode) old.parentNode.removeChild(old);

      const mk = (tag, cls, txt) => {
        const el = d.createElement(tag);
        if (cls) el.className = cls;
        if (txt != null) el.textContent = txt;
        return el;
      };

      const mask = mk('div', 'omen-modal');
      const card = mk('div', 'omen-card ' + (isExplore ? 'omen-explore' : 'omen-sacrifice'));

      const kick = mk('div', 'omen-kick', isExplore ? '遣 人 进 山' : '设 坛 祭 祀');
      const mtn = mk('div', 'omen-mtn', `「${(res.mountain && res.mountain.name) || '无名之山'}」`);
      const cost = mk('div', 'omen-cost', `-${res.cost} 铜钱`);
      const seal = mk('div', 'omen-seal', (res.factionName || '').slice(0, 1));

      const dots = mk('div', 'omen-dots');
      dots.appendChild(mk('span', 'omen-dot'));
      dots.appendChild(mk('span', 'omen-dot'));
      dots.appendChild(mk('span', 'omen-dot'));

      const text = mk('p', 'omen-text', res.text);
      const gain = res.gain ? mk('div', 'omen-gain', `+${res.gain} 铜钱`) : null;
      const event = mk('div', 'omen-event', res.event && res.event.name ? `· ${res.event.name} ·` : '');
      const foot = mk('div', 'omen-foot', '按 回车 / Esc 或点任意处 收起');

      card.appendChild(seal);
      card.appendChild(kick);
      card.appendChild(mtn);
      card.appendChild(cost);
      card.appendChild(dots);
      card.appendChild(text);
      if (gain) card.appendChild(gain);
      card.appendChild(event);
      card.appendChild(foot);
      mask.appendChild(card);
      d.body.appendChild(mask);

      let closed = false;
      const close = () => {
        if (closed) return;
        closed = true;
        if (d.removeEventListener) d.removeEventListener('keydown', onKey, true);
        const host = (mask.parentNode && mask.parentNode.removeChild) ? mask.parentNode : d.body;
        if (host && host.removeChild) host.removeChild(mask);
      };
      const onKey = (e) => {
        const k = e && e.key;
        if (k === 'Enter' || k === 'Escape' || k === ' ' || k === 'Spacebar') {
          if (e.preventDefault) e.preventDefault();
          close();
        }
      };
      if (d.addEventListener) d.addEventListener('keydown', onKey, true);
      mask.addEventListener('click', close);
      return { mask, card, close };
    },

    /* ---------------- 改名 / 檄文 ---------------- */

    /** 改名：kind = 'cell' | 'soldier' | 'mountain'（只对当前选中的目标生效） */
    doRename(kind) {
      const g = this.game;
      if (!g) return;
      if (this.busy) { this.console.print('AI 正在行动，等它跑完再改', 'warn'); return; }
      const v = this.renderer.view;
      let cur = '', target = null;
      if (kind === 'mountain') {
        const m = v.selectedMountain == null ? null : g.mountains[v.selectedMountain];
        if (!m) { this.console.print('先在地图上点一座山', 'warn'); return; }
        cur = m.name || '';
        target = m.id;
      } else {
        const n = v.selected == null ? null : g.nodes[v.selected];
        if (!n) { this.console.print('先在地图上点一个格子', 'warn'); return; }
        cur = kind === 'soldier' ? (n.soldierName || '') : (n.name || '');
        target = n.id;
      }
      const tip = kind === 'mountain' ? '给这座山起个名字：'
        : kind === 'soldier' ? '给这名小兵赐个名字：' : '给这块地起个名字：';
      const nv = global.prompt(tip, cur);
      if (nv == null) return;
      const res = g.rename(kind, target, nv);
      if (!res.ok) { this.console.print('改名失败：' + res.reason, 'warn'); return; }
      this.refreshPanel();
      this.redraw();
      if (this.minimap) { this.minimap.invalidate(); this.minimap.draw(); }
    },

    /** 写檄文：纯摆设，进日志 + 在地图上方挂一会儿。
     *  用正经的弹窗 + 多行文本框（window.prompt 只有一行，写不了骈文） */
    doEdict() {
      const g = this.game;
      if (!g) return;
      if (this.busy) { this.console.print('AI 正在行动，等它跑完再写', 'warn'); return; }
      const f = g.factions[g.current];
      if (f && f.ai) { this.console.print('只有你自己能写檄文（AI 不识字）', 'warn'); return; }
      this.openEdictDialog();
    },

    /** 檄文弹窗：多行输入、字数提示（不设上限）、Ctrl+Enter 张布、Esc 取消 */
    openEdictDialog() {
      const d = global.document;
      if (!d || !d.body) return null;
      const old = d.querySelector && d.querySelector('.edict-modal');
      if (old && old.parentNode) old.parentNode.removeChild(old);

      const mask = d.createElement('div');
      mask.className = 'edict-modal';

      const card = d.createElement('div');
      card.className = 'edict-card';

      const title = d.createElement('h3');
      title.textContent = '张布檄文';

      const sub = d.createElement('div');
      sub.className = 'edict-sub';
      sub.textContent = `以「${this.game.factionName(this.game.current)}」之名，遍示全图 · 纯摆设，不改变任何数值`;

      const ta = d.createElement('textarea');
      ta.className = 'edict-text';
      ta.placeholder = '写点什么……换行随你，字数不设上限，Ctrl+Enter 张布，Esc 取消';
      ta.rows = 8;

      const foot = d.createElement('div');
      foot.className = 'edict-foot';

      const count = d.createElement('span');
      count.className = 'edict-count';
      count.textContent = '已写 0 字';

      const cancel = d.createElement('button');
      cancel.textContent = '取消';

      const send = d.createElement('button');
      send.className = 'primary';
      send.textContent = '张布全图';

      foot.appendChild(count);
      foot.appendChild(cancel);
      foot.appendChild(send);
      card.appendChild(title);
      card.appendChild(sub);
      card.appendChild(ta);
      card.appendChild(foot);
      mask.appendChild(card);
      d.body.appendChild(mask);

      const close = () => { if (mask.parentNode) mask.parentNode.removeChild(mask); };
      const sync = () => { count.textContent = `已写 ${ta.value.length} 字`; };

      const submit = () => {
        const text = String(ta.value || '');
        const res = this.game.publishEdict(text);
        if (!res.ok) { this.console.print('檄文没发出去：' + res.reason, 'warn'); return; }
        close();
        this.showEdict(res.text);
        if (this.console) this.console.print('', 'sys');
      };

      ta.addEventListener('input', sync);
      ta.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.preventDefault(); close(); return; }
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submit(); return; }
        if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
          // 单独按回车：正常换行（不再像 prompt 那样"一回车就提交"）
          return;
        }
      });
      cancel.addEventListener('click', close);
      send.addEventListener('click', submit);
      mask.addEventListener('click', (e) => { if (e.target === mask) close(); });
      if (ta.focus) ta.focus();
      sync();
      return { mask, ta, submit, close };
    },

    /** 檄文横幅：挂在屏幕上方九秒，自己淡掉（挂在 body 上，不跟着地图滚动） */
    showEdict(text) {
      if (!this.game || !global.document) return;
      const old = global.document.querySelector('.edict-banner');
      if (old && old.parentNode) old.parentNode.removeChild(old);
      const d = document.createElement('div');
      d.className = 'edict-banner';
      d.textContent = `檄文 · ${this.game.factionName(this.game.current)}：${text}`;
      global.document.body.appendChild(d);
      global.setTimeout(() => { if (d.parentNode) d.parentNode.removeChild(d); }, 9000);
    },

    /* ---------------- 通用「仪式感」弹窗（外交 / 灭国 都用这套皮） ---------------- */

    /** cfg: { kick, title, seal, paras:[], extra:<DOM>, foot, closable, actions:[{label,primary,onClick(api)}] }
     *  返回 { mask, card, body, acts, close }。同一时间只留一个。 */
    storyModal(cfg) {
      const d = global.document;
      if (!d || !d.body) return null;
      const old = d.querySelector && d.querySelector('.fate-modal');
      if (old && old.parentNode) old.parentNode.removeChild(old);

      const mk = (tag, cls, txt) => {
        const el = d.createElement(tag);
        if (cls) el.className = cls;
        if (txt != null) el.textContent = txt;
        return el;
      };

      const mask = mk('div', 'fate-modal');
      const card = mk('div', 'fate-card');
      if (cfg.seal) card.appendChild(mk('div', 'fate-seal', String(cfg.seal).slice(0, 1)));
      if (cfg.kick) card.appendChild(mk('div', 'fate-kick', cfg.kick));
      if (cfg.title) card.appendChild(mk('div', 'fate-title', cfg.title));

      const body = mk('div', 'fate-body');
      for (const t of (cfg.paras || [])) if (t) body.appendChild(mk('p', 'fate-text', t));
      if (cfg.extra) body.appendChild(cfg.extra);
      card.appendChild(body);

      const acts = mk('div', 'fate-acts');
      card.appendChild(acts);
      const foot = mk('div', 'fate-foot', cfg.foot || '');
      card.appendChild(foot);

      mask.appendChild(card);
      d.body.appendChild(mask);

      let closed = false;
      const api = { mask, card, body, acts, foot, close: null };
      const close = () => {
        if (closed) return;
        closed = true;
        if (d.removeEventListener) d.removeEventListener('keydown', onKey, true);
        const host = mask.parentNode;
        if (host && host.removeChild) host.removeChild(mask);
        if (cfg.onClose) cfg.onClose();
      };
      api.close = close;

      const onKey = (e) => {
        const k = e && e.key;
        if (k === 'Enter' || k === 'Escape') {
          if (e.preventDefault) e.preventDefault();
          close();
        }
      };
      const closable = cfg.closable !== false;
      if (closable && d.addEventListener) d.addEventListener('keydown', onKey, true);

      for (const a of (cfg.actions || [])) {
        const b = mk('button', a.primary ? 'primary' : '', a.label);
        if (a.act) b.dataset.act = a.act;
        b.addEventListener('click', (ev) => {
          if (ev && ev.stopPropagation) ev.stopPropagation();
          a.onClick(api);
        });
        acts.appendChild(b);
      }
      if (closable) mask.addEventListener('click', close);
      card.addEventListener('click', (ev) => { if (ev && ev.stopPropagation) ev.stopPropagation(); });
      return api;
    },

    /** 给 textarea 挂 Ctrl+Enter（和檄文弹窗一个手感） */
    bindCtrlEnter(ta, fn) {
      if (!ta || !ta.addEventListener) return;
      ta.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          if (e.preventDefault) e.preventDefault();
          fn();
        }
      });
    },

    /* ---------------- 外交（纯摆设）：劝降 / 羞辱 ---------------- */

    doDiplomacy(kind) {
      const g = this.game;
      if (!g) return;
      if (this.busy) { this.console.print('AI 正在行动，等它跑完再遣使', 'warn'); return; }
      const id = this.renderer.view.selected;
      if (id == null) { this.console.print('先点一个敌方的仓库格子', 'warn'); return; }
      const n = g.nodes[id];
      if (!n || n.building !== 'warehouse' || n.owner == null || n.owner === g.current) {
        this.console.print('外交只走仓库：点敌方的仓库格子再遣使', 'warn');
        return;
      }
      const f = g.factions[g.current];
      if (f && f.ai) { this.console.print('AI 托管的时候不办外交', 'warn'); return; }
      this.openDiplomacyDialog(kind === 'humiliate' ? 'humiliate' : 'persuade', id);
    },

    openDiplomacyDialog(kind, nodeId) {
      const g = this.game;
      const d = global.document;
      const isHum = kind === 'humiliate';
      const tgt = g.nodes[nodeId].owner;
      const tname = g.factionName(tgt);
      const leader = g.leaderName(tgt);

      const ta = d.createElement('textarea');
      ta.className = 'diplo-text';
      ta.rows = 4;
      ta.value = g.diplomacyDefault(kind);

      const api = this.storyModal({
        kick: isHum ? '遣 使 羞 辱' : '遣 使 劝 降',
        title: `「${tname}」· 首领 ${leader}`,
        seal: tname,
        paras: [isHum
          ? '使者带你的话出城，一路骂到对面仓门下。对面会怎么回，全看你这一句。'
          : '使者捧着书信出城，隔着护城河喊话。对面会怎么回，全看你这一句。'],
        extra: ta,
        foot: 'Ctrl+Enter 遣使 · Esc 当没这回事',
        actions: [
          {
            label: '遣使', primary: true, act: 'send', onClick: (a) => {
              const res = g.diplomacy(kind, nodeId, ta.value);
              if (!res.ok) { this.console.print('外交没成：' + res.reason, 'warn'); return; }
              a.close();
              this.showDiplomacyResult(res);
            }
          },
          { label: '算了', onClick: (a) => a.close() }
        ]
      });
      if (api) this.bindCtrlEnter(ta, () => { if (api.acts.children[0]) api.acts.children[0].click(); });
      if (ta.focus) ta.focus();
      return api;
    },

    showDiplomacyResult(res) {
      const isHum = res.kind === 'humiliate';
      if (global.SFX) global.SFX.play('select');
      this.storyModal({
        kick: isHum ? '羞 辱 之 报' : '劝 降 之 报',
        title: `「${res.target.name}」· 首领 ${res.target.leader}`,
        seal: res.target.name,
        paras: [`我方使者说：${res.text}`, res.reply],
        foot: '按 回车 / Esc 收起（一个数值都没变，骂得痛快就行）'
      });
      if (this.console) this.console.print(`外交：${res.target.name}的${res.target.leader}没有答应`, 'lore');
      return res;
    },

    /* ---------------- 灭国：敌首的两种下场 ---------------- */

    /** 把 game.elimQueue 里攒下的灭国事件取出来处理。
     *  只有"跟你有关"的才弹窗：你灭的、或你被灭的；AI 互相吃掉的只留在战报里。
     *  判"你"要用 playerFaction()：回合推进时 game.current 是"正在行动的 AI"，
     *  拿它比会把 AI 之间的战事当成你打的（每回合结束乱弹灭国卡的老根子）。 */
    drainElim() {
      const g = this.game;
      if (!g || !g.elimQueue || !g.elimQueue.length) return false;
      const player = g.playerFaction();
      const queue = g.elimQueue.splice(0, g.elimQueue.length);
      if (player == null) return false;        // 全 AI（托管）就没人需要这张卡
      let opened = false;
      for (const e of queue) {
        if (e.faction === player) { this.showPlayerFate(e); opened = true; }
        else if (e.by === player) { this.showVictoryFate(e); opened = true; }
      }
      return opened;
    },

    /** 玩家灭掉一家：50% 敌首死于乱军；50% 被俘，三条路随你挑 */
    showVictoryFate(e) {
      const g = this.game;
      const res = g.fateStart(e.faction, e.by);
      if (!res || !res.ok) return null;

      if (res.mode === 'killed') {
        return this.storyModal({
          kick: '灭 国',
          title: `「${res.victim.name}」亡了 · 首领 ${res.victim.leader}`,
          seal: res.victim.name,
          paras: [res.text],
          foot: '按 回车 / Esc 收起',
          actions: [{ label: '收起', primary: true, onClick: (a) => a.close() }]
        });
      }

      return this.storyModal({
        kick: '灭 国 · 生 擒',
        title: `${res.victim.leader}（${res.victim.name}）跪在阶下`,
        seal: res.victim.name,
        paras: [res.text, '三条路，都在你一句话里。'],
        foot: '选一条 —— 后面那句也随你改',
        actions: [
          { label: '招降', act: 'recruit', onClick: (a) => this.askDeclare(a, 'recruit', res) },
          { label: '处决', act: 'execute', onClick: (a) => this.askDeclare(a, 'execute', res) },
          { label: '收入后宫', act: 'harem', onClick: (a) => this.askDeclare(a, 'harem', res) }
        ]
      });
    },

    /** 第二步：让你把"王曰"改一遍（默认已经填好） */
    askDeclare(prev, key, res) {
      const g = this.game;
      const d = global.document;
      const c = (res.choices || []).find(x => x.key === key);
      if (prev && prev.close) prev.close();

      const ta = d.createElement('textarea');
      ta.className = 'diplo-text';
      ta.rows = 3;
      ta.value = c ? c.declare : '';

      const api = this.storyModal({
        kick: `王 曰 · ${c ? c.label : ''}`,
        title: `「${res.victim.name}」· ${res.victim.leader} 等着你开口`,
        seal: res.victim.name,
        paras: ['这句话他会听见。写下去，就定局了。'],
        extra: ta,
        foot: 'Ctrl+Enter 定夺 · Esc 就当没说',
        actions: [
          {
            label: '定夺', primary: true, act: 'decide', onClick: (a) => {
              const r = g.fateDecide(key, res.victim.id, res.by ? res.by.id : g.current, ta.value);
              if (!r.ok) { this.console.print('没成：' + r.reason, 'warn'); return; }
              a.close();
              this.showFateReact(r, res);
            }
          },
          { label: '再想想', onClick: (a) => a.close() }
        ]
      });
      if (api) this.bindCtrlEnter(ta, () => { if (api.acts.children[0]) api.acts.children[0].click(); });
      if (ta.focus) ta.focus();
      return api;
    },

    showFateReact(r, res) {
      return this.storyModal({
        kick: `定 局 · ${r.label}`,
        title: `「${res.victim.name}」的命运已定`,
        seal: res.victim.name,
        paras: [`你说：${r.text}`, r.reply],
        foot: '按 回车 / Esc 收起',
        actions: [{ label: '收起', primary: true, onClick: (a) => a.close() }]
      });
    },

    /** 轮到玩家自己被打掉：50% 战死；50% 被俘，对面替你挑一条，你还能回一句 */
    showPlayerFate(e) {
      const g = this.game;
      const d = global.document;
      const res = g.fateStart(e.faction, e.by);
      if (!res || !res.ok) return null;

      if (res.mode === 'killed') {
        return this.storyModal({
          kick: '亡 国',
          title: `你死在了「${g.factionName(e.by)}」的刀下`,
          seal: res.victim.name,
          paras: [res.text],
          foot: '按 回车 / Esc 收起 —— 这一局照旧往下走',
          actions: [{ label: '认了', primary: true, onClick: (a) => a.close() }]
        });
      }

      const pickRes = g.fateEnemyDecide(e.faction, e.by);
      if (!pickRes || !pickRes.ok) return null;

      const ta = d.createElement('textarea');
      ta.className = 'diplo-text';
      ta.rows = 3;
      ta.value = pickRes.default;

      const api = this.storyModal({
        kick: '被 俘',
        title: `你落在「${g.factionName(e.by)}」手里`,
        seal: g.factionName(e.by),
        paras: [res.text, pickRes.text, `对面选了「${pickRes.label}」。这一句，轮到你说了。`],
        extra: ta,
        foot: 'Ctrl+Enter 说出口 · Esc 一言不发',
        actions: [
          {
            label: '照此回话', primary: true, act: 'say', onClick: (a) => {
              g.fatePlayerSay(e.faction, e.by, pickRes.choice, ta.value);
              a.close();
            }
          },
          {
            label: '不吭声', onClick: (a) => {
              g.fatePlayerSay(e.faction, e.by, pickRes.choice, '（一言不发）');
              a.close();
            }
          }
        ]
      });
      if (api) this.bindCtrlEnter(ta, () => { if (api.acts.children[0]) api.acts.children[0].click(); });
      if (ta.focus) ta.focus();
      return api;
    },

    refreshAll() {
      this.refreshHud();
      this.refreshPanel();
      this.refreshTrend();
      if (this.minimap) this.minimap.invalidate();
      // 不是 AI 跑动中时，把"当前该谁动"的领土也用金边标出来
      if (!this.busy && this.game) this.renderer.view.actingFaction = this.game.current;
      this.redraw();
    },

    /* ---------------- 趋势图（势力 / 兵力） ---------------- */

    /** 把渲染器的 draw 包一层：每次重绘后顺手刷小地图（缩放、拖动、选中都会走到这里） */
    wrapRenderer() {
      const r = this.renderer;
      if (!r || r.__wrapped) return;
      const orig = r.draw.bind(r);
      const app = this;
      r.draw = function () {
        orig();
        if (app.minimap) app.minimap.draw();
      };
      r.__wrapped = true;
    },

    /** 折线图刷新合并到一帧：AI 一口气走几十步也只画一次 */
    scheduleTrendRefresh() {
      if (this.minimap) this.minimap.invalidate();
      if (this._trendRaf) return;
      const run = () => { this._trendRaf = 0; this.refreshTrend(); };
      if (global.requestAnimationFrame) this._trendRaf = global.requestAnimationFrame(run) || 1;
      else run();
    },

    /** 重画折线图：势力 = 占了多少格，兵力 = 等级折算（1级1点…4级4点） */
    refreshTrend() {
      const g = this.game;
      if (!g || !this.chart) return;
      const metric = this.chartMode || 'cells';
      const fid = g.current;
      const stats = g.stats || [];
      const series = g.factions.map(f => ({
        name: f.name,
        color: f.color,
        emphasis: f.id === fid,
        values: stats.map(s => [s.round, (s[metric] && s[metric][f.id]) || 0])
      })).filter(s => s.emphasis || s.values.some(v => v[1] > 0));

      this.chart.draw(series, { metric, round: g.round });

      const cap = document.getElementById('chartCap');
      const cnt = document.getElementById('chartCount');
      const last = stats[stats.length - 1];
      const mine = last && last[metric] ? (last[metric][fid] || 0) : 0;
      if (cnt) cnt.textContent = stats.length ? `第 ${stats[0].round}–${last.round} 回合` : '';
      if (cap) {
        const unit = metric === 'cells' ? '格' : '点兵力';
        cap.textContent = `第 ${g.round} 回合 · ${g.factionName(fid)} ${mine} ${unit}`;
      }
    },

    /* ---------------- 日志导出 ---------------- */

    /** 把 game.logs 全量导出成一个 .txt（不截断、不筛选） */
    exportLogs() {
      const g = this.game;
      if (!g) return null;
      const d = new Date();
      const p2 = n => String(n).padStart(2, '0');
      const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}`;
      const head = [
        '「图」战报日志',
        `导出时间：${d.toLocaleString('zh-CN')}`,
        `当前回合：第 ${g.round} 回合 · ${g.factionName(g.current)}`,
        `势力数：${g.factions.length}（存活 ${g.factions.filter(f => f.alive).length}）`,
        `日志条数：${g.logs.length}`,
        ''.padEnd(40, '-')
      ];
      const body = g.logs.map(e => `[R${String(e.round).padStart(3, ' ')}](${e.type || 'info'}) ${e.text}`);
      const text = '\ufeff' + head.concat(body, ['']).join('\r\n');
      const name = `图-战报-第${g.round}回合-${stamp}.txt`;
      try {
        const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 4000);
        if (this.console) this.console.print(`已导出日志：${name}（${g.logs.length} 条，${(text.length / 1024).toFixed(0)} KB）`, 'sys');
      } catch (e) {
        if (this.console) this.console.print('导出日志失败：' + e.message, 'bad');
      }
      return text;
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
      const mtnId = this.renderer.view.selectedMountain;
      const mtnBox = document.getElementById('mtnActions');

      if (mtnBox) mtnBox.hidden = mtnId == null;

      if (mtnId != null) {
        // ---- 选中一座山 ----
        const m = g.mountains ? g.mountains[mtnId] : null;
        coord.textContent = '· 山';
        if (!m) {
          box.innerHTML = '<span class="muted">这座山不在了</span>';
        } else {
          const mine = g.current;
          const touch = g.mountainTouchesFaction(m, mine);
          const owners = g.mountainFactions(m);
          const gold = g.copperOfFaction(mine);
          const rows = [];
          rows.push(`<span class="k">山名</span> <b>${m.name || '无名之山'}</b>`);
          rows.push(`<span class="k">山体</span> ${m.cells.length / 2} 格 · 不可占领、不可驻军`);
          // 接壤：势力多的时候一行摆不下，收进 <details> 里，点一下展开
          rows.push(`<details class="fold"><summary><span class="k">接壤</span> ` +
            (owners.length ? `${owners.length} 家` : '<span class="muted">无人相接</span>') +
            `</summary><div class="fold-body">` + (owners.length
              ? owners.map(o => `<span class="swatch" style="background:${g.factionColor(o.fid)}"></span>${g.factionName(o.fid)}`).join('<br>')
              : '<span class="muted">还没有任何势力的领土贴着这座山</span>') +
            `</div></details>`);
          rows.push(`<span class="k">你的库存</span> ${gold} 铜钱`);
          if (touch) {
            rows.push(`<span class="k">可以动手</span> 你的领土正贴着这座山：派人进山，或设坛祭祀`);
          } else {
            rows.push(`<span class="muted">你的势力没有与这座山直接相接，进不去。</span>`);
          }
          box.innerHTML = rows.join('<br>');
          this._syncMtnFold(box);
        }
      } else if (id == null) {
        coord.textContent = '—';
        box.innerHTML = '<span class="muted">点击地图格子查看详情；点山可以探索 / 祭祀</span>';
      } else {
        const n = g.nodes[id];
        const r = g.regionOf(id);
        coord.textContent = `(${n.x}, ${n.y}) · #${n.id}`;
        const rows = [];
        rows.push(`<span class="k">地名</span> 「${n.name || '无名'}」`);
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
        if (n.soldier) rows.push(`<span class="k">小兵</span> ${n.soldier} 级「${n.soldierName || '无名'}」 ` +
          (n.acted ? '<span class="muted">（已行动）</span>' : '<span style="color:var(--good)">（可行动）</span>'));
        if (n.soldier && n.owner === g.current && !n.acted) {
          let mv = 0, atk = 0;
          for (const [, kind] of this.renderer.view.targets) kind === 'move' ? mv++ : atk++;
          rows.push(`<span class="k">可调遣</span> ${mv} 格（蓝） · <span class="k">可打击</span> ${atk} 处（绿）`);
        }
        box.innerHTML = rows.join('<br>');
      }

      this.refreshNameButtons();
      this.refreshFactionInfo();
    },

    /** 山面板里「接壤」那一栏的展开状态：整块 innerHTML 重写之后把它接回去，
     *  免得每次刷新面板都自动缩回来 */
    _syncMtnFold(box) {
      if (!box || typeof box.querySelector !== 'function') return;
      const d = box.querySelector('details.fold');
      if (!d) return;
      d.open = !!this._mtnFoldOpen;
      if (!d.__foldWired) {
        d.__foldWired = true;
        d.addEventListener('toggle', () => { this._mtnFoldOpen = !!d.open; });
      }
    },

    /** 改名 / 檄文 / 山中两个选项的可用状态：只有"你自己的"才能动 */
    refreshNameButtons() {
      const g = this.game;
      if (!g) return;
      const v = this.renderer.view;
      const f = g.factions[g.current];
      const human = !!(f && !f.ai);
      const node = v.selected == null ? null : g.nodes[v.selected];
      const m = (v.selectedMountain == null || !g.mountains) ? null : g.mountains[v.selectedMountain];
      const mineNode = !!node && node.owner === g.current;
      // 选中的是"敌方的仓库"：把改地名/改小兵名的位置腾给"劝降 / 羞辱"
      const enemyWh = !!node && node.building === 'warehouse' && node.owner != null && node.owner !== g.current;
      const set = (el, ok, tip) => { if (!el) return; el.disabled = !ok; el.title = tip || ''; };

      // 选中山的时候，"改地名 / 给小兵改名"收起来（山有自己的改名按钮），檄文照旧
      if (this._btnCellName) this._btnCellName.hidden = !!m || enemyWh;
      if (this._btnSoldierName) this._btnSoldierName.hidden = !!m || enemyWh;
      if (this._btnPersuade) this._btnPersuade.hidden = !enemyWh;
      if (this._btnHumiliate) this._btnHumiliate.hidden = !enemyWh;
      this.syncPinButton();
      this.syncMtnNamesButton();

      set(this._btnCellName, human && mineNode, human ? '只能改自己的格子' : '轮到你自己的回合、且不是 AI 托管时才能改名');
      set(this._btnSoldierName, human && mineNode && !!node.soldier, '只能改自己麾下的小兵');
      set(this._btnEdict, human, human ? '写一句话张布全图（纯摆设）' : '只有你自己能写檄文');
      set(this._btnMtnRename, human && !!m && g.mountainTouchesFaction(m, g.current), '只能改与自己领土相接的山');
      set(this._btnPersuade, human && enemyWh, '遣使劝降：纯摆设，AI 一律拒绝并骂回来');
      set(this._btnHumiliate, human && enemyWh, '遣使羞辱：纯嘴仗，AI 照样骂回来');

      const gold = g.copperOfFaction(g.current);
      const canTouch = human && !!m && g.canUseMountain(m, g.current).ok;
      set(this._btnExplore, canTouch && gold >= g.rules.exploreCost,
        !m ? '先点一座山' : (canTouch ? `花 ${g.rules.exploreCost} 铜钱派人进山` : '你的势力没有与这座山相接'));
      set(this._btnSacrifice, canTouch && gold >= g.rules.sacrificeCost,
        !m ? '先点一座山' : (canTouch ? `花 ${g.rules.sacrificeCost} 铜钱设坛祭祀` : '你的势力没有与这座山相接'));
    },

    /** 选中格子属于哪家势力：这块「图」的收支 + 它是什么类型的 AI。
     *  没选中任何格子时，退回显示"当前行动势力"。 */
    refreshFactionInfo() {
      const g = this.game;
      const box = document.getElementById('factionInfo');
      const tag = document.getElementById('factionTag');
      if (!g || !box) return;
      const sel = this.renderer.view.selected;
      const id = sel == null ? null : sel;
      const owner = id == null ? g.current : g.nodes[id].owner;
      const r = id == null ? null : g.regionOf(id);

      if (owner === null || owner === undefined) {
        tag.textContent = '';
        box.innerHTML = '<span class="muted">无主荒地：谁都能占，1 级兵就够</span>';
        return;
      }

      const f = g.factions[owner];
      const L = global.AILoader;
      let aiName;
      if (!f || !f.ai) aiName = '玩家操控';
      else {
        const n = L && L.nameFor ? L.nameFor(owner, f.forceAI || f.aiId) : null;
        aiName = n || 'AI（脚本未知）';
        if (f.forceAI) aiName += '（托管）';
      }
      tag.textContent = id == null ? '当前行动方' : '';

      const rows = [];
      rows.push(`<span class="k">势力</span> <span class="swatch" style="background:${g.factionColor(owner)}"></span>${g.factionName(owner)}` +
        (owner === g.current ? ' <span class="tag">行动中</span>' : ''));
      rows.push(`<span class="k">AI</span> ${aiName}`);

      // 这块「图」的收支（用户最关心的那条）
      if (r && r.faction !== null) {
        const u = g.upkeepOfRegion(r);
        const inc = r.nodes.length >= g.rules.incomeMinRegionSize ? r.nodes.length * g.rules.nodeIncome : 0;
        const net = inc - u.upkeep;
        rows.push(`<span class="k">图</span> <code>${r.key}</code> · 格 ${r.nodes.length}`);
        rows.push(`<span class="k">收支</span> 收入 ${inc} − 军费 ${u.upkeep} = ` +
          `<b style="color:${net >= 0 ? 'var(--good)' : 'var(--bad)'}">${net >= 0 ? '+' : ''}${net}</b> /回合`);
        rows.push(`<span class="k">库存</span> ${r.copper} 铜钱` + (r.warehouse ? '' : ' <span style="color:var(--warn)">（无仓）</span>') +
          (net < 0 ? ` · 还能撑 ${Math.max(0, Math.floor(r.copper / -net))} 回合` : ' · 收支为正，不会破产'));
        const c = g.soldierCounts(r);
        rows.push(`<span class="k">兵力</span> 1×${c[1]} 2×${c[2]} 3×${c[3]} 4×${c[4]}（费 ${u.soldiers} 兵）`);
      } else if (r) {
        rows.push(`<span class="k">图</span> <code>${r.key}</code> · 格 ${r.nodes.length}`);
      }

      // 招兵/建堡垒的按钮已经取消，这里把键位说清楚（不然新玩家找不到入口）
      if (owner === g.current) {
        rows.push(`<span class="muted">选中自己的空格：按 1–4 招兵、B 建堡垒（控制台 recruit / build 也行）</span>`);
      }

      // 这家在全场的盘子
      const all = g.regionsOf(owner);
      const nodes = all.reduce((a2, x) => a2 + x.nodes.length, 0);
      const men = all.reduce((a2, x) => a2 + g.upkeepOfRegion(x).soldiers, 0);
      const gold = all.reduce((a2, x) => a2 + x.copper, 0);
      rows.push(`<span class="k">全场</span> ${all.length} 个图 · ${nodes} 格 · ${men} 兵 · ${gold} 铜钱`);
      box.innerHTML = rows.join('<br>');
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