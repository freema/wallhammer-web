/** Water depth in metres and the walk and run limits there in metres per second. */
export type WaterSpeed = readonly [depthM: number, walk: number, run: number];

/**
 * Shared tuning for a walker at varying water depths. The caller samples the bed and surface,
 * owns the body and supplies the depth profile. Keep the afloat bit with each body.
 */
export class WaterMovement {
  private readonly speeds: WaterSpeed[];
  private readonly stand: number;
  private readonly float: number;

  constructor(speeds: readonly WaterSpeed[], standDepthM: number, floatDepthM: number) {
    if (!speeds.length || !(standDepthM > 0 && standDepthM < floatDepthM && Number.isFinite(floatDepthM))) {
      throw new RangeError('Expected a speed profile and positive stand depth below float depth');
    }
    let last = -1;
    this.speeds = speeds.map(([depth, walk, run]): WaterSpeed => {
      if (!Number.isFinite(depth) || depth < 0 || depth <= last || !Number.isFinite(walk) || walk < 0 || !Number.isFinite(run) || run < 0) {
        throw new RangeError('Expected increasing depths and finite non-negative speeds');
      }
      last = depth;
      return [depth, walk, run];
    });
    this.stand = standDepthM;
    this.float = floatDepthM;
  }

  /** Linear between knots, clamped outside. Missing depth is dry. */
  speedsAt(depth: number): { walk: number; run: number } {
    const knots = this.speeds;
    if (!(depth > knots[0]![0])) return { walk: knots[0]![1], run: knots[0]![2] };
    for (let i = 1; i < knots.length; ++i) {
      const a = knots[i - 1]!, b = knots[i]!;
      if (depth <= b[0]) {
        const k = (depth - a[0]) / (b[0] - a[0]);
        return { walk: a[1] + (b[1] - a[1]) * k, run: a[2] + (b[2] - a[2]) * k };
      }
    }
    const end = knots[knots.length - 1]!;
    return { walk: end[1], run: end[2] };
  }

  /** Enter at the upper threshold, leave only below the lower threshold. */
  afloat(depth: number, wasAfloat: boolean): boolean {
    return depth >= (wasAfloat ? this.stand : this.float);
  }
}
