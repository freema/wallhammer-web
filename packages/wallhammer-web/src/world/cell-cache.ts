// A provider in front of another one that keeps finished cells in a byte store: a cell asked for a second time (in
// this visit or a later one) is read back instead of being built again. The store is a port; in a browser it is the
// byte store of `platform`, in a test a plain map. What is stored are the bytes of the cell format, so a cell from the
// cache is exactly the cell the inner provider made.
//
// The key of a cell holds a caller-given version (whatever its content depends on: the data's fingerprint, the
// generator's domain version, the world seed), so content made from other data is never read back. A store is a
// speed-up only: a miss, a broken entry or a store that fails gives the cell of the inner provider, byte for byte.

import type { CellId } from '../gen-core/cell.ts';
import { cellKey } from '../gen-core/cell.ts';
import { decodeCell, encodeCell } from './cell-format.ts';
import type { CellEdits, CellProvider, CellResult } from './providers.ts';

/** Where cached cells are kept. `get` answers `null` for a key it does not hold; neither call may reject. */
export interface CellStore {
  get(key: string): Promise<Uint8Array | null>;
  put(key: string, bytes: Uint8Array): Promise<void>;
}

/** Counters of a cached provider, for a status line. */
export interface CellCacheStats {
  /** Cells read back from the store, and cells the inner provider had to make. */
  hits: number;
  misses: number;
  /** Stored cells that could not be decoded (they are made again and written over). */
  broken: number;
  /** Bytes read from and written to the store. */
  bytesRead: number;
  bytesWritten: number;
  /** Cells handed to the store for writing. */
  writes: number;
}

function aborted(): Error {
  const e = new Error('cell request cancelled');
  e.name = 'AbortError';
  return e;
}

export class CachedCellProvider implements CellProvider {
  readonly name: string;
  readonly blocking = false;
  readonly stats: CellCacheStats = { hits: 0, misses: 0, broken: 0, bytesRead: 0, bytesWritten: 0, writes: 0 };
  private readonly inner: CellProvider;
  private readonly store: CellStore;
  private readonly version: string;

  private readonly edits: CellEdits | undefined;

  /**
   * Version the base data by generator and seed. For an editable world supply the same edits source as
   * the inner provider. Only unmodified cells use the store. Refresh affected cells when edits change.
   */
  constructor(inner: CellProvider, store: CellStore, version: string, edits?: CellEdits) {
    this.edits = edits;
    this.inner = inner;
    this.store = store;
    this.version = version;
    this.name = `cache (${inner.name})`;
  }

  /** The store key of a cell: the version, then the cell. A store can drop every key without this prefix. */
  get prefix(): string {
    return `${this.version}/`;
  }

  key(cell: CellId): string {
    return `${this.prefix}${cellKey(cell)}`;
  }

  async request(cell: CellId, signal: AbortSignal): Promise<CellResult> {
    if (signal.aborted) throw aborted();
    if (this.edits?.(cell)) return this.inner.request(cell, signal);
    const key = this.key(cell);
    // The read is not waited for once the signal fires; a store that rejects counts as a miss.
    const stored = await untilAborted(this.store.get(key).catch(() => null), signal);
    if (signal.aborted) throw aborted();
    // An edit may have arrived while storage was reading. Never populate a base key from that request.
    if (this.edits?.(cell)) return this.inner.request(cell, signal);
    if (stored) {
      try {
        const content = decodeCell(stored);
        if (cellKey(content.cell) !== cellKey(cell)) throw new Error('cached cell address mismatch');
        this.stats.hits++;
        this.stats.bytesRead += stored.byteLength;
        return { content, bytes: stored, origin: 'file' };
      } catch {
        this.stats.broken++;
      }
    }
    const made = await this.inner.request(cell, signal);
    if (signal.aborted) throw aborted();
    this.stats.misses++;
    const bytes = made.bytes ?? encodeCell(made.content);
    this.stats.bytesWritten += bytes.byteLength;
    this.stats.writes++;
    // Not awaited: the cell is drawn while the store writes. A write that fails only means the cell is made again.
    void this.store.put(key, bytes).catch(() => {});
    return made;
  }
}

/** Resolves as `p`, or rejects with an `AbortError` as soon as the signal fires. */
function untilAborted<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(aborted());
    signal.addEventListener('abort', onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(e);
      },
    );
  });
}
