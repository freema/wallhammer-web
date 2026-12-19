// An eased weight: a number that moves to a goal over a given time with a smooth start and end, advanced by the
// game's time step. The post steps of the module (reach, aim, socket blends) take their weight from one; a game can
// use it for any weight of its own. Pure state: the same calls give the same values.

import { putState, takeState } from './state-bytes.ts';

/** Bytes of a `WeightFade`'s saved state (`saveState`, `stateBytes`). */
export const WEIGHT_FADE_STATE_BYTES = 6 * 8;
const STATE_VERSION = 1;
const STATE = new Float64Array(WEIGHT_FADE_STATE_BYTES / 8);
const STATE_VIEW = new Uint8Array(STATE.buffer);

/** A weight 0–1 (or any number) eased toward a goal over a set number of seconds. */
export class WeightFade {
  /** The weight now. */
  value: number;
  private from: number;
  private target: number;
  private seconds = 0;
  private t = 1;

  constructor(value = 0) {
    this.value = value;
    this.from = value;
    this.target = value;
  }

  /** The value the fade is moving to. */
  get goal(): number {
    return this.target;
  }

  /** True when the value has reached the goal. */
  get done(): boolean {
    return this.t >= 1;
  }

  /**
   * Starts moving from the value now to `goal` over `seconds` (eased: smooth start and end). 0 seconds jumps. Asking
   * for the goal it already moves to changes nothing.
   */
  to(goal: number, seconds: number): void {
    if (goal === this.target && this.t < 1) return;
    this.from = this.value;
    this.target = goal;
    this.seconds = seconds;
    if (!(seconds > 0) || goal === this.value) {
      this.value = goal;
      this.t = 1;
    } else {
      this.t = 0;
    }
  }

  /** Sets the value at once (no fade). */
  set(value: number): void {
    this.value = value;
    this.from = value;
    this.target = value;
    this.t = 1;
  }

  /** Advances by `dt` seconds; returns the value. */
  update(dt: number): number {
    if (this.t < 1 && dt > 0) {
      this.t = Math.min(1, this.t + dt / this.seconds);
      const s = this.t * this.t * (3 - 2 * this.t);
      this.value = this.t >= 1 ? this.target : this.from + (this.target - this.from) * s;
    }
    return this.value;
  }

  /** Bytes `saveState` writes (`WEIGHT_FADE_STATE_BYTES`). */
  get stateBytes(): number {
    return WEIGHT_FADE_STATE_BYTES;
  }

  /** The whole state (value, start, goal, time and progress) into `out` at `offset` (default a new array); returns it. */
  saveState(out?: Uint8Array, offset = 0): Uint8Array {
    STATE[0] = STATE_VERSION;
    STATE[1] = this.value;
    STATE[2] = this.from;
    STATE[3] = this.target;
    STATE[4] = this.seconds;
    STATE[5] = this.t;
    return putState('WeightFade', STATE_VIEW, out, offset);
  }

  /** Brings back a state written by `saveState`. */
  loadState(bytes: Uint8Array, offset = 0): void {
    takeState('WeightFade', STATE_VIEW, bytes, offset);
    if (STATE[0] !== STATE_VERSION) throw new Error('WeightFade.loadState: not a weight fade state');
    this.value = STATE[1]!;
    this.from = STATE[2]!;
    this.target = STATE[3]!;
    this.seconds = STATE[4]!;
    this.t = STATE[5]!;
  }
}
