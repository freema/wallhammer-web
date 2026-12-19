import { pixelsPerRadian } from '../core/index.ts';

export interface StreamingProjectionOptions {
  /** Height of the view, CSS or device pixels (as the error budget is meant). */
  viewportHeightPx: number;
  /** Vertical field of view, radians. */
  fovYRad: number;
  /** Cells nearer than this many of their own edges are always split. */
  minSplitEdges: number;
  /** `ScreenErrorConfig.maxErrorPx`. */
  maxErrorPx: number;
  /** `ScreenErrorConfig.errorPerEdge`. */
  errorPerEdge: number;
}

/**
 * Projection scale (pixels per radian) for selection by screen-space error with a smallest split distance: the
 * larger of the view's own scale and `minSplitEdges · maxErrorPx / errorPerEdge`.
 */
export function streamingProjectionScale(o: StreamingProjectionOptions): number {
  return Math.max(pixelsPerRadian(o.viewportHeightPx, o.fovYRad), (o.minSplitEdges * o.maxErrorPx) / o.errorPerEdge);
}
