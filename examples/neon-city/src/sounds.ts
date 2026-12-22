// The city's sound, made by code on the engine's `SoundDesk`: a hum that thins out with the height, rain on the
// street, the craft's thrusters, and thunder that follows its lightning by the time sound takes to come. Everything
// is a held sound whose pitch, level and brightness follow the frame; nothing is loaded.

import { SoundDesk } from 'wallhammer-web/platform';
import type { Drone } from 'wallhammer-web/platform';

/** What there is to hear in one frame. */
export interface CityHeard {
  /** Height of the ear over the street, metres. */
  heightM: number;
  /** Rain falling on the ear, 0–1. */
  rain: number;
  /** The craft flown: its speed (m/s) and thrust (0–1.6), or null. */
  craft: { speed: number; thrust: number } | null;
}

const SOUND_MPS = 343;
/** Thunder from farther away is not heard. */
const THUNDER_M = 12_000;

export class CitySounds {
  readonly desk: SoundDesk;
  private readonly hum: Drone;
  private readonly rain: Drone;
  private readonly craft: Drone;
  private flying = false;

  constructor(muted: boolean) {
    this.desk = new SoundDesk({ volume: 0.7, muted });
    this.hum = this.desk.drone({ partials: [1, 0.35, 0.5, 0.15, 0.2], noise: 0.9 });
    this.rain = this.desk.drone({ partials: [0.01], noise: 1 });
    this.craft = this.desk.drone({ partials: [1, 0.2, 0.55, 0.1, 0.3, 0.1, 0.2], noise: 0.35, drive: 0.25 });
  }

  frame(h: CityHeard): void {
    const low = Math.exp(-Math.max(0, h.heightM) / 900);
    this.hum.set(48, 0.05 * low, 170 + 260 * low);
    this.rain.set(60, 0.045 * h.rain * low, 5200);
    const { craft } = h;
    if (!craft && !this.flying) return;
    this.flying = craft !== null;
    const speed = craft ? Math.abs(craft.speed) : 0;
    this.craft.set(52 + 0.5 * speed, craft ? 0.05 + 0.06 * Math.min(1.6, craft.thrust) : 0, 300 + 5 * speed + (craft ? 700 * craft.thrust : 0));
  }

  /** A strike `away` metres from the ear. */
  thunder(away: number): void {
    if (away > THUNDER_M) return;
    const near = Math.exp(-away / 4500);
    const delay = away / SOUND_MPS;
    // Near strikes crack, far ones only roll.
    if (near > 0.45) this.desk.noise({ seconds: 0.35, level: 0.35 * near, filter: { freq: 3800, slideTo: 500 }, delay });
    this.desk.noise({ seconds: 2.2 + 2 * (1 - near), attack: 0.08 + 0.5 * (1 - near), level: 0.5 * near, filter: { freq: 260 + 300 * near, slideTo: 55 }, delay });
  }
}
