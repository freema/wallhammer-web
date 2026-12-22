// The sound of the course, made by code on the engine's `SoundDesk`: the motor of the car that is driven, its tyres
// when they slide, the wind round the glider, footfalls and hooves (one per print of src/traces.ts) and a thump where
// something lands or hits. No file is loaded. Browsers keep a page silent until its first press; until then every
// call does nothing.

import { SoundDesk } from 'wallhammer-web/platform';
import type { Drone } from 'wallhammer-web/platform';

/** What there is to hear in one frame; what is absent is silent. */
export interface Heard {
  /** The car driven: its speed (m/s), how far the throttle is open (0–1) and how fast its wheels slide (m/s). */
  car?: { speed: number; throttle: number; slip: number };
  /** The air round the glider: its speed (m/s) and how hard the wings beat (0–1). */
  air?: { speed: number; beat: number };
}

/** Top speed of each gear, m/s: the motor's pitch climbs through a gear and falls back into the next. */
const GEARS = [0, 7, 13, 20, 30] as const;
const IDLE_HZ = 34;
const TOP_HZ = 118;

/** The motor's pitch at a speed: idling at rest, and in each gear from a little lower than the last one ended. */
export function motorHz(speed: number): number {
  let gear = 1;
  while (gear < GEARS.length - 1 && speed > GEARS[gear]!) gear++;
  // The share of the gear's own top speed is what the crankshaft turns at.
  const share = Math.min(1, speed / GEARS[gear]!);
  return IDLE_HZ + (TOP_HZ - IDLE_HZ) * share;
}

export class CourseSounds {
  readonly desk: SoundDesk;
  private readonly motor: Drone;
  private readonly tyres: Drone;
  private readonly wind: Drone;
  private silent = true;

  constructor(muted: boolean) {
    this.desk = new SoundDesk({ volume: 0.8, muted });
    this.motor = this.desk.drone({ partials: [1, 0.7, 0.4, 0.5, 0.2, 0.25, 0.1], noise: 0.1, drive: 0.35 });
    // Almost only noise; the low-pass corner is the colour of the sound.
    this.tyres = this.desk.drone({ partials: [0.02], noise: 1 });
    this.wind = this.desk.drone({ partials: [0.02], noise: 1 });
  }

  /** Call once per frame. Nothing to hear is written once, not every frame. */
  frame(heard: Heard): void {
    const { car, air } = heard;
    if (!car && !air && this.silent) return;
    this.silent = !car && !air;
    this.motor.set(car ? motorHz(car.speed) : IDLE_HZ, car ? 0.05 + 0.07 * car.throttle : 0, 380 + (car ? 900 * car.throttle + 26 * car.speed : 0));
    const slide = car ? Math.min(1, Math.max(0, car.slip - 1) / 6) : 0;
    this.tyres.set(90, 0.16 * slide, 900 + 900 * slide);
    this.wind.set(60, air ? Math.min(0.2, 0.0007 * air.speed ** 2) * (1 + 0.8 * air.beat) : 0, air ? 260 + 38 * air.speed + 260 * air.beat : 260);
  }

  /** A foot, a hoof or a paw put down; loose ground sounds softer and longer. */
  footfall(what: 'boot' | 'hoof', loose: boolean): void {
    const hoof = what === 'hoof';
    this.desk.noise({ seconds: loose ? 0.13 : 0.07, level: hoof ? 0.12 : 0.05, filter: { freq: loose ? 700 : 1100, slideTo: 220 } });
    if (hoof) this.desk.tone({ freq: loose ? 95 : 130, slideTo: 55, seconds: 0.09, type: 'sine', level: 0.14 });
  }

  /** Something landed or hit; `mps` is the speed it lost at once. */
  thump(mps: number): void {
    const k = Math.min(1, mps / 9);
    this.desk.tone({ freq: 90, slideTo: 34, seconds: 0.16 + 0.14 * k, type: 'sine', level: 0.12 + 0.3 * k });
    this.desk.noise({ seconds: 0.1 + 0.16 * k, level: 0.05 + 0.2 * k, filter: { freq: 900, slideTo: 160 } });
  }

  /** The glider's wings push off or catch it. */
  wings(): void {
    this.desk.noise({ seconds: 0.5, attack: 0.12, level: 0.2, filter: { freq: 240, slideTo: 700 } });
  }
}
