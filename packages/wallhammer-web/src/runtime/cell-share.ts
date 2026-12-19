// The glue between a keyed share (platform) and cells generated in workers: the keys a cell needs are a function of
// the world seed and the cell, and the share hands their values to a worker before its cell job runs. The generator
// reads them with `sharedValue(key)`; the worker script names their builder with `provideShared`, which also builds
// them when they do not arrive in time, so a cell's bytes are the same with the share and without it.

import type { Disposer } from '../base/dispose.ts';
import type { CellId } from '../gen-core/cell.ts';
import type { KeyedShare } from '../platform/index.ts';
import type { CellJobMessage, WorkerCellProvider } from './worker-cells.ts';

/** The keys of shared values the generator needs for a cell: a pure function of the seed and the cell. */
export type CellShareKeys = (seed: number, cell: CellId) => readonly string[];

/**
 * Serves the workers of `provider` from `share`: before each cell job, the values of `keys(seed, cell)` are posted
 * to that worker (built once per page, by the share's builder), and the job waits for those still being built (at
 * most the share's `waitMs`, after which the worker builds them itself). Returns the function that stops it.
 */
export function shareCellKeys(provider: WorkerCellProvider, share: KeyedShare, keys: CellShareKeys): Disposer {
  return share.serve(provider.pool, (message) => {
    const m = message as Partial<CellJobMessage>;
    return m && typeof m.seed === 'number' && m.cell ? keys(m.seed, m.cell) : [];
  });
}
