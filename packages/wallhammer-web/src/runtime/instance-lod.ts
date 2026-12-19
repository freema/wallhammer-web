/** The last range is the visibility limit, independent of the view's resolution.
 * Scale the interior ranges together, keeping room for the last silhouette: the last split is scaled at most to
 * `lastSplitCapM` metres, left out half way from where it is written to the limit. */
export function instanceDistances(
  levels: readonly { maxDistanceM: number }[], projection: number, reference?: number, forced?: number,
  lastSplitCapM?: number,
): number[] {
  const distances = levels.map(level => level.maxDistanceM);
  const end = distances.length - 1;
  if (forced !== undefined) {
    if (!Number.isInteger(forced) || forced < 0 || forced > end) throw new RangeError('Unknown instance level');
    return [distances[end]!];
  }
  if (reference === undefined || end < 1) return distances;
  if (!(reference > 0 && Number.isFinite(reference))) throw new RangeError('Invalid reference projection');
  const lastSplit = distances[end - 1]!;
  if (lastSplitCapM !== undefined && !(lastSplitCapM > 0)) throw new RangeError('Invalid cap of the last split');
  const maxScale = lastSplitCapM === undefined ? (1 + distances[end]! / lastSplit) / 2 : lastSplitCapM / lastSplit;
  const scale = Math.min(projection / reference, maxScale);
  for (let i = 0; i < end; i++) distances[i] = distances[i]! * scale;
  return distances;
}
