// Water movement: a walker's walk and run speeds over the depth of water, and whether it floats, with a band between
// the depth where it starts to float and the shallower one where it stands again (no flicker at one threshold). The
// caller samples the bed and the surface, owns the body and keeps the afloat bit of each body.

import type { WalkerTuning } from './walker.ts';

/** A knot of the profile: the depth of water in metres and the walk and run speeds there in metres per second. */
export type WaterSpeed = readonly [depthM: number, walkSpeedMps: number, runSpeedMps: number];

export interface WaterMovementOptions {
  /** Knots of increasing depth (the first at 0 or deeper); the speeds are linear between them and held beyond. */
  speeds: readonly WaterSpeed[];
  /** A floating body stands again in water shallower than this, metres. */
  standDepthM: number;
  /** A standing body floats in water at least this deep, metres; more than `standDepthM`. */
  floatDepthM: number;
}

/** One profile for the bodies of one gait (see the file comment). */
export class WaterMovement {
  private readonly speeds: WaterSpeed[];
  private readonly stand: number;
  private readonly float: number;
  private readonly scratch: Pick<WalkerTuning, 'walkSpeedMps' | 'runSpeedMps'> = { walkSpeedMps: 0, runSpeedMps: 0 };

  constructor(options: WaterMovementOptions) {
    const { speeds, standDepthM, floatDepthM } = options;
    if (!speeds.length || !(standDepthM > 0 && standDepthM < floatDepthM && Number.isFinite(floatDepthM))) {
      throw new RangeError('WaterMovement: a speed profile and a positive standDepthM below floatDepthM');
    }
    let last = -1;
    this.speeds = speeds.map(([depth, walk, run]): WaterSpeed => {
      if (!Number.isFinite(depth) || depth < 0 || depth <= last || !Number.isFinite(walk) || walk < 0 || !Number.isFinite(run) || run < 0) {
        throw new RangeError('WaterMovement: increasing depths and finite speeds of 0 or more');
      }
      last = depth;
      return [depth, walk, run];
    });
    this.stand = standDepthM;
    this.float = floatDepthM;
  }

  /**
   * The walk and run speeds at `depth` metres, written to `out` and returned: linear between knots, held outside them;
   * a depth that is no number is dry (the first knot). `out` fits `Walker.retune` as it is. Allocates nothing.
   */
  speedsAt<T extends Pick<WalkerTuning, 'walkSpeedMps' | 'runSpeedMps'>>(depth: number, out: T): T {
    const knots = this.speeds;
    if (!(depth > knots[0]![0])) {
      out.walkSpeedMps = knots[0]![1];
      out.runSpeedMps = knots[0]![2];
      return out;
    }
    for (let i = 1; i < knots.length; ++i) {
      const a = knots[i - 1]!, b = knots[i]!;
      if (depth <= b[0]) {
        const k = (depth - a[0]) / (b[0] - a[0]);
        out.walkSpeedMps = a[1] + (b[1] - a[1]) * k;
        out.runSpeedMps = a[2] + (b[2] - a[2]) * k;
        return out;
      }
    }
    const end = knots[knots.length - 1]!;
    out.walkSpeedMps = end[1];
    out.runSpeedMps = end[2];
    return out;
  }

  /** Whether a body floats at `depth` metres: it starts at `floatDepthM` and stands again below `standDepthM`. */
  afloat(depth: number, wasAfloat: boolean): boolean {
    return depth >= (wasAfloat ? this.stand : this.float);
  }

  /**
   * One step's water for a body: retunes its walk and run speeds to `depthM` (`speedsAt`) and returns whether it floats
   * now (`afloat`); keep that for the next call. Takes a `Walker` or a `ChartWalker`. Allocates nothing.
   */
  apply(body: { retune(o: Partial<WalkerTuning>): void }, depthM: number, wasAfloat: boolean): boolean {
    body.retune(this.speedsAt(depthM, this.scratch));
    return this.afloat(depthM, wasAfloat);
  }
}
