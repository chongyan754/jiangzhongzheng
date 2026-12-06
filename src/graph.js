/* ============================================================
 * graph.js —— 无向图数据结构 + 地图文件解析
 *
 * 地图文件只描述"一个无向图"，不含任何玩法信息。
 * 目前只支持 type = "grid"（正方形网格），但 Graph 本身是通用的：
 * 后续加异形图 / 六边形 / 手绘图，只需要换 GraphBuilder，其余代码不动。
 * ============================================================ */
(function (global) {
  'use strict';

  /* ---------------- 通用无向图 ---------------- */
  class Graph {
    constructor(meta) {
      this.meta = Object.assign({ type: 'generic', width: 0, height: 0 }, meta || {});
      this.nodes = [];      // [{id, x, y, ...}]
      this.adj = [];        // adj[i] = [j, k, ...] 无序
      this.edges = [];      // [[i, j], ...] 去重后的边
      this._edgeKey = new Set();
    }

    addNode(x, y, extra) {
      const id = this.nodes.length;
      this.nodes.push(Object.assign({ id, x, y }, extra || {}));
      this.adj.push([]);
      return id;
    }

    hasEdge(a, b) {
      return this._edgeKey.has(a < b ? a + '_' + b : b + '_' + a);
    }

    link(a, b) {
      if (a === b) return false;
      if (a < 0 || b < 0 || a >= this.nodes.length || b >= this.nodes.length) return false;
      if (this.hasEdge(a, b)) return false;
      const key = a < b ? a + '_' + b : b + '_' + a;
      this._edgeKey.add(key);
      this.adj[a].push(b);
      this.adj[b].push(a);
      this.edges.push([a, b]);
      return true;
    }

    neighbors(id) { return this.adj[id] || []; }

    get nodeCount() { return this.nodes.length; }

    /** 节点 id 查表（网格里 = y*width + x），非网格时退化为顺序扫描。
     *  带地形（terrain）的网格用 cells 表：格子上没节点（山）就返回 null。 */
    nodeAt(x, y) {
      if (this.meta.type === 'grid' && this.meta.width) {
        const w = this.meta.width;
        if (this.cells) {
          if (x < 0 || y < 0 || x >= w || y >= this.meta.height) return null;
          const id = this.cells[y * w + x];
          return id < 0 ? null : this.nodes[id];
        }
        const id = y * w + x;
        const n = this.nodes[id];
        return n && n.x === x && n.y === y ? n : null;
      }
      return this.nodes.find(n => n.x === x && n.y === y) || null;
    }

    /** 这一格能不能站人（山 = 不能） */
    passable(x, y) {
      if (this.meta.type !== 'grid') return x >= 0 && y >= 0;   // 非网格没有"山"的概念
      if (x < 0 || y < 0 || x >= this.meta.width || y >= this.meta.height) return false;
      if (!this.cells) return true;
      return this.cells[y * this.meta.width + x] >= 0;
    }
  }

  /* ---------------- 构造器 ---------------- */
  const GraphBuilder = {
    /** 标准正方形网格：每个格子与周围八方向相连 */
    grid(w, h, diagonal) {
      const g = new Graph({ type: 'grid', width: w, height: h });
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) g.addNode(x, y);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const id = y * w + x;
          const dirs = diagonal
            ? [[1, 0], [0, 1], [1, 1], [1, -1]]
            : [[1, 0], [0, 1]];
          for (const [dx, dy] of dirs) {
            const nx = x + dx, ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
            g.link(id, ny * w + nx);
          }
        }
      }
      return g;
    },

    /** 带地形的网格：terrain 里 1 = 可占领，0 = 山（不可占领、不可交互）。
     *  rows 每个字符串一行，长度必须一致。节点只在 1 上生成，id 按行优先连续编号。 */
    gridFromTerrain(rows, diagonal) {
      const h = rows.length;
      const w = rows[0].length;
      const g = new Graph({ type: 'grid', width: w, height: h });
      const cells = new Int32Array(w * h).fill(-1);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          if (!GraphBuilder.passableChar(rows[y][x])) continue;
          cells[y * w + x] = g.addNode(x, y);
        }
      }
      const dirs = diagonal
        ? [[1, 0], [0, 1], [1, 1], [1, -1]]
        : [[1, 0], [0, 1]];
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const id = cells[y * w + x];
          if (id < 0) continue;
          for (const [dx, dy] of dirs) {
            const nx = x + dx, ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
            const nid = cells[ny * w + nx];
            if (nid >= 0) g.link(id, nid);
          }
        }
      }
      g.cells = cells;
      g.meta.cells = cells;
      g.meta.terrain = true;
      g.meta.mountainCount = w * h - g.nodes.length;
      return g;
    },

    /** 地形字符：1 / # / + 算能站，其它（0 . 空格 x）一律算山 */
    passableChar(c) {
      return c === 1 || c === '1' || c === '#' || c === '+';
    },

    /** 把 terrain 统一成字符串行数组：支持 ["111","000"] / [[1,1,1],[0,0,0]] / "111\n000" */
    normalizeTerrain(t) {
      if (typeof t === 'string') {
        return t.split('\n').map(s => s.replace(/\s+$/, '')).filter(s => s.length);
      }
      if (!Array.isArray(t)) throw new Error('terrain 必须是字符串行数组，或 0/1 二维数组');
      return t.map(row => {
        if (typeof row === 'string') return row;
        if (Array.isArray(row)) return row.join('');
        throw new Error('terrain 的每一行必须是字符串或数组');
      });
    },

    /** 从地图文件对象构建 */
    fromJSON(obj) {
      if (!obj || typeof obj !== 'object') throw new Error('地图文件不是合法 JSON 对象');
      const type = obj.type || (obj.width && obj.height ? 'grid' : 'generic');
      const meta = {
        type,
        name: obj.name || '未命名地图',
        width: obj.width || 0,
        height: obj.height || 0
      };

      // 地形矩阵：只写 terrain（+ 可选 diagonal），节点和边全部自动生成。
      // 这是网格模式的"带山"写法，0 = 山（不可占领、不可交互），1 = 可占领。
      if (obj.terrain) {
        const rows = GraphBuilder.normalizeTerrain(obj.terrain);
        if (!rows.length) throw new Error('terrain 是空的');
        const w = rows[0].length;
        for (let i = 0; i < rows.length; i++) {
          if (rows[i].length !== w) throw new Error(`terrain 第 ${i + 1} 行长度 ${rows[i].length}，与第 1 行 ${w} 不一致`);
        }
        if (obj.width && obj.width !== w) throw new Error(`width=${obj.width} 与 terrain 实际宽度 ${w} 不一致`);
        if (obj.height && obj.height !== rows.length) throw new Error(`height=${obj.height} 与 terrain 实际高度 ${rows.length} 不一致`);
        const g = GraphBuilder.gridFromTerrain(rows, obj.diagonal !== false);
        g.meta.name = obj.name || meta.name;
        g.meta.format = obj.format || 'tugraph/1';
        if (!g.nodes.length) throw new Error('terrain 里一格 1 都没有，全是山');
        return g;
      }

      // 极端省略：连 edges 都不给，只写 {type:'grid', width, height}
      if (!obj.nodes && !obj.edges && type === 'grid' && meta.width && meta.height) {
        return Object.assign(GraphBuilder.grid(meta.width, meta.height, obj.diagonal !== false), { meta });
      }

      const g = new Graph(meta);

      // ---- 边：先收进来，方便从边里推断节点数
      const rawEdges = (obj.edges || []).filter(e => Array.isArray(e) && e.length >= 2);

      // ---- 节点：可以完全不写，节点数从 edges 里最大的 id 推出来
      let list = obj.nodes || [];
      let inferred = false;
      if (!list.length) {
        if (!rawEdges.length) throw new Error('地图里既没有 nodes 也没有 edges');
        let maxId = 0;
        for (const e of rawEdges) maxId = Math.max(maxId, e[0] | 0, e[1] | 0);
        let count = maxId + 1;
        if (type === 'grid' && meta.width && meta.height) count = meta.width * meta.height;
        list = [];
        for (let i = 0; i < count; i++) list.push({ id: i });
        inferred = true;
      }

      // 支持带 id 的写法，也支持纯顺序写法的 {x,y}
      let maxId = -1;
      for (const n of list) if (typeof n.id === 'number') maxId = Math.max(maxId, n.id);
      const byId = (maxId + 1 === list.length);
      const coordless = list.every(n => n.x == null || n.y == null);
      const num = v => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
      for (let i = 0; i < list.length; i++) {
        const n = list[i];
        g.addNode(coordless ? 0 : num(n.x), coordless ? 0 : num(n.y), n.tags ? { tags: n.tags } : null);
      }
      if (!byId && maxId >= 0) throw new Error('nodes 的 id 必须是 0..n-1 连续整数');

      for (const e of rawEdges) g.link(e[0], e[1]);
      if (!g.edges.length) throw new Error('地图缺少 edges（无向边列表）');
      if (inferred) meta.inferredNodes = true;

      // 没有坐标、但给了网格尺寸 → 按 id 排成网格
      if (coordless && type === 'grid' && meta.width && meta.height) meta.autoLayout = 'grid';

      // 网格图：坐标完全由 id 决定。若文件里的 x/y 有重复或越界（生成脚本常见 bug：
      // 全写成 0,0），就按 id 重算一遍，并打上 coordFixed 让 UI 提示一句。
      if (type === 'grid' && meta.width && meta.height) {
        const seen = new Set();
        let bad = !!coordless;
        for (const n of g.nodes) {
          if (bad) break;
          if (n.x < 0 || n.y < 0 || n.x >= meta.width || n.y >= meta.height) { bad = true; break; }
          const k = n.x + ',' + n.y;
          if (seen.has(k)) { bad = true; break; }
          seen.add(k);
        }
        if (bad) {
          for (const n of g.nodes) {
            n.x = n.id % meta.width;
            n.y = Math.floor(n.id / meta.width);
          }
          if (!coordless) meta.coordFixed = true;
        }
        g.meta = meta;
      }

      // 网格图没给 width/height：有整数坐标就推出来，否则当成普通图
      if (type === 'grid' && (!meta.width || !meta.height)) {
        if (coordless) {
          meta.type = 'generic';
          meta.autoLayout = 'force';
        } else {
          meta.width = Math.max.apply(null, g.nodes.map(n => n.x)) + 1;
          meta.height = Math.max.apply(null, g.nodes.map(n => n.y)) + 1;
        }
        g.meta = meta;
      }

      // 普通图：没有坐标就自动布局；坐标全一样也当没有
      if (meta.type !== 'grid') {
        const first = g.nodes[0];
        const allSame = g.nodes.every(n => n.x === first.x && n.y === first.y);
        if (coordless || (allSame && g.nodes.length > 1)) {
          meta.autoLayout = 'force';
          GraphBuilder.forceLayout(g);
        }
        g.meta = meta;
      }
      return g;
    },

    /** 自动布局：给没有坐标的图算出位置，结果写回 node.x / node.y（0..1），只在载入时跑一次。
     *
     *  关键是"看着连着就该真的挨着"，所以主力是**应力布局**：目标距离直接取图上最短跳数，
     *  相连的两点目标 1 跳、隔 5 跳的目标 5 跳，收敛后相连的必然更近、隔得远的必然更远。
     *  弹簧（FR）只负责给一个不重叠的初值。 */
    forceLayout(g, opts) {
      opts = opts || {};
      const n = g.nodes.length;
      if (n <= 1) { if (n === 1) { g.nodes[0].x = 0.5; g.nodes[0].y = 0.5; } return g; }

      const px = new Float64Array(n), py = new Float64Array(n);
      // 初值：按 BFS 顺序摆一个圆，邻居天生挨着，收敛更快
      const order = GraphBuilder.bfsOrder(g);
      for (let t = 0; t < n; t++) {
        const i = order[t];
        const a = (2 * Math.PI * t) / n + (i % 7) * 0.03;
        const r = 0.5 - 0.02 * (t % 5);
        px[i] = Math.cos(a) * r;
        py[i] = Math.sin(a) * r;
      }

      GraphBuilder._fr(g, px, py, { iterations: n <= 120 ? 120 : n <= 400 ? 50 : 25, temp: 0.1 });
      if (n <= 1500) GraphBuilder._stress(g, px, py, opts);
      // 应力/弹簧算出来的坐标是任意尺度，先就地缩到 0..1，去重叠的阈值才有意义
      GraphBuilder.unitize(px, py, n);
      // 去重叠：把点摊成"均匀铺满"的样子（圆之间留缝，边才看得见），约 0.9/√n 一格
      GraphBuilder.separate(px, py, n, 0.9 / Math.sqrt(n), n > 700 ? 30 : 200);
      GraphBuilder.unitize(px, py, n);
      GraphBuilder.normalize(px, py, n, g.nodes);
      return g;
    },

    /** 弹簧布局（FR）：不负责最终好看，只负责把点摊开、别一开始就叠在一起 */
    _fr(g, px, py, opts) {
      const n = g.nodes.length;
      const dx = new Float64Array(n), dy = new Float64Array(n);
      const iters = opts.iterations || 100;

      const k = opts.k || Math.sqrt(1 / n);     // 理想边长
      const k2 = k * k;
      const attract = opts.attract || 0.55;     // 越小边越松
      const gravity = opts.gravity == null ? 0.012 : opts.gravity;
      let temp = opts.temp || 0.12;

      for (let it = 0; it < iters; it++) {
        dx.fill(0); dy.fill(0);

        // ---- 2. 斥力 ----
        const B = n > 150 ? 9 : 0;
        if (B) {
          let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
          for (let i = 0; i < n; i++) {
            if (px[i] < minX) minX = px[i]; if (px[i] > maxX) maxX = px[i];
            if (py[i] < minY) minY = py[i]; if (py[i] > maxY) maxY = py[i];
          }
          const bw = Math.max(1e-6, maxX - minX), bh = Math.max(1e-6, maxY - minY);
          const invW = B / bw, invH = B / bh;
          const cnt = new Int32Array(B * B), sx = new Float64Array(B * B), sy = new Float64Array(B * B);
          const bx = new Int32Array(n), by = new Int32Array(n);
          const start = new Int32Array(B * B + 1), lst = new Int32Array(n);
          for (let i = 0; i < n; i++) {
            bx[i] = Math.min(B - 1, Math.max(0, ((px[i] - minX) * invW) | 0));
            by[i] = Math.min(B - 1, Math.max(0, ((py[i] - minY) * invH) | 0));
            const b = by[i] * B + bx[i];
            cnt[b]++; sx[b] += px[i]; sy[b] += py[i];
          }
          for (let b = 0; b < B * B; b++) start[b + 1] = start[b] + cnt[b];
          const fill = start.slice(0, B * B);
          for (let i = 0; i < n; i++) lst[fill[by[i] * B + bx[i]]++] = i;

          for (let i = 0; i < n; i++) {
            const bxi = bx[i], byi = by[i];
            for (let by2 = 0; by2 < B; by2++) {
              for (let bx2 = 0; bx2 < B; bx2++) {
                const b = by2 * B + bx2;
                if (!cnt[b]) continue;
                if (Math.abs(bx2 - bxi) <= 1 && Math.abs(by2 - byi) <= 1) {
                  for (let p = start[b]; p < start[b + 1]; p++) {
                    const j = lst[p];
                    if (j === i) continue;
                    let ax = px[i] - px[j], ay = py[i] - py[j];
                    let d2 = ax * ax + ay * ay;
                    if (d2 < 1e-9) { ax = (i - j) * 1e-4 + 1e-4; ay = 1e-4; d2 = ax * ax + ay * ay; }
                    const d = Math.sqrt(d2);
                    const f = k2 / d;
                    dx[i] += (ax / d) * f; dy[i] += (ay / d) * f;
                  }
                } else {
                  const cx = sx[b] / cnt[b], cy = sy[b] / cnt[b];
                  let ax = px[i] - cx, ay = py[i] - cy;
                  let d2 = ax * ax + ay * ay;
                  if (d2 < 1e-9) { ax = 1e-4; ay = 1e-4; d2 = ax * ax + ay * ay; }
                  const d = Math.sqrt(d2);
                  const f = (k2 * cnt[b]) / d;
                  dx[i] += (ax / d) * f; dy[i] += (ay / d) * f;
                }
              }
            }
          }
        } else {
          for (let i = 0; i < n; i++) {
            for (let j = i + 1; j < n; j++) {
              let ax = px[i] - px[j], ay = py[i] - py[j];
              let d2 = ax * ax + ay * ay;
              if (d2 < 1e-9) { ax = (i - j) * 1e-4 + 1e-4; ay = 1e-4; d2 = ax * ax + ay * ay; }
              const d = Math.sqrt(d2);
              const f = k2 / d;
              const ux = (ax / d) * f, uy = (ay / d) * f;
              dx[i] += ux; dy[i] += uy;
              dx[j] -= ux; dy[j] -= uy;
            }
          }
        }

        // ---- 3. 引力（有边互相拉）+ 一点向心力，防止整体飘散 ----
        for (const e of g.edges) {
          const a = e[0], b = e[1];
          const ax = px[a] - px[b], ay = py[a] - py[b];
          const d = Math.max(1e-6, Math.sqrt(ax * ax + ay * ay));
          const f = (d * d) / k * attract;
          const ux = (ax / d) * f, uy = (ay / d) * f;
          dx[a] -= ux; dy[a] -= uy;
          dx[b] += ux; dy[b] += uy;
        }
        const cx0 = 0, cy0 = 0;
        for (let i = 0; i < n; i++) {
          dx[i] += (cx0 - px[i]) * gravity;
          dy[i] += (cy0 - py[i]) * gravity;
        }

        // ---- 4. 位移（不夹边界，只限步长）----
        for (let i = 0; i < n; i++) {
          const d = Math.max(1e-6, Math.sqrt(dx[i] * dx[i] + dy[i] * dy[i]));
          const step = Math.min(d, temp) / d;
          px[i] += dx[i] * step;
          py[i] += dy[i] * step;
        }
        temp = Math.max(0.0015, temp * (it < iters * 0.7 ? 0.985 : 0.94));
      }

      return g;
    },

    /** 应力布局：目标距离 = 图上最短跳数。
     *  能量 E = Σ w_ij (|x_i-x_j| - L_ij)²，沿梯度下降；w = 1/L² 让"隔十几跳的一对"不抢戏，
     *  重点保证 1~3 跳内的邻居被摆到真正挨着的距离上。 */
    _stress(g, px, py, opts) {
      const n = g.nodes.length;
      const { dist, maxD } = GraphBuilder.allPairsDist(g);
      const L = new Float32Array(n * n), W = new Float32Array(n * n);
      const ws = new Float64Array(n);
      const tp = opts.stressTargetPow || 1;    // 目标距离压缩指数：<1 时"隔得远的一对"没那么夸张，边更紧凑
      const wp = opts.stressWeightPow || 2;   // 权重衰减指数：越大越只顾"近处要挨着"
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
          if (i === j) continue;
          const d = dist[i * n + j];
          if (d <= 0 || d > maxD) continue;      // 不连通的一对不放进来
          const k2 = i * n + j;
          L[k2] = Math.pow(d, tp);
          const w = 1 / Math.pow(d, wp);
          W[k2] = w;
          ws[i] += w;
        }
      }

      const iters = opts.stressIters || (n <= 200 ? 240 : n <= 450 ? 160 : 80);
      let lr = opts.stressLr || 1.0;
      const dx = new Float64Array(n), dy = new Float64Array(n);

      for (let it = 0; it < iters; it++) {
        dx.fill(0); dy.fill(0);
        for (let i = 0; i < n; i++) {
          const base = i * n;
          for (let j = i + 1; j < n; j++) {
            const w = W[base + j];
            if (!w) continue;
            const target = L[base + j];
            let ax = px[i] - px[j], ay = py[i] - py[j];
            let d = Math.sqrt(ax * ax + ay * ay);
            if (d < 1e-9) {
              ax = ((i * 31 + j) % 7 - 3) * 1e-3 + 1e-4;
              ay = ((i * 17 + j) % 5 - 2) * 1e-3 + 1e-4;
              d = Math.sqrt(ax * ax + ay * ay);
            }
            const f = (w * (d - target)) / d;       // 远了就拉近，近了就推开
            dx[i] -= ax * f; dy[i] -= ay * f;
            dx[j] += ax * f; dy[j] += ay * f;
          }
        }
        const step = lr / 1.0;
        for (let i = 0; i < n; i++) {
          const s = step / Math.max(1, ws[i]);      // 按该点的权重和归一，步长才稳定
          px[i] += dx[i] * s;
          py[i] += dy[i] * s;
        }
        lr *= 0.996;
      }
      return g;
    },

    /** 全点对最短跳数（BFS）；返回扁平 Int16Array 与最大有限距离 */
    allPairsDist(g) {
      const n = g.nodes.length;
      const dist = new Int16Array(n * n).fill(-1);
      let maxD = 0;
      const queue = new Int32Array(n);
      for (let s = 0; s < n; s++) {
        const row = s * n;
        dist[row + s] = 0;
        let head = 0, tail = 0;
        queue[tail++] = s;
        while (head < tail) {
          const v = queue[head++];
          const dv = dist[row + v];
          const nb = g.adj[v];
          for (let t = 0; t < nb.length; t++) {
            const w = nb[t];
            if (dist[row + w] === -1) {
              dist[row + w] = dv + 1;
              if (dv + 1 > maxD) maxD = dv + 1;
              queue[tail++] = w;
            }
          }
        }
      }
      return { dist, maxD };
    },

    /** BFS 顺序：同一连通块的点编号连在一起，初始摆圆时就不会把邻居拆散 */
    bfsOrder(g) {
      const n = g.nodes.length;
      const seen = new Uint8Array(n);
      const order = [];
      for (let s = 0; s < n; s++) {
        if (seen[s]) continue;
        const queue = [s];
        seen[s] = 1;
        for (let qi = 0; qi < queue.length; qi++) {
          const v = queue[qi];
          order.push(v);
          const nb = g.adj[v];
          for (let j = 0; j < nb.length; j++) {
            const w = nb[j];
            if (!seen[w]) { seen[w] = 1; queue.push(w); }
          }
        }
      }
      return order;
    },

    /** 把距离小于 minD 的点对推开（两两比较；大图自动少做几轮压住耗时） */
    separate(px, py, n, minD, rounds) {
      if (n < 2 || minD <= 0) return;
      if (n > 700) rounds = Math.min(rounds, 4);
      const md2 = minD * minD;
      for (let r = 0; r < rounds; r++) {
        let moved = 0;
        for (let i = 0; i < n; i++) {
          for (let j = i + 1; j < n; j++) {   // 小图直接全配对；调用方保证 n 不会太大
            let ax = px[i] - px[j], ay = py[i] - py[j];
            let d2 = ax * ax + ay * ay;
            if (d2 >= md2) continue;
            if (d2 < 1e-12) { ax = ((i * 37 + j) % 11 - 5) * 1e-3 + 1e-4; ay = ((i * 17 + j) % 13 - 6) * 1e-3 + 1e-4; d2 = ax * ax + ay * ay; }
            const d = Math.sqrt(d2);
            const push = (minD - d) / d * 0.5;
            px[i] += ax * push; py[i] += ay * push;
            px[j] -= ax * push; py[j] -= ay * push;
            moved++;
          }
        }
        if (!moved) break;
      }
    },

    /** 就地等比缩放到 0..1 并居中（不改 nodes，只改内部坐标数组） */
    unitize(px, py, n) {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (let i = 0; i < n; i++) {
        if (px[i] < minX) minX = px[i]; if (px[i] > maxX) maxX = px[i];
        if (py[i] < minY) minY = py[i]; if (py[i] > maxY) maxY = py[i];
      }
      const span = Math.max(1e-6, Math.max(maxX - minX, maxY - minY));
      for (let i = 0; i < n; i++) {
        px[i] = (px[i] - minX) / span;
        py[i] = (py[i] - minY) / span;
      }
    },

    /** 等比缩放到 0..1 并居中 */
    normalize(px, py, n, nodes) {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (let i = 0; i < n; i++) {
        if (px[i] < minX) minX = px[i]; if (px[i] > maxX) maxX = px[i];
        if (py[i] < minY) minY = py[i]; if (py[i] > maxY) maxY = py[i];
      }
      const span = Math.max(1e-6, Math.max(maxX - minX, maxY - minY));
      const ox = ((maxX - minX) < span) ? (span - (maxX - minX)) / 2 : 0;
      const oy = ((maxY - minY) < span) ? (span - (maxY - minY)) / 2 : 0;
      for (let i = 0; i < n; i++) {
        nodes[i].x = (px[i] - minX) / span + ox / span;
        nodes[i].y = (py[i] - minY) / span + oy / span;
      }
    },

    /** 文本 → Graph（带友好的错误信息） */
    parseText(text) {
      let obj;
      try {
        obj = JSON.parse(text);
      } catch (e) {
        throw new Error('不是合法 JSON：' + e.message);
      }
      return GraphBuilder.fromJSON(obj);
    },

    /** 把当前图导出成"标准地图对象"（存档 / 另存地图都用它）。
     *  关键：坐标、地形 0/1、边全部带上，读回来不用重新布局，形状一模一样。 */
    toObject(g) {
      const obj = {
        format: 'tugraph/1',
        name: g.meta.name || 'map',
        type: g.meta.type,
        diagonal: true
      };
      if (g.meta.type === 'grid' && g.meta.width) {
        obj.width = g.meta.width;
        obj.height = g.meta.height;
        if (g.meta.terrain && g.cells) {
          // 带山的网格：把 cells 还原成 0/1 行（0 = 山）
          const w = g.meta.width, h = g.meta.height, rows = [];
          for (let y = 0; y < h; y++) {
            let s = '';
            for (let x = 0; x < w; x++) s += g.cells[y * w + x] >= 0 ? '1' : '0';
            rows.push(s);
          }
          obj.terrain = rows;
        } else {
          obj.nodes = g.nodes.map(n => ({ id: n.id, x: n.x, y: n.y }));
          obj.edges = g.edges;
        }
      } else {
        obj.nodes = g.nodes.map(n => ({ id: n.id, x: n.x, y: n.y }));
        obj.edges = g.edges;
      }
      return obj;
    },

    /** 把当前图导出成标准地图文件文本 */
    toJSON(g) {
      return JSON.stringify(GraphBuilder.toObject(g), null, 1);
    }
  };

  global.Graph = Graph;
  global.GraphBuilder = GraphBuilder;
})(typeof window !== 'undefined' ? window : globalThis);