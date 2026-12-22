// Sound made by code: tones, noise bursts, held drones and a step clock for music, on two buses with a common volume.
// Nothing is loaded. Browsers keep a page silent until its first press; until then every call is accepted and does
// nothing.

export interface ToneOptions {
  /** Hz, and the frequency it slides to over its length. */
  freq: number;
  slideTo?: number;
  /** Seconds until it has died away. */
  seconds: number;
  type?: OscillatorType;
  /** Peak level 0–1; default 0.1. */
  level?: number;
  /** Seconds to the peak; default 0.004. */
  attack?: number;
  /** Low-pass corner in Hz; default none. */
  lowpass?: number;
  /** Seconds from now, or a time of `SoundDesk.now` with `at`. */
  delay?: number;
  at?: number;
  bus?: SoundBus;
}

export interface NoiseOptions {
  seconds: number;
  level?: number;
  attack?: number;
  /** Filter over the noise: its corner or centre in Hz, where it slides to, its kind (default `lowpass`) and its Q. */
  filter?: { freq: number; slideTo?: number; type?: BiquadFilterType; q?: number };
  delay?: number;
  at?: number;
  bus?: SoundBus;
}

export type SoundBus = 'effects' | 'music';

export interface DroneOptions {
  /** Strength of each multiple of the base frequency, from the first on. */
  partials: readonly number[];
  /** Share of noise beside the tone; default 0. */
  noise?: number;
  /** Bend of the wave, 0 clean to 1 rough; default 0. */
  drive?: number;
  bus?: SoundBus;
}

/** A held sound whose pitch, level and brightness follow the caller (a motor, wind, a stream). */
export interface Drone {
  /** Hz, level 0–1, low-pass corner in Hz. Changes glide over about 30 ms. */
  set(freq: number, level: number, lowpass: number): void;
  stop(): void;
}

export interface StepClock {
  readonly running: boolean;
  start(): void;
  stop(): void;
}

const QUIET = 0.0001;
/** How far ahead the step clock hands out its steps, seconds, and how often it looks. */
const AHEAD_S = 0.12;
const LOOK_MS = 30;

/** Curve of a wave shaper: a soft clip that grows harder with `drive`. */
function bend(drive: number): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(new ArrayBuffer(257 * 4));
  const k = 1 + drive * 18;
  for (let i = 0; i < 257; i++) {
    const x = i / 128 - 1;
    curve[i] = ((1 + k) * x) / (1 + k * Math.abs(x));
  }
  return curve;
}

export class SoundDesk {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private readonly buses = new Map<SoundBus, GainNode>();
  private readonly levels: Record<SoundBus, number> = { effects: 1, music: 1 };
  private noiseData: AudioBuffer | null = null;
  private readonly abort = new AbortController();
  private readonly stops = new Set<() => void>();
  private _muted = false;
  private _paused = false;
  private _volume: number;

  constructor(o: { volume?: number; muted?: boolean } = {}) {
    this._volume = o.volume ?? 1;
    this._muted = o.muted ?? false;
    const { signal } = this.abort;
    // The first press of the page opens the sound; later ones wake it when the browser has put it to sleep.
    for (const type of ['pointerdown', 'pointerup', 'keydown'] as const) window.addEventListener(type, () => this.unlock(), { signal, capture: true });
    document.addEventListener('visibilitychange', () => this.follow(), { signal });
  }

  /** Can sound be heard now (opened by a press, not muted, not paused)? */
  get ready(): boolean {
    return this.ctx?.state === 'running' && !this._muted;
  }

  /** The sound clock in seconds (0 before the first press), the time of `at`. */
  get now(): number {
    return this.ctx?.currentTime ?? 0;
  }

  get muted(): boolean {
    return this._muted;
  }
  set muted(on: boolean) {
    this._muted = on;
    this.applyVolume();
  }

  get volume(): number {
    return this._volume;
  }
  set volume(v: number) {
    this._volume = Math.min(1, Math.max(0, v));
    this.applyVolume();
  }

  /** Holds every sound where it is (a pause menu) and lets it go on. A hidden page is held by itself. */
  get paused(): boolean {
    return this._paused;
  }
  set paused(on: boolean) {
    this._paused = on;
    this.follow();
  }

