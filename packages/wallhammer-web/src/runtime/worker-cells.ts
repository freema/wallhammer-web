// Cells generated in a pool of module workers: the provider on the page and the serving side in the worker script.
// The bytes of a cell travel back as a transferred buffer, with the time the worker spent on it.

import type { CellId } from '../gen-core/cell.ts';
import type { CellEdits, CellGenerator, CellProvider, CellResult, EditableCellGenerator } from '../world/index.ts';
import { decodeCell, encodeCell } from '../world/index.ts';
import { WorkerPool, serveWorker } from '../platform/index.ts';

/** What a job of `WorkerCellProvider` posts to its worker. */
export interface CellJobMessage {
  seed: number;
  cell: CellId;
  edits?: string;
}

/** Generator provider running in a pool of module workers. The worker script calls `serveCellGenerator`. */
export class WorkerCellProvider implements CellProvider {
  readonly name: string;
  readonly blocking = false;
  readonly pool: WorkerPool;
  readonly seed: number;
  private readonly edits: CellEdits | undefined;

  /** With `edits`, the edits text of a cell travels with its job when it is not empty (read when the request starts). */
  constructor(workerUrl: URL | string, seed: number, size?: number, edits?: CellEdits) {
    this.pool = new WorkerPool(workerUrl, size);
    this.seed = seed;
    this.edits = edits;
    this.name = `generator (${this.pool.size} workers)`;
  }

  /** The result carries the worker's own time for the cell (`CellResult.ms`). */
  async request(cell: CellId, signal: AbortSignal): Promise<CellResult> {
    const message: CellJobMessage = { seed: this.seed, cell: { face: cell.face, level: cell.level, x: cell.x, y: cell.y } };
    const edits = this.edits ? this.edits(cell) : '';
    if (edits) message.edits = edits;
    const job = this.pool.run<ArrayBuffer>(message);
    const onAbort = (): void => job.cancel();
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      const buf = await job.promise;
      const bytes = new Uint8Array(buf);
      const result: CellResult = { content: decodeCell(bytes), bytes, origin: 'generated' };
      if (job.ms !== undefined) result.ms = job.ms;
      return result;
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  dispose(): void {
    this.pool.dispose();
  }
}

/**
 * Inside a worker script: generates and encodes cells for `WorkerCellProvider`; the bytes are transferred. A job
 * that carries edits text hands it to the generator as the third argument.
 */
export function serveCellGenerator(generate: CellGenerator): void;
export function serveCellGenerator(generate: EditableCellGenerator): void;
export function serveCellGenerator(generate: EditableCellGenerator): void {
  serveWorker((message) => {
    const { seed, cell, edits } = message as CellJobMessage;
    const id = Object.freeze({ ...cell });
    const bytes = encodeCell(typeof edits === 'string' && edits ? generate(seed, id, edits) : generate(seed, id));
    return { value: bytes.buffer, transfer: [bytes.buffer] };
  });
}
