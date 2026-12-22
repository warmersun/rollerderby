import type { AudioCue, SoundSystem } from '../types';

type AudioContextCtor = typeof AudioContext;

export class SoundSystemImpl implements SoundSystem {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private whiteNoiseBuffer: AudioBuffer | null = null;
  private pinkNoiseBuffer: AudioBuffer | null = null;

  // Continuous ambient + quad skate roll nodes
  private rollSource: AudioBufferSourceNode | null = null;
  private rollFilter: BiquadFilterNode | null = null;
  private rollGain: GainNode | null = null;
  private crowdBedSource: AudioBufferSourceNode | null = null;
  private crowdBedFilter: BiquadFilterNode | null = null;
  private crowdBedGain: GainNode | null = null;

  private muted = false;
  private masterVolume = 0.72;
  private skateSpeed = 0;
  private ambientReady = false;
  private disposed = false;

  public unlock(): void {
    if (this.disposed) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {
        // Blocked until user gesture
      });
    }
    this.ensureAmbient();
    this.applySkateRoll();
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) {
      this.cancelSpeech();
    }
    if (this.ctx && this.masterGain) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setTargetAtTime(muted ? 0 : this.masterVolume, now, 0.03);
    }
  }

  public speakCoach(text: string): void {
    if (this.muted || this.disposed) return;
    const trimmed = text.trim();
    if (!trimmed) return;
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      const synth = window.speechSynthesis;
      if (!synth || typeof SpeechSynthesisUtterance === 'undefined') return;
      synth.cancel();
      const utterance = new SpeechSynthesisUtterance(trimmed);
      utterance.rate = 1.16;
      utterance.pitch = 1.06;
      utterance.volume = 0.85;
      synth.speak(utterance);
    } catch {
      // Ignore in headless browsers or environments without speech synthesis voices
    }
  }

  private cancelSpeech(): void {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis?.cancel();
    } catch {
      // Ignore speech synthesis cancellation errors
    }
  }

  public setMasterVolume(vol: number): void {
    this.masterVolume = Math.max(0, Math.min(1, vol));
    if (this.ctx && this.masterGain && !this.muted) {
      this.masterGain.gain.setTargetAtTime(this.masterVolume, this.ctx.currentTime, 0.03);
    }
  }

  public setSkateSpeed(speed: number): void {
    this.skateSpeed = Math.max(0, Math.min(18, speed));
    this.applySkateRoll();
  }

  public play(cue: AudioCue, intensity = 1): void {
    if (this.disposed || this.muted) return;
    const vol = Math.max(0, Math.min(1.5, intensity));
    if (vol <= 0.01) return;

    const ctx = this.ensureContext();
    if (!ctx || ctx.state !== 'running' || !this.masterGain) return;

    const now = ctx.currentTime;
    const out = ctx.createGain();
    out.gain.value = Math.min(1.25, vol);
    out.connect(this.masterGain);

    let cleanupMs = 2000;

    switch (cue) {
      case 'whistle_start':
        this.playWhistleBlast(ctx, out, now, 0.42, 0.34);
        break;
      case 'whistle_lead':
        this.playWhistleBlast(ctx, out, now, 0.14, 0.32);
        this.playWhistleBlast(ctx, out, now + 0.21, 0.15, 0.34);
        break;
      case 'whistle_jam_end':
        this.playWhistleBlast(ctx, out, now, 0.12, 0.32);
        this.playWhistleBlast(ctx, out, now + 0.17, 0.12, 0.32);
        this.playWhistleBlast(ctx, out, now + 0.34, 0.12, 0.32);
        this.playWhistleBlast(ctx, out, now + 0.51, 0.22, 0.35);
        cleanupMs = 2200;
        break;
      case 'whistle_penalty':
        this.playWhistleBlast(ctx, out, now, 0.72, 0.36, 2680);
        break;
      case 'juke':
        this.playJuke(ctx, out, now);
        break;
      case 'spin':
        this.playSpin(ctx, out, now);
        break;
      case 'jump':
        this.playJump(ctx, out, now);
        break;
      case 'land':
        this.playLand(ctx, out, now, vol);
        break;
      case 'hit_light':
        this.playHitLight(ctx, out, now);
        break;
      case 'hit_heavy':
        this.playHitHeavy(ctx, out, now);
        break;
      case 'score':
        this.playScore(ctx, out, now);
        break;
      case 'apex_jump':
        this.playApexJump(ctx, out, now);
        cleanupMs = 2600;
        break;
      case 'star_pass':
        this.playStarPass(ctx, out, now);
        break;
      case 'formation':
        this.playFormation(ctx, out, now);
        break;
      case 'crowd_cheer':
        this.playCrowdCheer(ctx, out, now, 1.55);
        cleanupMs = 2600;
        break;
      case 'countdown_tick':
        this.playCountdownTick(ctx, out, now, vol);
        break;
      case 'coach_shout':
        this.playCoachShout(ctx, out, now);
        break;
    }

    window.setTimeout(() => {
      try {
        out.disconnect();
      } catch {
        // Already disconnected
      }
    }, cleanupMs);
  }

  private ensureContext(): AudioContext | null {
    if (this.ctx) return this.ctx;
    if (typeof window === 'undefined') return null;

    const win = window as unknown as {
      AudioContext?: AudioContextCtor;
      webkitAudioContext?: AudioContextCtor;
    };
    const Ctor = win.AudioContext || win.webkitAudioContext;
    if (!Ctor) return null;

    try {
      const ctx = new Ctor();
      const master = ctx.createGain();
      master.gain.value = this.muted ? 0 : this.masterVolume;
      master.connect(ctx.destination);

      this.ctx = ctx;
      this.masterGain = master;
      this.whiteNoiseBuffer = this.createWhiteNoiseBuffer(ctx, 2.5);
      this.pinkNoiseBuffer = this.createPinkNoiseBuffer(ctx, 3.0);
      return ctx;
    } catch {
      return null;
    }
  }

  private createWhiteNoiseBuffer(ctx: AudioContext, durationSec: number): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * durationSec);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = (Math.random() * 2 - 1) * 0.68;
    }
    this.crossfadeLoop(data, 1024);
    return buffer;
  }

  private createPinkNoiseBuffer(ctx: AudioContext, durationSec: number): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * durationSec);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.065;
      b6 = white * 0.115926;
    }
    this.crossfadeLoop(data, 2048);
    return buffer;
  }

  private crossfadeLoop(data: Float32Array, fadeSamples: number): void {
    const n = Math.min(fadeSamples, Math.floor(data.length / 4));
    for (let i = 0; i < n; i++) {
      const t = i / n;
      const tail = data.length - n + i;
      const blend = data[tail] * (1 - t) + data[i] * t;
      data[i] = blend;
      data[tail] = blend * (1 - t) + data[tail] * t;
    }
  }

  private ensureAmbient(): void {
    if (this.ambientReady || !this.ctx || !this.masterGain || !this.pinkNoiseBuffer) return;
    const ctx = this.ctx;

    // Subtle continuous quad-skate urethane wheel roll rumble on sport court
    const rollSrc = ctx.createBufferSource();
    rollSrc.buffer = this.pinkNoiseBuffer;
    rollSrc.loop = true;

    const rollFilter = ctx.createBiquadFilter();
    rollFilter.type = 'bandpass';
    rollFilter.frequency.value = 180;
    rollFilter.Q.value = 0.9;

    const rollGain = ctx.createGain();
    rollGain.gain.value = 0.0;

    rollSrc.connect(rollFilter);
    rollFilter.connect(rollGain);
    rollGain.connect(this.masterGain);
    rollSrc.start();

    // Subtle indoor arena crowd hum bed
    const crowdSrc = ctx.createBufferSource();
    crowdSrc.buffer = this.pinkNoiseBuffer;
    crowdSrc.loop = true;

    const crowdFilter = ctx.createBiquadFilter();
    crowdFilter.type = 'bandpass';
    crowdFilter.frequency.value = 420;
    crowdFilter.Q.value = 0.65;

    const crowdGain = ctx.createGain();
    crowdGain.gain.value = 0.025;

    crowdSrc.connect(crowdFilter);
    crowdFilter.connect(crowdGain);
    crowdGain.connect(this.masterGain);
    crowdSrc.start();

    this.rollSource = rollSrc;
    this.rollFilter = rollFilter;
    this.rollGain = rollGain;
    this.crowdBedSource = crowdSrc;
    this.crowdBedFilter = crowdFilter;
    this.crowdBedGain = crowdGain;
    this.ambientReady = true;
  }

  private applySkateRoll(): void {
    if (!this.ctx || !this.ambientReady || !this.rollGain || !this.rollFilter) return;
    const now = this.ctx.currentTime;
    const norm = Math.max(0, Math.min(1, this.skateSpeed / 11));
    this.rollFilter.frequency.setTargetAtTime(140 + norm * 320, now, 0.08);
    this.rollGain.gain.setTargetAtTime(norm * 0.14, now, 0.08);
  }

  private createNoiseBurst(
    ctx: AudioContext,
    out: AudioNode,
    startTime: number,
    duration: number,
    filterType: BiquadFilterType,
    freqStart: number,
    freqEnd: number,
    q: number,
    peakGain: number,
    useWhite = false,
  ): void {
    const buf = useWhite ? this.whiteNoiseBuffer : this.pinkNoiseBuffer;
    if (!buf) return;
    const src = ctx.createBufferSource();
    src.buffer = buf;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(Math.max(30, freqStart), startTime);
    if (freqEnd !== freqStart) {
      filter.frequency.exponentialRampToValueAtTime(Math.max(30, freqEnd), startTime + duration);
    }
    filter.Q.value = q;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(peakGain, startTime + Math.min(0.015, duration * 0.25));
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(out);
    src.start(startTime, Math.random() * 1.1, duration + 0.02);
  }

  /**
   * Authentic pealess Fox 40 roller derby referee whistle:
   * Dual slightly detuned high-frequency sine/triangle tones + sharp breath air hiss + pea trill modulation.
   */
  private playWhistleBlast(
    ctx: AudioContext,
    out: AudioNode,
    startTime: number,
    duration: number,
    gainPeak = 0.34,
    baseFreq = 2860,
  ): void {
    const oscA = ctx.createOscillator();
    oscA.type = 'sine';
    oscA.frequency.setValueAtTime(baseFreq * 0.96, startTime);
    oscA.frequency.exponentialRampToValueAtTime(baseFreq, startTime + 0.022);

    const oscB = ctx.createOscillator();
    oscB.type = 'triangle';
    oscB.frequency.setValueAtTime(baseFreq * 1.11, startTime);
    oscB.frequency.exponentialRampToValueAtTime(baseFreq * 1.13, startTime + 0.025);

    const trill = ctx.createOscillator();
    const trillGain = ctx.createGain();
    trill.type = 'sine';
    trill.frequency.value = 34;
    trillGain.gain.value = 65;
    trill.connect(trillGain);
    trillGain.connect(oscA.frequency);
    trillGain.connect(oscB.frequency);

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = baseFreq * 1.05;
    bp.Q.value = 2.4;

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, startTime);
    env.gain.linearRampToValueAtTime(gainPeak, startTime + 0.012);
    env.gain.setValueAtTime(gainPeak * 0.9, startTime + Math.max(0.02, duration - 0.03));
    env.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    const mixB = ctx.createGain();
    mixB.gain.value = 0.32;

    oscA.connect(bp);
    oscB.connect(mixB);
    mixB.connect(bp);
    bp.connect(env);
    env.connect(out);

    oscA.start(startTime);
    oscB.start(startTime);
    trill.start(startTime);
    oscA.stop(startTime + duration + 0.02);
    oscB.stop(startTime + duration + 0.02);
    trill.stop(startTime + duration + 0.02);

    // Sharp air chiff
    this.createNoiseBurst(
      ctx,
      out,
      startTime,
      duration,
      'bandpass',
      baseFreq * 1.2,
      baseFreq * 1.05,
      4.2,
      gainPeak * 0.38,
      true,
    );
  }

  private playJuke(ctx: AudioContext, out: AudioNode, now: number): void {
    // Tight urethane wheel chirp + lateral snap whoosh
    this.createNoiseBurst(ctx, out, now, 0.16, 'bandpass', 1800, 3400, 5.2, 0.18, true);
    this.createNoiseBurst(ctx, out, now, 0.19, 'bandpass', 950, 420, 1.4, 0.22);

    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(420, now);
    osc.frequency.exponentialRampToValueAtTime(880, now + 0.08);
    osc.frequency.exponentialRampToValueAtTime(340, now + 0.16);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.11, now + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.17);
    osc.connect(g);
    g.connect(out);
    osc.start(now);
    osc.stop(now + 0.18);
  }

  private playSpin(ctx: AudioContext, out: AudioNode, now: number): void {
    // Dual swoosh sweeping 360 degrees
    this.createNoiseBurst(ctx, out, now, 0.34, 'bandpass', 520, 2200, 2.2, 0.24);
    this.createNoiseBurst(ctx, out, now + 0.12, 0.26, 'bandpass', 2100, 640, 2.0, 0.18);

    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(280, now);
    osc.frequency.exponentialRampToValueAtTime(660, now + 0.16);
    osc.frequency.exponentialRampToValueAtTime(320, now + 0.34);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.13, now + 0.04);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.36);
    osc.connect(g);
    g.connect(out);
    osc.start(now);
    osc.stop(now + 0.38);
  }

  private playJump(ctx: AudioContext, out: AudioNode, now: number): void {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(165, now);
    osc.frequency.exponentialRampToValueAtTime(460, now + 0.14);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.22, now + 0.018);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);
    osc.connect(g);
    g.connect(out);
    osc.start(now);
    osc.stop(now + 0.2);

    this.createNoiseBurst(ctx, out, now, 0.12, 'bandpass', 820, 1800, 1.5, 0.14);
  }

  private playLand(ctx: AudioContext, out: AudioNode, now: number, intensity = 1): void {
    // Authentic hardwood maple double-skate clack
    const offsets = [0, 0.032];
    offsets.forEach((off, idx) => {
      const t = now + off;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(idx === 0 ? 155 : 132, t);
      osc.frequency.exponentialRampToValueAtTime(52, t + 0.09);
      g.gain.setValueAtTime(0.24 * Math.min(1.2, intensity), t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.11);
      osc.connect(g);
      g.connect(out);
      osc.start(t);
      osc.stop(t + 0.12);

      this.createNoiseBurst(ctx, out, t, 0.075, 'bandpass', 720, 240, 1.3, 0.22);
    });
  }

  private playHitLight(ctx: AudioContext, out: AudioNode, now: number): void {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(190, now);
    osc.frequency.exponentialRampToValueAtTime(64, now + 0.12);
    g.gain.setValueAtTime(0.26, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.13);
    osc.connect(g);
    g.connect(out);
    osc.start(now);
    osc.stop(now + 0.14);

    this.createNoiseBurst(ctx, out, now, 0.08, 'bandpass', 950, 320, 1.2, 0.24);
  }

  private playHitHeavy(ctx: AudioContext, out: AudioNode, now: number): void {
    // Low sub thud + plastic hardshell pad smack
    const sub = ctx.createOscillator();
    const sg = ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(150, now);
    sub.frequency.exponentialRampToValueAtTime(38, now + 0.22);
    sg.gain.setValueAtTime(0.45, now);
    sg.gain.exponentialRampToValueAtTime(0.0001, now + 0.25);
    sub.connect(sg);
    sg.connect(out);
    sub.start(now);
    sub.stop(now + 0.27);

    const smack = ctx.createOscillator();
    const smg = ctx.createGain();
    smack.type = 'square';
    smack.frequency.setValueAtTime(420, now);
    smack.frequency.exponentialRampToValueAtTime(95, now + 0.06);
    smg.gain.setValueAtTime(0.18, now);
    smg.gain.exponentialRampToValueAtTime(0.0001, now + 0.08);
    smack.connect(smg);
    smg.connect(out);
    smack.start(now);
    smack.stop(now + 0.09);

    this.createNoiseBurst(ctx, out, now, 0.14, 'lowpass', 1400, 190, 1.1, 0.42, true);
  }

  private playScore(ctx: AudioContext, out: AudioNode, now: number): void {
    const notes = [587.33, 880, 1174.66]; // D5, A5, D6 bright derby chime
    notes.forEach((freq, i) => {
      const t = now + i * 0.055;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = i === 2 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(freq, t);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.16, t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.34);
      osc.connect(g);
      g.connect(out);
      osc.start(t);
      osc.stop(t + 0.36);
    });
  }

  private playApexJump(ctx: AudioContext, out: AudioNode, now: number): void {
    // Soaring golden synth fanfare + crowd roar pop!
    const chord = [523.25, 659.25, 783.99, 1046.5, 1318.5];
    chord.forEach((freq, idx) => {
      const t = now + idx * 0.048;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.15, t + 0.018);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.56);
      osc.connect(g);
      g.connect(out);
      osc.start(t);
      osc.stop(t + 0.6);
    });
    this.playCrowdCheer(ctx, out, now + 0.05, 1.35);
  }

  private playStarPass(ctx: AudioContext, out: AudioNode, now: number): void {
    // Helmet cover zip/rip + shimmering transfer arpeggio
    this.createNoiseBurst(ctx, out, now, 0.16, 'highpass', 1200, 3200, 1.5, 0.18, true);
    const notes = [659.25, 783.99, 987.77, 1318.5];
    notes.forEach((freq, i) => {
      const t = now + 0.05 + i * 0.055;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.13, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
      osc.connect(g);
      g.connect(out);
      osc.start(t);
      osc.stop(t + 0.3);
    });
  }

  private playFormation(ctx: AudioContext, out: AudioNode, now: number): void {
    // Sharp crisp double team chirp
    [0, 0.085].forEach((off, i) => {
      const t = now + off;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      const f = i === 0 ? 520 : 695;
      osc.frequency.setValueAtTime(f, t);
      osc.frequency.exponentialRampToValueAtTime(f * 1.18, t + 0.06);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.13, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.075);
      osc.connect(g);
      g.connect(out);
      osc.start(t);
      osc.stop(t + 0.085);
    });
  }

  private playCrowdCheer(ctx: AudioContext, out: AudioNode, now: number, duration: number): void {
    if (!this.pinkNoiseBuffer) return;
    const src = ctx.createBufferSource();
    src.buffer = this.pinkNoiseBuffer;
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(480, now);
    filter.frequency.exponentialRampToValueAtTime(980, now + duration * 0.32);
    filter.frequency.exponentialRampToValueAtTime(520, now + duration);
    filter.Q.value = 0.8;

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.32, now + Math.min(0.24, duration * 0.25));
    g.gain.setValueAtTime(0.28, now + duration * 0.5);
    g.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    src.connect(filter);
    filter.connect(g);
    g.connect(out);
    src.start(now, Math.random() * 1.2, duration + 0.05);
  }

  private playCountdownTick(
    ctx: AudioContext,
    out: AudioNode,
    now: number,
    intensity = 1,
  ): void {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    const high = intensity >= 1.15;
    osc.frequency.setValueAtTime(high ? 987.77 : 659.25, now);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.18, now + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, now + (high ? 0.22 : 0.12));
    osc.connect(g);
    g.connect(out);
    osc.start(now);
    osc.stop(now + 0.25);
  }

  /**
   * Punchy dual-tone bench-coach megaphone/whistle chirp that stands out cleanly
   * below the high-frequency Fox 40 referee whistle.
   */
  private playCoachShout(ctx: AudioContext, out: AudioNode, now: number): void {
    const megaphone = ctx.createBiquadFilter();
    megaphone.type = 'bandpass';
    megaphone.frequency.value = 1150;
    megaphone.Q.value = 1.35;
    megaphone.connect(out);

    const chirps: Array<{ offset: number; dur: number; f0: number; f1: number; peak: number }> = [
      { offset: 0.0, dur: 0.075, f0: 740, f1: 988, peak: 0.24 },
      { offset: 0.088, dur: 0.095, f0: 1174.66, f1: 1318.5, peak: 0.28 },
    ];

    for (const c of chirps) {
      const t = now + c.offset;
      const osc = ctx.createOscillator();
      const over = ctx.createOscillator();
      const overGain = ctx.createGain();
      const g = ctx.createGain();

      osc.type = 'triangle';
      osc.frequency.setValueAtTime(c.f0, t);
      osc.frequency.exponentialRampToValueAtTime(c.f1, t + c.dur * 0.72);

      over.type = 'sawtooth';
      over.frequency.setValueAtTime(c.f0 * 0.5, t);
      over.frequency.exponentialRampToValueAtTime(c.f1 * 0.5, t + c.dur * 0.72);
      overGain.gain.value = 0.28;

      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(c.peak, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + c.dur);

      osc.connect(g);
      over.connect(overGain);
      overGain.connect(g);
      g.connect(megaphone);

      osc.start(t);
      over.start(t);
      osc.stop(t + c.dur + 0.02);
      over.stop(t + c.dur + 0.02);
    }

    // Crisp brief megaphone breath pop
    this.createNoiseBurst(ctx, megaphone, now, 0.045, 'bandpass', 1400, 950, 2.0, 0.14, true);
  }

  public dispose(): void {
    this.disposed = true;
    this.cancelSpeech();
    try {
      this.rollSource?.stop();
      this.crowdBedSource?.stop();
    } catch {
      // Ignore already stopped
    }
    this.rollSource?.disconnect();
    this.rollFilter?.disconnect();
    this.rollGain?.disconnect();
    this.crowdBedSource?.disconnect();
    this.crowdBedFilter?.disconnect();
    this.crowdBedGain?.disconnect();
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
    }
    this.ctx = null;
    this.masterGain = null;
    this.ambientReady = false;
  }
}
