// What a blast sounds and feels like, made by code: the boom at once, every piece that lands a little later with the
// time the presentation gives it, and a rumble under a large collapse. Uses the engine's `SoundDesk` (tones and
// filtered noise, silent until the page's first press) and `Haptics` (where the device has a motor).

import { Haptics, SoundDesk } from 'wallhammer-web/platform';

/** Landings that get a sound of their own per event: more would only be noise. */
const MAX_THUDS = 14;

export class BlastSounds {
  readonly desk: SoundDesk;
  private readonly haptics = new Haptics();

  constructor(muted: boolean) {
    this.desk = new SoundDesk({ volume: 0.9, muted });
  }

  /** The boom: deeper and longer with the energy, duller and softer from afar (`away` in metres). */
  blast(energy: number, away: number): void {
    const size = Math.min(1, Math.sqrt(energy / 5000));
    const near = 1 / (1 + away / 70);
    this.desk.tone({ freq: 120 - 50 * size, slideTo: 26, seconds: 0.35 + 0.5 * size, type: 'sine', level: (0.3 + 0.5 * size) * near });
    this.desk.noise({ seconds: 0.25 + 0.6 * size, level: (0.25 + 0.35 * size) * near, filter: { freq: 900 + 5200 * near, slideTo: 110 } });
    this.haptics.buzz(Math.round(14 + 46 * size));
  }

  /** Pieces that land `at` seconds from now; the earliest ones are heard. */
  landings(at: readonly number[], away: number): void {
    const near = 1 / (1 + away / 70);
    const list = [...at].sort((a, b) => a - b);
    const every = Math.max(1, Math.ceil(list.length / MAX_THUDS));
    for (let i = 0; i < list.length; i += every) {
      const delay = Math.max(0, list[i]!);
      // Alternating pitches: a heap of masonry, not one drum.
      const freq = 95 - 13 * (i % 4);
      this.desk.tone({ freq, slideTo: 38, seconds: 0.18, type: 'sine', level: 0.22 * near, delay });
      this.desk.noise({ seconds: 0.22, level: 0.16 * near, filter: { freq: 1400, slideTo: 240 }, delay });
    }
    if (list.length > 20) this.desk.noise({ seconds: list.at(-1)! + 0.8, attack: 0.3, level: 0.2 * near, filter: { freq: 130, slideTo: 60 } });
  }
}
