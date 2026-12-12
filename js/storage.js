window.SJ = window.SJ || {};

window.SJ.Storage = {
  KEYS: {
    SETTINGS: 'sj_settings_v2',
    CUSTOM_TEXTS: 'sj_custom_texts_v2',
    HISTORY: 'sj_history_v2',
    BOOKMARKS: 'sj_bookmarks_v2',
    VOICE: 'selectedVoice'
  },

  DEFAULTS: {
    bpm: 180,
    beatProfileId: 'classic',
    volume: 0.85,
    accentMode: 4, // 4 = 4/4, 2 = 2/4, 1 = equal
    textId: 'xinjing',
    timerMinutes: 15, // 預設 15 分鐘（0 表示不限時）
    beatsPerChar: 1, // 1, 2, 4
    scriptureOffsetMs: -200, // 負值 = 字比節拍提早跳動 (ms)
    fontSize: 'xl', // sm, md, lg, xl
    ttsEnabled: true,
    ttsIntervalSec: 60,
    milestoneAnnounce: true, // 階段語音報時
    theme: 'paper' // dark | paper | bamboo | sandalwood | sakura | ocean
  },

  loadSettings() {
    try {
      const raw = localStorage.getItem(this.KEYS.SETTINGS);
      if (!raw) {
        // 相容舊版 beatProfile
        const legacyBeat = localStorage.getItem('beatProfile');
        return {
          ...this.DEFAULTS,
          ...(legacyBeat ? { beatProfileId: legacyBeat } : {})
        };
      }
      return { ...this.DEFAULTS, ...JSON.parse(raw) };
    } catch (e) {
      return { ...this.DEFAULTS };
    }
  },

  saveSettings(settings) {
    try {
      localStorage.setItem(this.KEYS.SETTINGS, JSON.stringify(settings));
    } catch (e) { /* ignore quota errors */ }
  },

  loadCustomTexts() {
    try {
      const raw = localStorage.getItem(this.KEYS.CUSTOM_TEXTS);
      return raw ? JSON.parse(raw) : [];
    } catch (e) {
      return [];
    }
  },

  saveCustomTexts(list) {
    try {
      localStorage.setItem(this.KEYS.CUSTOM_TEXTS, JSON.stringify(list));
    } catch (e) { /* ignore */ }
  },

  loadHistory() {
    try {
      const raw = localStorage.getItem(this.KEYS.HISTORY);
      return raw ? JSON.parse(raw) : [];
    } catch (e) {
      return [];
    }
  },

  addHistory(entry) {
    try {
      const list = this.loadHistory();
      list.unshift(entry);
      const trimmed = list.slice(0, 50);
      localStorage.setItem(this.KEYS.HISTORY, JSON.stringify(trimmed));
      return trimmed;
    } catch (e) {
      return [];
    }
  },

  clearHistory() {
    try {
      localStorage.removeItem(this.KEYS.HISTORY);
    } catch (e) { /* ignore */ }
  },

  loadBookmarks() {
    try {
      const raw = localStorage.getItem(this.KEYS.BOOKMARKS);
      return raw ? JSON.parse(raw) : {};
    } catch (e) {
      return {};
    }
  },

  saveBookmark(textId, lineIndex, charIndex) {
    if (!textId || textId === 'none') return;
    try {
      const map = this.loadBookmarks();
      map[textId] = { lineIndex, charIndex, updatedAt: Date.now() };
      localStorage.setItem(this.KEYS.BOOKMARKS, JSON.stringify(map));
    } catch (e) { /* ignore */ }
  },

  clearBookmark(textId) {
    if (!textId) return;
    try {
      const map = this.loadBookmarks();
      delete map[textId];
      localStorage.setItem(this.KEYS.BOOKMARKS, JSON.stringify(map));
    } catch (e) { /* ignore */ }
  }
};
