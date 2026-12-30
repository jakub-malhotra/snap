import type { IAudioEngine, ReplayAudioCue } from '../engine/types';

const MASTER_LOWPASS_NORMAL_HZ = 20000;
const MASTER_LOWPASS_REPLAY_HZ = 750;
const AMBIENT_GAIN_TARGET = 0.0158; // ~-36 dB

type AudioContextCtor = new () => AudioContext;

export class AudioEngine implements IAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private replayLowPass: BiquadFilterNode | null = null;
  private reverbSend: GainNode | null = null;
  private reverbReturn: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  private ambientGain: GainNode | null = null;
  private readonly ambientNodes: AudioScheduledSourceNode[] = [];
  private ambientStarted = false;
  private ambientActive = false;

  private volume = 0.7;
  private replaySlowMo = false;
  private initialized = false;

  constructor(initialVolume = 0.7) {
    this.volume = clamp01(initialVolume);
  }

  public init(): void {
    if (this.initialized) {
      this.tryResume();
      return;
    }

    if (typeof window === 'undefined') {
      return;
    }

    const win = window as unknown as {
      AudioContext?: AudioContextCtor;
      webkitAudioContext?: AudioContextCtor;
    };
    const Ctor = win.AudioContext ?? win.webkitAudioContext;
    if (!Ctor) {
      return;
    }

    try {
      const ctx = new Ctor();
      this.ctx = ctx;

      const masterGain = ctx.createGain();
      masterGain.gain.setValueAtTime(this.volume, ctx.currentTime);

      const replayLowPass = ctx.createBiquadFilter();
      replayLowPass.type = 'lowpass';
      replayLowPass.frequency.setValueAtTime(
        this.replaySlowMo ? MASTER_LOWPASS_REPLAY_HZ : MASTER_LOWPASS_NORMAL_HZ,
        ctx.currentTime,
      );
      replayLowPass.Q.setValueAtTime(this.replaySlowMo ? 1.15 : 0.707, ctx.currentTime);

      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.setValueAtTime(-14, ctx.currentTime);
      compressor.knee.setValueAtTime(18, ctx.currentTime);
      compressor.ratio.setValueAtTime(4, ctx.currentTime);
      compressor.attack.setValueAtTime(0.003, ctx.currentTime);
      compressor.release.setValueAtTime(0.14, ctx.currentTime);

      // Master bus: masterGain -> replayLowPass -> DynamicsCompressorNode -> destination
      masterGain.connect(replayLowPass);
      replayLowPass.connect(compressor);
      compressor.connect(ctx.destination);

      // Procedural architectural brutalist concrete reverb bus
      const reverbSend = ctx.createGain();
      reverbSend.gain.setValueAtTime(1.0, ctx.currentTime);

      const reverbConvolver = ctx.createConvolver();
      reverbConvolver.buffer = this.createArchitecturalImpulse(ctx, 1.45, 3.1);

      const reverbReturn = ctx.createGain();
      reverbReturn.gain.setValueAtTime(0.24, ctx.currentTime);

      reverbSend.connect(reverbConvolver);
      reverbConvolver.connect(reverbReturn);
      reverbReturn.connect(masterGain);

      this.masterGain = masterGain;
      this.replayLowPass = replayLowPass;
      this.reverbSend = reverbSend;
      this.reverbReturn = reverbReturn;
      this.noiseBuffer = this.createWhiteNoiseBuffer(ctx, 2.0);
      this.initialized = true;

      this.tryResume();

      if (this.ambientActive) {
        this.setAmbientActive(true);
      }
    } catch {
      this.ctx = null;
      this.initialized = false;
    }
  }

  public setVolume(v: number): void {
    this.volume = clamp01(v);
    const ctx = this.ctx;
    const masterGain = this.masterGain;
    if (!ctx || !masterGain) {
      return;
    }
    try {
      masterGain.gain.setTargetAtTime(this.volume, ctx.currentTime, 0.02);
    } catch {
      // Ignore context state errors in restricted environments.
    }
  }

  public setReplaySlowMo(active: boolean): void {
    this.replaySlowMo = active;
    const ctx = this.ctx;
    const lowPass = this.replayLowPass;
    if (!ctx || !lowPass) {
      return;
    }
    try {
      const now = ctx.currentTime;
      const targetFreq = Math.max(20, active ? MASTER_LOWPASS_REPLAY_HZ : MASTER_LOWPASS_NORMAL_HZ);
      const startFreq = Math.max(20, lowPass.frequency.value || MASTER_LOWPASS_NORMAL_HZ);
      const targetQ = active ? 1.2 : 0.707;
      lowPass.frequency.cancelScheduledValues(now);
      lowPass.frequency.setValueAtTime(startFreq, now);
      lowPass.frequency.exponentialRampToValueAtTime(targetFreq, now + 0.16);
      lowPass.Q.cancelScheduledValues(now);
      lowPass.Q.setTargetAtTime(targetQ, now, 0.06);

      if (this.reverbReturn) {
        this.reverbReturn.gain.cancelScheduledValues(now);
        this.reverbReturn.gain.setTargetAtTime(active ? 0.36 : 0.24, now, 0.08);
      }
    } catch {
      // Ignore automation errors.
    }
  }

  public setAmbientActive(active: boolean): void {
    this.ambientActive = active;
    const ctx = this.getContext();
    if (!ctx || !this.masterGain) {
      return;
    }

    try {
      if (active && !this.ambientStarted) {
        this.startAmbientBed(ctx);
      }
      if (!this.ambientGain) {
        return;
      }
      const now = ctx.currentTime;
      const target = active ? AMBIENT_GAIN_TARGET : 0.00001;
      this.ambientGain.gain.cancelScheduledValues(now);
      this.ambientGain.gain.setTargetAtTime(target, now, active ? 0.85 : 0.35);
    } catch {
      // Ignore errors in headless/suspended states.
    }
  }

  public playHitmarker(isHeadshot: boolean): void {
    const ctx = this.getReadyContext();
    if (!ctx || !this.masterGain || !this.noiseBuffer) {
      return;
    }

    try {
      const now = ctx.currentTime;

      // Crisp COD-style high-passed tick transient (2.8 kHz)
      this.playFilteredNoise(ctx, now, 0.022, 'highpass', 2800, 1.4, 0.34, 0.02);

      // Fast pitch-drop snap (1.9 kHz -> 0.9 kHz)
      const tickOsc = ctx.createOscillator();
      const tickGain = ctx.createGain();
      tickOsc.type = 'triangle';
      tickOsc.frequency.setValueAtTime(1900, now);
      tickOsc.frequency.exponentialRampToValueAtTime(900, now + 0.042);

      tickGain.gain.setValueAtTime(0.0001, now);
      tickGain.gain.linearRampToValueAtTime(0.32, now + 0.002);
      tickGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.048);

      tickOsc.connect(tickGain);
      tickGain.connect(this.masterGain);
      this.disconnectOnEnd(tickOsc, tickOsc, tickGain);
      tickOsc.start(now);
      tickOsc.stop(now + 0.055);

      if (!isHeadshot) {
        return;
      }

      // Layered Rust/Siege-style headshot crunch/dink:
      // 1) Dual ceramic metallic ping (2.45 kHz & 3.68 kHz)
      const pingFreqs = [2450, 3680];
      const pingGains = [0.22, 0.16];
      const pingDecays = [0.21, 0.165];
      for (let i = 0; i < pingFreqs.length; i++) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = i === 0 ? 'sine' : 'triangle';
        osc.frequency.setValueAtTime(pingFreqs[i] * 1.03, now);
        osc.frequency.exponentialRampToValueAtTime(pingFreqs[i], now + 0.018);

        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.linearRampToValueAtTime(pingGains[i], now + 0.002);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + pingDecays[i]);

        osc.connect(gain);
        gain.connect(this.masterGain);
        let send: GainNode | null = null;
        if (this.reverbSend) {
          send = ctx.createGain();
          send.gain.setValueAtTime(0.38, now);
          gain.connect(send);
          send.connect(this.reverbSend);
        }
        this.disconnectOnEnd(osc, osc, gain, send);
        osc.start(now);
        osc.stop(now + pingDecays[i] + 0.02);
      }

      // 2) Dual micro-transient band-pass crunch
      this.playFilteredNoise(ctx, now, 0.048, 'bandpass', 2150, 2.6, 0.42, 0.18);
      this.playFilteredNoise(ctx, now + 0.022, 0.068, 'bandpass', 1350, 2.1, 0.34, 0.22);

      // 3) Punchy sub-thump (135 Hz -> 48 Hz)
      const subOsc = ctx.createOscillator();
      const subGain = ctx.createGain();
      subOsc.type = 'sine';
      subOsc.frequency.setValueAtTime(135, now);
      subOsc.frequency.exponentialRampToValueAtTime(48, now + 0.11);

      subGain.gain.setValueAtTime(0.0001, now);
      subGain.gain.linearRampToValueAtTime(0.46, now + 0.004);
      subGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);

      subOsc.connect(subGain);
      subGain.connect(this.masterGain);
      this.disconnectOnEnd(subOsc, subOsc, subGain);
      subOsc.start(now);
      subOsc.stop(now + 0.15);

      // 4) Crisp tail shimmer
      this.playFilteredNoise(ctx, now + 0.015, 0.19, 'highpass', 3400, 0.9, 0.11, 0.42);
    } catch {
      // Ignore synthesis errors.
    }
  }

  public playCarbineShot(): void {
    const ctx = this.getReadyContext();
    if (!ctx || !this.masterGain || !this.noiseBuffer) {
      return;
    }

    try {
      const now = ctx.currentTime;
      const jitter = 0.97 + Math.random() * 0.06;

      // Tight suppressed tactical thump
      const thumpOsc = ctx.createOscillator();
      const thumpGain = ctx.createGain();
      thumpOsc.type = 'sine';
      thumpOsc.frequency.setValueAtTime(185 * jitter, now);
      thumpOsc.frequency.exponentialRampToValueAtTime(56, now + 0.065);

      thumpGain.gain.setValueAtTime(0.0001, now);
      thumpGain.gain.linearRampToValueAtTime(0.42, now + 0.003);
      thumpGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.075);

      thumpOsc.connect(thumpGain);
      thumpGain.connect(this.masterGain);
      this.disconnectOnEnd(thumpOsc, thumpOsc, thumpGain);
      thumpOsc.start(now);
      thumpOsc.stop(now + 0.085);

      // Crisp air chuff (sweeping bandpass noise)
      this.playSweptNoise(ctx, now, 0.082, 'bandpass', 1800 * jitter, 680, 1.3, 0.32, 0.2);

      // High pressure snap
      this.playFilteredNoise(ctx, now, 0.018, 'highpass', 3200, 0.8, 0.18, 0.12);

      // Subtle metallic bolt/slide click
      const clickTime = now + 0.022;
      this.playFilteredNoise(ctx, clickTime, 0.014, 'bandpass', 4100 * jitter, 4.5, 0.14, 0.05);
    } catch {
      // Ignore synthesis errors.
    }
  }

  public playSniperShot(): void {
    const ctx = this.getReadyContext();
    if (!ctx || !this.masterGain || !this.noiseBuffer) {
      return;
    }

    try {
      const now = ctx.currentTime;
      const jitter = 0.98 + Math.random() * 0.04;

      // Supersonic crack (normalized layer gains sum to 0.94 < 1.0 before compressor)
      this.playFilteredNoise(ctx, now, 0.055, 'highpass', 1950 * jitter, 0.9, 0.24, 0.45);
      this.playSweptNoise(ctx, now, 0.19, 'bandpass', 1500 * jitter, 280, 1.0, 0.21, 0.52);

      // Resonant mid-body transient
      const bodyOsc = ctx.createOscillator();
      const bodyGain = ctx.createGain();
      bodyOsc.type = 'sawtooth';
      bodyOsc.frequency.setValueAtTime(340 * jitter, now);
      bodyOsc.frequency.exponentialRampToValueAtTime(64, now + 0.16);

      const bodyFilter = ctx.createBiquadFilter();
      bodyFilter.type = 'lowpass';
      bodyFilter.frequency.setValueAtTime(1400, now);
      bodyFilter.frequency.exponentialRampToValueAtTime(220, now + 0.18);

      bodyGain.gain.setValueAtTime(0.0001, now);
      bodyGain.gain.linearRampToValueAtTime(0.11, now + 0.003);
      bodyGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.19);

      bodyOsc.connect(bodyFilter);
      bodyFilter.connect(bodyGain);
      bodyGain.connect(this.masterGain);
      let send: GainNode | null = null;
      if (this.reverbSend) {
        send = ctx.createGain();
        send.gain.setValueAtTime(0.45, now);
        bodyGain.connect(send);
        send.connect(this.reverbSend);
      }
      this.disconnectOnEnd(bodyOsc, bodyOsc, bodyFilter, bodyGain, send);
      bodyOsc.start(now);
      bodyOsc.stop(now + 0.21);

      // Deep chest-thump sub
      const subOsc = ctx.createOscillator();
      const subGain = ctx.createGain();
      subOsc.type = 'sine';
      subOsc.frequency.setValueAtTime(122, now);
      subOsc.frequency.exponentialRampToValueAtTime(31, now + 0.28);

      subGain.gain.setValueAtTime(0.0001, now);
      subGain.gain.linearRampToValueAtTime(0.28, now + 0.005);
      subGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.34);

      subOsc.connect(subGain);
      subGain.connect(this.masterGain);
      this.disconnectOnEnd(subOsc, subOsc, subGain);
      subOsc.start(now);
      subOsc.stop(now + 0.36);

      // Architectural concrete room tail burst
      this.playFilteredNoise(ctx, now + 0.025, 0.32, 'lowpass', 920, 0.7, 0.10, 0.78);
    } catch {
      // Ignore synthesis errors.
    }
  }

  public playBoltCycle(stage: 0 | 1 | 2 | 3): void {
    const ctx = this.getReadyContext();
    if (!ctx || !this.masterGain || !this.noiseBuffer) {
      return;
    }

    try {
      const now = ctx.currentTime;
      switch (stage) {
        case 0: // Lift
          this.playMetallicClick(ctx, now, 1950, 2900, 0.032, 0.2);
          this.playFilteredNoise(ctx, now, 0.025, 'bandpass', 3200, 4.0, 0.14, 0.08);
          break;
        case 1: // Pull back
          this.playSweptNoise(ctx, now, 0.09, 'bandpass', 2400, 1450, 3.6, 0.17, 0.1);
          this.playMetallicClick(ctx, now + 0.06, 1520, 2380, 0.038, 0.16);
          break;
        case 2: // Push forward
          this.playSweptNoise(ctx, now, 0.085, 'bandpass', 1550, 2650, 3.8, 0.18, 0.1);
          this.playMetallicClick(ctx, now + 0.055, 2240, 3420, 0.034, 0.17);
          break;
        case 3: // Lock down
          this.playMetallicClick(ctx, now, 1680, 3150, 0.044, 0.26);
          this.playFilteredNoise(ctx, now, 0.02, 'bandpass', 4300, 4.5, 0.18, 0.12);
          // Heavy steel lock seat
          const seatOsc = ctx.createOscillator();
          const seatGain = ctx.createGain();
          seatOsc.type = 'triangle';
          seatOsc.frequency.setValueAtTime(420, now);
          seatOsc.frequency.exponentialRampToValueAtTime(160, now + 0.045);
          seatGain.gain.setValueAtTime(0.0001, now);
          seatGain.gain.linearRampToValueAtTime(0.18, now + 0.002);
          seatGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.05);
          seatOsc.connect(seatGain);
          seatGain.connect(this.masterGain);
          this.disconnectOnEnd(seatOsc, seatOsc, seatGain);
          seatOsc.start(now);
          seatOsc.stop(now + 0.06);
          break;
      }
    } catch {
      // Ignore synthesis errors.
    }
  }

  public playEnemyTelegraph(pan: number): void {
    const ctx = this.getReadyContext();
    if (!ctx || !this.masterGain) {
      return;
    }

    try {
      const now = ctx.currentTime;
      const panner = this.createPanner(ctx, pan);
      const bus = ctx.createGain();
      bus.gain.setValueAtTime(1.0, now);
      bus.connect(panner);
      panner.connect(this.masterGain);

      let send: GainNode | null = null;
      if (this.reverbSend) {
        send = ctx.createGain();
        send.gain.setValueAtTime(0.28, now);
        bus.connect(send);
        send.connect(this.reverbSend);
      }

      // Subtle rising crystalline lock-on tone (dual fifth harmonics)
      const freqs: Array<[number, number, number]> = [
        [860, 1520, 0.09],
        [1290, 2280, 0.055],
      ];
      for (let i = 0; i < freqs.length; i++) {
        const [f0, f1, peak] = freqs[i];
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(f0, now);
        osc.frequency.exponentialRampToValueAtTime(f1, now + 0.28);

        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.linearRampToValueAtTime(peak, now + 0.06);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.31);

        osc.connect(gain);
        gain.connect(bus);
        if (i === freqs.length - 1) {
          this.disconnectOnEnd(osc, osc, gain, bus, panner, send);
        } else {
          this.disconnectOnEnd(osc, osc, gain);
        }
        osc.start(now);
        osc.stop(now + 0.33);
      }
    } catch {
      // Ignore synthesis errors.
    }
  }

  public playEnemyShot(pan: number): void {
    const ctx = this.getReadyContext();
    if (!ctx || !this.masterGain || !this.noiseBuffer) {
      return;
    }

    try {
      const now = ctx.currentTime;
      const jitter = 0.94 + Math.random() * 0.12;
      const panner = this.createPanner(ctx, pan);
      const bus = ctx.createGain();
      bus.gain.setValueAtTime(1.0, now);
      bus.connect(panner);
      panner.connect(this.masterGain);

      // Distinct sharp hostile burst crack
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1750 * jitter, now);
      bp.frequency.exponentialRampToValueAtTime(520, now + 0.095);
      bp.Q.setValueAtTime(1.6, now);

      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.0001, now);
      nGain.gain.linearRampToValueAtTime(0.36, now + 0.002);
      nGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.11);

      let send: GainNode | null = null;
      if (this.reverbSend) {
        send = ctx.createGain();
        send.gain.setValueAtTime(0.32, now);
        bus.connect(send);
        send.connect(this.reverbSend);
      }

      src.connect(bp);
      bp.connect(nGain);
      nGain.connect(bus);
      this.disconnectOnEnd(src, src, bp, nGain, bus, panner, send);
      src.start(now);
      src.stop(now + 0.12);

      // Harsh hostile transient sting
      const osc = ctx.createOscillator();
      const oGain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(520 * jitter, now);
      osc.frequency.exponentialRampToValueAtTime(110, now + 0.075);

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(2200, now);

      oGain.gain.setValueAtTime(0.0001, now);
      oGain.gain.linearRampToValueAtTime(0.18, now + 0.002);
      oGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.085);

      osc.connect(lp);
      lp.connect(oGain);
      oGain.connect(bus);
      this.disconnectOnEnd(osc, osc, lp, oGain);
      osc.start(now);
      osc.stop(now + 0.095);
    } catch {
      // Ignore synthesis errors.
    }
  }

  public playFootstep(sprinting: boolean, crouched: boolean): void {
    const ctx = this.getReadyContext();
    if (!ctx || !this.masterGain || !this.noiseBuffer) {
      return;
    }

    try {
      const now = ctx.currentTime;
      const jitter = 0.88 + Math.random() * 0.24;
      const level = crouched ? 0.07 : sprinting ? 0.18 : 0.12;
      const cutoff = crouched ? 360 : sprinting ? 780 : 560;

      // Concrete heel/sole grit
      this.playFilteredNoise(ctx, now, crouched ? 0.055 : 0.068, 'lowpass', cutoff * jitter, 0.9, level, 0.08);

      // Low foot body thud
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime((crouched ? 82 : sprinting ? 112 : 96) * jitter, now);
      osc.frequency.exponentialRampToValueAtTime(42, now + 0.055);

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(level * 0.85, now + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.06);

      osc.connect(gain);
      gain.connect(this.masterGain);
      this.disconnectOnEnd(osc, osc, gain);
      osc.start(now);
      osc.stop(now + 0.065);
    } catch {
      // Ignore synthesis errors.
    }
  }

  public playSlideStart(): void {
    const ctx = this.getReadyContext();
    if (!ctx || !this.masterGain || !this.noiseBuffer) {
      return;
    }

    try {
      const now = ctx.currentTime;
      // Sweeping concrete friction hiss
      this.playSweptNoise(ctx, now, 0.34, 'bandpass', 1480, 420, 1.8, 0.21, 0.16);
      // Initial drop impact
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(125, now);
      osc.frequency.exponentialRampToValueAtTime(46, now + 0.11);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.22, now + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.13);
      osc.connect(gain);
      gain.connect(this.masterGain);
      this.disconnectOnEnd(osc, osc, gain);
      osc.start(now);
      osc.stop(now + 0.14);
    } catch {
      // Ignore synthesis errors.
    }
  }

  public playJump(): void {
    const ctx = this.getReadyContext();
    if (!ctx || !this.masterGain || !this.noiseBuffer) {
      return;
    }

    try {
      const now = ctx.currentTime;
      this.playSweptNoise(ctx, now, 0.11, 'bandpass', 420, 1200, 1.1, 0.14, 0.08);
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(95, now);
      osc.frequency.exponentialRampToValueAtTime(185, now + 0.085);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.11, now + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.095);
      osc.connect(gain);
      gain.connect(this.masterGain);
      this.disconnectOnEnd(osc, osc, gain);
      osc.start(now);
      osc.stop(now + 0.1);
    } catch {
      // Ignore synthesis errors.
    }
  }

  public playLand(intensity: number): void {
    const ctx = this.getReadyContext();
    if (!ctx || !this.masterGain || !this.noiseBuffer) {
      return;
    }

    try {
      const k = clamp01(intensity);
      if (k <= 0.02) {
        return;
      }
      const now = ctx.currentTime;

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(88 + k * 42, now);
      osc.frequency.exponentialRampToValueAtTime(34, now + 0.09 + k * 0.08);

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.16 + k * 0.28, now + 0.005);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.1 + k * 0.09);

      osc.connect(gain);
      gain.connect(this.masterGain);
      this.disconnectOnEnd(osc, osc, gain);
      osc.start(now);
      osc.stop(now + 0.22);

      // Concrete grit scatter
      this.playFilteredNoise(ctx, now, 0.09 + k * 0.07, 'lowpass', 520 + k * 900, 0.85, 0.1 + k * 0.16, 0.14);
    } catch {
      // Ignore synthesis errors.
    }
  }

  public playJumpPad(): void {
    const ctx = this.getReadyContext();
    if (!ctx || !this.masterGain || !this.noiseBuffer) {
      return;
    }

    try {
      const now = ctx.currentTime;
      // Kinetic whoosh
      this.playSweptNoise(ctx, now, 0.36, 'bandpass', 320, 2100, 1.5, 0.26, 0.34);

      // Harmonic launch pulse (fifth interval)
      const pairs: Array<[number, number, number]> = [
        [160, 520, 0.24],
        [240, 780, 0.14],
      ];
      for (const [f0, f1, peak] of pairs) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(f0, now);
        osc.frequency.exponentialRampToValueAtTime(f1, now + 0.26);

        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.linearRampToValueAtTime(peak, now + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.34);

        osc.connect(gain);
        gain.connect(this.masterGain);
        let send: GainNode | null = null;
        if (this.reverbSend) {
          send = ctx.createGain();
          send.gain.setValueAtTime(0.32, now);
          gain.connect(send);
          send.connect(this.reverbSend);
        }
        this.disconnectOnEnd(osc, osc, gain, send);
        osc.start(now);
        osc.stop(now + 0.36);
      }
    } catch {
      // Ignore synthesis errors.
    }
  }

  public playPlayerDamage(): void {
    const ctx = this.getReadyContext();
    if (!ctx || !this.masterGain || !this.noiseBuffer) {
      return;
    }

    try {
      const now = ctx.currentTime;
      // Visceral low thump
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(112, now);
      osc.frequency.exponentialRampToValueAtTime(38, now + 0.16);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.46, now + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.2);
      osc.connect(gain);
      gain.connect(this.masterGain);
      this.disconnectOnEnd(osc, osc, gain);
      osc.start(now);
      osc.stop(now + 0.22);

      // Sharp impact crunch
      this.playFilteredNoise(ctx, now, 0.095, 'bandpass', 960, 1.4, 0.34, 0.18);
      // Brief sting
      this.playFilteredNoise(ctx, now, 0.04, 'highpass', 2600, 1.0, 0.14, 0.08);
    } catch {
      // Ignore synthesis errors.
    }
  }

  public playFinishChime(): void {
    const ctx = this.getReadyContext();
    if (!ctx || !this.masterGain) {
      return;
    }

    try {
      const now = ctx.currentTime;
      // Luminous brutalist bell chord: D5, A5, D6, F#6
      const notes: Array<{ freq: number; delay: number; gain: number; decay: number }> = [
        { freq: 587.33, delay: 0.0, gain: 0.16, decay: 1.35 },
        { freq: 880.0, delay: 0.055, gain: 0.13, decay: 1.25 },
        { freq: 1174.66, delay: 0.11, gain: 0.11, decay: 1.4 },
        { freq: 1479.98, delay: 0.165, gain: 0.085, decay: 1.55 },
      ];
      for (const n of notes) {
        this.playBellTone(ctx, now + n.delay, n.freq, n.gain, n.decay, 0.45);
      }
    } catch {
      // Ignore synthesis errors.
    }
  }

  public playWaveChime(): void {
    const ctx = this.getReadyContext();
    if (!ctx || !this.masterGain) {
      return;
    }

    try {
      const now = ctx.currentTime;
      // Calm ascending architectural chime: A4, E5, B5
      const notes: Array<{ freq: number; delay: number; gain: number; decay: number }> = [
        { freq: 440.0, delay: 0.0, gain: 0.13, decay: 1.1 },
        { freq: 659.25, delay: 0.08, gain: 0.11, decay: 1.15 },
        { freq: 987.77, delay: 0.16, gain: 0.085, decay: 1.3 },
      ];
      for (const n of notes) {
        this.playBellTone(ctx, now + n.delay, n.freq, n.gain, n.decay, 0.42);
      }
    } catch {
      // Ignore synthesis errors.
    }
  }

  public playReplayCue(cue: ReplayAudioCue): void {
    switch (cue) {
      case 'carbine':
        this.playCarbineShot();
        break;
      case 'sniper':
        this.playSniperShot();
        break;
      case 'bolt0':
        this.playBoltCycle(0);
        break;
      case 'bolt1':
        this.playBoltCycle(1);
        break;
      case 'bolt2':
        this.playBoltCycle(2);
        break;
      case 'bolt3':
        this.playBoltCycle(3);
        break;
      case 'hitBody':
        this.playHitmarker(false);
        break;
      case 'hitHead':
        this.playHitmarker(true);
        break;
      case 'enemyShot':
        this.playEnemyShot(0);
        break;
    }
  }

  public dispose(): void {
    for (let i = 0; i < this.ambientNodes.length; i++) {
      const node = this.ambientNodes[i];
      try {
        node.stop();
      } catch {
        // Ignore already-stopped nodes
      }
      try {
        node.disconnect();
      } catch {
        // Ignore disconnect errors
      }
    }
    this.ambientNodes.length = 0;
    this.ambientStarted = false;
    this.ambientActive = false;

    const buses: Array<AudioNode | null> = [
      this.ambientGain,
      this.reverbSend,
      this.reverbReturn,
      this.replayLowPass,
      this.masterGain,
    ];
    for (const node of buses) {
      if (!node) continue;
      try {
        node.disconnect();
      } catch {
        // Ignore disconnect errors
      }
    }

    this.ambientGain = null;
    this.reverbSend = null;
    this.reverbReturn = null;
    this.replayLowPass = null;
    this.masterGain = null;
    this.noiseBuffer = null;

    if (this.ctx) {
      const ctx = this.ctx;
      this.ctx = null;
      if (ctx.state !== 'closed') {
        try {
          void ctx.close().catch(() => {
            // Ignore close errors in restricted environments
          });
        } catch {
          // Ignore synchronous close errors
        }
      }
    }
    this.initialized = false;
  }

  private getContext(): AudioContext | null {
    if (!this.ctx || this.ctx.state === 'closed') {
      return null;
    }
    return this.ctx;
  }

  private getReadyContext(): AudioContext | null {
    const ctx = this.getContext();
    if (!ctx) {
      return null;
    }
    if (ctx.state === 'suspended') {
      this.tryResume();
    }
    return ctx;
  }

  private tryResume(): void {
    if (!this.ctx || this.ctx.state !== 'suspended') {
      return;
    }
    try {
      const p = this.ctx.resume();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          // Ignore autoplay policy rejections.
        });
      }
    } catch {
      // Ignore synchronous resume errors.
    }
  }

  private startAmbientBed(ctx: AudioContext): void {
    if (!this.masterGain || !this.noiseBuffer) {
      return;
    }
    this.ambientStarted = true;
    const now = ctx.currentTime;

    const ambientGain = ctx.createGain();
    ambientGain.gain.setValueAtTime(0.00001, now);
    ambientGain.connect(this.masterGain);
    this.ambientGain = ambientGain;

    // Breathing filtered air
    const airSrc = ctx.createBufferSource();
    airSrc.buffer = this.noiseBuffer;
    airSrc.loop = true;

    const airFilter = ctx.createBiquadFilter();
    airFilter.type = 'lowpass';
    airFilter.frequency.setValueAtTime(240, now);
    airFilter.Q.setValueAtTime(0.8, now);

    const airLevel = ctx.createGain();
    airLevel.gain.setValueAtTime(0.55, now);

    const lfo = ctx.createOscillator();
    const lfoDepth = ctx.createGain();
    lfo.type = 'sine';
    lfo.frequency.setValueAtTime(0.085, now); // slow ~11.8s breath cycle
    lfoDepth.gain.setValueAtTime(95, now);
    lfo.connect(lfoDepth);
    lfoDepth.connect(airFilter.frequency);

    airSrc.connect(airFilter);
    airFilter.connect(airLevel);
    airLevel.connect(ambientGain);

    // Gentle fifth harmonic drone (A2 + E3)
    const droneFreqs = [110.0, 164.81];
    for (let i = 0; i < droneFreqs.length; i++) {
      const osc = ctx.createOscillator();
      const oscGain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(droneFreqs[i], now);
      oscGain.gain.setValueAtTime(i === 0 ? 0.24 : 0.14, now);
      osc.connect(oscGain);
      oscGain.connect(ambientGain);
      osc.start(now);
      this.ambientNodes.push(osc);
    }

    airSrc.start(now);
    lfo.start(now);
    this.ambientNodes.push(airSrc, lfo);
  }

  private createWhiteNoiseBuffer(ctx: AudioContext, durationSec: number): AudioBuffer {
    const length = Math.max(1, Math.floor(ctx.sampleRate * durationSec));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  private createArchitecturalImpulse(
    ctx: AudioContext,
    durationSec: number,
    decayRate: number,
  ): AudioBuffer {
    const sampleRate = ctx.sampleRate;
    const length = Math.max(1, Math.floor(sampleRate * durationSec));
    const impulse = ctx.createBuffer(2, length, sampleRate);

    for (let ch = 0; ch < 2; ch++) {
      const channelData = impulse.getChannelData(ch);
      let lpState = 0;
      for (let i = 0; i < length; i++) {
        const t = i / length;
        const env = Math.pow(1 - t, decayRate);
        // Subtle early reflections for concrete walls
        const earlyBoost =
          i === Math.floor(sampleRate * 0.011) ||
          i === Math.floor(sampleRate * 0.024) ||
          i === Math.floor(sampleRate * 0.043)
            ? 2.2
            : 1.0;
        const white = (Math.random() * 2 - 1) * earlyBoost;
        // One-pole lowpass darkening over time (air absorption)
        const alpha = 0.45 * (1 - t * 0.72) + 0.08;
        lpState = lpState + alpha * (white - lpState);
        channelData[i] = lpState * env * 0.65;
      }
    }

    return impulse;
  }

  private disconnectOnEnd(
    src: AudioScheduledSourceNode,
    ...nodes: Array<AudioNode | null | undefined>
  ): void {
    src.onended = () => {
      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        if (!node) continue;
        try {
          node.disconnect();
        } catch {
          // Ignore already-disconnected nodes
        }
      }
    };
  }

  private createPanner(ctx: AudioContext, pan: number): StereoPannerNode {
    const panner = ctx.createStereoPanner();
    panner.pan.setValueAtTime(Math.max(-1, Math.min(1, pan)), ctx.currentTime);
    return panner;
  }

  private playFilteredNoise(
    ctx: AudioContext,
    startTime: number,
    duration: number,
    filterType: BiquadFilterType,
    freq: number,
    q: number,
    peakGain: number,
    reverbAmount: number,
  ): void {
    if (!this.noiseBuffer || !this.masterGain) {
      return;
    }
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(freq, startTime);
    filter.Q.setValueAtTime(q, startTime);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(peakGain, startTime + Math.min(0.003, duration * 0.25));
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);

    let send: GainNode | null = null;
    if (reverbAmount > 0 && this.reverbSend) {
      send = ctx.createGain();
      send.gain.setValueAtTime(reverbAmount, startTime);
      gain.connect(send);
      send.connect(this.reverbSend);
    }

    this.disconnectOnEnd(src, src, filter, gain, send);
    const offset = Math.random() * Math.max(0.01, this.noiseBuffer.duration - duration - 0.02);
    src.start(startTime, offset, duration + 0.02);
  }

  private playSweptNoise(
    ctx: AudioContext,
    startTime: number,
    duration: number,
    filterType: BiquadFilterType,
    startFreq: number,
    endFreq: number,
    q: number,
    peakGain: number,
    reverbAmount: number,
  ): void {
    if (!this.noiseBuffer || !this.masterGain) {
      return;
    }
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(startFreq, startTime);
    filter.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), startTime + duration);
    filter.Q.setValueAtTime(q, startTime);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(peakGain, startTime + Math.min(0.006, duration * 0.2));
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);

    let send: GainNode | null = null;
    if (reverbAmount > 0 && this.reverbSend) {
      send = ctx.createGain();
      send.gain.setValueAtTime(reverbAmount, startTime);
      gain.connect(send);
      send.connect(this.reverbSend);
    }

    this.disconnectOnEnd(src, src, filter, gain, send);
    const offset = Math.random() * Math.max(0.01, this.noiseBuffer.duration - duration - 0.02);
    src.start(startTime, offset, duration + 0.02);
  }

  private playMetallicClick(
    ctx: AudioContext,
    startTime: number,
    freqA: number,
    freqB: number,
    duration: number,
    peakGain: number,
  ): void {
    if (!this.masterGain) {
      return;
    }
    const freqs = [freqA, freqB];
    for (let i = 0; i < freqs.length; i++) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = i === 0 ? 'square' : 'triangle';
      osc.frequency.setValueAtTime(freqs[i], startTime);
      osc.frequency.exponentialRampToValueAtTime(freqs[i] * 0.86, startTime + duration);

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(freqs[i], startTime);
      bp.Q.setValueAtTime(3.2, startTime);

      gain.gain.setValueAtTime(0.0001, startTime);
      gain.gain.linearRampToValueAtTime(peakGain * (i === 0 ? 0.65 : 0.45), startTime + 0.0015);
      gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

      osc.connect(bp);
      bp.connect(gain);
      gain.connect(this.masterGain);
      this.disconnectOnEnd(osc, osc, bp, gain);
      osc.start(startTime);
      osc.stop(startTime + duration + 0.01);
    }
  }

  private playBellTone(
    ctx: AudioContext,
    startTime: number,
    freq: number,
    peakGain: number,
    decaySec: number,
    reverbAmount: number,
  ): void {
    if (!this.masterGain) {
      return;
    }
    const fundamental = ctx.createOscillator();
    const overtone = ctx.createOscillator();
    const fGain = ctx.createGain();
    const oGain = ctx.createGain();
    const sum = ctx.createGain();

    fundamental.type = 'sine';
    fundamental.frequency.setValueAtTime(freq, startTime);

    overtone.type = 'sine';
    overtone.frequency.setValueAtTime(freq * 2.003, startTime);

    fGain.gain.setValueAtTime(0.0001, startTime);
    fGain.gain.linearRampToValueAtTime(peakGain, startTime + 0.006);
    fGain.gain.exponentialRampToValueAtTime(0.0001, startTime + decaySec);

    oGain.gain.setValueAtTime(0.0001, startTime);
    oGain.gain.linearRampToValueAtTime(peakGain * 0.28, startTime + 0.004);
    oGain.gain.exponentialRampToValueAtTime(0.0001, startTime + decaySec * 0.52);

    sum.gain.setValueAtTime(1.0, startTime);

    fundamental.connect(fGain);
    overtone.connect(oGain);
    fGain.connect(sum);
    oGain.connect(sum);
    sum.connect(this.masterGain);

    let send: GainNode | null = null;
    if (reverbAmount > 0 && this.reverbSend) {
      send = ctx.createGain();
      send.gain.setValueAtTime(reverbAmount, startTime);
      sum.connect(send);
      send.connect(this.reverbSend);
    }

    this.disconnectOnEnd(overtone, overtone, oGain);
    this.disconnectOnEnd(fundamental, fundamental, fGain, sum, send);
    fundamental.start(startTime);
    overtone.start(startTime);
    fundamental.stop(startTime + decaySec + 0.04);
    overtone.stop(startTime + decaySec * 0.58 + 0.04);
  }
}

function clamp01(v: number): number {
  if (Number.isNaN(v)) {
    return 0;
  }
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
