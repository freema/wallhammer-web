import { pixelsPerRadian } from '../core/index.ts';

/** Projection scale for terrain selection with a minimum split distance in cell edges. */
export function streamingProjectionScale(
  viewportHeightPx: number, verticalFovRad: number, minSplitEdges: number, maxErrorPx: number, errorPerEdge: number,
): number {
  return Math.max(pixelsPerRadian(viewportHeightPx, verticalFovRad), minSplitEdges * maxErrorPx / errorPerEdge);
}
