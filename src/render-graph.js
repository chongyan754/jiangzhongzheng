/* ============================================================
 * render-graph.js —— 通用「图」渲染器（不依赖网格）
 *
 * 用在哪里：地图 meta.type !== 'grid'（异形图 / 只有 edges 的图 / 力导向布局）。
 * 和 GridRenderer 保持同一套接口与 view 结构，UI 不用区分：
 *   attach(game) / fit() / draw() / hitTest() / nodeRect() / zoomAt() / setZoom()
 *
 * 观感约定：
 *   · 节点 = 圆；同势力之间的边加粗成同色，整块领土看着像连成一片
 *   · 势力外轮廓 = 沿"没有同势力邻居的角度区间"描白弧（等价于网格版的愈合边界）
 * ============================================================ */
(function (global) {
  'use strict';

  const SOLDIER_ICONS = { 1: '🗡️', 2: '🛡️', 3: '⚔️', 4: '👑' };
  const GRAVE_ICON = '✝️';

  class GraphRenderer {
    constructor(canvas, cfg) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.cfg = cfg;
      this.pad = cfg.render.padding;
      this.dpr = Math.max(1, global.devicePixelRatio || 1);
      this.view = {
        selected: null,
        hover: null,
        targets: new Map(),
        actingFaction: null,
        flags: cfg.flags,
        zoom: 1
      };
      this.scale = 1;
      this.radius = 10;
    }

    attach(game) {
      this.game = game;
      const nodes = game.graph.nodes;
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const n of nodes) {
        if (n.x < minX) minX = n.x;
        if (n.x > maxX) maxX = n.x;
        if (n.y < minY) minY = n.y;
        if (n.y > maxY) maxY = n.y;
      }
      this.minX = isFinite(minX) ? minX : 0;
      this.minY = isFinite(minY) ? minY : 0;
      this.spanX = Math.max(1e-6, (isFinite(maxX) ? maxX : 1) - this.minX);
      this.spanY = Math.max(1e-6, (isFinite(maxY) ? maxY : 1) - this.minY);
      this.fit();
    }

    fit() {
      const wrap = this.canvas.parentElement;
      const availW = Math.max(320, wrap.clientWidth - 8);
      const availH = Math.max(320, wrap.clientHeight - 8);
      const zoom = this.view.zoom || 1;
      const base = Math.min(
        (availW - this.pad * 2) / this.spanX,
        (availH - this.pad * 2) / this.spanY
      );
      this.scale = Math.max(4, base) * zoom;

      const cssW = this.spanX * this.scale + this.pad * 2;
      const cssH = this.spanY * this.scale + this.pad * 2;
      this.canvas.style.width = cssW + 'px';
      this.canvas.style.height = cssH + 'px';
      this.canvas.width = Math.round(cssW * this.dpr);
      this.canvas.height = Math.round(cssH * this.dpr);
      this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

      this.radius = this.computeRadius();
      this.draw();
    }

    /** 半径：圆要小到"留得出缝"，边才看得见。
     *  上限由"任意两点最近距离"决定（0.3 倍），保证圆之间有明显的空隙。 */
    computeRadius() {
      const g = this.game.graph;
      const n = g.nodes.length;
      let sum = 0, cnt = 0, minD = Infinity;
      for (const [a, b] of g.edges) {
        const na = g.nodes[a], nb = g.nodes[b];
        const d = Math.hypot((na.x - nb.x) * this.scale, (na.y - nb.y) * this.scale);
        if (d > 0.5) { sum += d; cnt++; if (d < minD) minD = d; }
      }
      const avg = cnt ? sum / cnt : 0;

      // 非邻居也可能撞在一起：小图直接两两比一遍
      if (n <= 800) {
        for (let i = 0; i < n; i++) {
          const a = g.nodes[i];
          for (let j = i + 1; j < n; j++) {
            const b = g.nodes[j];
            const d = Math.hypot((a.x - b.x) * this.scale, (a.y - b.y) * this.scale);
            if (d > 0.5 && d < minD) minD = d;
          }
        }
      }
      if (!isFinite(minD)) return 10;
      const r = Math.min(avg > 0 ? avg * 0.34 : minD * 0.3, minD * 0.3);
      return Math.max(3.5, Math.min(42, r));
    }

    setZoom(z) {
      this.view.zoom = Math.min(10, Math.max(0.5, z));
      this.fit();
    }

    zoomAt(clientX, clientY, factor) {
      const wrap = this.canvas.parentElement;
      const rect = this.canvas.getBoundingClientRect();
      const gx = (clientX - rect.left - this.pad) / this.scale;
      const gy = (clientY - rect.top - this.pad) / this.scale;

      const z = Math.min(10, Math.max(0.5, (this.view.zoom || 1) * factor));
      if (Math.abs(z - (this.view.zoom || 1)) < 1e-4) return;
      this.view.zoom = z;
      this.fit();

      const r2 = this.canvas.getBoundingClientRect();
      const tx = r2.left + this.pad + gx * this.scale;
      const ty = r2.top + this.pad + gy * this.scale;
      wrap.scrollLeft += tx - clientX;
      wrap.scrollTop += ty - clientY;
    }

    /** 节点在图坐标 → 画布 CSS 像素 */
    /** 兼容网格渲染器的相机接口：拖动平移（节点模式下就是滚容器） */
    panBy(dx, dy) {
      const wrap = this.canvas.parentElement;
      wrap.scrollLeft -= dx;
      wrap.scrollTop -= dy;
    }

    centerOnNode(id) {
      const n = this.game.nodes[id];
      if (!n) return;
      const p = this.pos(n);
      const wrap = this.canvas.parentElement;
      wrap.scrollLeft = p.x - wrap.clientWidth / 2;
      wrap.scrollTop = p.y - wrap.clientHeight / 2;
    }

    pos(n) {
      return {
        x: this.pad + (n.x - this.minX) * this.scale,
        y: this.pad + (n.y - this.minY) * this.scale
      };
    }

    nodeRect(x, y) {
      const p = this.pos({ x, y });
      const r = this.radius;
      return { x: p.x - r, y: p.y - r, w: r * 2, h: r * 2 };
    }

    hitTest(clientX, clientY) {
      const r = this.canvas.getBoundingClientRect();
      const mx = clientX - r.left, my = clientY - r.top;
      const g = this.game;
      if (!g) return null;
      // 只有点在圆上（略微外扩）才算选中，点空隙不会乱抓到隔壁的点
      let best = null, bestD = Math.max(this.radius + 5, 10);
      for (const n of g.graph.nodes) {
        const p = this.pos(n);
        const d = Math.hypot(p.x - mx, p.y - my);
        if (d < bestD) { bestD = d; best = n.id; }
      }
      return best;
    }

    draw() {
      const g = this.game;
      if (!g) return;
      const ctx = this.ctx, R = this.radius;

      ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      ctx.fillStyle = '#12151b';
      ctx.fillRect(0, 0, this.canvas.width / this.dpr, this.canvas.height / this.dpr);

      const pts = g.graph.nodes.map(n => this.pos(n));

      // 1) 边：全部加粗。两端同属一家 → 用该势力的颜色；否则（含无主的灰点）→ 灰色。
      // 鼠标悬停某个点时只亮它自己的边、其它压暗；**选中不算**——选中会一直留着，
      // 整张图会被压成灰色，看着像"颜色没了"。
      const hoverId = this.view.hover != null ? this.view.hover : null;
      let focusNbs = null;
      let focus = null;
      if (hoverId != null && g.nodes[hoverId]) {
        focus = hoverId;
        focusNbs = new Set(g.graph.neighbors(hoverId));
      }
      const strokeEdge = ([a, b], dim) => {
        const oa = g.nodes[a].owner, ob = g.nodes[b].owner;
        const same = oa !== null && oa === ob;
        ctx.globalAlpha = dim ? 0.22 : 1;
        ctx.beginPath();
        ctx.moveTo(pts[a].x, pts[a].y);
        ctx.lineTo(pts[b].x, pts[b].y);
        ctx.lineCap = 'round';
        if (same) {
          ctx.strokeStyle = g.factionColor(oa);
          ctx.lineWidth = Math.max(2.5, Math.min(7, R * 0.5));
        } else {
          // 灰色无主边数量最多，线要细一点、淡一点，否则几百条叠起来就是一坨
          ctx.strokeStyle = 'rgba(158,172,192,0.55)';
          ctx.lineWidth = Math.max(1.6, Math.min(4.5, R * 0.32));
        }
        ctx.stroke();
        ctx.globalAlpha = 1;
      };

      if (focusNbs) {
        for (const e of g.graph.edges) if (e[0] !== focus && e[1] !== focus) strokeEdge(e, true);
        ctx.globalAlpha = 1;
        for (const e of g.graph.edges) if (e[0] === focus || e[1] === focus) strokeEdge(e, false);
      } else {
        for (const e of g.graph.edges) strokeEdge(e, false);
      }

      // 2) 节点圆：留出缝来看清边；悬停时只亮该点和它的邻居，其它略微压暗
      for (const n of g.nodes) {
        const p = pts[n.id];
        if (focusNbs && n.id !== focus && !focusNbs.has(n.id)) ctx.globalAlpha = 0.55;
        ctx.beginPath();
        ctx.arc(p.x, p.y, R, 0, Math.PI * 2);
        ctx.fillStyle = n.owner === null ? this.cfg.render.neutralFill : g.factionColor(n.owner);
        ctx.fill();
        ctx.globalAlpha = 1;
      }

      // 3) 正在行动的势力：每个点一圈金光（不描外轮廓，不遮内容）
      const acting = this.view.actingFaction;
      if (acting != null) {
        ctx.save();
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = 'rgba(255, 214, 102, 0.95)';
        ctx.shadowColor = 'rgba(255, 196, 60, 0.9)';
        ctx.shadowBlur = 8;
        ctx.beginPath();
        for (const n of g.nodes) {
          if (n.owner !== acting) continue;
          const p = pts[n.id];
          ctx.moveTo(p.x + R + 2, p.y);
          ctx.arc(p.x, p.y, R + 2, 0, Math.PI * 2);
        }
        ctx.stroke();
        ctx.restore();
      }

      // 4) 建筑与小兵
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const n of g.nodes) {
        if (!n.building && !n.soldier) continue;
        const p = pts[n.id];
        // 图标有最小尺寸：圆可以缩到 3.5px，但"仓/堡/兵"得看得见
        const Rs = Math.max(R, 8);
        if (n.building) {
          const isWh = n.building === 'warehouse';
          ctx.beginPath();
          ctx.arc(p.x, p.y, Math.max(R * 0.78, 6.5), 0, Math.PI * 2);
          ctx.fillStyle = isWh ? 'rgba(255,255,255,0.94)' : 'rgba(255,225,140,0.95)';
          ctx.fill();
          ctx.fillStyle = '#1b1f27';
          ctx.font = `600 ${Math.round(Rs * 1.0)}px ${this.cfg.render.font}`;
          const f = isWh ? g.factions[n.owner] : null;
          ctx.fillText(isWh ? (f ? f.name : '仓') : '堡', p.x, p.y + 0.5);
          if (isWh && Rs >= 11) {
            ctx.font = `600 ${Math.round(Rs * 0.62)}px ${this.cfg.render.font}`;
            ctx.fillStyle = 'rgba(255,255,255,0.95)';
            ctx.fillText(String(n.treasury), p.x, p.y - Rs * 0.86);
          }
        } else {
          // 和网格模式一致：当前行动方"还没动"的兵，在节点外侧挂一枚金色小点（不压图标）
          const mine = n.owner != null && n.owner === g.current;
          const canAct = mine && !n.acted;
          if (mine && n.acted) ctx.globalAlpha = 0.55;
          ctx.font = `${Math.round(Rs * 1.12)}px "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", ${this.cfg.render.font}`;
          ctx.fillText(SOLDIER_ICONS[n.soldier] || SOLDIER_ICONS[1], p.x, p.y + R * 0.04);
          if (mine && n.acted) ctx.globalAlpha = 1;
          if (canAct) {
            ctx.beginPath();
            ctx.arc(p.x + R * 0.72, p.y - R * 0.72, Math.max(1.8, R * 0.20), 0, Math.PI * 2);
            ctx.fillStyle = '#ffd666';
            ctx.fill();
            ctx.lineWidth = Math.max(1, R * 0.07);
            ctx.strokeStyle = 'rgba(12,14,18,0.85)';
            ctx.stroke();
          }
        }
      }

      // 4.5) 溃散十字架
      if (g.graves && g.graves.length) {
        ctx.font = `${Math.round(Math.max(R, 8) * 1.05)}px "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", ${this.cfg.render.font}`;
        for (const gv of g.graves) {
          const n = g.nodes[gv.id];
          if (!n) continue;
          const p = pts[n.id];
          ctx.lineWidth = 3;
          ctx.strokeStyle = 'rgba(15,17,22,0.85)';
          ctx.strokeText(GRAVE_ICON, p.x, p.y);
          ctx.fillStyle = '#fff';
          ctx.fillText(GRAVE_ICON, p.x, p.y);
        }
      }

      // 6) 可移动 / 可打击
      for (const [id, kind] of this.view.targets) {
        const p = pts[id];
        if (!p) continue;
        const isMove = kind === 'move';
        ctx.beginPath();
        ctx.arc(p.x, p.y, R + 2.5, 0, Math.PI * 2);
        ctx.strokeStyle = isMove ? '#5aa9ff' : '#5df08a';
        ctx.lineWidth = 2;
        ctx.setLineDash([3, 2]);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = isMove ? 'rgba(90,169,255,0.14)' : 'rgba(93,240,138,0.16)';
        ctx.fill();
      }

      // 7) 悬停 / 选中
      if (this.view.hover != null && this.view.hover !== this.view.selected) {
        const p = pts[this.view.hover];
        if (p) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, R + 1.5, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(255,255,255,0.6)';
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
      }
      if (this.view.selected != null) {
        const p = pts[this.view.selected];
        if (p) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, R + 3, 0, Math.PI * 2);
          ctx.strokeStyle = '#fff';
          ctx.lineWidth = 2.5;
          ctx.stroke();
        }
      }
    }
  }

  global.GraphRenderer = GraphRenderer;
})(typeof window !== 'undefined' ? window : globalThis);