// A keyed share: data that jobs need, found out per job, built once per page and handed to every worker that needs
// it. A job declares its keys before it runs (a function of the job's message); each key is built once by one builder
// (a callback on the page, or a dedicated worker script), every worker that runs a job needing it gets a structured
// copy and adopts it, and only then runs the job. A worker that gets no answer within the wait builds the value for
// itself (share-thread.ts), so correctness never depends on the share.
//
// The contract: the builder is a pure function of the key. The value a worker adopts then equals the one it would
// build, and what a job makes from it (the bytes of a cell) is the same with the share, without it, or after a
// timeout. Built values may be kept between page loads in a byte store, encoded by a codec the caller gives.

import type { Disposer } from '../base/dispose.ts';
import type { ByteStore } from './byte-store.ts';
import type { ShareMessage } from './share-thread.ts';
import type { WorkerPoolShare } from './worker.ts';
import { WorkerPool, serveWorker } from './worker.ts';

/** Encodes values of a share as bytes for a store, and back. `decode` may throw on bytes it does not accept. */
export interface ShareCodec {
  encode(value: unknown): Uint8Array;
  decode(bytes: Uint8Array): unknown;
}

export interface KeyedShareOptions {
  /** Builds the value of a key on the page (it may return a promise). Pure: the same key always gives an equal value. */
  build?: (key: string) => unknown;
  /**
   * Instead of `build`: a module worker script that calls `serveShareBuilder` with the same pure builder the job
   * workers use. The share starts `builders` such workers (default 1) and builds every key there.
   */
  builderUrl?: URL | string;
  builders?: number;
  /** How long a worker waits for a key before it builds the value itself, ms. Default 20,000. */
  waitMs?: number;
  /**
   * Keeps built values between page loads: a key is read from the store before it is built, and written after. The
   * store must be keyed (its version) by everything that changes the values; it is a speed-up only. Needs `codec`.
   */
  store?: Pick<ByteStore, 'get' | 'put'>;
  codec?: ShareCodec;
}

/** One key of a share, for a status line. */
export interface SharedKeyStats {
  key: string;
  state: 'pending' | 'ready' | 'failed';
  /** Where the value came from: built on the page (or its builder worker), or read from the store. */
  source: 'built' | 'store' | null;
  /** Time from the first need to the value, ms. */
  ms: number;
  /** Workers that got a copy. */
  adopted: number;
  error?: string;
}

export interface KeyedShareStats {
  keys: number;
  pending: number;
  ready: number;
  failed: number;
  /**
   * Values built by the share's builder, values read from the store, and values handed to the store's `put` (a
   * submission: whether the store kept it is the store's to say, for example `KeptStore.stats.writes`).
   */
  built: number;
  fromStore: number;
  submitted: number;
  /** Copies posted to workers. */
  adopted: number;
  /** Per worker thread of every served pool: what it built itself (not adopted) and how long its jobs waited. */
  threads: { pool: number; thread: number; jobs: number; built: number; buildMs: number; waitedMs: number }[];
  /** Sum of `threads[].built`: values built by workers for themselves. */
  selfBuilt: number;
  entries: SharedKeyStats[];
}

interface Entry {
  key: string;
  state: 'pending' | 'ready' | 'failed';
  source: 'built' | 'store' | null;
  value: unknown;
  error: string | undefined;
  promise: Promise<unknown>;
  t0: number;
  ms: number;
  /** Workers that hold a copy, workers that wait for one, and every worker told anything of this key. */
  holders: Set<Worker>;
  waiting: Set<Worker>;
  told: Set<Worker>;
}

const DEFAULT_WAIT_MS = 20_000;

/** Inside a dedicated builder worker of a `KeyedShare` (`builderUrl`): answers each key with the built value. */
export function serveShareBuilder(build: (key: string) => unknown): void {
  serveWorker((message) => ({ value: build(message as string) }));
}

export class KeyedShare {
  /** How long a worker waits for a key before it builds the value itself, ms. */
  readonly waitMs: number;
  private readonly build: (key: string) => unknown;
  private readonly builderPool: WorkerPool | null;
  private readonly store: Pick<ByteStore, 'get' | 'put'> | null;
  private readonly codec: ShareCodec | null;
  private readonly entries = new Map<string, Entry>();
  private readonly pools: { pool: WorkerPool; stop: () => void }[] = [];
  private totals = { built: 0, fromStore: 0, submitted: 0, adopted: 0 };

  constructor(o: KeyedShareOptions) {
    if (!o.build && !o.builderUrl) throw new Error('KeyedShare needs build or builderUrl');
    if (o.store && !o.codec) throw new Error('KeyedShare: a store needs a codec');
    this.waitMs = o.waitMs ?? DEFAULT_WAIT_MS;
    this.builderPool = o.build ? null : new WorkerPool(o.builderUrl!, Math.max(1, o.builders ?? 1));
    this.build = o.build ?? ((key) => this.builderPool!.run(key).promise);
    this.store = o.store ?? null;
    this.codec = o.codec ?? null;
  }

  /** Starts making the values of these keys ahead of need (each once). */
  want(keys: Iterable<string>): void {
    for (const k of keys) this.entry(k);
  }

  /** The value of `key` on the page: read from the store or built, once. Rejects when the builder failed. */
  get(key: string): Promise<unknown> {
    return this.entry(key).promise;
  }

  /** Is the value of `key` built (or read) and ready to post? */
  ready(key: string): boolean {
    return this.entries.get(key)?.state === 'ready';
  }

