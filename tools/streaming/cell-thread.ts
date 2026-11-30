// Worker script of this check: cells of test-cells.ts, the region values built here when they do not arrive. A cell
// at x = 999 throws (a generator that fails), with a function of its own name in its stack.

import { provideShared } from '../../packages/wallhammer-web/src/platform/share-thread.ts';
import { serveCellGenerator } from '../../packages/wallhammer-web/src/runtime/worker-cells.ts';
import type { CellId } from '../../packages/wallhammer-web/src/gen-core/index.ts';
import { buildRegion, testCell } from './test-cells.ts';

function generatorThatFails(cell: CellId): never {
  throw new Error(`cell ${cell.x} fails on purpose`);
}

provideShared(buildRegion);
serveCellGenerator((seed, cell) => {
  if (cell.x === 999) generatorThatFails(cell);
  return testCell(seed, cell);
});
