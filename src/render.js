/* ============================================================
 * render.js —— 网格模式渲染器（GridRenderer）
 *
 * 视图模型：相机。画布永远等于视口大小，靠 scale / tx / ty 平移缩放，
 * 只绘制"当前看得见的那几格"。所以 5 万格的图也不会把浏览器画崩。
 *
 * 画法（为了撑住 5 万格）：
 *   1. 先整块铺一层山色
 *   2. 陆地按"同色横条"合并成 run，一条一个 fillRect
 *   3. 缝隙不是每格留出来的，而是放大后整张网格描一遍背景色细线；
 *      两边同属一家就不描 → 天然的"愈合边界"
 *   4. 白边只描外轮廓；emoji / 文字只在放大到能看清时才画（LOD）
 * ============================================================ */
(function (global) {
  'use strict';

  // 图标全部走 ICONS（src/icons.js）：icons.js 没加载时退回到兵刃系那一套
  const I = () => global.ICONS || {
    soldier: (lv) => ({ 1: '🗡️', 2: '🛡️', 3: '⚔️', 4: '👑' }[lv] || '🗡️'),
    grave: '☠️', mountain: '⛰️', fortress: '🗿'
  };

  const BG = '#0b0e13';
  const MT_FILL = '#707070';
  const MARGIN = 5;      // 地图外再画 5 圈山（纯背景，不可占领、不可交互）

  // 细节分级（单位：每格像素）
  const LOD = {
    emoji: 16,     // 这一级以上才画 emoji / 文字
    grid: 6,       // 这一级以上才画格线与白边
    dot: 3.2,      // 这一级以上才画小兵/建筑的点
    cellName: 26,  // 这一级以上才画格子名（8px 以下的中文就是一团墨，干脆不画）
    soldierName: 30, // 这一级以上才画小兵名（压在图标下面，太小时只会糊成一条）
    mtnName: 6     // 这一级以上就画山名（山很大，远看也压得住字）
  };

  class GridRenderer {
    constructor(canvas, cfg) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.cfg = cfg;
      this.pad = cfg.render.padding;
      this.dpr = Math.min(2, Math.max(1, global.devicePixelRatio || 1));
      this.view = {
        selected: null,
        hover: null,
        targets: new Map(),
        actingFaction: null,
        selectedMountain: null,   // 选中的山（id），和 selected 互斥
        hoverMountain: null,
        nameMode: 'default',      // 名字显示：default（只写无主地名 + 2 级以上兵名）/ all / off
        pinnedNames: new Set(),   // 被玩家"钉住"的格子 id：不管缩到多小、不管有没有主，都写名字
        showMtnNames: true,       // 山名单独开关（右侧「山名」按钮）：false 时整层山名不画
        flags: cfg.flags,
        zoom: 1
      };
      this.scale = 12;      // 每格 CSS 像素
      this.base = 12;       // zoom=1 时的每格像素
      this.tx = 0;
      this.ty = 0;
      this.cssW = 0;
      this.cssH = 0;
      this.px = 1;
      this.lastDrawMs = 0;
    }

    attach(game) {
      this.game = game;
      this.width = game.graph.meta.width || Math.max.apply(null, game.graph.nodes.map(n => n.x)) + 1;
      this.height = game.graph.meta.height || Math.max.apply(null, game.graph.nodes.map(n => n.y)) + 1;
      this.view.zoom = 1;
      this.fit();
    }

    /* ---------------- 相机 ---------------- */

    layout() {
      const wrap = this.canvas.parentElement;
      this.cssW = Math.max(200, wrap.clientWidth - 8);
      this.cssH = Math.max(200, wrap.clientHeight - 8);
      this.canvas.style.width = this.cssW + 'px';
      this.canvas.style.height = this.cssH + 'px';
      const bw = Math.min(4096, Math.round(this.cssW * this.dpr));
      const bh = Math.min(4096, Math.round(this.cssH * this.dpr));
      if (this.canvas.width !== bw || this.canvas.height !== bh) {
        this.canvas.width = bw;
        this.canvas.height = bh;
      }
      this.px = bw / this.cssW;
    }

    fitScale() {
      return Math.max(0.05, Math.min(
        (this.cssW - this.pad * 2) / this.width,
        (this.cssH - this.pad * 2) / this.height
      ));
    }

    fit() {
      this.layout();
      this.base = this.fitScale();
      this.scale = this.base * (this.view.zoom || 1);
      this.tx = (this.cssW - this.width * this.scale) / 2;
      this.ty = (this.cssH - this.height * this.scale) / 2;
      this.draw();
    }

    /** 平移边界：实测允许把地图边缘拖到屏幕中间（上下左右各留大半屏余量） */
    clampPan() {
      const M = Math.max(this.cssW, this.cssH) * 0.7;
      const cw = this.width * this.scale, ch = this.height * this.scale;
      this.tx = cw <= this.cssW
        ? (this.cssW - cw) / 2
        : Math.min(M, Math.max(this.cssW - cw - M, this.tx));
      this.ty = ch <= this.cssH
        ? (this.cssH - ch) / 2
        : Math.min(M, Math.max(this.cssH - ch - M, this.ty));
    }

    panBy(dx, dy) {
      this.tx += dx;
      this.ty += dy;
      this.clampPan();
      this.draw();
    }

    setZoom(z) { this.zoomTo(this.cssW / 2, this.cssH / 2, z, true); }

    zoomTo(mx, my, factor, absolute) {
      const z0 = this.view.zoom || 1;
      const z = Math.min(60, Math.max(0.4, absolute ? factor : z0 * factor));
      if (Math.abs(z - z0) < 1e-4) return;
      const gx = (mx - this.tx) / this.scale;
      const gy = (my - this.ty) / this.scale;
      this.view.zoom = z;
      this.scale = this.base * z;
      this.tx = mx - gx * this.scale;
      this.ty = my - gy * this.scale;
      this.clampPan();
      this.draw();
    }

    zoomAt(clientX, clientY, factor) {
      const rect = this.canvas.getBoundingClientRect();
      this.zoomTo(clientX - rect.left, clientY - rect.top, factor, false);
    }

    centerOnNode(id) {
      const n = this.game.nodes[id];
      if (!n) return;
      this.tx = this.cssW / 2 - (n.x + 0.5) * this.scale;
      this.ty = this.cssH / 2 - (n.y + 0.5) * this.scale;
      this.clampPan();
      this.draw();
    }

    scrollToNode(id) { this.centerOnNode(id); }

    /* ---------------- 坐标 ---------------- */

    nodeRect(x, y) {
      const s = this.scale;
      return { x: this.tx + x * s, y: this.ty + y * s, w: s, h: s };
    }

    /** 格坐标 → 游戏里的节点（带 owner / building 等状态）。
     *  注意别直接用 graph.nodeAt：那是图的几何副本，没有归属信息，
     *  拿它取 owner 会全是 undefined，整张图就会画成灰色。 */
    nodeAt(x, y) {
      const G = this.game.graph;
      if (G.cells) {                       // 快路径：直接查表，别绕两层函数调用（5 万格时很吃这个）
        const w = G.meta.width;
        if (x < 0 || y < 0 || x >= w || y >= G.meta.height) return null;
        const id = G.cells[y * w + x];
        return id >= 0 ? this.game.nodes[id] : null;
      }
      const gn = G.nodeAt(x, y);
      return gn ? this.game.nodes[gn.id] : null;
    }

    hitTest(clientX, clientY) {
      const r = this.canvas.getBoundingClientRect();
      const mx = clientX - r.left, my = clientY - r.top;
      const x = Math.floor((mx - this.tx) / this.scale);
      const y = Math.floor((my - this.ty) / this.scale);
      if (x < 0 || y < 0 || x >= this.width || y >= this.height) return null;
      const n = this.game.graph.nodeAt(x, y);
      return n ? n.id : null;
    }

    /** 点在山上 → 返回那座山（点不在山里返回 null）。山不可占领，所以单独一条命中路径。 */
    mountainAt(clientX, clientY) {
      const g = this.game;
      if (!g || !g.mountainAt) return null;
      const r = this.canvas.getBoundingClientRect();
      const x = Math.floor((clientX - r.left - this.tx) / this.scale);
      const y = Math.floor((clientY - r.top - this.ty) / this.scale);
      return g.mountainOf(x, y);
    }

    roundRect(ctx, x, y, w, h, r) {
      r = Math.min(r, w / 2, h / 2);
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.arcTo(x + w, y, x + w, y + h, r);
      ctx.arcTo(x + w, y + h, x, y + h, r);
      ctx.arcTo(x, y + h, x, y, r);
      ctx.arcTo(x, y, x + w, y, r);
      ctx.closePath();
    }

    visible() {
      const s = this.scale;
      // 网格模式往地图外多看 MARGIN 圈——那几圈画成山，纯背景，不参与任何交互
      const M = (this.game && this.game.graph.meta.type === 'grid') ? MARGIN : 0;
      return {
        x0: Math.max(-M, Math.floor((0 - this.tx) / s)),
        y0: Math.max(-M, Math.floor((0 - this.ty) / s)),
        x1: Math.min(this.width - 1 + M, Math.ceil((this.cssW - this.tx) / s)),
        y1: Math.min(this.height - 1 + M, Math.ceil((this.cssH - this.ty) / s))
      };
    }

    draw() {
      const t0 = (global.performance && global.performance.now) ? global.performance.now() : Date.now();
      const cv = this.canvas, ctx = this.ctx, g = this.game;
      if (!g) return;
      const C = this.cfg.render, s = this.scale, flags = this.view.flags;
      const G = g.graph;

      ctx.setTransform(this.px, 0, 0, this.px, 0, 0);
      ctx.clearRect(0, 0, cv.width, cv.height);
      ctx.fillStyle = BG;
      ctx.fillRect(0, 0, this.cssW, this.cssH);

      const v = this.visible();
      const showGrid = s >= LOD.grid;
      const showEmoji = s >= LOD.emoji;
      const showDot = s >= LOD.dot;

      // 1) 先铺一层山色：可视区（含地图外那 5 圈）都是山，陆地稍后被盖掉
      const mapX = this.tx + v.x0 * s, mapY = this.ty + v.y0 * s;
      const mapW = (v.x1 - v.x0 + 1) * s, mapH = (v.y1 - v.y0 + 1) * s;
      ctx.fillStyle = MT_FILL;
      ctx.fillRect(mapX, mapY, mapW, mapH);

      // 2) 陆地：按"同色横条"合并，一条一个 fillRect
      for (let y = v.y0; y <= v.y1; y++) {
        let runColor = null, runStart = -1;
        for (let x = v.x0; x <= v.x1; x++) {
          const nd = this.nodeAt(x, y);
          const color = nd ? (nd.owner === null ? C.neutralFill : g.factionColor(nd.owner)) : null;
          if (color !== runColor) {
            if (runColor) {
              ctx.fillStyle = runColor;
              ctx.fillRect(this.tx + runStart * s, this.ty + y * s, (x - runStart) * s, s);
            }
            runColor = color;
            runStart = x;
          }
        }
        if (runColor) {
          ctx.fillStyle = runColor;
          ctx.fillRect(this.tx + runStart * s, this.ty + y * s, (v.x1 + 1 - runStart) * s, s);
        }
      }

      // 3) 格线：整张网格描背景色细线；两边同属一家就不描（愈合边界）
      if (showGrid) {
        const lw = Math.max(1, Math.min(4, s * 0.06));
        ctx.strokeStyle = BG;
        ctx.lineWidth = lw;
        ctx.beginPath();
        const owner = (x, y) => { const nd = this.nodeAt(x, y); return nd ? nd.owner : null; };
        for (let y = v.y0; y <= v.y1; y++) {
          for (let x = v.x0; x <= v.x1; x++) {
            if (!G.passable(x, y)) continue;
            const o = owner(x, y);
            // 左边：与左邻不同家才画（最左边界也画）
            const ol = x > 0 ? owner(x - 1, y) : null;
            if (!(ol !== null && ol === o && G.passable(x - 1, y))) {
              const px = this.tx + x * s;
              ctx.moveTo(px, this.ty + y * s);
              ctx.lineTo(px, this.ty + (y + 1) * s);
            }
            // 上边
            const ot = y > 0 ? owner(x, y - 1) : null;
            if (!(ot !== null && ot === o && G.passable(x, y - 1))) {
              const py = this.ty + y * s;
              ctx.moveTo(this.tx + x * s, py);
              ctx.lineTo(this.tx + (x + 1) * s, py);
            }
          }
        }
        ctx.stroke();
      }

      // 3.2) 势力外轮廓白边
      if (showGrid) {
        const dirs = [[-1, 0, 'l'], [1, 0, 'r'], [0, -1, 't'], [0, 1, 'b']];
        ctx.lineWidth = Math.min(2.2, Math.max(1, s * 0.07));
        ctx.strokeStyle = 'rgba(255,255,255,0.88)';
        ctx.beginPath();
        for (let y = v.y0; y <= v.y1; y++) {
          for (let x = v.x0; x <= v.x1; x++) {
            const nd = this.nodeAt(x, y);
            if (!nd || nd.owner === null) continue;
            const x0 = this.tx + x * s, y0 = this.ty + y * s;
            const x1 = x0 + s, y1 = y0 + s;
            for (let d = 0; d < 4; d++) {
              const nb = this.nodeAt(x + dirs[d][0], y + dirs[d][1]);
              if (nb && g.nodes[nb.id].owner === nd.owner) continue;
              const side = dirs[d][2];
              if (side === 'l') { ctx.moveTo(x0, y0); ctx.lineTo(x0, y1); }
              else if (side === 'r') { ctx.moveTo(x1, y0); ctx.lineTo(x1, y1); }
              else if (side === 't') { ctx.moveTo(x0, y0); ctx.lineTo(x1, y0); }
              else { ctx.moveTo(x0, y1); ctx.lineTo(x1, y1); }
            }
          }
        }
        ctx.stroke();
      }

      // 3.4) 「图」的分界（同势力被切成两块时，一道很淡的暗线）
      if (s >= 10) {
        ctx.lineWidth = 1.2;
        ctx.strokeStyle = 'rgba(0,0,0,0.30)';
        ctx.beginPath();
        for (const n of g.nodes) {
          if (n.owner === null || !n.regionKey) continue;
          if (n.x < v.x0 - 1 || n.x > v.x1 + 1 || n.y < v.y0 - 1 || n.y > v.y1 + 1) continue;
          const x0 = this.tx + n.x * s + 0.6, y0 = this.ty + n.y * s + 0.6;
          const x1 = x0 + s - 1.2, y1 = y0 + s - 1.2;
          for (const [dx, dy, side] of [[-1, 0, 'l'], [1, 0, 'r'], [0, -1, 't'], [0, 1, 'b']]) {
            const nb = this.nodeAt(n.x + dx, n.y + dy);
            if (!nb) continue;
            const o = g.nodes[nb.id];
            if (o.owner !== n.owner || o.regionKey === n.regionKey) continue;
            if (side === 'l') { ctx.moveTo(x0, y0); ctx.lineTo(x0, y1); }
            else if (side === 'r') { ctx.moveTo(x1, y0); ctx.lineTo(x1, y1); }
            else if (side === 't') { ctx.moveTo(x0, y0); ctx.lineTo(x1, y0); }
            else { ctx.moveTo(x0, y1); ctx.lineTo(x1, y1); }
          }
        }
        ctx.stroke();
      }

      // 3.5) 正在行动的势力：金色描边
      const acting = this.view.actingFaction;
      if (acting != null && s >= 3) {
        const dirs = [[-1, 0, 'l'], [1, 0, 'r'], [0, -1, 't'], [0, 1, 'b']];
        ctx.save();
        ctx.lineWidth = Math.min(3, Math.max(1.5, s * 0.12));
        ctx.strokeStyle = 'rgba(255, 214, 102, 0.95)';
        if (s >= 8) { ctx.shadowColor = 'rgba(255, 196, 60, 0.85)'; ctx.shadowBlur = 6; }
        ctx.beginPath();
        for (let y = v.y0; y <= v.y1; y++) {
          for (let x = v.x0; x <= v.x1; x++) {
            const nd = this.nodeAt(x, y);
            if (!nd || nd.owner !== acting) continue;
            const x0 = this.tx + x * s, y0 = this.ty + y * s;
            const x1 = x0 + s, y1 = y0 + s;
            for (let d = 0; d < 4; d++) {
              const nb = this.nodeAt(x + dirs[d][0], y + dirs[d][1]);
              if (nb && g.nodes[nb.id].owner === acting) continue;
              const side = dirs[d][2];
              if (side === 'l') { ctx.moveTo(x0, y0); ctx.lineTo(x0, y1); }
              else if (side === 'r') { ctx.moveTo(x1, y0); ctx.lineTo(x1, y1); }
              else if (side === 't') { ctx.moveTo(x0, y0); ctx.lineTo(x1, y0); }
              else { ctx.moveTo(x0, y1); ctx.lineTo(x1, y1); }
            }
          }
        }
        ctx.stroke();
        ctx.restore();
      }

      // 4) 山上的 ⛰️ / 小三角（三角走一条 path 一次填充，5 万格里也不卡）
      //    地图外那 MARGIN 圈也算山，所以先收集外圈、再收集地图内的山（预算优先给外圈）
      if (G.meta.type === 'grid' && s >= 10) {
        const cells = [];                       // 扁平 [x0,y0,x1,y1,...]
        const CAP = 2600;                       // 上限，防止一帧塞几万个标记
        const inMap = (x, y) => x >= 0 && y >= 0 && x < this.width && y < this.height;

        for (let y = v.y0; y <= v.y1 && cells.length < CAP * 2; y++) {
          for (let x = v.x0; x <= v.x1 && cells.length < CAP * 2; x++) {
            if (inMap(x, y)) continue;        // 只收地图外
            cells.push(x, y);
          }
        }
        const ix0 = Math.max(0, v.x0), iy0 = Math.max(0, v.y0);
        const ix1 = Math.min(this.width - 1, v.x1), iy1 = Math.min(this.height - 1, v.y1);
        if (G.meta.terrain) {
          for (let y = iy0; y <= iy1 && cells.length < CAP * 2; y++) {
            for (let x = ix0; x <= ix1 && cells.length < CAP * 2; x++) {
              if (G.passable(x, y)) continue;
              cells.push(x, y);
            }
          }
        }

        if (showEmoji) {
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.globalAlpha = 0.45;
          ctx.fillStyle = '#9fb2c8';
          ctx.font = `${Math.round(s * 0.8)}px "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", ${C.font}`;
          for (let i = 0; i < cells.length; i += 2) {
            ctx.fillText(I().mountain, this.tx + cells[i] * s + s / 2, this.ty + cells[i + 1] * s + s / 2);
          }
          ctx.globalAlpha = 1;
        } else {
          ctx.beginPath();
          for (let i = 0; i < cells.length; i += 2) {
            const px = this.tx + cells[i] * s + s / 2, py = this.ty + cells[i + 1] * s + s / 2;
            ctx.moveTo(px - s * 0.3, py + s * 0.3);
            ctx.lineTo(px, py - s * 0.28);
            ctx.lineTo(px + s * 0.3, py + s * 0.3);
            ctx.closePath();
          }
          ctx.fillStyle = '#2b3441';
          ctx.fill();
        }
      }

      // 5) 建筑与小兵（远看是点，近看是 emoji）
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const n of g.nodes) {
        if (!n.building && !n.soldier) continue;
        if (n.x < v.x0 - 1 || n.x > v.x1 + 1 || n.y < v.y0 - 1 || n.y > v.y1 + 1) continue;
        if (!showDot) continue;
        const r = this.nodeRect(n.x, n.y);
        const cx = r.x + r.w / 2, cy = r.y + r.h / 2;

        if (n.building) {
          const isWh = n.building === 'warehouse';
          if (showEmoji) {
            ctx.fillStyle = isWh ? 'rgba(255,255,255,0.92)' : 'rgba(255,225,140,0.95)';
            this.roundRect(ctx, r.x + s * 0.16, r.y + s * 0.16, s * 0.68, s * 0.68, 3);
            ctx.fill();
            const faction = isWh ? g.factions[n.owner] : null;
            if (isWh) {
              ctx.fillStyle = '#1b1f27';
              ctx.font = `600 ${Math.round(s * 0.44)}px ${C.font}`;
              ctx.fillText(faction ? faction.name : '仓', cx, cy + 0.5);
            } else {
              // 堡垒用 emoji（🧱：砖墙/工事，缩到 12px 也认得出，一眼和仓库的色块区分开）
              ctx.font = `${Math.round(s * 0.56)}px "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", ${C.font}`;
              ctx.fillText(I().fortress, cx, cy + 1);
            }
            if (isWh && s >= 20) {
              ctx.font = `600 ${Math.round(s * 0.30)}px ${C.font}`;
              ctx.fillStyle = 'rgba(255,255,255,0.95)';
              ctx.textAlign = 'right';
              ctx.fillText(String(n.treasury), r.x + s - 1, r.y + s * 0.16);
              ctx.textAlign = 'center';
            }
          } else {
            ctx.fillStyle = isWh ? 'rgba(255,255,255,0.92)' : 'rgba(255,225,140,0.95)';
            const d = Math.max(2, s * 0.5);
            ctx.fillRect(cx - d / 2, cy - d / 2, d, d);
          }
        } else if (showEmoji) {
          // 没行动过的兵（只标"当前行动方"自己的）：不盖住 emoji，改在圆环外圈 + 右上角小点做暗示
          const mine = n.owner != null && n.owner === g.current;
          const canAct = mine && !n.acted;

          if (mine && n.acted) ctx.globalAlpha = 0.55;      // 行动过的淡一点，一眼能区分

          ctx.beginPath();
          ctx.arc(cx, cy, s * 0.33, 0, Math.PI * 2);
          // 还没行动的兵不打底（深色圆盘会把 emoji 压暗），靠金色圆环 + 右上角亮点就够了
          if (!canAct) {
            ctx.fillStyle = 'rgba(10,12,16,0.62)';
            ctx.fill();
          }
          ctx.lineWidth = canAct ? 2 : 1.4;
          ctx.strokeStyle = canAct ? 'rgba(255,214,102,0.95)' : 'rgba(255,255,255,0.55)';
          ctx.stroke();

          const icon = I().soldier(n.soldier);
          ctx.font = `${Math.round(s * 0.52)}px "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", ${C.font}`;
          ctx.fillText(icon, cx, cy + s * 0.02);

          // 右上角的小亮点：贴着圆环外侧，不压住图标本身
          if (canAct && s >= 8) {
            const dx = cx + s * 0.34, dy = cy - s * 0.34;
            ctx.beginPath();
            ctx.arc(dx, dy, Math.max(2, s * 0.085), 0, Math.PI * 2);
            ctx.fillStyle = '#ffd666';
            ctx.fill();
            ctx.lineWidth = Math.max(1, s * 0.03);
            ctx.strokeStyle = 'rgba(12,14,18,0.85)';
            ctx.stroke();
          }

          if (mine && n.acted) ctx.globalAlpha = 1;
        } else {
          // 远看：未行动的兵画成金色空心圈，已行动的（当前行动方）画成暗白点
          const mine = n.owner != null && n.owner === g.current;
          const canAct = mine && !n.acted;
          const d = Math.max(1.5, s * (0.22 + 0.05 * n.soldier));
          ctx.beginPath();
          ctx.arc(cx, cy, d, 0, Math.PI * 2);
          if (canAct) {
            ctx.fillStyle = 'rgba(255,214,102,0.95)';
            ctx.fill();
            ctx.lineWidth = Math.max(1, s * 0.06);
            ctx.strokeStyle = 'rgba(20,16,6,0.9)';
            ctx.stroke();
          } else {
            ctx.fillStyle = mine ? 'rgba(255,255,255,0.55)' : 'rgba(255,255,255,0.92)';
            ctx.fill();
          }
        }
      }

      // 5.4) 小兵名：压在图标下沿（默认只写 2 级及以上，1 级兵太密不写）
      const nm = this.view.nameMode || 'default';
      if (nm !== 'off' && s >= LOD.soldierName) {
        ctx.font = `${Math.max(9, Math.round(s * 0.21))}px ${C.font}`;
        for (const n of g.nodes) {
          if (!n.soldier || !n.soldierName) continue;
          if (nm === 'default' && n.soldier < 2) continue;
          if (n.x < v.x0 || n.x > v.x1 || n.y < v.y0 || n.y > v.y1) continue;
          const r = this.nodeRect(n.x, n.y);
          const tx = r.x + r.w / 2, ty = r.y + r.h * 0.85;
          ctx.lineWidth = Math.max(2, s * 0.12);
          ctx.strokeStyle = 'rgba(8,10,14,0.88)';
          ctx.strokeText(n.soldierName, tx, ty);
          ctx.fillStyle = n.owner === g.current ? 'rgba(255,230,150,0.96)' : 'rgba(255,255,255,0.9)';
          ctx.fillText(n.soldierName, tx, ty);
        }
      }

      // 5.5) 名字：格子名与山名（不放大就看不清，所以按 LOD 分级）
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      // 5.5) 地名：默认只写"无主"的（有主的地盘让给颜色和图标）；
      //      被"钉住"的格子（pinnedNames）不管缩到多小、不管有没有主，一律写出来
      const pinnedSet = this.view.pinnedNames;
      const anyPinned = !!(pinnedSet && pinnedSet.size);
      if (nm !== 'off' && (s >= LOD.cellName || anyPinned)) {
        const ix0 = Math.max(0, v.x0), iy0 = Math.max(0, v.y0);
        const ix1 = Math.min(this.width - 1, v.x1), iy1 = Math.min(this.height - 1, v.y1);
        const fsBig = Math.max(8, Math.round(s * 0.24));
        for (let y = iy0; y <= iy1; y++) {
          for (let x = ix0; x <= ix1; x++) {
            const nd = this.nodeAt(x, y);
            if (!nd || !nd.name) continue;
            const isPinned = !!(anyPinned && pinnedSet.has(nd.id));
            if (s < LOD.cellName && !isPinned) continue;    // 太小了，只有钉住的才写
            // 默认只写"无主"的地名；选中的那格、钉住的那格永远写出来
            if (nm === 'default' && nd.owner !== null && nd.id !== this.view.selected && !isPinned) continue;
            ctx.font = `${isPinned && s < LOD.cellName ? Math.max(11, fsBig) : fsBig}px ${C.font}`;
            // 有兵/有建筑的格子：名字让到上沿，别压住图标；空格子居中写
            const busy = !!(nd.soldier || nd.building);
            const tx = this.tx + x * s + s / 2;
            const ty = this.ty + y * s + s * (busy ? 0.15 : 0.5);
            ctx.fillStyle = 'rgba(0,0,0,0.55)';
            ctx.fillText(nd.name, tx + 0.9, ty + 0.9);
            ctx.fillStyle = isPinned ? 'rgba(255,226,142,0.95)'
              : nd.owner === null ? 'rgba(214,223,236,0.68)' : 'rgba(255,255,255,0.92)';
            ctx.fillText(nd.name, tx, ty);
          }
        }
      }

      // 5.6) 山名：山是一大片，字可以给得比格子名大得多
      if (nm !== 'off' && this.view.showMtnNames !== false && s >= LOD.mtnName && g.mountains && g.mountains.length) {
        ctx.font = `${Math.round(Math.min(48, Math.max(16, s * 0.55)))}px ${C.font}`;
        for (const m of g.mountains) {
          if (!m.name) continue;
          const mx = this.tx + m.cx * s, my = this.ty + m.cy * s;
          if (mx < -160 || my < -120 || mx > this.cssW + 160 || my > this.cssH + 120) continue;
          // 深色描边 + 加一层柔和投影，压在灰色山体上也跳得出来
          ctx.lineWidth = Math.max(3, s * 0.14);
          ctx.strokeStyle = 'rgba(8,10,14,0.72)';
          ctx.strokeText(m.name, mx, my);
          ctx.fillStyle = 'rgba(238,243,252,0.9)';
          ctx.fillText(m.name, mx, my);
        }
      }


      // 6) 上回合因为欠军费溃散的格子：十字架，下一回合自动消失
      if (g.graves && g.graves.length) {
        for (const gv of g.graves) {
          const n = g.nodes[gv.id];
          if (!n) continue;
          const r = this.nodeRect(n.x, n.y);
          const gx = r.x + r.w / 2, gy = r.y + r.h / 2;
          if (showEmoji) {
            ctx.font = `${Math.round(s * 0.5)}px "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", ${C.font}`;
            ctx.lineWidth = 3;
            ctx.strokeStyle = 'rgba(15,17,22,0.85)';
            ctx.strokeText(I().grave, gx, gy);
            ctx.fillStyle = '#ffffff';
            ctx.fillText(I().grave, gx, gy);
          } else if (s >= 2) {
            ctx.strokeStyle = 'rgba(255,255,255,0.9)';
            ctx.lineWidth = Math.max(1, s * 0.12);
            ctx.beginPath();
            ctx.moveTo(gx, gy - s * 0.28); ctx.lineTo(gx, gy + s * 0.28);
            ctx.moveTo(gx - s * 0.2, gy - s * 0.08); ctx.lineTo(gx + s * 0.2, gy - s * 0.08);
            ctx.stroke();
          }
        }
      }

      // 7) 可移动 / 可打击
      for (const [id, kind] of this.view.targets) {
        const n = g.nodes[id];
        if (!n) continue;
        const r = this.nodeRect(n.x, n.y);
        const isMove = kind === 'move';
        ctx.strokeStyle = isMove ? '#5aa9ff' : '#5df08a';
        ctx.lineWidth = Math.min(2, Math.max(1, s * 0.1));
        ctx.setLineDash(showGrid ? [3, 2] : []);
        ctx.strokeRect(r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1);
        ctx.setLineDash([]);
        ctx.fillStyle = isMove ? 'rgba(90,169,255,0.14)' : 'rgba(93,240,138,0.16)';
        ctx.fill();
      }

      // 8) 悬停 / 选中
      if (this.view.hover != null) {
        const n = g.nodes[this.view.hover];
        if (n && this.view.hover !== this.view.selected) {
          const r = this.nodeRect(n.x, n.y);
          ctx.strokeStyle = 'rgba(255,255,255,0.6)';
          ctx.lineWidth = 1.5;
          ctx.strokeRect(r.x, r.y, r.w, r.h);
        }
      }
      if (this.view.selected != null) {
        const n = g.nodes[this.view.selected];
        if (n) {
          const r = this.nodeRect(n.x, n.y);
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = Math.min(2.5, Math.max(1.2, s * 0.12));
          ctx.strokeRect(r.x - 1, r.y - 1, r.w + 2, r.h + 2);
        }
      }

      // 9) 山：悬停描一圈细白边，选中的山每格描金边
      const mtnRing = (m, style, lw) => {
        if (!m) return;
        ctx.strokeStyle = style;
        ctx.lineWidth = lw;
        for (let i = 0; i < m.cells.length; i += 2) {
          const x = m.cells[i], y = m.cells[i + 1];
          if (x < v.x0 - 1 || x > v.x1 + 1 || y < v.y0 - 1 || y > v.y1 + 1) continue;
          ctx.strokeRect(this.tx + x * s + 1, this.ty + y * s + 1, s - 2, s - 2);
        }
      };
      if (this.view.hoverMountain != null && this.view.hoverMountain !== this.view.selectedMountain) {
        mtnRing(g.mountains && g.mountains[this.view.hoverMountain], 'rgba(255,255,255,0.45)', 1.4);
      }
      if (this.view.selectedMountain != null) {
        mtnRing(g.mountains && g.mountains[this.view.selectedMountain],
          'rgba(255,214,102,0.95)', Math.min(2.4, Math.max(1.2, s * 0.1)));
      }

      this.lastDrawMs = ((global.performance && global.performance.now) ? global.performance.now() : Date.now()) - t0;
    }
  }

  global.GridRenderer = GridRenderer;
  global.GridLOD = LOD;
})(typeof window !== 'undefined' ? window : globalThis);