  /**
   * Serves a pool: before each of its jobs, `needs(message)` names the keys the job needs; the values ready are
   * posted to that worker first, the others when they are built, and the job waits in the worker for them (at most
   * `waitMs`). A pool may be served by several shares. Returns the function that stops it.
   */
  serve(pool: WorkerPool, needs: (message: unknown) => readonly string[]): Disposer {
    const hook: WorkerPoolShare = {
      beforeJob: (worker, _thread, message) => {
        const keys = needs(message);
        if (keys.length === 0) return null;
        for (const k of keys) this.deliver(worker, this.entry(k));
        return { keys, waitMs: this.waitMs };
      },
    };
    const detach = pool.attachShare(hook);
    const item = {
      pool,
      stop: () => {
        detach();
        const i = this.pools.indexOf(item);
        if (i >= 0) this.pools.splice(i, 1);
      },
    };
    this.pools.push(item);
    return item.stop;
  }

  /**
   * Forgets a key on the page and in every worker that was told of it (holders, workers waiting for it, workers told
   * it failed); it is built again when next needed. A job waiting for it in a worker stops waiting and builds it
   * itself; a job running keeps what it read. A pending build still finishes, but its value is not posted.
   */
  forget(key: string): void {
    const e = this.entries.get(key);
    if (!e) return;
    this.entries.delete(key);
    e.waiting.clear();
    for (const w of e.told) post(w, { wh: 'share', key, drop: true });
  }

  /** Keys held on the page now (pending, ready or failed). */
  keys(): string[] {
    return [...this.entries.keys()];
  }

  /** Counters, and with `entries` (default true) one line per key, sorted by key. */
  stats(o: { entries?: boolean } = {}): KeyedShareStats {
    const entries: SharedKeyStats[] = [];
    let pending = 0;
    let ready = 0;
    let failed = 0;
    for (const e of this.entries.values()) {
      if (e.state === 'pending') pending++;
      else if (e.state === 'ready') ready++;
      else failed++;
      if (o.entries ?? true) entries.push({ key: e.key, state: e.state, source: e.source, ms: e.ms, adopted: e.holders.size, ...(e.error !== undefined ? { error: e.error } : {}) });
    }
    entries.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    const threads: KeyedShareStats['threads'] = [];
    this.pools.forEach(({ pool }, i) => pool.threads.forEach((t, k) => threads.push({ pool: i, thread: k, jobs: t.jobs, built: t.built, buildMs: t.buildMs, waitedMs: t.waitedMs })));
    return { keys: this.entries.size, pending, ready, failed, ...this.totals, threads, selfBuilt: threads.reduce((s, t) => s + t.built, 0), entries };
  }

  /** Stops serving every pool and ends the builder workers. Values already posted stay in the workers. */
  dispose(): void {
    for (const p of [...this.pools]) p.stop();
    this.builderPool?.dispose();
  }

  private entry(key: string): Entry {
    let e = this.entries.get(key);
    if (e) return e;
    const made: Entry = { key, state: 'pending', source: null, value: undefined, error: undefined, promise: Promise.resolve(), t0: performance.now(), ms: 0, holders: new Set(), waiting: new Set(), told: new Set() };
    e = made;
    this.entries.set(key, made);
    made.promise = this.make(key).then(
      ({ value, source }) => {
        made.value = value;
        made.source = source;
        made.state = 'ready';
        made.ms = performance.now() - made.t0;
        if (this.entries.get(key) === made) for (const w of made.waiting) this.deliver(w, made);
        made.waiting.clear();
        return value;
      },
      (err: unknown) => {
        made.state = 'failed';
        made.error = err instanceof Error ? err.message : String(err);
        made.ms = performance.now() - made.t0;
        // Only for the entry still held: a key forgotten meanwhile may have a new entry, whose waits are its own.
        if (this.entries.get(key) === made) for (const w of made.waiting) post(w, { wh: 'share', key, failed: true });
        made.waiting.clear();
        throw err;
      },
    );
    // A failure is reported through `stats` and `get`; nobody has to wait for the promise.
    made.promise.catch(() => {});
    return made;
  }

  private async make(key: string): Promise<{ value: unknown; source: 'built' | 'store' }> {
    if (this.store && this.codec) {
      const bytes = await this.store.get(key).catch(() => null);
      if (bytes) {
        try {
          const value = this.codec.decode(bytes);
          this.totals.fromStore++;
          return { value, source: 'store' };
        } catch {
          // Bytes the codec refuses are a miss: built again and written over.
        }
      }
    }
    const value = await this.build(key);
    this.totals.built++;
    if (this.store && this.codec) {
      try {
        const bytes = this.codec.encode(value);
        this.totals.submitted++;
        void this.store.put(key, bytes).catch(() => {});
      } catch {
        // A value the codec cannot encode is simply not kept.
      }
    }
    return { value, source: 'built' };
  }

  /** Posts what a worker needs of one entry: the value when ready, a failure, or a note to post the value later. */
  private deliver(worker: Worker, e: Entry): void {
    if (e.holders.has(worker)) return;
    e.told.add(worker);
    if (e.state === 'ready') {
      if (post(worker, { wh: 'share', key: e.key, value: e.value })) {
        e.holders.add(worker);
        this.totals.adopted++;
      } else post(worker, { wh: 'share', key: e.key, failed: true });
    } else if (e.state === 'failed') post(worker, { wh: 'share', key: e.key, failed: true });
    else e.waiting.add(worker);
  }
}

/** Posts a message; false when it could not be sent (a value that cannot be copied, a worker that is gone). */
function post(worker: Worker, m: ShareMessage): boolean {
  try {
    worker.postMessage(m);
    return true;
  } catch {
    return false;
  }
}
