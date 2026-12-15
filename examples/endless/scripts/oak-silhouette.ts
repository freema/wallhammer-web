// Run from the workspace root with node examples/endless/scripts/oak-silhouette.ts.
import { compareMeshSilhouettes } from 'wallhammer-web/tools';
import { generateOak } from '../src/shapes.ts';

const seed = 7;
const fine = generateOak(seed, 0), coarse = generateOak(seed, 1);
// Sample the same 8 m radius, 24 m tall instance in both levels, at two projected heights.
for (const height of [32, 128]) {
  for (const degrees of [0, 30, 60, 90]) {
    const yaw = degrees * Math.PI / 180;
    const diff = compareMeshSilhouettes(fine, coarse, {
      width: height, height,
      project: (x, y, z) => [height * (0.5 + (x * Math.cos(yaw) - z * Math.sin(yaw)) / 3), height * (1 - y)],
    });
    if (diff.mismatch === null || !diff.reference || !diff.candidate) throw new Error('Empty oak projection');
    console.log(`seed ${seed}, ${height}px, yaw ${degrees}°: ${diff.missing} missing, ${diff.added} added, ${(100 * diff.mismatch).toFixed(1)}% mismatch`);
  }
}
