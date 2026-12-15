import { LevelFade } from './level-fade.ts';

/** Perspective projection scale at the centre of the viewport. */
export function pixelsPerRadian(viewportHeightPx: number, fovYRad: number): number {
  return viewportHeightPx / (2 * Math.tan(fovYRad / 2));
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

  /** Returns true to draw the detailed replacement, false to draw the resident cover. */
  update(radiusM: number, distanceM: number, viewportHeightPx: number, verticalFovRadians: number, childrenReady: boolean): boolean {
    const validView = Number.isFinite(viewportHeightPx) && viewportHeightPx > 0 && verticalFovRadians > 0 && verticalFovRadians < Math.PI;
    if (validView && Number.isFinite(radiusM) && radiusM >= 0 && distanceM >= 0) {
      const diameterPx = 2 * radiusM * pixelsPerRadian(viewportHeightPx, verticalFovRadians) / Math.max(distanceM, 1e-6);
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
