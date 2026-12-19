import { LevelFade } from './level-fade.ts';

/** Perspective projection scale at the centre of the viewport. */
export function pixelsPerRadian(viewportHeightPx: number, fovYRad: number): number {
  return viewportHeightPx / (2 * Math.tan(fovYRad / 2));
}

/** One measurement for `AdaptiveLod.update`. */
export interface AdaptiveLodUpdate {
  /** Radius of the object's bounding sphere, metres. */
  radiusM: number;
  /** Distance from the eye to its centre, metres. */
  distanceM: number;
  /** Height of the viewport, pixels. */
  viewportHeightPx: number;
  /** Vertical field of view, radians (a rig's `fovYDeg × π / 180`). */
  fovYRad: number;
  /** True only when the full replacement can draw this frame. */
  childrenReady: boolean;
}

/**
 * Keep one selector per object or group with a resident coarse representation.
 * Pass true for childrenReady only when the full replacement can draw this frame.
 * Use wantsDetail to schedule work even while the parent still draws.
 */
export class AdaptiveLod {
  private readonly levels: LevelFade;

  constructor(enterPixels: number, exitPixels: number) {
    if (!(enterPixels > exitPixels && exitPixels > 0 && Number.isFinite(enterPixels))) {
      throw new RangeError('Expected finite pixel thresholds with enter > exit > 0');
    }
    this.levels = new LevelFade({
      below: [(enterPixels + exitPixels) / 2],
      hysteresis: (enterPixels - exitPixels) / (enterPixels + exitPixels),
      seconds: 0,
    });
    // Begin on the coarse side when a group first appears inside the dead band.
    this.levels.update(0, 0);
  }

  get wantsDetail(): boolean {
    return this.levels.level === 0;
  }

  /**
   * Returns true to draw the detailed replacement, false to draw the resident cover.
   *
   * Throws a `RangeError` on a view that cannot be projected: `fovYRad` outside (0, π) (degrees passed for radians
   * land here) or a `viewportHeightPx` that is negative or not finite. A viewport of height 0 (a hidden canvas) and a
   * radius or distance that is negative or not a number keep the level as it is.
   *
   * An orthographic view has no field of view: skip the call for it (`view.pixelGrowth === 0`) and keep the cover you
   * draw, as `StreamedWorld` keeps its ranges.
   */
  update(o: AdaptiveLodUpdate): boolean {
    const { radiusM, distanceM, viewportHeightPx, fovYRad, childrenReady } = o;
    if (!(fovYRad > 0 && fovYRad < Math.PI)) throw new RangeError(`AdaptiveLod.update: fovYRad must be radians in (0, π), got ${fovYRad}`);
    if (!(Number.isFinite(viewportHeightPx) && viewportHeightPx >= 0)) throw new RangeError(`AdaptiveLod.update: viewportHeightPx must be a finite number of pixels, got ${viewportHeightPx}`);
    if (viewportHeightPx > 0 && Number.isFinite(radiusM) && radiusM >= 0 && distanceM >= 0) {
      const diameterPx = 2 * radiusM * pixelsPerRadian(viewportHeightPx, fovYRad) / Math.max(distanceM, 1e-6);
      this.levels.update(diameterPx, 0);
    }
    return selectLodCover(this.wantsDetail, true, childrenReady) === 'children';
  }
}

/** Select a complete drawable cover, including the reverse fallback after a jump. */
export function selectLodCover(wantsDetail: boolean, parentReady: boolean, childrenReady: boolean): 'parent' | 'children' | 'missing' {
  if (childrenReady && (wantsDetail || !parentReady)) return 'children';
  return parentReady ? 'parent' : 'missing';
}
