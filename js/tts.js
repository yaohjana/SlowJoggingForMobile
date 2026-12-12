window.SJ = window.SJ || {};

window.SJ.TTS = {
  enabled: true,
  lastSpeakTime: 0,
  intervalMs: 60000,
  voices: [],
  selectedVoice: null,
  onVoicesLoaded: null,
  onEncouragement: null,

  isSupported() {
    return typeof window !== 'undefined' && 'speechSynthesis' in window;
  },

  init(enabled = true, intervalSec = 60) {
    this.enabled = enabled;
    this.intervalMs = Math.max(15, intervalSec) * 1000;
    if (!this.isSupported()) return;

    const load = () => {
      this.voices = window.speechSynthesis.getVoices() || [];
      const chineseVoices = this.getChineseVoices();
      const savedVoice = localStorage.getItem('selectedVoice');

      if (savedVoice) {
        this.selectedVoice = chineseVoices.find((v) => v.name === savedVoice) || null;
      }
      if (!this.selectedVoice && chineseVoices.length > 0) {
        this.selectedVoice =
          chineseVoices.find((v) => v.name.includes('Google') && v.lang.includes('TW')) ||
          chineseVoices.find((v) => v.lang.includes('TW')) ||
          chineseVoices.find((v) => v.lang.toLowerCase().includes('zh')) ||
          chineseVoices[0];
      }
      if (this.onVoicesLoaded) this.onVoicesLoaded();
    };

    window.speechSynthesis.onvoiceschanged = load;
    load();
    setTimeout(load, 400);
  },

  getChineseVoices() {
    return this.voices.filter((v) => {
      const lang = (v.lang || '').toLowerCase();
      return lang.includes('zh') || lang.includes('chinese');
    });
  },

  speak(text, { force = false } = {}) {
    if ((!this.enabled && !force) || !this.isSupported() || !text) return;
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      if (this.selectedVoice) u.voice = this.selectedVoice;
      u.lang = this.selectedVoice?.lang || 'zh-TW';
      u.rate = 1.08;
      u.pitch = 1.05;
      window.speechSynthesis.speak(u);
    } catch (e) { /* ignore speech synthesis errors */ }
  },

  setIntervalSeconds(sec) {
    this.intervalMs = Math.max(15, sec) * 1000;
  },

  selectVoiceByName(name) {
    const voice = this.voices.find((v) => v.name === name);
    if (!voice) return false;
    this.selectedVoice = voice;
    try { localStorage.setItem('selectedVoice', voice.name); } catch (e) { /* ignore */ }
    return true;
  },

  checkAndSpeak(now, isRunning, hasScripture) {
    if (!isRunning) return;
    const effectiveInterval = hasScripture ? this.intervalMs : Math.min(this.intervalMs, 30000);
    if (now - this.lastSpeakTime >= effectiveInterval) {
      const phrases = window.SJ.PHRASES;
      const msg = phrases[Math.floor(Math.random() * phrases.length)];
      this.speak(msg);
      if (this.onEncouragement) this.onEncouragement(msg);
      this.lastSpeakTime = now;
    }
  }
};
