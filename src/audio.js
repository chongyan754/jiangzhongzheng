/* ============================================================
 * audio.js —— 音效播放器
 * 用 new Audio() + cloneNode 实现"同一音效可以叠着响"。
 * 音效文件在 sfx/ 目录，file:// 双击打开也能正常播放。
 * ============================================================ */
(function (global) {
  'use strict';

  const FILES = {
    select: 'sfx/Select.wav',        // 选中任意小兵
    undo: 'sfx/Undo.wav',            // 撤回
    down: 'sfx/Down.wav',            // 招募 / 调遣抵达
    kill1: 'sfx/Kill1.wav',          // 3 级兵阵亡
    kill2: 'sfx/Kill2.wav',          // 1 级兵阵亡
    kill3: 'sfx/Kill3.wav',          // 2 级兵阵亡
    killVillage: 'sfx/KillVillage.wav', // 仓库被占领
    buyCastle: 'sfx/BuyCastle.wav',   // 建成堡垒
    killCastle: 'sfx/KillCastle.wav'  // 堡垒被摧毁
  };

  const SFX = {
    muted: false,
    volume: 0.6,
    cache: {},

    init() {
      for (const k in FILES) {
        if (!Object.prototype.hasOwnProperty.call(FILES, k)) continue;
        try {
          const a = new global.Audio(FILES[k]);
          a.preload = 'auto';
          this.cache[k] = a;
        } catch (e) { /* 环境不支持音频就静默跳过 */ }
      }
    },

    play(name) {
      if (this.muted) return;
      const base = this.cache[name];
      if (!base) return;
      try {
        const a = base.cloneNode(true);
        a.volume = this.volume;
        const p = a.play();
        if (p && p.catch) p.catch(() => {});   // 浏览器拦截自动播放时忽略
      } catch (e) { /* ignore */ }
    },

    toggle() {
      this.muted = !this.muted;
      return this.muted;
    },

    /** 按小兵等级选阵亡音效：1→Kill2，2→Kill3，3、4→Kill1 */
    killByLevel(level) {
      if (level >= 3) this.play('kill1');
      else if (level === 2) this.play('kill3');
      else this.play('kill2');
    }
  };

  global.SFX = SFX;
})(typeof window !== 'undefined' ? window : globalThis);