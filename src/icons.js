/* ============================================================
 * icons.js —— 图标主题（网格模式 / 节点模式共用一套）
 *
 * 两套主题，只影响"画出来的东西"，不影响任何规则：
 *   weapon（默认）：兵刃系 —— 🗡️ 🛡️ ⚔️ 👑 / ☠️ / ⛰️ / 🗿
 *   face           ：表情系 —— 🤓 😋 😅 😡 / 😇 / ⛰️ / 💩
 *
 * 用法：
 *   ICONS.soldier(3)  → 当前主题的三级兵图标
 *   ICONS.fortress    → 堡垒
 *   ICONS.toggle()    → 切到下一套，返回新主题名
 *   ICONS.set('face') → 指定主题（名字不对返回 false）
 *
 * 状态只存内存，刷新即回到默认。
 * ============================================================ */
(function (global) {
  'use strict';

  const THEMES = {
    weapon: {
      label: '兵刃',
      badge: '🗿',
      SOLDIER: { 1: '🗡️', 2: '🛡️', 3: '⚔️', 4: '👑' },
      GRAVE: '☠️',
      MOUNTAIN: '⛰️',
      FORTRESS: '🗿'
    },
    face: {
      label: '表情',
      badge: '💩',
      SOLDIER: { 1: '🤓', 2: '😋', 3: '😅', 4: '😡' },
      GRAVE: '😇',
      MOUNTAIN: '⛰️',
      FORTRESS: '💩'
    }
  };

  const api = {
    THEMES,
    order: ['weapon', 'face'],
    theme: 'weapon',

    get() { return THEMES[api.theme]; },
    get name() { return api.theme; },
    get label() { return THEMES[api.theme].label; },
    get badge() { return THEMES[api.theme].badge; },
    soldier(level) {
      const t = THEMES[api.theme];
      return t.SOLDIER[level] || t.SOLDIER[1];
    },
    get grave() { return THEMES[api.theme].GRAVE; },
    get mountain() { return THEMES[api.theme].MOUNTAIN; },
    get fortress() { return THEMES[api.theme].FORTRESS; },

    set(name) {
      if (!THEMES[name]) return false;
      api.theme = name;
      return true;
    },
    toggle() {
      const i = api.order.indexOf(api.theme);
      api.theme = api.order[(i + 1) % api.order.length];
      return api.theme;
    }
  };

  global.ICONS = api;
})(typeof window !== 'undefined' ? window : globalThis);