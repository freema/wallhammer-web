import { serveWorker } from '../../packages/wallhammer-web/src/platform/worker.ts';
import { hashInts, unit } from '../../packages/wallhammer-web/src/gen-core/hash.ts';
import { NEAR_FLOATS } from '../../packages/wallhammer-web/src/gen-core/near-scatter.ts';

// Give each square one reproducible record. A broadcast acts as a fence after a posted job.
serveWorker(message => {
  if (message === null) return { value: null };
  const { i, seed } = message as { i: number; seed: number };
  const data = new Float32Array(NEAR_FLOATS);
  data[3] = 1;
  data[4] = unit(hashInts(seed, i));
  return { value: { anchor: [i, 0, 0], radiusM: 1, start: Uint32Array.of(0, 1), data } };
});
