// Worker script of plans=shared and plans=own: the cells with the markers of their region's plan (region-plans.ts).
// The plan builder is named here too: a plan that was not handed over (plans=own, or after the wait) is built here.
// A worker keeps the plans of the last few regions it worked in (plans=own builds them all here; plans=shared drops
// the ones the page forgets as well): a long flight does not pile up plans.
import { forgetSharedValue, provideShared } from 'wallhammer-web/platform';
import { serveCellGenerator } from 'wallhammer-web/runtime';
import type { CellId } from 'wallhammer-web/gen-core';
import { buildPlanFromKey, generatePlannedCell, planKeys } from './region-plans.ts';

/** Plans a worker keeps: a 5 × 5 block of regions around the viewer. */
const KEEP = 25;
/** Plan keys in the order of last use (the oldest first). */
const used = new Set<string>();

provideShared(buildPlanFromKey);
serveCellGenerator((seed: number, cell: CellId) => {
  const content = generatePlannedCell(seed, cell);
  for (const key of planKeys(seed, cell)) {
    used.delete(key);
    used.add(key);
  }
  for (const key of used) {
    if (used.size <= KEEP) break;
    used.delete(key);
    forgetSharedValue(key);
  }
  return content;
});