  /** Level of a bus, 0–1; glides over `seconds`. */
  setBus(bus: SoundBus, level: number, seconds = 0.05): void {
    this.levels[bus] = level;
    const g = this.buses.get(bus);
    if (g && this.ctx) g.gain.setTargetAtTime(level, this.ctx.currentTime, Math.max(0.001, seconds / 3));
  }

  /** Opens the sound. Works only inside a press; the desk calls it itself on the page's presses. */
  unlock(): void {
    if (this.abort.signal.aborted) return;
    if (!this.ctx) {
      if (typeof AudioContext === 'undefined') return;
      const ctx = new AudioContext();
      this.ctx = ctx;
      const limit = ctx.createDynamicsCompressor();
      limit.threshold.value = -10;
      limit.ratio.value = 8;
      const master = ctx.createGain();
      master.connect(limit).connect(ctx.destination);
      this.master = master;
      for (const bus of ['effects', 'music'] as const) {
        const g = ctx.createGain();
        g.gain.value = this.levels[bus];
        g.connect(master);
        this.buses.set(bus, g);
      }
      this.applyVolume(true);
    }
    this.follow();
  }

  private follow(): void {
    const { ctx } = this;
    if (!ctx || ctx.state === 'closed') return;
    const hold = this._paused || document.hidden;
    if (hold && ctx.state === 'running') void ctx.suspend();
    else if (!hold && ctx.state !== 'running') void ctx.resume().catch(() => {});
  }

  private applyVolume(atOnce = false): void {
    const { ctx, master } = this;
    if (!ctx || !master) return;
    const v = this._muted ? 0 : this._volume;
    if (atOnce) master.gain.value = v;
    else master.gain.setTargetAtTime(v, ctx.currentTime, 0.015);
  }

  private noiseBuffer(ctx: AudioContext): AudioBuffer {
    if (this.noiseData) return this.noiseData;
    const buffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = buffer.getChannelData(0);
    // A fixed sequence (xorshift), so the noise is the same on every machine.
    let s = 0x9e3779b9;
    for (let i = 0; i < d.length; i++) {
      s ^= s << 13;
      s ^= s >>> 17;
      s ^= s << 5;
      d[i] = (s | 0) / 2147483648;
    }
    this.noiseData = buffer;
    return buffer;
  }

  /** The output of one sound: a gain that rises to `level` and dies away, or null while there is nothing to hear. */
  private voice(o: { seconds: number; level?: number; attack?: number; delay?: number; at?: number; bus?: SoundBus }): { ctx: AudioContext; out: GainNode; start: number; end: number } | null {
    const { ctx } = this;
    const bus = this.buses.get(o.bus ?? 'effects');
    if (!ctx || !bus || ctx.state !== 'running') return null;
    const start = Math.max(ctx.currentTime, (o.at ?? ctx.currentTime) + (o.delay ?? 0));
    const end = start + Math.max(0.01, o.seconds);
    const out = ctx.createGain();
    out.gain.setValueAtTime(QUIET, start);
    out.gain.linearRampToValueAtTime(Math.max(QUIET, o.level ?? 0.1), start + Math.min(o.attack ?? 0.004, o.seconds / 2));
    out.gain.exponentialRampToValueAtTime(QUIET, end);
    out.connect(bus);
    return { ctx, out, start, end };
  }

  tone(o: ToneOptions): void {
    const v = this.voice(o);
    if (!v) return;
    const osc = v.ctx.createOscillator();
    osc.type = o.type ?? 'triangle';
    osc.frequency.setValueAtTime(Math.max(1, o.freq), v.start);
    if (o.slideTo !== undefined) osc.frequency.exponentialRampToValueAtTime(Math.max(1, o.slideTo), v.end);
    if (o.lowpass !== undefined) {
      const f = v.ctx.createBiquadFilter();
      f.frequency.value = o.lowpass;
      osc.connect(f).connect(v.out);
    } else osc.connect(v.out);
    osc.start(v.start);
    osc.stop(v.end + 0.02);
    osc.onended = () => v.out.disconnect();
  }

