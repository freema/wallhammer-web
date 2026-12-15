/** The last range is the visibility limit, independent of the view's resolution.
 * Scale the interior ranges together, keeping room for the last silhouette. */
export function instanceDistances(
  levels: readonly { maxDistance: number }[], projection: number, reference?: number, forced?: number,
): number[] {
  const distances = levels.map(level => level.maxDistance);
  const end = distances.length - 1;
  if (forced !== undefined) {
    if (!Number.isInteger(forced) || forced < 0 || forced > end) throw new RangeError('Unknown instance level');
    return [distances[end]!];
  }
  if (reference === undefined || end < 1) return distances;
  if (!(reference > 0 && Number.isFinite(reference))) throw new RangeError('Invalid reference projection');
  const lastSplit = distances[end - 1]!;
  const maxScale = (1 + distances[end]! / lastSplit) / 2;
  const scale = Math.min(projection / reference, maxScale);
  for (let i = 0; i < end; i++) distances[i] = distances[i]! * scale;
  return distances;
}
