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
        // 少数命令要等异步加载（aichance 切到混合模式时要按需加载全部脚本）
        if (out && typeof out.then === 'function') {
          out.then(v => {
            if (v) String(v).split('\n').forEach(line => this.print(line));
            this.print('');
          }).catch(err => {
            this.print('错误：' + err.message, 'bad');
            this.print('');
          });
          return;
        }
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
            '  exportlog                 把全部战报导出成 .txt（日志不再截断，全部保留）',
            '  perf                      上一回合的耗时明细（逻辑 / 界面 / 重算次数）',
            '  save                      导出存档（一个自包含的 .json，Ctrl+S 也行）',
            '  load                      读档（用顶栏按钮，或把存档拖进窗口）',
            '  ai | ai on|off|me         AI 托管开关',
            '  play <势力名>             把某家势力改为「我来操控」（play 光）',
            '  aifile                    这一局用的是哪个 AI 脚本（混合模式列出各势力的）',
            '  aichance [脚本 权重 …] [apply]  批量调各个 AI 在下一局的出场权重（不重开；加 apply 立刻重开）',
            '                            aichance                    看现状',
            '                            aichance builder 0 bullyfort 2   一次改两个，攒着',
            '                            aichance apply              按新权重重开',
            '                            aichance reset              恢复出厂配比（复古版 0、至尊版 0）',
            '  flag links                显示/隐藏无向图连边',
            '  seed <数字>               用指定种子重开',
            '  game [=] <数字>           立刻重开一局，指定初始势力数（game=6）',
            '  restart                   重开（势力数用默认值）',
            '  civilwar | 内战           全面内战：全图随机二分给黑/白两家，初始铜钱 0',
            '  name <格子|小兵|山> <名字>  给自己控制的格子 / 小兵 / 相接的山改名（省略第一个词 = 改选中的格子）',
            '  shan | 山                  列出全图的山：名字、格数、贴着谁',
            '  explore [山id]             进山探索（花铜钱，不写 id 就用选中的山）',
            '  sacrifice [山id]           设坛祭祀（花铜钱，不写 id 就用选中的山）',
            '  xiwen | 檄文 <一段话>      张布檄文，遍示全图（纯摆设，只进战报）',
            '  map grid|terrain           换内置地图：纯网格 / 带山的地形图（会重开一局）',
            '  names [默认|全显|全隐]     地图上的名字怎么显示（不写参数就循环切换）',
            '  pin | 钉                 把选中的那一格地名钉住 / 松开（= 右侧「钉住此格地名」）',
            '  mtn | 山名 [开|关]       山名单独开关（= 右侧「山名：开/关」），不影响格子名',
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

        case 'exportlog': case 'logfile': {
          return app.exportLogs() ? '' : '当前没有对局';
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
          f.forceAI = null;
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
          if (who === 'off') { g.factions.forEach(f => { f.ai = false; f.forceAI = null; }); app.refreshHud(); return '全部改为手动'; }
          if (who === 'on') { g.factions.forEach(f => { f.ai = true; f.forceAI = 'classic'; }); app.refreshHud(); return '全部交给 AI（经典模式）'; }
          if (who === 'me') {
            const f = g.factions[g.current];
            f.ai = !f.ai;
            f.forceAI = f.ai ? 'classic' : null;   // 手动交回 AI：固定用经典模式
            app.refreshHud();
            return `${g.factionName(g.current)} → ${f.ai ? 'AI（经典模式）' : '手动'}`;
          }
          return '用法：ai | ai on | ai off | ai me';
        }
        case 'aifile': case 'whosai': {
          const L = global.AILoader;
          if (!L) return 'AI 选择器没加载（src/ai-loader.js）。';
          const out = ['当前：' + L.status()];
          const few = g.factions.slice(0, 8).map(f => `${f.name}→${L.nameFor(f.id, f.forceAI || f.aiId) || '?'}`);
          out.push('前几个势力：' + few.join('  '));
          return out.join('\n');
        }
        case 'aichance': case 'chance': case 'aiweight': {
          return this.cmdAiChance(a);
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

        case 'civilwar': case 'civil': case '内战': {
          if (!this.game) return '还没有对局';
          this.game.startCivilWar();
          this.clear();
          this.game.logs.forEach(l => this.print(l.text, l.type));
          app.refreshAll();
          app.focusCurrent();
          return '全面内战开始：黑 vs 白，全图随机二分，初始铜钱 0';
        }

        /* ---------------- 名字 / 山 / 檄文 ---------------- */

        case 'name': case 'rename': {
          const KEY = {
            cell: 'cell', grid: 'cell', 格子: 'cell', 地: 'cell', 地名: 'cell',
            soldier: 'soldier', 兵: 'soldier', 小兵: 'soldier',
            mountain: 'mountain', mtn: 'mountain', 山: 'mountain'
          };
          let kind = 'cell';
          let rest = a.slice();
          if (rest.length && KEY[String(rest[0]).toLowerCase()]) {
            kind = KEY[String(rest[0]).toLowerCase()];
            rest = rest.slice(1);
          }
          const nm = rest.join(' ').trim();
          if (!nm) return '用法：name <格子|小兵|山> <名字>（省略第一个词 = 改选中格子的地名）';
          const v = app.renderer.view;
          const target = kind === 'mountain' ? v.selectedMountain : v.selected;
          if (target == null) return kind === 'mountain' ? '先在地图上点一座山' : '先在地图上点一个格子';
          const res = g.rename(kind, target, nm);
          if (!res.ok) return '改名失败：' + res.reason;
          app.refreshPanel();
          app.redraw();
          return `已改名：「${res.from || '无名'}」→「${res.to}」`;
        }

        case 'shan': case 'mountains': case '山': {
          if (!g.mountains.length) return '这张地图没有山（只有"不可占领的格子连成一片"才算山，纯网格图没有）';
          const lines = [`全图 ${g.mountains.length} 座山：`];
          for (const m of g.mountains) {
            const owners = g.mountainFactions(m).map(o => g.factionName(o.fid));
            lines.push(`  #${m.id} ${m.name || '无名'} ${m.cells.length / 2} 格` +
              `  接壤：${owners.length ? owners.join('、') : '无'}` +
              (g.mountainTouchesFaction(m, g.current) ? '  ← 与你相接' : ''));
          }
          return lines.join('\n');
        }

        case 'explore': case '进山': case '进山探索': {
          const mid = a.length ? parseInt(a[0], 10) : app.renderer.view.selectedMountain;
          if (mid == null || isNaN(mid)) return '先在地图上点一座山，或写 explore <山 id>（shan 可以列出来）';
          const res = g.mountainExplore(mid);
          if (!res.ok) return '进山失败：' + res.reason;
          app.refreshAll();
          app.refreshPanel();
          if (app.showMountainEvent) app.showMountainEvent(res, 'explore');
          return '';   // 战报会自动回显，别再重复打一遍
        }

        case 'sacrifice': case '祭祀': {
          const mid = a.length ? parseInt(a[0], 10) : app.renderer.view.selectedMountain;
          if (mid == null || isNaN(mid)) return '先在地图上点一座山，或写 sacrifice <山 id>';
          const res = g.mountainSacrifice(mid);
          if (!res.ok) return '祭祀失败：' + res.reason;
          app.refreshAll();
          app.refreshPanel();
          if (app.showMountainEvent) app.showMountainEvent(res, 'sacrifice');
          return '';   // 战报会自动回显，别再重复打一遍
        }

        case 'xiwen': case 'edict': case '檄文': {
          const text = a.join(' ').trim();
          if (!text) return '用法：檄文 <一段话>（纯摆设，只进战报）';
          const res = g.publishEdict(text);
          if (!res.ok) return '没发出去：' + res.reason;
          if (app.showEdict) app.showEdict(res.text);
          return '';   // 张布檄文这条战报会自动回显到控制台，不再重复
        }

        case 'map': {
          const tag = app.loadBuiltinMap(a[0]);
          if (!tag) return '用法：map grid（纯网格 20×20）｜ map terrain（带山的地形图 20×20）';
          return '';   // 换图这条战报会自动回显，不再重复
        }

        case 'names': case 'labels': case '名称': case '名字显示': {
          const mode = app.setNamesMode(a[0] || null);
          const LABEL = {
            default: '默认：无主的地名 + 2 级及以上小兵的名字 + 山名',
            all: '全显：所有地名、所有小兵的名字都写出来',
            off: '全隐：地图上一个字都不写（地名去右侧面板看）'
          };
          app.refreshPanel();
          return `名字显示：${LABEL[mode]}  （names 不加参数可以三档循环；` +
            `只钉住某一格的地名用 pin）`;
        }

        // mtnnames：山名单独开关（= 右侧「山名：开/关」按钮），格子名不受影响
        case 'mtnnames': case 'mtn': case '山名': case 'shanming': {
          const raw = (a[0] || '').toLowerCase();
          const on = app.toggleMtnNames(
            raw ? !(raw === 'off' || raw === '关' || raw === '0' || raw === 'false' || raw === 'hide') : null
          );
          return on ? '山名：开' : '山名：关（格子名照旧）';
        }


        // pin：把选中的那一格地名钉住 / 松开（= 右侧「钉住此格地名」按钮）
        case 'pin': case '钉住': case '钉': {
          const on = app.togglePin && app.togglePin();
          if (on == null) return '';
          return '';
        }

        // game | game=6 ：立刻重开一局，指定初始势力数
        case 'game': {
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

    /* ---------------- aichance：调出场概率 ---------------- */
    /** 按 id / 全名 / 名字片段找脚本（片段唯一才算数） */
    matchScripts(key) {
      const all = global.AI_SCRIPTS || [];
      const k = String(key).toLowerCase();
      const byId = all.filter(s => s.id.toLowerCase() === k);
      if (byId.length) return byId;
      const byName = all.filter(s => s.name === key);
      if (byName.length) return byName;
      return all.filter(s => s.name.indexOf(key) >= 0 || s.name.toLowerCase().indexOf(k) >= 0 || s.id.toLowerCase().indexOf(k) >= 0);
    }

    /** 出场概率表（一行一个脚本；带 * 的是改了但还没生效的） */
    oddsTable() {
      const L = global.AILoader;
      const rows = L.odds();
      const pend = L.pending();
      // 这一局实际在用的概率：混合看坑位表，单一就是选中的那一条
      const liveP = (id) => {
        if (L.mode === 'mix' && L._order && L._order.length) {
          return L._order.filter(x => x === id).length / L._order.length;
        }
        if (L.mode === 'single' && L._orderOnly) return L._orderOnly.id === id ? 1 : 0;
        return null;
      };
      const out = [L.mode === 'single'
        ? '各 AI 的出场概率（现在是单一模式，权重只影响「切到随机混合」之后）：'
        : '各 AI 的出场概率 —— 下局=按当前权重，本局=上面这一局实际分到的：'];
      for (const o of rows) {
        const raw = (L._applied && L._applied[o.id] != null) ? L._applied[o.id] : L.defaultWeight(o.id);
        const appliedW = Math.max(0, Math.min(99, raw | 0));
        const dirty = o.w !== appliedW;
        const lp = liveP(o.id);
        const live = dirty && lp != null ? `（本局 ${(lp * 100).toFixed(1)}%）` : '';
        out.push(`  ${dirty ? ' *' : '  '} 权重 ${String(o.w).padStart(2)} · 下局出场 ${(o.p * 100).toFixed(1).padStart(5)}% ${live} ${o.name}（${o.id}）`);
      }
      if (pend) out.push('  * = 改过但还没生效，输入 aichance apply 重开一局让它生效');
      out.push('改法：aichance <脚本> <权重> [<脚本> <权重> …]  —— 可以一次改好几个，改完不重开');
      out.push('      aichance apply = 按现在的权重立刻重开 ／ aichance reset = 恢复出厂配比（复古版 0、至尊版 0）');
      return out.join('\n');
    }

    /** 一次把改过的权重落到"下一局"（需要时顺手从单一模式切到混合） */
    _applyChance() {
      const L = global.AILoader, app = this.app;
      const go = async () => {
        const switched = L.mode !== 'mix';
        if (switched) await L._start(global.AI_SCRIPTS.slice());
        else L.reshuffle();
        app.restart();
        const g2 = app.game;
        const top = L.odds().filter(o => o.w > 0)
          .sort((x, y) => y.w - x.w)
          .map(o => `${o.name} ${(o.p * 100).toFixed(0)}%`)
          .join(' · ');
        return [
          (switched ? '（已从单一模式切到随机混合）\n' : '') +
            `已按当前权重重开一局：第 1 回合，${g2.factions.length} 家势力`,
          `出场概率：${top}`
        ].join('\n');
      };
      return go();
    }

    /** aichance 的三种用法：
     *    aichance                          看现状
     *    aichance <脚本> <权重> […]         批量改权重（不重开，攒着）
     *    aichance apply | reset | reset apply
     *  权重 0 = 这一局彻底不出场；调高只是"更常见"，不是保证出现。
     *  脚本可以写 id（builder），也可以写名字里能唯一定位到的一段（爆兵）。 */
    cmdAiChance(a) {
      const L = global.AILoader;
      if (!L || !global.AI_SCRIPTS) return 'AI 选择器没加载（src/ai-loader.js）';
      if (!a.length) return this.oddsTable();

      // 先摘出关键字，剩下的按"名字 … 数字"配对
      let doApply = false, doReset = false;
      const toks = [];
      for (const t of a) {
        const k = String(t).toLowerCase();
        if (k === 'apply' || k === 'go' || k === 'now') doApply = true;
        else if (k === 'reset' || k === 'clear' || k === 'default') doReset = true;
        else toks.push(t);
      }

      if (!toks.length) {
        if (doReset) L.resetWeights();
        if (doApply) return this._applyChance();
        if (doReset) return '已把全部 AI 的权重恢复出厂配比（还没重开）。输入 aichance apply 按新配比重开一局。';
        return this.oddsTable();
      }

      // 配对：一段名字后面必须紧跟一个 0~99 的数字
      const pairs = [];
      let buf = [];
      for (const t of toks) {
        if (/^\d+$/.test(t)) {
          const key = buf.join(' ').trim();
          if (!key) return `数字 ${t} 前面没有脚本名。\n` + this.oddsTable();
          const n = parseInt(t, 10);
          if (n > 99) return `权重上限 99（你写了 ${n}）。`;
          pairs.push([key, n]);
          buf = [];
        } else buf.push(t);
      }
      if (buf.length) return `「${buf.join(' ')}」后面没跟权重。用法：aichance <脚本> <权重>\n` + this.oddsTable();

      // 先把所有脚本名解析完，有一个不对就整体不动（免得改了一半）
      const plan = [];
      const bad = [];
      for (const [key, n] of pairs) {
        const hits = this.matchScripts(key);
        if (hits.length === 1) plan.push([hits[0], n]);
        else if (!hits.length) bad.push(`没有叫「${key}」的脚本`);
        else bad.push(`「${key}」对上了 ${hits.length} 个：` + hits.map(s => `${s.name}（${s.id}）`).join('、'));
      }
      if (bad.length) return bad.join('\n') + '\n' + this.oddsTable();

      // 全设成 0 会开不出局 → 拒绝，不改
      const before = Object.assign({}, L.weights);
      if (doReset) L.resetWeights();          // reset 先做，后面写的具体权重照样覆盖它
      for (const [s, n] of plan) L.setWeight(s.id, n);
      if (L.odds().every(o => o.w === 0)) {
        L.weights = before;
        return '这样会把所有脚本都设成 0（会开不出局），没有改动。';
      }

      const head = (doReset ? '已把全部权重恢复出厂配比\n' : '') +
        '已改：' + plan.map(([s, n]) => `${s.name} → ${n}`).join('，') + '\n';

      if (doApply) {
        const p = this._applyChance();
        return typeof p === 'string' ? head + p : p.then(v => head + v);
      }

      return head + '（还没生效，当前这局不变）\n输入 aichance apply 按新权重重开一局；想看概率输入 aichance';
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
        `节点 #${n.id}  (${n.x},${n.y})  「${n.name || '无名'}」`,
        `  归属：${g.factionName(n.owner)}${r ? '  图 ' + r.key : ''}`,
        `  建筑：${n.building === 'warehouse' ? '仓库（' + n.treasury + ' 铜钱）' : n.building === 'fortress' ? '堡垒' : '无'}`,
        `  小兵：${n.soldier ? n.soldier + ' 级「' + (n.soldierName || '无名') + '」' + (n.acted ? '（已行动）' : '') : '无'}`,
        `  警戒：${g.alertAt(id)}`,
        `  相邻：${g.graph.neighbors(id).map(x => '#' + x).join(' ')}`
      ];
      return lines.join('\n');
    }
  }

  global.GameConsole = GameConsole;
})(typeof window !== 'undefined' ? window : globalThis);