  noise(o: NoiseOptions): void {
    const v = this.voice(o);
    if (!v) return;
    const src = v.ctx.createBufferSource();
    src.buffer = this.noiseBuffer(v.ctx);
    src.loop = true;
    if (o.filter) {
      const f = v.ctx.createBiquadFilter();
      f.type = o.filter.type ?? 'lowpass';
      f.Q.value = o.filter.q ?? 1;
      f.frequency.setValueAtTime(o.filter.freq, v.start);
      if (o.filter.slideTo !== undefined) f.frequency.exponentialRampToValueAtTime(Math.max(1, o.filter.slideTo), v.end);
      src.connect(f).connect(v.out);
    } else src.connect(v.out);
    src.start(v.start);
    src.stop(v.end + 0.02);
    src.onended = () => v.out.disconnect();
  }

  /** A held sound, silent until its first `set`. It may be made before the first press and begins with it. */
  drone(o: DroneOptions): Drone {
    let nodes: { osc: OscillatorNode; hiss: AudioBufferSourceNode | null; filter: BiquadFilterNode; out: GainNode } | null = null;
    let stopped = false;
    const build = (): typeof nodes => {
      const { ctx } = this;
      const bus = this.buses.get(o.bus ?? 'effects');
      if (!ctx || !bus || ctx.state !== 'running') return null;
      const real = new Float32Array(o.partials.length + 1);
      const imag = new Float32Array(o.partials.length + 1);
      o.partials.forEach((p, i) => (imag[i + 1] = p));
      const osc = ctx.createOscillator();
      osc.setPeriodicWave(ctx.createPeriodicWave(real, imag));
      const shaper = ctx.createWaveShaper();
      shaper.curve = bend(o.drive ?? 0);
      const filter = ctx.createBiquadFilter();
      const out = ctx.createGain();
      out.gain.value = 0;
      osc.connect(shaper).connect(filter).connect(out).connect(bus);
      let hiss: AudioBufferSourceNode | null = null;
      if (o.noise) {
        hiss = ctx.createBufferSource();
        hiss.buffer = this.noiseBuffer(ctx);
        hiss.loop = true;
        const g = ctx.createGain();
        g.gain.value = o.noise;
        hiss.connect(g).connect(filter);
        hiss.start();
      }
      osc.start();
      return { osc, hiss, filter, out };
    };
    const stop = (): void => {
      if (stopped) return;
      stopped = true;
      this.stops.delete(stop);
      if (!nodes || !this.ctx) return;
      const { osc, hiss, out } = nodes;
      const end = this.ctx.currentTime + 0.12;
      out.gain.setTargetAtTime(0, this.ctx.currentTime, 0.03);
      osc.stop(end);
      hiss?.stop(end);
      osc.onended = () => out.disconnect();
    };
    this.stops.add(stop);
    return {
      set: (freq, level, lowpass) => {
        if (stopped) return;
        nodes ??= build();
        if (!nodes || !this.ctx) return;
        const t = this.ctx.currentTime;
        nodes.osc.frequency.setTargetAtTime(Math.max(1, freq), t, 0.012);
        nodes.out.gain.setTargetAtTime(Math.max(0, level), t, 0.02);
        nodes.filter.frequency.setTargetAtTime(Math.max(20, lowpass), t, 0.02);
      },
      stop,
    };
  }

  /**
   * Calls `play(step, at)` for every step of `seconds` a little before its time `at`; pass `at` on to `tone` and
   * `noise`. Steps count from 0 at each start. It waits for the first press and holds with the page.
   */
  steps(seconds: number, play: (step: number, at: number) => void): StepClock {
    let timer: ReturnType<typeof setInterval> | null = null;
    let step = 0;
    let next = 0;
    const look = (): void => {
      const { ctx } = this;
      if (!ctx || ctx.state !== 'running') return;
      // The first look, and one after a long stall (a timer slowed in the background), begin from now.
      if (next < ctx.currentTime - 0.3) next = ctx.currentTime + 0.05;
      while (next < ctx.currentTime + AHEAD_S) {
        play(step++, next);
        next += seconds;
      }
    };
    const stop = (): void => {
      if (timer !== null) clearInterval(timer);
      timer = null;
      this.stops.delete(stop);
    };
    return {
      get running() {
        return timer !== null;
      },
      start: () => {
        if (timer !== null) return;
        step = 0;
        next = -1;
        timer = setInterval(look, LOOK_MS);
        this.stops.add(stop);
      },
      stop,
    };
  }

  dispose(): void {
    for (const stop of [...this.stops]) stop();
    this.abort.abort();
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
    this.master = null;
    this.buses.clear();
  }
}
