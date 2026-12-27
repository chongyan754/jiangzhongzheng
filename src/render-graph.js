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

  // 图标全部走 ICONS（src/icons.js），两套主题共用
  const I = () => global.ICONS || { soldier: (lv) => ({ 1: '🗡️', 2: '🛡️', 3: '⚔️', 4: '👑' }[lv] || '🗡️'), grave: '☠️', mountain: '⛰️', fortress: '🗿' };
  const BG = '#12151b';
  const NEUTRAL_FILL = '#3a4353';   // 未占领：比背景亮一档，才看得出"这里有个点"
  const NEUTRAL_RING = 'rgba(150,170,200,0.55)';
  const EDGE_NEUTRAL = 'rgba(152,170,196,0.9)';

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
        selectedMountain: null,   // 异形图没有"山"，留字段只是为了两条渲染路径的接口一致
        hoverMountain: null,
        nameMode: 'default',      // 名字显示：default（只写无主地名 + 2 级以上兵名）/ all / off
        flags: cfg.flags,
        zoom: 1
      };
      this.scale = 1;
      this.radius = 10;
      // 相机：画布固定为视口，靠 tx/ty/scale 把图搬来搬去（放大不再重建大画布）
      this.tx = 0;
      this.ty = 0;
      this.cssW = 0;
      this.cssH = 0;
      this.px = 1;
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

    /** 画布永远等于视口尺寸（跟网格模式一样）：放大只是改 scale 和偏移，
     *  不会把 canvas 堆到几万像素——所以放大后依然清晰，也不卡。 */
    layout() {
      const wrap = this.canvas.parentElement;
      this.cssW = Math.max(320, (wrap.clientWidth || 900) - 8);
      this.cssH = Math.max(240, (wrap.clientHeight || 700) - 8);
      this.canvas.style.width = this.cssW + 'px';
      this.canvas.style.height = this.cssH + 'px';
      const bw = Math.min(4096, Math.round(this.cssW * this.dpr));
      const bh = Math.min(4096, Math.round(this.cssH * this.dpr));
      if (this.canvas.width !== bw) this.canvas.width = bw;
      if (this.canvas.height !== bh) this.canvas.height = bh;
      this.px = bw / this.cssW;
      this.ctx.setTransform(this.px, 0, 0, this.px, 0, 0);
    }

    /** zoom=1 时的比例：整张图刚好铺满视口 */
    baseScale() {
      const availW = Math.max(80, this.cssW - this.pad * 2);
      const availH = Math.max(80, this.cssH - this.pad * 2);
      return Math.min(availW / this.spanX, availH / this.spanY);
    }

    fit() {
      this.layout();
      const zoom = this.view.zoom || 1;
      this.scale = Math.max(1e-4, this.baseScale()) * zoom;
      // 居中
      this.tx = (this.cssW - this.spanX * this.scale) / 2 - this.minX * this.scale;
      this.ty = (this.cssH - this.spanY * this.scale) / 2 - this.minY * this.scale;
      this.radius = this.computeRadius();
      this.draw();
    }

    /** 半径：留出缝隙（半径约为最近点距的 0.34 倍），放大时跟着变大，上限放宽 */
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
      if (!isFinite(minD)) return Math.max(8, 10 * this.scale);
      const rr = this.cfg.render || {};
      const kAvg = rr.graphRadiusAvg ?? 0.54;      // 半径相对"平均点距"的比例
      const kMin = rr.graphRadiusMin ?? 0.50;      // 半径相对"最近点距"的上限：直径正好等于最近点距
      const r = Math.min(avg > 0 ? avg * kAvg : minD * kMin, minD * kMin);
      return Math.max(7, Math.min(rr.graphRadiusMax ?? 200, r));
    }

    /** 缩放（以视口中心为锚点） */
    setZoom(z) {
      const cx = (this.cssW / 2 - this.tx) / this.scale;
      const cy = (this.cssH / 2 - this.ty) / this.scale;
      this.view.zoom = Math.min(24, Math.max(0.05, z));
      this.scale = Math.max(1e-4, this.baseScale()) * this.view.zoom;
      this.tx = this.cssW / 2 - cx * this.scale;
      this.ty = this.cssH / 2 - cy * this.scale;
      this.radius = this.computeRadius();
      this.draw();
    }

    zoomAt(clientX, clientY, factor) {
      const rect = this.canvas.getBoundingClientRect();
      const mx = clientX - rect.left, my = clientY - rect.top;
      const wx = (mx - this.tx) / this.scale;
      const wy = (my - this.ty) / this.scale;
      const z = Math.min(24, Math.max(0.05, (this.view.zoom || 1) * factor));
      if (Math.abs(z - (this.view.zoom || 1)) < 1e-4) return;
      this.view.zoom = z;
      this.scale = Math.max(1e-4, this.baseScale()) * z;
      this.tx = mx - wx * this.scale;   // 鼠标下的那个点保持不动
      this.ty = my - wy * this.scale;
      this.radius = this.computeRadius();
      this.draw();
    }

    /** 拖动平移（相机偏移，不再滚容器） */
    panBy(dx, dy) {
      this.tx += dx;
      this.ty += dy;
      this.clampPan();
      this.draw();
    }

    /** 留余量：图比视口大时允许拖到边上但不能拖丢；比视口小时居中 */
    clampPan() {
      const w = this.spanX * this.scale, h = this.spanY * this.scale;
      if (w <= this.cssW) {
        this.tx = (this.cssW - w) / 2 - this.minX * this.scale;
      } else {
        const M = this.cssW * 0.6;
        const left = this.tx + this.minX * this.scale;
        const cl = Math.min(this.cssW - M, Math.max(M - w, left));
        this.tx += cl - left;
      }
      if (h <= this.cssH) {
        this.ty = (this.cssH - h) / 2 - this.minY * this.scale;
      } else {
        const M = this.cssH * 0.6;
        const top = this.ty + this.minY * this.scale;
        const ct = Math.min(this.cssH - M, Math.max(M - h, top));
        this.ty += ct - top;
      }
    }

    centerOnNode(id) {
      const n = this.game.nodes[id];
      if (!n) return;
      this.tx = this.cssW / 2 - n.x * this.scale;
      this.ty = this.cssH / 2 - n.y * this.scale;
      this.clampPan();
      this.draw();
    }

    pos(n) {
      return {
        x: this.tx + n.x * this.scale,
        y: this.ty + n.y * this.scale
      };
    }

    nodeRect(x, y) {
      const p = this.pos({ x, y });
      const r = this.radius;
      return { x: p.x - r, y: p.y - r, w: r * 2, h: r * 2 };
    }

    /** 每个点自己画多大：**有仓库或小兵**的点直径 ×2；只占地、什么都没摆的点与无主节点一样大 */
    radOf(id) {
      const n = this.game && this.game.nodes ? this.game.nodes[id] : null;
      if (!n || (n.owner === null || n.owner === undefined)) return this.radius;
      const hasContent = !!n.building || (n.soldier > 0);
      return hasContent ? this.radius * 2 : this.radius;
    }

    hitTest(clientX, clientY) {
      const r = this.canvas.getBoundingClientRect();
      const mx = clientX - r.left, my = clientY - r.top;
      const g = this.game;
      if (!g) return null;
      // 只有点在圆上（略微外扩）才算选中，点空隙不会乱抓到隔壁的点；
      // 判定半径跟着"画多大"走：占下的点画两倍大，也必须更好点中
      let best = null, bestD = Infinity;
      for (const n of g.graph.nodes) {
        const p = this.pos(n);
        const d = Math.hypot(p.x - mx, p.y - my);
        if (d >= Math.max(this.radOf(n.id) + 5, 10)) continue;
        if (d < bestD) { bestD = d; best = n.id; }
      }
      return best;
    }

    draw() {
      const g = this.game;
      if (!g) return;
      const ctx = this.ctx, R = this.radius;
      const px = this.px || this.dpr;

      ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      ctx.fillStyle = BG;
      ctx.fillRect(0, 0, this.canvas.width / px, this.canvas.height / px);

      const pts = g.graph.nodes.map(n => this.pos(n));

      // 视野裁剪：放大到 20 倍时绝大多数点/线在屏幕外，只画看得见的那部分
      const W = this.cssW, H = this.cssH;
      const pad2 = R * 2 + 24;   // 占用点画两倍大，裁剪余量按最大半径算
      const vis = new Uint8Array(pts.length);
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        vis[i] = (p.x > -pad2 && p.x < W + pad2 && p.y > -pad2 && p.y < H + pad2) ? 1 : 0;
      }
      const edgeVisible = (a, b) => {
        if (vis[a] || vis[b]) return true;
        const pa = pts[a], pb = pts[b];
        return !(Math.max(pa.x, pb.x) < -pad2 || Math.min(pa.x, pb.x) > W + pad2 ||
                 Math.max(pa.y, pb.y) < -pad2 || Math.min(pa.y, pb.y) > H + pad2);
      };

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
        if (!edgeVisible(a, b)) return;
        const oa = g.nodes[a].owner, ob = g.nodes[b].owner;
        const same = oa !== null && oa === ob;
        ctx.globalAlpha = dim ? 0.22 : 1;
        ctx.beginPath();
        ctx.moveTo(pts[a].x, pts[a].y);
        ctx.lineTo(pts[b].x, pts[b].y);
        ctx.lineCap = 'round';
        if (same) {
          ctx.strokeStyle = g.factionColor(oa);
          ctx.lineWidth = Math.max(6, Math.min(48, R * (this.cfg.render.graphEdgeOwned ?? 0.9)));
        } else {
          // 无主的边数量最多，但不能再淡到看不见：比背景亮得多、线也够粗
          ctx.strokeStyle = EDGE_NEUTRAL;
          ctx.lineWidth = Math.max(4.5, Math.min(34, R * (this.cfg.render.graphEdgeNeutral ?? 0.65)));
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
        if (!vis[n.id]) continue;
        const p = pts[n.id];
        const rad = this.radOf(n.id);      // 被占领 = 两倍直径
        if (focusNbs && n.id !== focus && !focusNbs.has(n.id)) ctx.globalAlpha = 0.55;
        ctx.beginPath();
        ctx.arc(p.x, p.y, rad, 0, Math.PI * 2);
        ctx.fillStyle = n.owner === null ? NEUTRAL_FILL : g.factionColor(n.owner);
        ctx.fill();
        // 无主的点加一圈浅色描边：跟背景、跟灰线都分得开
        if (n.owner === null) {
          ctx.strokeStyle = NEUTRAL_RING;
          ctx.lineWidth = Math.max(1.6, Math.min(4, R * 0.16));
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      }

      // 3) 正在行动的势力：每个点一圈金环（不用 shadowBlur——大画布上它非常吃性能）
      const acting = this.view.actingFaction;
      if (acting != null) {
        ctx.lineWidth = Math.max(2.5, Math.min(9, R * 0.22));
        ctx.strokeStyle = 'rgba(255, 214, 102, 0.95)';
        ctx.beginPath();
        for (const n of g.nodes) {
          if (n.owner !== acting || !vis[n.id]) continue;
          const p = pts[n.id];
          const rad = this.radOf(n.id);
          ctx.moveTo(p.x + rad + 2, p.y);
          ctx.arc(p.x, p.y, rad + 2, 0, Math.PI * 2);
        }
        ctx.stroke();
      }

      // 4) 建筑与小兵
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const n of g.nodes) {
        if (!n.building && !n.soldier) continue;
        if (!vis[n.id]) continue;
        const p = pts[n.id];
        const rad = this.radOf(n.id);
        // 图标有最小尺寸：圆可以缩到 3.5px，但"仓/堡/兵"得看得见
        const Rs = Math.min(150, Math.max(rad, 9));   // 缩小时不小于 9px、放大时不至于变成巨型字
        if (n.building) {
          const isWh = n.building === 'warehouse';
          ctx.beginPath();
          ctx.arc(p.x, p.y, Math.max(rad * 0.78, 6.5), 0, Math.PI * 2);
          ctx.fillStyle = isWh ? 'rgba(255,255,255,0.94)' : 'rgba(255,225,140,0.95)';
          ctx.fill();
          const f = isWh ? g.factions[n.owner] : null;
          if (isWh) {
            ctx.fillStyle = '#1b1f27';
            ctx.font = `600 ${Math.round(Rs * 1.0)}px ${this.cfg.render.font}`;
            ctx.fillText(f ? f.name : '仓', p.x, p.y + 0.5);
          } else {
            // 堡垒用 emoji（🧱），和网格模式保持一致
            ctx.font = `${Math.round(Math.min(116, Math.max(11, Rs * 1.15)))}px "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", ${this.cfg.render.font}`;
            ctx.fillText(I().fortress, p.x, p.y + rad * 0.04);
          }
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
          ctx.font = `${Math.round(Math.min(116, Math.max(11, Rs * 1.12)))}px "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", ${this.cfg.render.font}`;
          ctx.fillText(I().soldier(n.soldier), p.x, p.y + rad * 0.04);
          if (mine && n.acted) ctx.globalAlpha = 1;
          if (canAct) {
            ctx.beginPath();
            ctx.arc(p.x + rad * 0.72, p.y - rad * 0.72, Math.max(1.8, rad * 0.20), 0, Math.PI * 2);
            ctx.fillStyle = '#ffd666';
            ctx.fill();
            ctx.lineWidth = Math.max(1, rad * 0.07);
            ctx.strokeStyle = 'rgba(12,14,18,0.85)';
            ctx.stroke();
          }
          // 小兵名：和网格模式同一套规则（默认只写 2 级及以上），字比圆还宽一点也照写
          const nmMode = this.view.nameMode || 'default';
          if (nmMode !== 'off' && n.soldierName && (nmMode === 'all' || n.soldier >= 2) && Rs >= 13) {
            ctx.font = `${Math.round(Math.min(22, Math.max(11, Rs * 0.5)))}px ${this.cfg.render.font}`;
            ctx.lineWidth = Math.max(2.5, Rs * 0.2);
            ctx.strokeStyle = 'rgba(8,10,14,0.92)';
            ctx.strokeText(n.soldierName, p.x, p.y + rad + Math.max(9, Rs * 0.52));
            ctx.fillStyle = mine ? 'rgba(255,232,158,0.98)' : 'rgba(255,255,255,0.94)';
            ctx.fillText(n.soldierName, p.x, p.y + rad + Math.max(9, Rs * 0.52));
          }
        }
      }

      // 4.4) 格子名：圆够大才写，写在点的下方（默认只写无主的 + 选中那格）
      const nameMode = this.view.nameMode || 'default';
      if (R >= 7 && nameMode !== 'off') {
        ctx.font = `${Math.round(Math.min(20, Math.max(8, R * 0.42)))}px ${this.cfg.render.font}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (const n of g.nodes) {
          if (!n.name || !vis[n.id]) continue;
          if (nameMode === 'default' && n.owner !== null && n.id !== this.view.selected) continue;
          const p = pts[n.id];
          const dy = this.radOf(n.id) + Math.max(7, R * 0.5);
          ctx.fillStyle = 'rgba(0,0,0,0.55)';
          ctx.fillText(n.name, p.x + 1, p.y + dy + 1);
          ctx.fillStyle = n.owner === null ? 'rgba(214,223,236,0.7)' : 'rgba(255,255,255,0.92)';
          ctx.fillText(n.name, p.x, p.y + dy);
        }
      }

      // 4.5) 溃散十字架
      if (g.graves && g.graves.length) {
        ctx.font = `${Math.round(Math.min(116, Math.max(10, R * 1.05)))}px "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", ${this.cfg.render.font}`;
        for (const gv of g.graves) {
          const n = g.nodes[gv.id];
          if (!n || !vis[n.id]) continue;
          const p = pts[n.id];
          ctx.lineWidth = 3;
          ctx.strokeStyle = 'rgba(15,17,22,0.85)';
          ctx.strokeText(I().grave, p.x, p.y);
          ctx.fillStyle = '#fff';
          ctx.fillText(I().grave, p.x, p.y);
        }
      }

      // 6) 可移动 / 可打击
      for (const [id, kind] of this.view.targets) {
        const p = pts[id];
        if (!p || !vis[id]) continue;
        const isMove = kind === 'move';
        ctx.beginPath();
        ctx.arc(p.x, p.y, this.radOf(id) + 2.5, 0, Math.PI * 2);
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
          ctx.arc(p.x, p.y, this.radOf(this.view.hover) + 1.5, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(255,255,255,0.6)';
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
      }
      if (this.view.selected != null) {
        const p = pts[this.view.selected];
        if (p) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, this.radOf(this.view.selected) + 3, 0, Math.PI * 2);
          ctx.strokeStyle = '#fff';
          ctx.lineWidth = 2.5;
          ctx.stroke();
        }
      }
    }
  }

  global.GraphRenderer = GraphRenderer;
})(typeof window !== 'undefined' ? window : globalThis);



