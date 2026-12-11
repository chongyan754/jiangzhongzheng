/* ============================================================
 * chart.js —— 极简折线图（只画 canvas，不引任何库）
 *
 * 用在右侧面板的「势力 / 兵力」趋势图：
 *   x 轴 = 回合，y 轴 = 该指标的值，一条线一个势力。
 *   当前行动势力的线加粗 + 末端标名字，其余线细一档，几十家也不会糊成一团。
 * ============================================================ */
(function (global) {
  'use strict';

  const BG = 'rgba(0,0,0,0)';
  const GRID = 'rgba(120,140,170,0.16)';
  const AXIS = 'rgba(150,168,196,0.55)';
  const TEXT = '#7d8798';

  class LineChart {
    constructor(canvas) {
      this.canvas = canvas || null;
      this.ctx = this.canvas ? this.canvas.getContext('2d') : null;
    }

    /** series: [{ name, color, values:[[round,value],...], emphasis:boolean }]
     *  opts:   { metric:'cells'|'power', unit:string, round:number } */
    draw(series, opts) {
      const cv = this.canvas, ctx = this.ctx;
      if (!cv || !ctx) return;
      opts = opts || {};
      const dpr = Math.min(2, Math.max(1, global.devicePixelRatio || 1));
      const cssW = Math.max(60, cv.clientWidth || cv.width || 300);
      const cssH = Math.max(40, cv.clientHeight || cv.height || 140);
      const bw = Math.round(cssW * dpr), bh = Math.round(cssH * dpr);
      if (cv.width !== bw) cv.width = bw;
      if (cv.height !== bh) cv.height = bh;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cssW, cssH);
      ctx.fillStyle = BG;
      ctx.fillRect(0, 0, cssW, cssH);

      const list = (series || []).filter(s => s && s.values && s.values.length);
      const P = { l: 30, r: 34, t: 10, b: 18 };
      const w = cssW - P.l - P.r, h = cssH - P.t - P.b;
      if (w <= 10 || h <= 10) return;

      if (!list.length) {
        ctx.fillStyle = TEXT;
        ctx.font = '11px system-ui, "Microsoft YaHei", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('还没有回合数据', cssW / 2, cssH / 2);
        return;
      }

      // 值域
      let maxY = 1, minRound = Infinity, maxRound = -Infinity;
      for (const s of list) {
        for (const [x, y] of s.values) {
          if (y > maxY) maxY = y;
          if (x < minRound) minRound = x;
          if (x > maxRound) maxRound = x;
        }
      }
      maxY = niceCeil(maxY);
      if (maxRound <= minRound) { minRound = 1; maxRound = Math.max(2, maxRound); }

      const X = (r) => P.l + (maxRound === minRound ? w / 2 : (r - minRound) / (maxRound - minRound) * w);
      const Y = (v) => P.t + h - (v / maxY) * h;

      // 横网格 + 纵轴刻度
      ctx.font = '9px system-ui, "Microsoft YaHei", sans-serif';
      ctx.textBaseline = 'middle';
      const rows = 4;
      for (let i = 0; i <= rows; i++) {
        const v = (maxY / rows) * i;
        const y = Y(v);
        ctx.beginPath();
        ctx.strokeStyle = GRID;
        ctx.lineWidth = 1;
        ctx.moveTo(P.l, Math.round(y) + 0.5);
        ctx.lineTo(P.l + w, Math.round(y) + 0.5);
        ctx.stroke();
        ctx.fillStyle = TEXT;
        ctx.textAlign = 'right';
        ctx.fillText(fmt(v), P.l - 4, y);
      }

      // 横轴刻度（最多 5 个）
      const span = maxRound - minRound;
      const step = Math.max(1, Math.ceil(span / 4));
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      for (let r = minRound; r <= maxRound; r += step) {
        ctx.fillStyle = TEXT;
        ctx.fillText(String(r), X(r), P.t + h + 4);
      }
      if ((maxRound - minRound) % step !== 0) {
        ctx.fillText(String(maxRound), X(maxRound), P.t + h + 4);
      }

      // 轴线
      ctx.strokeStyle = AXIS;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(P.l + 0.5, P.t);
      ctx.lineTo(P.l + 0.5, P.t + h);
      ctx.stroke();

      // 折线：先画不重要的，再画当前势力
      const ordered = list.slice().sort((a, b) => (a.emphasis ? 1 : 0) - (b.emphasis ? 1 : 0));
      for (const s of ordered) {
        ctx.beginPath();
        ctx.strokeStyle = s.color;
        ctx.lineWidth = s.emphasis ? 2.2 : 1;
        ctx.globalAlpha = s.emphasis ? 1 : 0.55;
        ctx.lineJoin = 'round';
        let first = true;
        for (const [x, y] of s.values) {
          const px = X(x), py = Y(y);
          if (first) { ctx.moveTo(px, py); first = false; }
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
        ctx.globalAlpha = 1;

        if (s.emphasis) {
          const lastV = s.values[s.values.length - 1];
          const px = X(lastV[0]), py = Y(lastV[1]);
          ctx.beginPath();
          ctx.arc(px, py, 2.6, 0, Math.PI * 2);
          ctx.fillStyle = s.color;
          ctx.fill();
          // 末端标名字 + 数值：右边放不下就改放到点的左侧
          ctx.fillStyle = s.color;
          ctx.font = '600 10px system-ui, "Microsoft YaHei", sans-serif';
          ctx.textBaseline = 'middle';
          const label = `${s.name} ${fmt(lastV[1])}`;
          const lw = (ctx.measureText ? ctx.measureText(label).width : label.length * 6) + 2;
          if (px + 5 + lw > cssW - 2) {
            ctx.textAlign = 'right';
            ctx.fillText(label, px - 5, py);
          } else {
            ctx.textAlign = 'left';
            ctx.fillText(label, px + 5, py);
          }
        }
      }
    }
  }

  function niceCeil(v) {
    if (v <= 1) return 1;
    const mag = Math.pow(10, Math.floor(Math.log10(v)));
    const step = mag / 2;
    return Math.ceil(v / step) * step;
  }
  function fmt(v) {
    if (v >= 1000) return Math.round(v / 100) / 10 + 'k';
    return String(Math.round(v * 10) / 10);
  }

  global.LineChart = LineChart;
})(typeof window !== 'undefined' ? window : globalThis);