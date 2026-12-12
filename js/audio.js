window.SJ = window.SJ || {};

window.SJ.AudioEngine = {
  ctx: null,
  masterGain: null,
  nextNoteTime: 0.0,
  timerID: null,
  lookahead: 25.0,
  scheduleAheadTime: 0.32,
  isPlaying: false,
  volume: 0.85,
  accentMode: 4, // 4 = 4/4, 2 = 2/4, 1 = equal
  onBeatScheduled: null,
  getBpm: () => 180,
  getLeadTimeSec: () => 0.2,
  getBeatProfile: () => window.SJ.BEAT_PROFILES[0],
  getBeatCount: () => 0,
  incrementBeatCount: () => {},

  init() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.setValueAtTime(this.volume, this.ctx.currentTime);
      this.masterGain.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      return this.ctx.resume().catch(() => {});
    }
    return Promise.resolve();
  },

  setVolume(val) {
    this.volume = Math.max(0, Math.min(1, val));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.015);
    }
  },

  setAccentMode(mode) {
    this.accentMode = mode;
  },

  playClick(time, beatCount, overrideProfile = null) {
    if (!this.ctx) this.init();
    const profile = overrideProfile || this.getBeatProfile();
    const isStrong = this.accentMode > 1 ? (beatCount % this.accentMode === 0) : false;
    const tone = (profile && (isStrong ? profile.strong : profile.weak)) || {};

    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    const startFreq = tone.freq || (isStrong ? 1120 : 840);
    const sweepTarget = tone.sweep !== undefined ? tone.sweep : startFreq * 0.55;
    const sweepTime = tone.sweepTime || profile?.sweepTime || 0.09;
    const attack = tone.attack || profile?.attack || 0.004;
    const release = tone.release || profile?.release || 0.12;
    const peakGain = tone.gain !== undefined ? tone.gain : (isStrong ? 1.0 : 0.65);

    osc.type = tone.wave || (isStrong ? 'sine' : 'triangle');
    osc.frequency.setValueAtTime(startFreq, time);
    if (sweepTarget) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(sweepTarget, 20), time + sweepTime);
    }

    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(peakGain, time + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + release);

    osc.connect(gain);
    gain.connect(this.masterGain || this.ctx.destination);

    osc.start(time);
    osc.stop(time + release + 0.04);

    // 木魚等音色的泛音潤飾
    if (tone.overtone) {
      const ov = this.ctx.createOscillator();
      const ovGain = this.ctx.createGain();
      ov.type = 'sine';
      ov.frequency.setValueAtTime(startFreq * tone.overtone, time);
      ovGain.gain.setValueAtTime(0.0001, time);
      ovGain.gain.linearRampToValueAtTime(peakGain * 0.18, time + 0.002);
      ovGain.gain.exponentialRampToValueAtTime(0.0001, time + release * 0.45);
      ov.connect(ovGain);
      ovGain.connect(this.masterGain || this.ctx.destination);
      ov.start(time);
      ov.stop(time + release * 0.5 + 0.02);
    }
  },

  preview(profile) {
    this.init().then(() => {
      const now = this.ctx.currentTime + 0.02;
      this.playClick(now, 0, profile);
      this.playClick(now + 0.28, 1, profile);
    });
  },

  // 頌缽／引磬提示音（經文圓滿一遍或課表切換階段）
  playChime(type = 'bowl') {
    this.init().then(() => {
      const now = this.ctx.currentTime + 0.02;
      const freqs = type === 'phase' ? [528, 792] : [432, 864, 1296];
      const duration = type === 'phase' ? 1.1 : 2.2;

      freqs.forEach((f, idx) => {
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(f, now);

        const amp = (idx === 0 ? 0.42 : idx === 1 ? 0.16 : 0.08);
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.linearRampToValueAtTime(amp, now + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + duration / (idx + 1));

        osc.connect(gain);
        gain.connect(this.masterGain || this.ctx.destination);
        osc.start(now);
        osc.stop(now + duration + 0.05);
      });
    });
  },

  schedule() {
    if (!this.isPlaying) return;
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    if (this.ctx.currentTime - this.nextNoteTime > 0.5) {
      this.nextNoteTime = this.ctx.currentTime + 0.05;
    }
    const leadSec = Math.max(0, Number(this.getLeadTimeSec ? this.getLeadTimeSec() : 0) || 0);
    const ahead = Math.max(this.scheduleAheadTime, leadSec + 0.12);
    while (this.nextNoteTime < this.ctx.currentTime + ahead) {
      const count = this.getBeatCount();
      this.playClick(this.nextNoteTime, count);
      if (this.onBeatScheduled) {
        this.onBeatScheduled(this.nextNoteTime, count);
      }
      const bpm = Math.max(30, Math.min(300, this.getBpm()));
      this.nextNoteTime += 60.0 / bpm;
      this.incrementBeatCount();
    }
    this.timerID = setTimeout(() => this.schedule(), this.lookahead);
  },

  start() {
    if (this.isPlaying) return;
    this.isPlaying = true;
    this.init().then(() => {
      if (!this.isPlaying) return;
      this.nextNoteTime = this.ctx.currentTime + 0.12;
      this.schedule();
    });
  },

  stop() {
    this.isPlaying = false;
    if (this.timerID) {
      clearTimeout(this.timerID);
      this.timerID = null;
    }
  }
};
