// Failed cell jobs of a `StreamedWorld`: what failed, how often, the last error, and when the next attempt may run.
// The streaming manager decides *what* is requested; this decides only *when* a request for a cell that failed
// before is handed to the provider: the wait grows with every failed attempt, up to a cap. It is kept by cell key
// for as long as the cell keeps failing, also while the manager forgets the cell between requests (a cell that is
// not wanted for one step loses its record there, and with it the manager's own back-off).
//
// The first failure of a cell is reported once: to `onCellError` (every attempt, with its number), or without it as
// one console warning per cell.

import type { CellId } from '../gen-core/cell.ts';

/** Waits between attempts of a failing cell. */
export interface CellRetryOptions {
  /** Wait after the first failure, ms. Default 1,000. */
  firstMs?: number;
  /** Longest wait, ms; each failure doubles the wait up to it. Default 30,000. */
  maxMs?: number;
}

/** One failing cell, for a status line. */
export interface FailingCell {
  key: string;
  cell: CellId;
  /** Failed attempts since the cell last succeeded (or since the last reset). */
  attempts: number;
  /** Message of the last error. */
  message: string;
  /** Wait before the next attempt may start, ms from now (0: it may run). */
  retryInMs: number;
}

/** Called for every failed attempt of a cell (attempt 1, 2, …), with the error the provider gave. */
export type CellErrorListener = (cell: CellId, error: Error, attempt: number) => void;

interface Failure {
  cell: CellId;
  attempts: number;
  message: string;
  /** Wall-clock time (ms) before which the cell is not handed to the provider again. */
  notBefore: number;
}

/** Entries listed in `FailingCell` lists at most. */
const LIST = 8;

export class CellRetry {
  private readonly firstMs: number;
  private readonly maxMs: number;
  private readonly failures = new Map<string, Failure>();
  private readonly warned = new Set<string>();
  private readonly listener: CellErrorListener | null;
  private readonly now: () => number;

  constructor(options: CellRetryOptions, listener: CellErrorListener | null, now: () => number) {
    this.firstMs = Math.max(0, options.firstMs ?? 1000);
    this.maxMs = Math.max(this.firstMs, options.maxMs ?? 30_000);
    this.listener = listener;
    this.now = now;
  }

  /** Distinct cells failing now. */
  get count(): number {
    return this.failures.size;
  }

  /**
   * A job of the cell failed: counts the attempt, sets the wait, then reports it. An exception of the listener is
   * logged and goes no further. Returns the attempt's number.
   */
  failed(key: string, cell: CellId, error: unknown): number {
    const e = error instanceof Error ? error : new Error(String(error));
    const f = this.failures.get(key) ?? { cell, attempts: 0, message: '', notBefore: 0 };
    f.attempts++;
    f.message = e.message;
    f.notBefore = this.now() + Math.min(this.maxMs, this.firstMs * 2 ** Math.min(30, f.attempts - 1));
    this.failures.set(key, f);
    if (this.listener) {
      try {
        this.listener(cell, e, f.attempts);
      } catch (err) {
        console.error(`streaming: onCellError threw for cell ${key}:`, err);
      }
    } else if (!this.warned.has(key)) {
      this.warned.add(key);
      console.warn(`streaming: cell ${key} failed (attempt ${f.attempts}; later attempts of this cell are not reported here):`, e);
    }
    return f.attempts;
  }

  /** The cell's content arrived: it is no longer failing. */
  succeeded(key: string): void {
    this.failures.delete(key);
    this.warned.delete(key);
  }

  /** Is the cell failing now? */
  has(key: string): boolean {
    return this.failures.has(key);
  }

  /** Failing cells whose wait is not over. */
  waiting(): number {
    const t = this.now();
    let n = 0;
    for (const f of this.failures.values()) if (f.notBefore > t) n++;
    return n;
  }

  /** The shortest wait still running, ms, or null when no failing cell waits. */
  nextWaitMs(): number | null {
    const t = this.now();
    let best = Infinity;
    for (const f of this.failures.values()) if (f.notBefore > t) best = Math.min(best, f.notBefore - t);
    return best === Infinity ? null : best;
  }

  /** How long a new attempt of the cell must still wait, ms (0 when it may run now or never failed). */
  waitMs(key: string): number {
    const f = this.failures.get(key);
    return f ? Math.max(0, f.notBefore - this.now()) : 0;
  }

  /** Forgets the failures of these cells (all with no argument): they are tried at once when next requested. */
  reset(keys?: Iterable<string>): void {
    if (!keys) {
      this.failures.clear();
      this.warned.clear();
      return;
    }
    for (const k of keys) {
      this.failures.delete(k);
      this.warned.delete(k);
    }
  }

  /** The failing cells, most attempts first, then by key; at most `LIST`. */
  list(): FailingCell[] {
    const t = this.now();
    return [...this.failures]
      .sort((a, b) => b[1].attempts - a[1].attempts || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
      .slice(0, LIST)
      .map(([key, f]) => ({ key, cell: f.cell, attempts: f.attempts, message: f.message, retryInMs: Math.max(0, f.notBefore - t) }));
  }
}
