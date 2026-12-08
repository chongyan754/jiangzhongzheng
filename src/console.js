/* ============================================================
 * console.js —— 右侧控制台
 * 指令解析与执行，全部通过 App / Game 的公开接口，方便后续扩展。
 * ============================================================ */
(function (global) {
  'use strict';

  class GameConsole {
    constructor(app) {
      this.app = app;
      this.logEl = document.getElementById('consoleLog');
      this.input = document.getElementById('cmdInput');
      this.history = [];
      this.hIdx = -1;
      this._queue = [];
      this._flushScheduled = false;

      this.input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          const raw = this.input.value.trim();
          if (!raw) return;
          this.history.push(raw); this.hIdx = this.history.length;
          this.input.value = '';
          this.run(raw);
        } else if (e.key === 'ArrowUp') {
          if (this.hIdx > 0) { this.hIdx--; this.input.value = this.history[this.hIdx] || ''; }
          e.preventDefault();
        } else if (e.key === 'ArrowDown') {
          if (this.hIdx < this.history.length - 1) { this.hIdx++; this.input.value = this.history[this.hIdx] || ''; }
          else { this.hIdx = this.history.length; this.input.value = ''; }
          e.preventDefault();
        }
      });
    }

    print(text, cls) {
      this._queue.push([text, cls]);
      this._scheduleFlush();
    }

    /** 攒到下一帧一次性写进 DOM。
     *  原来每条日志都 append 一次 + 读一次 scrollHeight，等于每条强制一次同步重排；
     *  AI 一口气打几百条时，这部分比逻辑层还贵。 */
    _scheduleFlush() {
      if (this._flushScheduled) return;
      this._flushScheduled = true;
      const run = () => { this._flushScheduled = false; this._flush(); };
      if (typeof global.requestAnimationFrame === 'function') global.requestAnimationFrame(run);
      else run();
    }

    _flush() {
      if (!this._queue.length) return;
      const batch = this._queue;
      this._queue = [];
      const canFrag = typeof document.createDocumentFragment === 'function';
      const frag = canFrag ? document.createDocumentFragment() : null;
      for (const [text, cls] of batch) {
        const d = document.createElement('div');
        if (cls) d.className = cls;
        d.textContent = text;
        (frag || this.logEl).appendChild(d);
      }
      if (frag) this.logEl.appendChild(frag);
      // 日志过长时裁掉最老的，避免 DOM 无限膨胀
      let over = this.logEl.childNodes.length - 900;
      while (over-- > 0) this.logEl.removeChild(this.logEl.firstChild);
      // 只有本来就在底部才自动跟着滚（用户往上翻的时候别抢）
      if (this.logEl.scrollHeight - this.logEl.scrollTop - this.logEl.clientHeight < 80) {
        this.logEl.scrollTop = this.logEl.scrollHeight;
      }
    }

    clear() { this._queue = []; this.logEl.innerHTML = ''; }

    /** 立刻把攒着的日志写进去（测试 / 需要在当前帧看到输出的地方用） */
    flush() { this._flush(); }

    get game() { return this.app.game; }

    run(raw) {
      this.print('> ' + raw, 'cmd');
      // 允许 game=6 / seed = 123 这种写法：把等号统一当成空格
      const norm = raw.replace(/\s*=\s*/g, ' ').trim();
      const parts = norm.split(/\s+/);
      const cmd = parts[0].toLowerCase();
      const args = parts.slice(1);

      try {
        const out = this.dispatch(cmd, args);
        if (out) String(out).split('\n').forEach(line => this.print(line));
      } catch (err) {
        this.print('错误：' + err.message, 'bad');
      }
      this.print(''); // 空行留白
    }

    dispatch(cmd, a) {
      const g = this.game;
      const app = this.app;

      switch (cmd) {
        case 'help': case '?':
          return [
            '命令列表：',
            '  help                      显示本帮助',
            '  status | s                当前局势摘要',
            '  ls [势力号]               列出「图」',
            '  node x y | n x y          查看坐标 (x,y) 的节点',
            '  alert x y                 查看该节点警戒等级',
            '  recruit <1-4> | r <1-4>   在选中节点招募',
            '  build                     在选中节点建堡垒',
            '  move x1 y1 x2 y2          移动小兵',
            '  end                       结束回合（AI 逐个行动，每个停一会儿）',
            '  end fast                  结束回合，一口气跑完（不重绘中间过程，最快）',
            '  autoskip [on|off]         结束回合是否自动跳过（= 顶栏「自动跳过」按钮）',
            '  delay <毫秒>              设置 AI 行动之间的停顿（0 = 不停）',
            '  undo                      撤回一步',
            '  log 50                    打印最近 50 条战报（不带数字 = 30 条）',
            '  perf                      上一回合的耗时明细（逻辑 / 界面 / 重算次数）',
            '  save                      导出存档（一个自包含的 .json，Ctrl+S 也行）',
            '  load                      读档（用顶栏按钮，或把存档拖进窗口）',
            '  ai | ai on|off|me         AI 托管开关',
            '  play <势力名>             把某家势力改为「我来操控」（play 光）',
            '  aifile                    这一局用的是哪个 AI 脚本（混合模式列出各势力的）',
            '  flag links                显示/隐藏无向图连边',
            '  seed <数字>               用指定种子重开',
            '  game [=] <数字>           立刻重开一局，指定初始势力数（game=6）',
            '  restart                   重开（势力数用默认值）',
            '  clear                     清屏'
          ].join('\n');

        case 'clear': this.clear(); return '';

        case 'status': case 's': {
          const fid = g.current;
          const mine = g.regionsOf(fid);
          const gold = mine.reduce((x, r) => x + r.copper, 0);
          const men = mine.reduce((x, r) => x + g.upkeepOfRegion(r).soldiers, 0);
          const up = mine.reduce((x, r) => x + g.upkeepOfRegion(r).upkeep, 0);
          const nodes = mine.reduce((x, r) => x + r.nodes.length, 0);
          return [
            `回合 ${g.round} ｜ 行动方：${g.factionName(fid)}`,
            `领土 ${nodes} 格 ／ 图 ${mine.length} 个 ／ 铜钱 ${gold} ／ 兵 ${men} 个（军费 ${up}/回合）`,
            `全场存活势力 ${g.factions.filter(f => f.alive).length} / ${g.factions.length}`
          ].join('\n');
        }

        case 'log': case 'logs': {
          const n = Math.min(500, a.length ? Math.max(1, parseInt(a[0], 10) || 30) : 30);
          const list = g.logs.slice(-n);
          if (!list.length) return '还没有战报';
          return list.map(e => `[R${e.round}] ${e.text}`).join('\n');
        }

        case 'perf': {
          const p = app.lastTurnPerf;
          if (!p) return '还没跑过回合。按 ⏎ 或点「结束回合」跑一次，再用 perf 看耗时。';
          const pct = (x, t) => (t > 0 ? `${(x / t * 100).toFixed(0)}%` : '—');
          return [
            `上一回合：${p.wall}ms（逻辑 ${p.game}ms · 界面 ${p.ui}ms）` +
              (p.fast ? '  ← 你点了跳过等待，界面部分已基本砍掉' : ''),
            `  重算 recompute ${p.recompute} 次 · 界面刷新 ${p.frames} 帧 · 战报新增 ${p.logs} 条`,
            `  逻辑占 ${pct(p.game, p.wall)} · 界面占 ${pct(p.ui, p.wall)}`,
            '  （界面 = 画布重绘 + 面板重排；逻辑 = AI 思考 + 规则计算）'
          ].join('\n');
        }

        case 'ls': case 'regions': {
          const fid = a.length ? parseInt(a[0], 10) : g.current;
          const list = g.regionsOf(fid);
          if (!list.length) return `${g.factionName(fid)} 没有领土`;
          const lines = [`${g.factionName(fid)} 的「图」：`];
          for (const r of list) {
            const u = g.upkeepOfRegion(r);
            const inc = r.nodes.length >= g.rules.incomeMinRegionSize ? r.nodes.length * g.rules.nodeIncome : 0;
            lines.push(`  ${r.key}  格${r.nodes.length}  钱${r.copper}  兵${u.soldiers}(费${u.upkeep})  净${inc - u.upkeep >= 0 ? '+' : ''}${inc - u.upkeep}`);
          }
          return lines.join('\n');
        }

        case 'node': case 'n': {
          const n = this.parseNode(a);
          return this.describeNode(n.id);
        }

        case 'alert': case 'a': {
          const n = this.parseNode(a);
          return `(${n.x},${n.y}) ${g.factionName(n.owner)} 警戒等级 ${g.alertAt(n.id)}`;
        }

        case 'recruit': case 'r': {
          const lvl = parseInt(a[0], 10);
          const sel = app.renderer.view.selected;
          if (sel == null) return '先在地图上选中一个己方空格';
          const res = g.recruit(sel, lvl);
          if (!res.ok) return '失败：' + res.reason;
          app.afterAction();
          return `已招募 ${lvl} 级小兵`;
        }

        case 'build': case 'b': {
          const sel = app.renderer.view.selected;
          if (sel == null) return '先在地图上选中一个己方空格';
          const res = g.buildFortress(sel);
          if (!res.ok) return '失败：' + res.reason;
          app.afterAction();
          return '堡垒已建成';
        }

        case 'move': case 'm': {
          if (a.length < 4) return '用法：move x1 y1 x2 y2';
          const from = g.graph.nodeAt(+a[0], +a[1]);
          const to = g.graph.nodeAt(+a[2], +a[3]);
          if (!from || !to) return '坐标越界';
          const res = g.move(from.id, to.id);
          if (!res.ok) return '失败：' + res.reason;
          app.afterAction();
          return '移动完成';
        }

        case 'end':
          if (a[0] === 'fast') { app.endTurn({ fast: true }); return ''; }
          app.endTurn(); return '';
        case 'delay': {
          const ms = parseInt(a[0], 10);
          if (isNaN(ms)) return `当前 AI 停顿 ${app.aiDelay} 毫秒（用法：delay <毫秒>）`;
          app.setAiDelay(ms);
          return `AI 停顿改为 ${app.aiDelay} 毫秒`;
        }
        case 'undo': app.undo(); return '';
        case 'autoskip': case 'skip': {
          if (!a.length) return `结束回合自动跳过：${app.autoSkip ? '开' : '关'}`;
          const want = a[0] === 'on' || a[0] === '1' || a[0] === 'true';
          if (want !== app.autoSkip) app.toggleAutoSkip();
          return `结束回合自动跳过：${app.autoSkip ? '开' : '关'}`;
        }
        case 'play': {
          // play 光 → 名字叫「光」的势力交给你操控（其余势力不动）
          const who = a.join(' ').trim();
          const alive = g.factions.filter(x => x.alive);
          if (!who) {
            return `用法：play <势力名>（例如 play 光）。存活势力：${alive.map(x => x.name).join(' ')}`;
          }
          let f = alive.find(x => x.name === who);
          if (!f && /^\d+$/.test(who)) f = g.factions[parseInt(who, 10)];
          if (!f) {
            const hits = alive.filter(x => x.name.startsWith(who));
            if (hits.length === 1) f = hits[0];
            else if (hits.length > 1) return `不止一家以「${who}」开头：${hits.map(x => x.name).join(' ')}，请写全名`;
          }
          if (!f) return `没有叫「${who}」的存活势力。现在活着的有：${alive.map(x => x.name).join(' ')}`;
          f.ai = false;
          app.refreshHud();
          const mine = g.factions.filter(x => !x.ai && x.alive).map(x => x.name);
          return `${f.name} 改为 手动操作。你现在操控：${mine.join('、') || '无'}`;
        }
        case 'ai': {
          const who = a[0];
          if (!who) {
            const list = g.factions.filter(f => f.ai).map(f => f.name);
            return `AI 托管中：${list.length} 个势力`;
          }
          if (who === 'off') { g.factions.forEach(f => f.ai = false); app.refreshHud(); return '全部改为手动'; }
          if (who === 'on') { g.factions.forEach(f => f.ai = true); app.refreshHud(); return '全部交给 AI'; }
          if (who === 'me') { g.factions[g.current].ai = !g.factions[g.current].ai; app.refreshHud(); return `${g.factionName(g.current)} → ${g.factions[g.current].ai ? 'AI' : '手动'}`; }
          return '用法：ai | ai on | ai off | ai me';
        }
        case 'aifile': case 'whosai': {
          const L = global.AILoader;
          if (!L) return 'AI 选择器没加载（src/ai-loader.js）。';
          const out = ['当前：' + L.status()];
          const few = g.factions.slice(0, 8).map(f => `${f.name}→${L.nameFor(f.id) || '?'}`);
          out.push('前几个势力：' + few.join('  '));
          return out.join('\n');
        }
        case 'flag': {
          const k = a[0];
          const flags = app.renderer.view.flags;
          if (k === 'links') flags.showLinks = !flags.showLinks;
          else return '用法：flag links';
          app.redraw();
          return `showLinks=${flags.showLinks}`;
        }
        case 'seed': {
          const s = parseInt(a[0], 10);
          if (isNaN(s)) return '用法：seed <数字>';
          app.restart(s);
          return `已用种子 ${s} 重开`;
        }
        case 'restart': app.restart(); return '已重开';

        case 'game': {
          // game | game=6 ：立刻重开一局，指定初始势力数
          if (!a.length) {
            app.restart();
            return '已重开一局（势力数用默认值）';
          }
          const n = parseInt(a[0], 10);
          if (!Number.isFinite(n) || n < 1) return '用法：game=6（初始势力数，至少 1）';
          app.restart(null, n);
          return `已重开一局：${n} 个初始势力`;
        }

        case 'save': {
          const text = app.saveGame();
          return text ? `存档已导出（${(text.length / 1024).toFixed(0)} KB）` : '当前没有对局';
        }

        case 'load': {
          return '读档请点顶栏「读档」按钮，或把存档 .json 直接拖进窗口';
        }

        default:
          return `未知命令：${cmd}（输入 help）`;
      }
    }

    parseNode(a) {
      const g = this.game;
      let n = null;
      if (a.length >= 2) n = g.graph.nodeAt(parseInt(a[0], 10), parseInt(a[1], 10));
      else if (a.length === 1) n = g.nodes[parseInt(a[0], 10)];
      if (!n) throw new Error('坐标无效');
      return n;
    }

    describeNode(id) {
      const g = this.game;
      const n = g.nodes[id];
      const r = g.regionOf(id);
      const lines = [
        `节点 #${n.id}  (${n.x},${n.y})`,
        `  归属：${g.factionName(n.owner)}${r ? '  图 ' + r.key : ''}`,
        `  建筑：${n.building === 'warehouse' ? '仓库（' + n.treasury + ' 铜钱）' : n.building === 'fortress' ? '堡垒' : '无'}`,
        `  小兵：${n.soldier ? n.soldier + ' 级' + (n.acted ? '（已行动）' : '') : '无'}`,
        `  警戒：${g.alertAt(id)}`,
        `  相邻：${g.graph.neighbors(id).map(x => '#' + x).join(' ')}`
      ];
      return lines.join('\n');
    }
  }

  global.GameConsole = GameConsole;
})(typeof window !== 'undefined' ? window : globalThis);