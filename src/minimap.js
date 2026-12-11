/* ============================================================
 * minimap.js —— 地图右上角的小地图
 *
 * 只做三件事：
 *   1. 把整张图的归属缩略画出来（点位取势力色，山/无主取暗色）
 *   2. 用白框标出当前视野（相机看得见的那一块）
 *   3. 点 / 拖小地图 = 把主视角挪过去
 *
 * 数据直接读 game.nodes，不依赖渲染器内部实现：
 *   两种渲染器都是"屏幕 = tx + 世界坐标 × scale"的相机模型，所以视野框
 *   可以同一套公式算出来（网格模式的世界坐标就是格子坐标）。
 * ============================================================ */
(function (global) {
  'use strict';

  const NEUTRAL = '#39435a';
  const MOUNTAIN = '#0d1117';
  const BG = '#0d1117';

  class Minimap {
    constructor(app, canvas) {
      this.app = app;
      this.canvas = canvas || null;
      this.ctx = canvas ? canvas.getContext('2d') : null;
      this.dirty = true;
      this._base = null;
      this._baseKey = '';
      this._bind();
    }

    invalidate() { this.dirty = true; }

    get game() { return this.app.game; }
    get renderer() { return this.app.renderer; }

    /** 世界坐标的范围：网格图 = 格子数，节点图 = 所有点的包围盒 */
    world() {
      const g = this.game, r = this.renderer;
      if (!g || !r) return null;
      const G = g.graph;
      if (G.meta && G.meta.type === 'grid') {
        return { x0: 0, y0: 0, w: r.width || G.meta.width, h: r.height || G.meta.height };
      }
      if (r.spanX != null) {
        return { x0: r.minX, y0: r.minY, w: r.spanX || 1, h: r.spanY || 1 };
      }
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const n of G.nodes) {
        if (n.x < x0) x0 = n.x; if (n.x > x1) x1 = n.x;
        if (n.y < y0) y0 = n.y; if (n.y > y1) y1 = n.y;
      }
      if (!isFinite(x0)) return { x0: 0, y0: 0, w: 1, h: 1 };
      return { x0, y0, w: Math.max(1e-6, x1 - x0), h: Math.max(1e-6, y1 - y0) };
    }

    /** 世界 → 小地图像素 的映射（等比、居中，留 3px 边） */
    mapping(cssW, cssH) {
      const w = this.world();
      if (!w) return null;
      const pad = 3;
      const k = Math.min((cssW - pad * 2) / w.w, (cssH - pad * 2) / w.h);
      const ox = (cssW - w.w * k) / 2 - w.x0 * k;
      const oy = (cssH - w.h * k) / 2 - w.y0 * k;
      return { k, ox, oy, world: w };
    }

    draw() {
      const cv = this.canvas, ctx = this.ctx;
      if (!cv || !ctx || !this.game || !this.renderer) return;
      const dpr = Math.min(2, Math.max(1, global.devicePixelRatio || 1));
      const cssW = Math.max(40, cv.clientWidth || cv.width || 160);
      const cssH = Math.max(30, cv.clientHeight || cv.height || 120);
      const bw = Math.round(cssW * dpr), bh = Math.round(cssH * dpr);
      if (cv.width !== bw) cv.width = bw;
      if (cv.height !== bh) cv.height = bh;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cssW, cssH);
      ctx.fillStyle = BG;
      ctx.fillRect(0, 0, cssW, cssH);

      const map = this.mapping(cssW, cssH);
      if (!map) return;

      if (this.dirty || this._baseKey !== `${cssW}x${cssH}`) {
        // AI 连打时每帧都"脏"，没必要每次都重铺一遍底图（5 万格要 1ms 左右）；
        // 播放过程中最多 150ms 重铺一次，收尾（busy=false）时立刻补一帧
        const throttled = !!(this.app && this.app.busy) && this._base &&
          Date.now() - (this._builtAt || 0) < 150;
        if (!throttled) {
          this._buildBase(cssW, cssH, map);
          this.dirty = false;
          this._baseKey = `${cssW}x${cssH}`;
          this._builtAt = Date.now();
        }
      }

      if (this._base) {
        // 底图是"一格一像素"的栅格，放大时必须关掉插值，否则 20×20 的图会糊成一团色块；
        // 同时按世界的映射矩形贴图，不要拉满画布（会破坏长宽比）
        ctx.imageSmoothingEnabled = map.k < 1;
        const w = map.world;
        ctx.drawImage(
          this._base, 0, 0, this._base.width, this._base.height,
          map.ox + w.x0 * map.k, map.oy + w.y0 * map.k, w.w * map.k, w.h * map.k
        );
      } else {
        this._drawNodes(ctx, map);
      }

      // 视野框
      const r = this.renderer;
      if (r.scale > 0 && r.cssW) {
        const wx0 = (0 - r.tx) / r.scale, wx1 = (r.cssW - r.tx) / r.scale;
        const wy0 = (0 - r.ty) / r.scale, wy1 = (r.cssH - r.ty) / r.scale;
        const px0 = map.ox + wx0 * map.k, px1 = map.ox + wx1 * map.k;
        const py0 = map.oy + wy0 * map.k, py1 = map.oy + wy1 * map.k;
        ctx.strokeStyle = 'rgba(255,255,255,0.9)';
        ctx.lineWidth = 1.4;
        ctx.strokeRect(
          Math.max(-1, px0) + 0.5, Math.max(-1, py0) + 0.5,
          Math.min(cssW + 1, px1) - Math.max(-1, px0), Math.min(cssH + 1, py1) - Math.max(-1, py0)
        );
        ctx.fillStyle = 'rgba(120,190,255,0.10)';
        ctx.fillRect(
          Math.max(0, px0), Math.max(0, py0),
          Math.min(cssW, px1) - Math.max(0, px0), Math.min(cssH, py1) - Math.max(0, py0)
        );
      }
    }

    /** 缓存一张底图（地理信息不变时才重建），每帧只剩一次 drawImage */
    _buildBase(cssW, cssH, map) {
      const g = this.game, G = g.graph;
      const isGrid = G.meta && G.meta.type === 'grid';
      const dpr = Math.min(2, Math.max(1, global.devicePixelRatio || 1));
      const canOff = typeof document !== 'undefined' && document.createElement;
      const off = canOff ? document.createElement('canvas') : null;

      if (isGrid && off && G.meta.width * G.meta.height <= 300000) {
        // 网格：按"一格一像素"画到离屏画布上，再等比缩到小地图里
        off.width = G.meta.width;
        off.height = G.meta.height;
        const c2 = off.getContext('2d');
        if (!c2) { this._base = null; return; }
        const img = c2.createImageData ? c2.createImageData(off.width, off.height) : null;
        if (!img) { this._base = null; return; }
        const data = img.data;
        const cache = new Map();
        const rgbOf = (color) => {
          let v = cache.get(color);
          if (v) return v;
          v = hexToRgb(color);
          cache.set(color, v);
          return v;
        };
        for (const n of g.nodes) {
          const px = ((n.y | 0) * off.width + (n.x | 0)) * 4;
          const rgb = rgbOf(n.owner === null ? NEUTRAL : g.factionColor(n.owner));
          data[px] = rgb[0]; data[px + 1] = rgb[1]; data[px + 2] = rgb[2]; data[px + 3] = 255;
        }
        c2.putImageData(img, 0, 0);
        this._base = off;
        return;
      }

      // 节点模式（或特别大的网格）：直接按当前尺寸画点
      if (!off) { this._base = null; return; }
      off.width = Math.round(cssW * dpr);
      off.height = Math.round(cssH * dpr);
      const c2 = off.getContext('2d');
      if (!c2) { this._base = null; return; }
      c2.setTransform(dpr, 0, 0, dpr, 0, 0);
      c2.fillStyle = BG;
      c2.fillRect(0, 0, cssW, cssH);
      this._drawNodes(c2, map, true);
      this._base = off;
    }

    _drawNodes(ctx, map, raw) {
      const g = this.game;
      const w = map.world;
      const size = Math.max(1, Math.min(3, map.k * Math.max(w.w, w.h) / Math.max(1, Math.sqrt(g.nodes.length)) * 0.5));
      const step = g.nodes.length > 20000 ? Math.ceil(g.nodes.length / 20000) : 1;
      ctx.fillStyle = NEUTRAL;
      for (let i = 0; i < g.nodes.length; i += step) {
        const n = g.nodes[i];
        if (n.owner === null) continue;
        ctx.fillStyle = g.factionColor(n.owner);
        ctx.fillRect(map.ox + n.x * map.k - size / 2, map.oy + n.y * map.k - size / 2, size, size);
      }
    }

    /* ---------------- 交互：点/拖 = 挪视角 ---------------- */
    _bind() {
      const cv = this.canvas;
      if (!cv || !cv.addEventListener) return;
      let dragging = false;
      const jump = (e) => {
        const rect = cv.getBoundingClientRect();
        const cssW = cv.clientWidth || rect.width || 1;
        const cssH = cv.clientHeight || rect.height || 1;
        const map = this.mapping(cssW, cssH);
        const r = this.renderer;
        if (!map || !r || !r.scale) return;
        const wx = ((e.clientX - rect.left) - map.ox) / map.k;
        const wy = ((e.clientY - rect.top) - map.oy) / map.k;
        r.tx = r.cssW / 2 - wx * r.scale;
        r.ty = r.cssH / 2 - wy * r.scale;
        if (r.clampPan) r.clampPan();
        // 玩家自己掌镜之后，别再让程序抢镜头
        if (this.app) this.app.cameraFollow = false;
        r.draw();
      };
      cv.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        dragging = true;
        jump(e);
      });
      global.addEventListener('mousemove', (e) => { if (dragging) { e.preventDefault(); jump(e); } });
      global.addEventListener('mouseup', () => { dragging = false; });
    }
  }

  function hexToRgb(color) {
    if (!color) return [60, 70, 90];
    const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(color);
    if (m) return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
    const rgb = /rgba?\(\s*(\d+)\D+(\d+)\D+(\d+)/i.exec(color);
    if (rgb) return [+rgb[1], +rgb[2], +rgb[3]];
    return [120, 140, 170];
  }

  global.Minimap = Minimap;
})(typeof window !== 'undefined' ? window : globalThis);