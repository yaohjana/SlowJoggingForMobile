window.SJ = window.SJ || {};

(function () {
  const { PRESETS, THEMES, PROGRAMS, BEAT_PROFILES, PHRASES, TEXTS, TEXT_OPTIONS, Storage, AudioEngine, TTS } = window.SJ;

  const WakeLock = {
    sentinel: null,
    async enable() {
      if (!('wakeLock' in navigator)) return;
      try {
        if (this.sentinel) return;
        this.sentinel = await navigator.wakeLock.request('screen');
        this.sentinel.addEventListener('release', () => {
          this.sentinel = null;
        });
      } catch (e) { /* ignore unsupported/permission errors */ }
    },
    async disable() {
      if (!this.sentinel) return;
      try {
        await this.sentinel.release();
      } catch (e) { /* ignore */ }
      this.sentinel = null;
    }
  };

  const escapeHtml = (str) =>
    String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const formatTime = (totalSec) => {
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  };

  const App = {
    settings: null,
    customTexts: [],
    isRunning: false,
    hasStartedSession: false,
    beatCount: 0,
    elapsedSeconds: 0,
    sessionTickId: null,
    visualQueue: [],
    scriptureQueue: [],
    toastTimer: null,

    // 經文狀態
    textLines: [],
    currentLineIndex: 0,
    currentCharIndex: 0,
    scriptureBeatAccumulator: 0,
    scriptureRounds: 0,

    // 計時器與三段課表狀態
    timerEnabled: false,
    timerDurationMin: null,
    timerRemainingSec: 0,
    activeProgram: null,
    activePhaseIndex: 0,
    phaseElapsedSec: 0,

    // 防誤觸鎖定狀態
    screenLocked: false,
    unlockRafId: null,
    unlockStartTime: 0,

    // PWA 安裝提示
    deferredInstallPrompt: null,

    // 鼓勵語
    currentEncouragement: PHRASES[Math.floor(Math.random() * PHRASES.length)],

    init() {
      this.settings = Storage.loadSettings();
      this.customTexts = Storage.loadCustomTexts();

      // 綁定 AudioEngine 回呼
      AudioEngine.setVolume(this.settings.volume);
      AudioEngine.setAccentMode(this.settings.accentMode);
      AudioEngine.getBpm = () => this.settings.bpm;
      AudioEngine.getLeadTimeSec = () => {
        const ms = Number(this.settings.scriptureOffsetMs) || 0;
        return ms < 0 ? Math.abs(ms) / 1000 : 0;
      };
      AudioEngine.getBeatProfile = () => this.getBeatProfile();
      AudioEngine.getBeatCount = () => this.beatCount;
      AudioEngine.incrementBeatCount = () => { this.beatCount++; };
      AudioEngine.onBeatScheduled = (time, count) => {
        this.visualQueue.push({ time, count });
        const offsetSec = (Number(this.settings.scriptureOffsetMs) || 0) / 1000;
        this.scriptureQueue.push({ time: time + offsetSec, count });
      };

      // 初始化 TTS
      TTS.onVoicesLoaded = () => this.renderVoiceList();
      TTS.onEncouragement = (msg) => this.handleEncouragement(msg);
      TTS.init(this.settings.ttsEnabled, this.settings.ttsIntervalSec);

      // 套用初始設定到 UI
      this.applyTheme(this.settings.theme);
      this.applyThemeByBpm(this.settings.bpm);
      this.applyFontSize(this.settings.fontSize);
      if (this.settings.timerMinutes > 0) {
        this.timerEnabled = true;
        this.timerDurationMin = this.settings.timerMinutes;
        this.timerRemainingSec = this.settings.timerMinutes * 60;
      }
      this.selectText(this.settings.textId, { persist: false, silentResume: true });
      this.updateAllChips();
      this.updateMetricsUI();
      this.updateEncouragementUI();

      // 綁定全域事件（僅綁定一次，避免重複註冊）
      this.bindEvents();
      this.bindUnlockHold();
      this.initInstallPrompt();

      // 註冊 Service Worker (僅限 http/https)
      if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
        navigator.serviceWorker.register('./sw.js').catch(() => {});
      }

      // 啟動視覺動畫迴圈
      requestAnimationFrame(this.drawLoop.bind(this));
    },

    bindEvents() {
      // 舞台點擊切換專注模式（僅執行中或有經書時）
      document.getElementById('stageContent').addEventListener('click', () => {
        if (this.isRunning) this.toggleShowcase(true);
      });

      // Modal 背景點擊關閉（一次性綁定所有 .modal）
      document.querySelectorAll('.modal').forEach((modal) => {
        modal.addEventListener('click', (e) => {
          if (e.target === modal) modal.classList.remove('show');
        });
      });

      // 鍵盤快捷鍵（桌面端體驗）
      document.addEventListener('keydown', (e) => {
        const tag = (e.target && e.target.tagName) || '';
        if (tag === 'INPUT' || tag === 'TEXTAREA') return;
        if (this.screenLocked) return;

        if (e.key === 'Escape') {
          if (document.body.classList.contains('showcase')) {
            this.toggleShowcase(false);
          } else {
            this.closeAllModals();
          }
        } else if (e.code === 'Space') {
          const anyModalOpen = document.querySelector('.modal.show');
          if (!anyModalOpen) {
            e.preventDefault();
            this.toggle();
          }
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          this.adjustBpm(e.shiftKey ? 5 : 1);
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          this.adjustBpm(e.shiftKey ? -5 : -1);
        }
      });

      // 切背景再回來時自動重新申請 WakeLock
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && this.isRunning) {
          WakeLock.enable();
        }
      });
    },

    initInstallPrompt() {
      const btn = document.getElementById('btnInstall');
      if (!btn) return;

      const isStandalone =
        window.matchMedia('(display-mode: standalone)').matches ||
        window.navigator.standalone === true;

      if (isStandalone) {
        btn.classList.add('hidden');
        return;
      }

      window.addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault();
        this.deferredInstallPrompt = e;
      });

      window.addEventListener('appinstalled', () => {
        this.deferredInstallPrompt = null;
        btn.classList.add('hidden');
        this.showToast('🎉 已安裝到桌面，可當成 App 使用！');
      });
    },

    async handleInstallClick() {
      if (this.deferredInstallPrompt) {
        this.deferredInstallPrompt.prompt();
        try {
          const { outcome } = await this.deferredInstallPrompt.userChoice;
          if (outcome === 'accepted') {
            this.deferredInstallPrompt = null;
          }
        } catch (e) { /* ignore */ }
      } else {
        this.openModal('installModal');
      }
    },

    saveSettings() {
      Storage.saveSettings(this.settings);
    },

    showToast(msg) {
      const el = document.getElementById('toast');
      if (!el) return;
      el.textContent = msg;
      el.classList.add('show');
      clearTimeout(this.toastTimer);
      this.toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
    },

    // --- Modal 控制 ---
    openModal(id) {
      const modal = document.getElementById(id);
      if (!modal) return;
      if (id === 'bpmModal') this.renderBpmModal();
      if (id === 'textModal') this.renderTextModal();
      if (id === 'beatModal') this.renderBeatModal();
      if (id === 'voiceModal') this.renderVoiceModal();
      if (id === 'timerModal') this.renderTimerModal();
      if (id === 'historyModal') this.renderHistoryModal();
      if (id === 'themeModal') this.renderThemeModal();
      modal.classList.add('show');
    },

    closeModal(id) {
      const modal = document.getElementById(id);
      if (modal) modal.classList.remove('show');
    },

    closeAllModals() {
      document.querySelectorAll('.modal.show').forEach((m) => m.classList.remove('show'));
    },

    // --- 主題（6 套配色）與步頻 ---
    getCurrentTheme() {
      return THEMES.find((t) => t.id === this.settings.theme) || THEMES[0];
    },

    applyTheme(themeId) {
      const theme = THEMES.find((t) => t.id === themeId) || THEMES[0];
      THEMES.forEach((t) => document.body.classList.remove(`theme-${t.id}`));
      document.body.classList.remove('theme-light');

      if (theme.id !== 'dark') {
        document.body.classList.add(`theme-${theme.id}`);
      }
      if (theme.isLight) {
        document.body.classList.add('theme-light');
      }

      const btnText = document.getElementById('btnThemeText');
      if (btnText) btnText.textContent = theme.name.slice(0, 2);

      const metaTheme = document.querySelector('meta[name="theme-color"]');
      if (metaTheme) metaTheme.setAttribute('content', theme.themeColor);
    },

    selectTheme(themeId) {
      const theme = THEMES.find((t) => t.id === themeId);
      if (!theme) return;
      this.settings.theme = theme.id;
      this.saveSettings();
      this.applyTheme(theme.id);
      this.applyThemeByBpm(this.settings.bpm);
      this.renderThemeModal();
      this.showToast(`已切換配色：${theme.name}`);
    },

    renderThemeModal() {
      const grid = document.getElementById('themeGrid');
      if (!grid) return;
      const currId = this.getCurrentTheme().id;
      grid.innerHTML = THEMES.map((t) => {
        const isSel = t.id === currId;
        const [bg, card, accent] = t.preview;
        return `
          <button class="theme-card ${isSel ? 'selected' : ''}" data-theme="${t.id}">
            <div class="theme-swatch-bar" style="background:${bg}">
              <span class="theme-swatch-pill" style="background:${card}"></span>
              <span class="theme-swatch-dot" style="background:${accent}"></span>
            </div>
            <div class="theme-card-name">
              <span>${escapeHtml(t.name)}</span>
              ${isSel ? '<span style="color:var(--primary)">✓</span>' : ''}
            </div>
            <div class="theme-card-desc">${escapeHtml(t.desc)}</div>
          </button>
        `;
      }).join('');

      grid.querySelectorAll('[data-theme]').forEach((btn) => {
        btn.addEventListener('click', () => this.selectTheme(btn.dataset.theme));
      });
    },

    applyThemeByBpm(bpm) {
      const theme = this.getCurrentTheme();
      if (!theme.followBpm && theme.accent) {
        document.documentElement.style.setProperty('--primary', theme.accent);
        document.documentElement.style.setProperty('--primary-glow', theme.glow || 'rgba(78, 161, 255, 0.32)');
        document.documentElement.style.setProperty('--primary-soft', `color-mix(in srgb, ${theme.accent} 16%, transparent)`);
        return;
      }

      let closest = PRESETS[3];
      let minDiff = Infinity;
      for (const p of PRESETS) {
        const diff = Math.abs(p.bpm - bpm);
        if (diff < minDiff) {
          minDiff = diff;
          closest = p;
        }
      }
      const primaryColor = theme.isLight ? (closest.lightColor || closest.color) : closest.color;
      document.documentElement.style.setProperty('--primary', primaryColor);
      document.documentElement.style.setProperty('--primary-glow', closest.glow);
      document.documentElement.style.setProperty('--primary-soft', `color-mix(in srgb, ${primaryColor} 15%, transparent)`);
    },

    setBpm(newBpm, { announce = false } = {}) {
      const clamped = Math.max(30, Math.min(300, Math.round(Number(newBpm) || 180)));
      this.settings.bpm = clamped;
      this.saveSettings();
      this.applyThemeByBpm(clamped);
      this.updateAllChips();
      this.updateMetricsUI();
      this.syncBpmModalUI();
      if (announce && this.isRunning) {
        TTS.speak(`步頻調整為 ${clamped}`);
      }
    },

    adjustBpm(delta) {
      this.setBpm(this.settings.bpm + delta);
    },

    setAccentMode(mode) {
      this.settings.accentMode = mode;
      AudioEngine.setAccentMode(mode);
      this.saveSettings();
      this.syncBeatModalSettings();
      if (!this.isRunning) {
        AudioEngine.preview(this.getBeatProfile());
      }
    },

    renderBpmModal() {
      const grid = document.getElementById('bpmPresetList');
      if (grid) {
        grid.innerHTML = PRESETS.map((p) => `
          <button class="bpm-card ${this.settings.bpm === p.bpm ? 'active' : ''}"
                  style="--card-color:${p.color}"
                  data-bpm="${p.bpm}">
            <span class="bpm-card-val">${p.bpm}</span>
            <span class="bpm-card-name">${p.name}</span>
          </button>
        `).join('');
        grid.querySelectorAll('.bpm-card').forEach((btn) => {
          btn.addEventListener('click', () => {
            this.setBpm(Number(btn.dataset.bpm), { announce: true });
            this.closeModal('bpmModal');
          });
        });
      }
      this.syncBpmModalUI();
    },

    syncBpmModalUI() {
      const val = document.getElementById('bpmManualValue');
      const slider = document.getElementById('bpmSlider');
      if (val) val.textContent = `${this.settings.bpm} BPM`;
      if (slider) slider.value = Math.max(60, Math.min(240, this.settings.bpm));
      document.querySelectorAll('#bpmPresetList .bpm-card').forEach((btn) => {
        btn.classList.toggle('active', Number(btn.dataset.bpm) === this.settings.bpm);
      });
    },

    // --- 節拍音色與音量 ---
    getBeatProfile() {
      return BEAT_PROFILES.find((p) => p.id === this.settings.beatProfileId) || BEAT_PROFILES[0];
    },

    selectBeatProfile(id, { preview = true } = {}) {
      const profile = BEAT_PROFILES.find((p) => p.id === id);
      if (!profile) return;
      this.settings.beatProfileId = id;
      this.saveSettings();
      this.updateAllChips();
      this.renderBeatModal();
      if (preview && !this.isRunning) {
        AudioEngine.preview(profile);
      }
    },

    setVolume(pct) {
      const vol = Math.max(0, Math.min(100, Number(pct))) / 100;
      this.settings.volume = vol;
      AudioEngine.setVolume(vol);
      this.saveSettings();
      const label = document.getElementById('volumePercent');
      if (label) label.textContent = `${Math.round(vol * 100)}%`;
    },

    syncBeatModalSettings() {
      const slider = document.getElementById('volumeSlider');
      const label = document.getElementById('volumePercent');
      if (slider) slider.value = Math.round(this.settings.volume * 100);
      if (label) label.textContent = `${Math.round(this.settings.volume * 100)}%`;
      document.querySelectorAll('#accentSegmented .seg-btn').forEach((btn) => {
        btn.classList.toggle('active', Number(btn.dataset.accent) === this.settings.accentMode);
      });
    },

    renderBeatModal() {
      this.syncBeatModalSettings();

      const list = document.getElementById('beatList');
      if (!list) return;
      list.innerHTML = '';
      BEAT_PROFILES.forEach((profile) => {
        const item = document.createElement('div');
        const isSelected = profile.id === this.settings.beatProfileId;
        item.className = `option-item ${isSelected ? 'selected' : ''}`;
        item.innerHTML = `
          <div class="option-item-main">
            <div class="option-item-name">${escapeHtml(profile.label)}</div>
            <div class="option-item-desc">${escapeHtml(profile.desc)}</div>
          </div>
          <div class="option-item-right">
            <span class="option-check">✓</span>
          </div>
        `;
        item.addEventListener('click', () => {
          this.selectBeatProfile(profile.id, { preview: true });
        });
        list.appendChild(item);
      });
    },

    // --- 經書與自訂經文 ---
    getAllTextOptions() {
      const customOpts = this.customTexts.map((ct) => ({
        id: ct.id,
        label: ct.label,
        desc: `自訂經文 · ${ct.content.length} 字`,
        isCustom: true
      }));
      return [TEXT_OPTIONS[0], ...customOpts, ...TEXT_OPTIONS.slice(1)];
    },

    getTextContent(textId) {
      if (!textId || textId === 'none') return null;
      if (TEXTS[textId]) return TEXTS[textId];
      const custom = this.customTexts.find((c) => c.id === textId);
      return custom ? custom.content : null;
    },

    getTextLabel(textId) {
      if (!textId || textId === 'none') return '無經書';
      const opt = this.getAllTextOptions().find((o) => o.id === textId);
      return opt ? opt.label : '無經書';
    },

    selectText(textId, { persist = true, silentResume = false } = {}) {
      // 切換前先保存原經文斷點
      if (this.settings.textId && this.settings.textId !== 'none' && this.currentLineIndex > 0) {
        Storage.saveBookmark(this.settings.textId, this.currentLineIndex, Math.max(0, this.currentCharIndex - 1));
      }

      const content = this.getTextContent(textId);
      const validId = content ? textId : 'none';
      this.settings.textId = validId;
      if (persist) this.saveSettings();

      const textDisplay = document.getElementById('textDisplay');
      const zenVisual = document.getElementById('zenVisual');
      const progressWrap = document.getElementById('scriptureProgressWrap');
      const stagePillText = document.getElementById('stagePillText');
      const roundBadge = document.getElementById('roundBadge');

      this.scriptureRounds = 0;
      this.scriptureBeatAccumulator = 0;
      if (roundBadge) roundBadge.classList.add('hidden');

      if (!content) {
        this.textLines = [];
        this.currentLineIndex = 0;
        this.currentCharIndex = 0;
        textDisplay.classList.add('hidden');
        zenVisual.classList.remove('hidden');
        progressWrap.classList.add('hidden');
        if (stagePillText) stagePillText.textContent = '純節拍模式';
        this.updateAllChips();
        return;
      }

      this.textLines = this.paginateText(content);

      // 嘗試從斷點續讀
      const bookmarks = Storage.loadBookmarks();
      const saved = bookmarks[validId];
      if (saved && saved.lineIndex > 0 && saved.lineIndex < this.textLines.length) {
        this.currentLineIndex = saved.lineIndex;
        this.currentCharIndex = Math.min(saved.charIndex || 0, Math.max(0, this.textLines[saved.lineIndex].length - 1));
        if (!silentResume) {
          this.showToast(`接續上次進度：第 ${this.currentLineIndex + 1} 句`);
        }
      } else {
        this.currentLineIndex = 0;
        this.currentCharIndex = 0;
      }

      zenVisual.classList.add('hidden');
      textDisplay.classList.remove('hidden');
      progressWrap.classList.remove('hidden');
      if (stagePillText) stagePillText.textContent = this.getTextLabel(validId);

      this.renderTextLines();
      this.updateAllChips();
    },

    resetCurrentScripture() {
      if (!this.settings.textId || this.settings.textId === 'none') return;
      this.currentLineIndex = 0;
      this.currentCharIndex = 0;
      this.scriptureBeatAccumulator = 0;
      Storage.clearBookmark(this.settings.textId);
      this.renderTextLines();
      this.showToast('已重設回第 1 句');
    },

    paginateText(text) {
      const MAX_CHARS = 16;
      const lines = [];
      const paragraphs = text.split(/\r?\n/).map((p) => p.trim()).filter(Boolean);

      paragraphs.forEach((para) => {
        let buffer = '';
        for (let i = 0; i < para.length; i++) {
          const ch = para[i];
          buffer += ch;
          const isPunct = /[，。、；：！？．?!,.;:]/.test(ch);
          if ((isPunct && buffer.length >= 6) || buffer.length >= MAX_CHARS) {
            if (buffer.trim()) lines.push(buffer.trim());
            buffer = '';
          }
        }
        if (buffer.trim()) lines.push(buffer.trim());
      });

      return lines.length > 0 ? lines : [text.trim()];
    },

    isPunctuation(char) {
      return /[，。、；：！？「」『』（）【】《》〈〉…—～•‧\s.,!?;:()\[\]"'\-]/.test(char);
    },

    getNextNonPunctuationIndex(line, startIndex) {
      for (let i = startIndex; i < line.length; i++) {
        if (!this.isPunctuation(line[i])) return i;
      }
      return -1;
    },

    renderTextLines() {
      const container = document.getElementById('textLinesContainer');
      if (!container || this.textLines.length === 0) return;

      const prevIdx = this.currentLineIndex > 0 ? this.currentLineIndex - 1 : null;
      const currIdx = this.currentLineIndex;
      const nextIdx = this.currentLineIndex < this.textLines.length - 1 ? this.currentLineIndex + 1 : null;

      let html = '';
      html += prevIdx !== null
        ? `<div class="text-line prev">${this.renderLineChars(this.textLines[prevIdx], -1, true)}</div>`
        : `<div class="text-line prev" style="opacity:0">&nbsp;</div>`;

      html += `<div class="text-line current">${this.renderLineChars(this.textLines[currIdx], this.currentCharIndex, false)}</div>`;

      html += nextIdx !== null
        ? `<div class="text-line next">${this.renderLineChars(this.textLines[nextIdx], -1, false)}</div>`
        : `<div class="text-line next" style="opacity:0">&nbsp;</div>`;

      container.innerHTML = html;

      // 更新進度條與重頭按鈕
      const total = this.textLines.length;
      const pct = Math.min(100, Math.round(((currIdx + 1) / total) * 100));
      const fill = document.getElementById('progressFill');
      const label = document.getElementById('progressLabel');
      const resetBtn = document.getElementById('btnResetBookmark');
      if (fill) fill.style.width = `${pct}%`;
      if (label) label.textContent = `${currIdx + 1} / ${total} 句 (${pct}%)`;
      if (resetBtn) resetBtn.classList.toggle('hidden', currIdx === 0);
    },

    renderLineChars(line, highlightIdx, allRead) {
      if (!line) return '';
      let html = '';
      for (let i = 0; i < line.length; i++) {
        const ch = line[i] === ' ' ? '&nbsp;' : escapeHtml(line[i]);
        let cls = 'text-char';
        if (highlightIdx >= 0) {
          if (i === highlightIdx) cls += ' highlight';
          else if (i < highlightIdx) cls += ' read';
        } else if (allRead) {
          cls += ' read';
        }
        html += `<span class="${cls}">${ch}</span>`;
      }
      return html;
    },

    advanceScripture() {
      if (this.settings.textId === 'none' || this.textLines.length === 0) return;

      this.scriptureBeatAccumulator++;
      if (this.scriptureBeatAccumulator < this.settings.beatsPerChar) return;
      this.scriptureBeatAccumulator = 0;

      if (this.currentLineIndex >= this.textLines.length) {
        this.currentLineIndex = 0;
        this.currentCharIndex = 0;
      }

      let currentLine = this.textLines[this.currentLineIndex];
      let nextIdx = this.getNextNonPunctuationIndex(currentLine, this.currentCharIndex);

      if (nextIdx === -1) {
        const nextLineIdx = this.currentLineIndex + 1;
        if (nextLineIdx >= this.textLines.length) {
          // 完成一遍經文！
          this.currentLineIndex = 0;
          this.scriptureRounds++;
          Storage.clearBookmark(this.settings.textId);
          AudioEngine.playChime('bowl');
          this.updateRoundBadge();
          this.showToast(`✨ 已圓滿第 ${this.scriptureRounds} 遍《${this.getTextLabel(this.settings.textId)}》`);
        } else {
          this.currentLineIndex = nextLineIdx;
          Storage.saveBookmark(this.settings.textId, this.currentLineIndex, 0);
        }
        currentLine = this.textLines[this.currentLineIndex];
        const firstIdx = this.getNextNonPunctuationIndex(currentLine, 0);
        this.currentCharIndex = firstIdx === -1 ? 0 : firstIdx;
      } else {
        this.currentCharIndex = nextIdx;
      }

      this.renderTextLines();
      this.currentCharIndex++;
    },

    updateRoundBadge() {
      const badge = document.getElementById('roundBadge');
      if (!badge) return;
      if (this.scriptureRounds > 0) {
        badge.textContent = `已圓滿 ${this.scriptureRounds} 遍`;
        badge.classList.remove('hidden');
      } else {
        badge.classList.add('hidden');
      }
    },

    setBeatsPerChar(n) {
      this.settings.beatsPerChar = n;
      this.scriptureBeatAccumulator = 0;
      this.saveSettings();
      this.syncTextModalSettings();
    },

    setScriptureOffset(ms) {
      const clamped = Math.max(-800, Math.min(800, Math.round(Number(ms) || 0)));
      this.settings.scriptureOffsetMs = clamped;
      this.saveSettings();
      this.syncTextModalSettings();
    },

    resetScriptureOffset() {
      const def = Storage.DEFAULTS.scriptureOffsetMs;
      this.setScriptureOffset(def);
      this.showToast(`已還原預設（${this.formatOffsetLabel(def)}）`);
    },

    formatOffsetLabel(ms) {
      if (ms < 0) return `字提早 ${Math.abs(ms)} ms`;
      if (ms > 0) return `字延後 ${ms} ms`;
      return '與節拍同步 (0 ms)';
    },

    applyFontSize(size) {
      const display = document.getElementById('textDisplay');
      if (!display) return;
      display.classList.remove('font-sm', 'font-md', 'font-lg', 'font-xl');
      display.classList.add(`font-${size}`);
    },

    setFontSize(size) {
      this.settings.fontSize = size;
      this.saveSettings();
      this.applyFontSize(size);
      this.syncTextModalSettings();
    },

    toggleCustomTextForm(show) {
      const form = document.getElementById('customTextForm');
      if (!form) return;
      form.classList.toggle('hidden', !show);
      if (show) {
        document.getElementById('customTextTitle').focus();
      }
    },

    saveCustomText() {
      const titleInput = document.getElementById('customTextTitle');
      const bodyInput = document.getElementById('customTextBody');
      const label = (titleInput.value || '').trim();
      const content = (bodyInput.value || '').trim();
      if (!label || !content) {
        this.showToast('請輸入經文名稱與內容');
        return;
      }
      const newEntry = {
        id: `custom_${Date.now()}`,
        label,
        content
      };
      this.customTexts.unshift(newEntry);
      Storage.saveCustomTexts(this.customTexts);
      titleInput.value = '';
      bodyInput.value = '';
      this.toggleCustomTextForm(false);
      this.selectText(newEntry.id);
      this.renderTextModal();
      this.showToast(`已新增「${label}」`);
    },

    deleteCustomText(id) {
      this.customTexts = this.customTexts.filter((c) => c.id !== id);
      Storage.saveCustomTexts(this.customTexts);
      if (this.settings.textId === id) {
        this.selectText('none');
      }
      this.renderTextModal();
      this.showToast('已刪除自訂經文');
    },

    syncTextModalSettings() {
      document.querySelectorAll('#paceSegmented .seg-btn').forEach((btn) => {
        btn.classList.toggle('active', Number(btn.dataset.pace) === this.settings.beatsPerChar);
      });
      const offsetMs = Number(this.settings.scriptureOffsetMs) || 0;
      const offsetSlider = document.getElementById('offsetSlider');
      const offsetLabel = document.getElementById('offsetLabel');
      const resetOffsetBtn = document.getElementById('btnResetOffset');
      if (offsetSlider) offsetSlider.value = offsetMs;
      if (offsetLabel) offsetLabel.textContent = this.formatOffsetLabel(offsetMs);
      if (resetOffsetBtn) {
        resetOffsetBtn.classList.toggle('hidden', offsetMs === Storage.DEFAULTS.scriptureOffsetMs);
      }
      document.querySelectorAll('#offsetSegmented .seg-btn').forEach((btn) => {
        btn.classList.toggle('active', Number(btn.dataset.offset) === offsetMs);
      });
      document.querySelectorAll('#fontSegmented .seg-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.size === this.settings.fontSize);
      });
    },

    renderTextModal() {
      this.syncTextModalSettings();
      const list = document.getElementById('textList');
      if (!list) return;
      list.innerHTML = '';

      this.getAllTextOptions().forEach((opt) => {
        const item = document.createElement('div');
        const isSelected = this.settings.textId === opt.id;
        item.className = `option-item ${isSelected ? 'selected' : ''}`;
        item.innerHTML = `
          <div class="option-item-main">
            <div class="option-item-name">${escapeHtml(opt.label)}</div>
            <div class="option-item-desc">${escapeHtml(opt.desc || '')}</div>
          </div>
          <div class="option-item-right">
            ${opt.isCustom ? `<button class="btn-delete-mini" data-del="${opt.id}">刪除</button>` : ''}
            <span class="option-check">✓</span>
          </div>
        `;
        const delBtn = item.querySelector('[data-del]');
        if (delBtn) {
          delBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.deleteCustomText(opt.id);
          });
        }
        item.addEventListener('click', () => {
          this.selectText(opt.id);
          this.closeModal('textModal');
        });
        list.appendChild(item);
      });
    },

    // --- 語音與鼓勵 ---
    handleEncouragement(msg) {
      this.currentEncouragement = msg;
      this.updateEncouragementUI();
    },

    updateEncouragementUI() {
      const el = document.getElementById('encouragementText');
      if (el) el.textContent = this.currentEncouragement;
    },

    setTtsEnabled(enabled) {
      this.settings.ttsEnabled = enabled;
      TTS.enabled = enabled;
      this.saveSettings();
      this.updateAllChips();
      this.renderVoiceList();
    },

    setTtsInterval(sec) {
      this.settings.ttsIntervalSec = sec;
      TTS.setIntervalSeconds(sec);
      this.saveSettings();
      this.syncVoiceModalSettings();
    },

    setMilestoneAnnounce(enabled) {
      this.settings.milestoneAnnounce = !!enabled;
      this.saveSettings();
      this.syncVoiceModalSettings();
    },

    syncVoiceModalSettings() {
      document.querySelectorAll('#ttsIntervalSegmented .seg-btn').forEach((btn) => {
        btn.classList.toggle('active', Number(btn.dataset.sec) === this.settings.ttsIntervalSec);
      });
      document.querySelectorAll('#milestoneSegmented .seg-btn').forEach((btn) => {
        btn.classList.toggle('active', (btn.dataset.milestone === 'true') === !!this.settings.milestoneAnnounce);
      });
    },

    renderVoiceModal() {
      this.syncVoiceModalSettings();
      this.renderVoiceList();
    },

    renderVoiceList() {
      const list = document.getElementById('voiceList');
      if (!list) return;
      list.innerHTML = '';

      const disableItem = document.createElement('div');
      disableItem.className = `option-item ${!this.settings.ttsEnabled ? 'selected' : ''}`;
      disableItem.innerHTML = `
        <div class="option-item-main">
          <div class="option-item-name">關閉語音鼓勵</div>
          <div class="option-item-desc">僅保留節拍聲，不播報語音</div>
        </div>
        <div class="option-item-right"><span class="option-check">✓</span></div>
      `;
      disableItem.addEventListener('click', () => {
        this.setTtsEnabled(false);
        this.closeModal('voiceModal');
      });
      list.appendChild(disableItem);

      if (!TTS.isSupported()) {
        const unsupported = document.createElement('div');
        unsupported.className = 'option-item';
        unsupported.innerHTML = `
          <div class="option-item-main">
            <div class="option-item-name">瀏覽器不支援語音播報</div>
            <div class="option-item-desc">請使用 Chrome、Safari 或 Edge</div>
          </div>
        `;
        list.appendChild(unsupported);
        return;
      }

      const chineseVoices = TTS.getChineseVoices();
      if (chineseVoices.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'option-item';
        empty.innerHTML = `
          <div class="option-item-main">
            <div class="option-item-name">尚未偵測到中文語音</div>
            <div class="option-item-desc">啟用後將使用系統預設語音</div>
          </div>
        `;
        empty.addEventListener('click', () => {
          this.setTtsEnabled(true);
          TTS.speak('語音測試，保持微笑，肩膀放鬆', { force: true });
          this.closeModal('voiceModal');
        });
        list.appendChild(empty);
        return;
      }

      chineseVoices.forEach((voice) => {
        const isSelected = this.settings.ttsEnabled && TTS.selectedVoice && voice.name === TTS.selectedVoice.name;
        const lang = voice.lang || 'zh';
        let langName = lang;
        if (/tw/i.test(lang)) langName = '台灣中文';
        else if (/hk/i.test(lang)) langName = '香港中文';
        else if (/cn|hans/i.test(lang)) langName = '簡體中文';
        else if (/hant/i.test(lang)) langName = '繁體中文';

        const item = document.createElement('div');
        item.className = `option-item ${isSelected ? 'selected' : ''}`;
        item.innerHTML = `
          <div class="option-item-main">
            <div class="option-item-name">${escapeHtml(voice.name)}</div>
            <div class="option-item-desc">${langName}${voice.default ? ' · 預設' : ''}</div>
          </div>
          <div class="option-item-right"><span class="option-check">✓</span></div>
        `;
        item.addEventListener('click', () => {
          TTS.selectVoiceByName(voice.name);
          this.setTtsEnabled(true);
          TTS.speak('語音測試，保持微笑，享受節奏', { force: true });
          this.closeModal('voiceModal');
        });
        list.appendChild(item);
      });
    },

    // --- 計時器與三段課表 ---
    setTimer(minutes) {
      this.activeProgram = null;
      this.activePhaseIndex = 0;
      this.phaseElapsedSec = 0;
      this.renderProgramBanner();

      if (!minutes || minutes <= 0) {
        this.timerEnabled = false;
        this.timerDurationMin = null;
        this.timerRemainingSec = 0;
        this.settings.timerMinutes = 0;
      } else {
        this.timerEnabled = true;
        this.timerDurationMin = minutes;
        this.timerRemainingSec = minutes * 60;
        this.settings.timerMinutes = minutes;
      }
      this.saveSettings();
      this.updateAllChips();
      this.updateMetricsUI();
      this.closeModal('timerModal');
    },

    selectProgram(programId) {
      const prog = PROGRAMS.find((p) => p.id === programId);
      if (!prog) return;
      this.activeProgram = prog;
      this.activePhaseIndex = 0;
      this.phaseElapsedSec = 0;

      const totalMin = prog.phases.reduce((sum, ph) => sum + ph.minutes, 0);
      this.timerEnabled = true;
      this.timerDurationMin = totalMin;
      this.timerRemainingSec = totalMin * 60;

      this.setBpm(prog.phases[0].bpm);
      this.renderProgramBanner();
      this.updateAllChips();
      this.updateMetricsUI();
      this.closeModal('timerModal');
      this.showToast(`已套用課表：${prog.name}`);
    },

    renderProgramBanner() {
      const banner = document.getElementById('programBanner');
      if (!banner) return;
      if (!this.activeProgram) {
        banner.classList.add('hidden');
        banner.innerHTML = '';
        return;
      }
      banner.classList.remove('hidden');
      banner.innerHTML = this.activeProgram.phases.map((ph, idx) => {
        const cls = idx < this.activePhaseIndex ? 'done' : idx === this.activePhaseIndex ? 'active' : '';
        return `<div class="program-phase-chip ${cls}">${ph.name} ${ph.minutes}分 · ${ph.bpm}</div>`;
      }).join('');
    },

    applyCustomTimer() {
      const input = document.getElementById('customTimerInput');
      const mins = parseInt(input.value, 10);
      if (!mins || mins < 1 || mins > 240) {
        this.showToast('請輸入 1 到 240 之間的分鐘數');
        return;
      }
      input.value = '';
      this.setTimer(mins);
    },

    renderTimerModal() {
      const progList = document.getElementById('programList');
      if (progList) {
        progList.innerHTML = PROGRAMS.map((p) => {
          const isSel = this.activeProgram && this.activeProgram.id === p.id;
          return `
            <div class="option-item ${isSel ? 'selected' : ''}" data-prog="${p.id}">
              <div class="option-item-main">
                <div class="option-item-name">${escapeHtml(p.name)}</div>
                <div class="option-item-desc">${escapeHtml(p.desc)}</div>
              </div>
              <div class="option-item-right"><span class="option-check">✓</span></div>
            </div>
          `;
        }).join('');
        progList.querySelectorAll('[data-prog]').forEach((el) => {
          el.addEventListener('click', () => this.selectProgram(el.dataset.prog));
        });
      }

      const grid = document.getElementById('timerGrid');
      if (!grid) return;
      const options = [0, 5, 10, 15, 20, 30, 45, 60, 90];
      grid.innerHTML = options.map((m) => {
        const isSel = !this.activeProgram && (m === 0 ? !this.timerEnabled : (this.timerEnabled && this.timerDurationMin === m));
        const text = m === 0 ? '不限時' : `${m} 分鐘`;
        return `<button class="timer-card ${isSel ? 'selected' : ''}" data-min="${m}">${text}</button>`;
      }).join('');
      grid.querySelectorAll('.timer-card').forEach((btn) => {
        btn.addEventListener('click', () => this.setTimer(Number(btn.dataset.min)));
      });
    },

    onTimerComplete() {
      this.timerEnabled = false;
      this.timerDurationMin = null;
      this.timerRemainingSec = 0;
      this.activeProgram = null;
      this.activePhaseIndex = 0;
      this.phaseElapsedSec = 0;
      this.renderProgramBanner();
      this.stop({ silent: true });
      AudioEngine.playChime('bowl');
      TTS.speak('計時結束，運動完成，你真的很棒！');
      this.showToast('🎉 計時結束，運動完成！');
      if (navigator.vibrate) {
        navigator.vibrate([200, 100, 200, 100, 300]);
      }
    },

    // --- 跑步開始 / 暫停 / 停止 ---
    toggle() {
      if (this.isRunning) {
        this.pause();
      } else {
        this.start();
      }
    },

    start() {
      const isFreshStart = !this.hasStartedSession;
      this.isRunning = true;
      this.hasStartedSession = true;
      AudioEngine.start();
      WakeLock.enable();

      this.startSessionTicker();
      this.updateRunButtons();
      document.getElementById('stageWrapper').classList.add('running');

      TTS.lastSpeakTime = Date.now();
      if (isFreshStart) {
        TTS.speak('開始運動，保持微笑與呼吸節奏');
      }
    },

    pause() {
      this.isRunning = false;
      AudioEngine.stop();
      this.stopSessionTicker();
      this.visualQueue = [];
      this.scriptureQueue = [];
      if (this.settings.textId && this.settings.textId !== 'none' && this.currentLineIndex > 0) {
        Storage.saveBookmark(this.settings.textId, this.currentLineIndex, Math.max(0, this.currentCharIndex - 1));
      }
      this.updateRunButtons();
      document.getElementById('stageWrapper').classList.remove('running');
    },

    stop({ silent = false } = {}) {
      const ranSeconds = this.elapsedSeconds;
      const ranSteps = this.beatCount;
      const ranBpm = this.settings.bpm;
      const ranText = this.getTextLabel(this.settings.textId);
      const ranRounds = this.scriptureRounds;

      this.pause();
      this.hasStartedSession = false;
      this.beatCount = 0;
      this.elapsedSeconds = 0;
      this.visualQueue = [];
      this.scriptureQueue = [];
      this.scriptureBeatAccumulator = 0;
      this.scriptureRounds = 0;
      this.updateRoundBadge();

      if (this.activeProgram) {
        this.activePhaseIndex = 0;
        this.phaseElapsedSec = 0;
        this.setBpm(this.activeProgram.phases[0].bpm);
        this.renderProgramBanner();
      }

      if (this.timerEnabled && this.timerDurationMin) {
        this.timerRemainingSec = this.timerDurationMin * 60;
      }

      document.getElementById('beatNum').textContent = '•';
      this.updateRunButtons();
      this.updateMetricsUI();
      this.updateAllChips();
      WakeLock.disable();
      this.setScreenLocked(false);
      this.toggleShowcase(false);

      // 儲存超過 10 秒的運動紀錄
      if (ranSeconds >= 10) {
        Storage.addHistory({
          id: Date.now(),
          date: new Date().toISOString(),
          durationSec: ranSeconds,
          steps: ranSteps,
          bpm: ranBpm,
          scripture: ranText,
          rounds: ranRounds
        });
        const roundStr = ranRounds > 0 ? ` · ${ranRounds} 遍` : '';
        this.showToast(`已儲存紀錄：${formatTime(ranSeconds)} · ${ranSteps} 步${roundStr}`);
      }

      if (!silent) {
        TTS.speak('運動結束，你越來越棒了，記得放鬆伸展喔');
      }
    },

    startSessionTicker() {
      this.stopSessionTicker();
      this.sessionTickId = setInterval(() => {
        if (!this.isRunning) return;
        this.elapsedSeconds++;

        // 三段課表自動換段
        if (this.activeProgram) {
          this.phaseElapsedSec++;
          const currPhase = this.activeProgram.phases[this.activePhaseIndex];
          if (currPhase && this.phaseElapsedSec >= currPhase.minutes * 60) {
            const nextIdx = this.activePhaseIndex + 1;
            if (nextIdx < this.activeProgram.phases.length) {
              this.activePhaseIndex = nextIdx;
              this.phaseElapsedSec = 0;
              const nextPhase = this.activeProgram.phases[nextIdx];
              this.setBpm(nextPhase.bpm);
              this.renderProgramBanner();
              AudioEngine.playChime('phase');
              TTS.speak(`進入${nextPhase.name}階段，步頻調整為 ${nextPhase.bpm}`);
              TTS.lastSpeakTime = Date.now();
              this.showToast(`🔄 進入${nextPhase.name}階段（${nextPhase.bpm} BPM）`);
            }
          }
        }

        // 計時倒數
        if (this.timerEnabled) {
          if (this.timerRemainingSec > 0) {
            this.timerRemainingSec--;
          }
          if (this.timerRemainingSec <= 0) {
            this.updateMetricsUI();
            this.onTimerComplete();
            return;
          }
        }

        // 階段語音報時
        this.checkMilestoneAnnouncement();

        this.updateMetricsUI();
      }, 1000);
    },

    checkMilestoneAnnouncement() {
      if (!this.settings.milestoneAnnounce || !this.settings.ttsEnabled) return;
      let msg = null;

      if (this.timerEnabled && this.timerDurationMin >= 2 && this.timerRemainingSec === 60) {
        msg = '剩下最後一分鐘，堅持到終點！';
      } else if (
        this.timerEnabled &&
        this.timerDurationMin >= 6 &&
        this.timerRemainingSec === Math.floor(this.timerDurationMin * 30)
      ) {
        msg = `已經完成一半囉，目前累計 ${this.beatCount} 步，繼續保持！`;
      } else if (this.elapsedSeconds > 0 && this.elapsedSeconds % 300 === 0) {
        const mins = Math.round(this.elapsedSeconds / 60);
        msg = `已運動 ${mins} 分鐘，累計 ${this.beatCount} 步，節奏很穩喔！`;
      }

      if (msg) {
        TTS.speak(msg);
        TTS.lastSpeakTime = Date.now();
      }
    },

    stopSessionTicker() {
      if (this.sessionTickId) {
        clearInterval(this.sessionTickId);
        this.sessionTickId = null;
      }
    },

    updateRunButtons() {
      const btnStart = document.getElementById('btnStart');
      const btnText = document.getElementById('btnText');
      const btnStop = document.getElementById('btnStop');

      if (this.isRunning) {
        btnStart.classList.add('is-running');
        btnText.textContent = '暫停';
        btnStop.classList.add('visible');
      } else if (this.hasStartedSession) {
        btnStart.classList.remove('is-running');
        btnText.textContent = '繼續跑步';
        btnStop.classList.add('visible');
      } else {
        btnStart.classList.remove('is-running');
        btnText.textContent = '開始跑步';
        btnStop.classList.remove('visible');
      }
    },

    updateMetricsUI() {
      const timeLabel = document.getElementById('metricTimeLabel');
      const timeVal = document.getElementById('metricTimeValue');
      const stepsVal = document.getElementById('metricStepsValue');
      const bpmVal = document.getElementById('metricBpmValue');
      const zenBpm = document.getElementById('zenOrbBpm');
      const showcaseStats = document.getElementById('showcaseStats');

      if (this.timerEnabled) {
        timeLabel.textContent = '剩餘倒數';
        timeVal.textContent = formatTime(this.timerRemainingSec);
        timeVal.classList.toggle('warning', this.timerRemainingSec > 0 && this.timerRemainingSec < 60);
        timeVal.classList.toggle('accent', this.timerRemainingSec >= 60);
      } else {
        timeLabel.textContent = '運動時間';
        timeVal.textContent = formatTime(this.elapsedSeconds);
        timeVal.classList.remove('warning', 'accent');
      }

      if (stepsVal) stepsVal.textContent = this.beatCount.toLocaleString();
      if (bpmVal) bpmVal.textContent = `${this.settings.bpm}`;
      if (zenBpm) zenBpm.textContent = `${this.settings.bpm}`;

      if (showcaseStats) {
        const t = this.timerEnabled ? `倒數 ${formatTime(this.timerRemainingSec)}` : formatTime(this.elapsedSeconds);
        showcaseStats.textContent = `${this.settings.bpm} BPM · ${t} · ${this.beatCount} 步`;
      }
    },

    updateAllChips() {
      const chipText = document.getElementById('chipTextVal');
      const chipTextBtn = document.getElementById('chipText');
      const chipBpm = document.getElementById('chipBpmVal');
      const chipTimer = document.getElementById('chipTimerVal');
      const chipTimerBtn = document.getElementById('chipTimer');
      const chipBeat = document.getElementById('chipBeatVal');
      const chipVoice = document.getElementById('chipVoiceVal');
      const chipVoiceBtn = document.getElementById('chipVoice');

      if (chipText) chipText.textContent = this.getTextLabel(this.settings.textId);
      if (chipTextBtn) chipTextBtn.classList.toggle('active', this.settings.textId !== 'none');

      if (chipBpm) chipBpm.textContent = `${this.settings.bpm}`;

      if (chipTimer) chipTimer.textContent = this.timerEnabled ? `${this.timerDurationMin} 分` : '不限時';
      if (chipTimerBtn) chipTimerBtn.classList.toggle('active', this.timerEnabled);

      if (chipBeat) chipBeat.textContent = this.getBeatProfile().short;

      if (chipVoice) chipVoice.textContent = this.settings.ttsEnabled ? '開啟' : '靜音';
      if (chipVoiceBtn) chipVoiceBtn.classList.toggle('active', this.settings.ttsEnabled);
    },

    // --- 沉浸專注模式 & 防誤觸鎖定 ---
    toggleShowcase(active) {
      if (!active && this.screenLocked) return;
      document.body.classList.toggle('showcase', !!active);
    },

    setScreenLocked(locked) {
      this.screenLocked = !!locked;
      document.body.classList.toggle('screen-locked', this.screenLocked);
      if (this.screenLocked) {
        this.showToast('🔒 已鎖定螢幕，長按下方按鈕解鎖');
      }
    },

    bindUnlockHold() {
      const btn = document.getElementById('unlockHoldBtn');
      const fill = document.getElementById('unlockHoldFill');
      if (!btn || !fill) return;

      const HOLD_MS = 1200;

      const cancelHold = () => {
        if (this.unlockRafId) {
          cancelAnimationFrame(this.unlockRafId);
          this.unlockRafId = null;
        }
        fill.style.width = '0%';
      };

      const step = (ts) => {
        const elapsed = ts - this.unlockStartTime;
        const pct = Math.min(100, (elapsed / HOLD_MS) * 100);
        fill.style.width = `${pct}%`;
        if (elapsed >= HOLD_MS) {
          cancelHold();
          this.setScreenLocked(false);
          this.showToast('🔓 已解除螢幕鎖定');
          if (navigator.vibrate) navigator.vibrate(60);
          return;
        }
        this.unlockRafId = requestAnimationFrame(step);
      };

      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        cancelHold();
        this.unlockStartTime = performance.now();
        this.unlockRafId = requestAnimationFrame(step);
      });
      btn.addEventListener('pointerup', cancelHold);
      btn.addEventListener('pointerleave', cancelHold);
      btn.addEventListener('pointercancel', cancelHold);
    },

    // --- 歷史統計紀錄 ---
    renderHistoryModal() {
      const history = Storage.loadHistory();
      const totalRuns = history.length;
      const totalSec = history.reduce((sum, h) => sum + (h.durationSec || 0), 0);
      const totalSteps = history.reduce((sum, h) => sum + (h.steps || 0), 0);

      document.getElementById('statTotalRuns').textContent = totalRuns;
      document.getElementById('statTotalMins').textContent = Math.round(totalSec / 60);
      document.getElementById('statTotalSteps').textContent = totalSteps.toLocaleString();

      const list = document.getElementById('historyList');
      const clearBtn = document.getElementById('btnClearHistory');
      if (clearBtn) clearBtn.style.display = totalRuns > 0 ? 'inline-flex' : 'none';

      if (totalRuns === 0) {
        list.innerHTML = '<div class="history-empty">尚無運動紀錄<br>完成 10 秒以上的超慢跑後會自動儲存於此</div>';
        return;
      }

      list.innerHTML = history.map((h) => {
        const d = new Date(h.date);
        const dateStr = `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
        const roundPart = h.rounds > 0 ? ` · ${h.rounds} 遍` : '';
        return `
          <div class="option-item">
            <div class="option-item-main">
              <div class="option-item-name">${formatTime(h.durationSec)} · ${h.steps.toLocaleString()} 步</div>
              <div class="option-item-desc">${dateStr} · ${h.bpm} BPM · ${escapeHtml(h.scripture || '無經書')}${roundPart}</div>
            </div>
          </div>
        `;
      }).join('');
    },

    clearHistory() {
      Storage.clearHistory();
      this.renderHistoryModal();
      this.showToast('已清除所有運動紀錄');
    },

    // --- 視覺渲染迴圈 ---
    drawLoop() {
      const drawTime = AudioEngine.ctx ? AudioEngine.ctx.currentTime : 0;
      const now = Date.now();

      while (this.visualQueue.length && this.visualQueue[0].time <= drawTime) {
        const ev = this.visualQueue.shift();
        this.triggerBeatVisual(ev.count);
      }

      while (this.scriptureQueue.length && this.scriptureQueue[0].time <= drawTime) {
        this.scriptureQueue.shift();
        if (this.isRunning && this.settings.textId !== 'none') {
          this.advanceScripture();
        }
      }

      if (this.isRunning && this.settings.ttsEnabled) {
        TTS.checkAndSpeak(now, this.isRunning, this.settings.textId !== 'none');
      }

      requestAnimationFrame(this.drawLoop.bind(this));
    },

    triggerBeatVisual(count) {
      const accent = this.settings.accentMode;
      const isStrong = accent > 1 ? (count % accent === 0) : false;
      const stepNum = accent > 1 ? (count % accent) + 1 : '•';

      const ring = document.getElementById('ring');
      const ripple = document.getElementById('ripple');
      const beatNum = document.getElementById('beatNum');
      const zenOrb = document.getElementById('zenOrb');

      if (beatNum) beatNum.textContent = stepNum;

      if (ring) {
        ring.classList.remove('beat-strong', 'beat-weak');
        ring.classList.add(isStrong ? 'beat-strong' : 'beat-weak');
        setTimeout(() => ring.classList.remove('beat-strong', 'beat-weak'), 95);
      }

      if (zenOrb && this.settings.textId === 'none') {
        zenOrb.classList.remove('beat-strong', 'beat-weak');
        zenOrb.classList.add(isStrong ? 'beat-strong' : 'beat-weak');
        setTimeout(() => zenOrb.classList.remove('beat-strong', 'beat-weak'), 95);
      }

      if (ripple && (isStrong || accent === 1)) {
        ripple.classList.remove('animate');
        void ripple.offsetWidth;
        ripple.classList.add('animate');
      }

      // 更新即時步數
      const stepsVal = document.getElementById('metricStepsValue');
      if (stepsVal) stepsVal.textContent = (count + 1).toLocaleString();
    }
  };

  window.App = App;
  document.addEventListener('DOMContentLoaded', () => App.init());
})();
