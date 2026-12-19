// Web Workers and network reads: the only place in the engine that touches the Worker API or fetch. A pool of module
// workers runs pure jobs off the main thread; typed arrays travel as transferred buffers, never copied. Jobs wait in
// one queue and each worker runs one job at a time, so a job that is cancelled before it starts never runs and one
// that is running finishes and is dropped by its caller.
//
// A pool may serve keyed shares (share.ts): before a job is posted, each share names the keys the job needs and posts
// the values it has to that worker first; the job then waits in the worker for the rest (share-thread.ts).
//
// A worker that reports an error outside a job's handler (its script failed to load, an uncaught error in a timer) is
// retired: its running job rejects with that error, it gets no further work and its late replies are ignored. The
// others carry on; once every worker is retired, queued and later jobs reject with the last such error. A job that
// cannot be posted (a share's callback threw, a message that cannot be copied) rejects alone and its worker stays.

import type { Disposer } from '../base/dispose.ts';
import type { ThreadShareReport } from './share-thread.ts';
import { awaitShared, beginShareReport, endShareReport, isShareMessage, receiveShare } from './share-thread.ts';

/** A job handed to the pool. */
export interface WorkerJob<R> {
  readonly promise: Promise<R>;
  /** Once posted, cancelling rejects the promise but cannot interrupt the worker's computation. */
  readonly posted?: boolean;
  /** Removes the job from the queue if it has not started; a running job finishes and its promise rejects. */
  cancel(): void;
  /**
   * Time the worker spent in the job by its own clock, ms (without the wait for shared values); set once the job has
   * answered (before `promise` settles), undefined before.
   */
  readonly ms: number | undefined;
}

interface Pending {
  id: number;
  message: unknown;
  transfer: Transferable[];
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
  cancelled: boolean;
  posted?: boolean;
  /** Part of a `broadcast`: its reply does not count in `timing`. */
  broadcast?: boolean;
  /** Time the worker spent in the job, set from its reply. */
  ms?: number | undefined;
}

interface Reply {
  id: number;
  ok: boolean;
  value?: unknown;
  error?: string;
  /** The stack text of the error in the worker. */
  stack?: string;
  /** Time in the job's handler, ms (without the wait for shared values). */
  ms?: number;
  /** Shared values the worker built itself during the job, and the time it took (part of `ms`). */
  built?: string[];
  buildMs?: number;
  /** Time the job waited for shared values before it started, ms. */
  waitedMs?: number;
}

/** What the worker thread of a pool did so far (`WorkerPool.threads`). */
export interface WorkerThreadStats {
  /** Jobs answered (broadcasts not counted) and the time in them, ms. */
  jobs: number;
  ms: number;
  /** Shared values this thread built itself (not adopted), and the time it took, ms. */
  built: number;
  buildMs: number;
  /** Time its jobs waited for shared values, ms. */
  waitedMs: number;
}

/**
 * A share served by a pool (`KeyedShare.serve` attaches one). Called right before a job is posted to a worker: posts
 * to that worker whatever values it has for the job, and names the keys the job needs and how long the worker waits
 * for those still missing.
 */
export interface WorkerPoolShare {
  beforeJob(worker: Worker, thread: number, message: unknown): { keys: readonly string[]; waitMs: number } | null;
}

/** A job's need of shared values as posted to the worker: the keys, and per key how long it waits for it, ms. */
export interface WorkerJobNeeds {
  needs: string[];
  waits: number[];
}

/** Threads the machine offers, as the browser reports them (at least 1). */
export function hardwareThreads(): number {
  return typeof navigator !== 'undefined' && navigator.hardwareConcurrency > 0 ? navigator.hardwareConcurrency : 1;
}

/** Can module workers be created here? (False in Node and in old browsers.) */
export function workersAvailable(): boolean {
  return typeof Worker !== 'undefined';
}

export class WorkerPool {
  readonly size: number;
  private readonly workers: Worker[] = [];
  private readonly idle: Worker[] = [];
  private readonly running = new Map<Worker, Pending>();
  private readonly queue: Pending[] = [];
  /** Per worker: copies of broadcast messages it has still to get, in the order sent. They go before the queue. */
  private readonly direct = new Map<Worker, Pending[]>();
  private nextId = 1;
  private shares: readonly WorkerPoolShare[] = [];
  /** Workers retired after an error outside a job (they keep their place in `workers` for the thread numbers). */
  private readonly retired = new Set<Worker>();
  private lastWorkerError: string | null = null;
  /** Time the workers spent in jobs, from their own clock: total and count. */
  readonly timing = { ms: 0, jobs: 0 };
  /** Per worker thread, in the order of creation: jobs, time, and what it did for shares. */
  readonly threads: readonly WorkerThreadStats[];

  /** `url` is a module worker script that calls `serveWorker`. */
  constructor(url: URL | string, size: number = Math.max(1, Math.min(4, hardwareThreads() - 1))) {
    this.size = size;
    const threads: WorkerThreadStats[] = [];
    for (let i = 0; i < size; i++) {
      const w = new Worker(url, { type: 'module', name: `wh-worker-${i}` });
      threads.push({ jobs: 0, ms: 0, built: 0, buildMs: 0, waitedMs: 0 });
      w.onmessage = (e: MessageEvent<Reply>) => this.finish(w, e.data);
      w.onerror = (e: ErrorEvent) => {
        // An error outside a job's handler (the script failed to load, an uncaught error in a timer).
        const where = e.filename ? ` (${e.filename}:${e.lineno}:${e.colno})` : '';
        this.retire(w, `${e.message || 'worker error'}${where}`);
      };
      this.workers.push(w);
      this.idle.push(w);
    }
    this.threads = threads;
  }

  /**
   * Serves a share (`KeyedShare.serve` calls this): every job posted from now on first asks it which keys the job
   * needs. Returns the function that stops it.
   */
  attachShare(share: WorkerPoolShare): Disposer {
    this.shares = [...this.shares, share];
    return () => {
      this.shares = this.shares.filter((s) => s !== share);
    };
  }

  /** Jobs waiting for a worker. */
  get queued(): number {
    return this.queue.length;
  }

  /** Jobs running now. */
  get busy(): number {
    return this.running.size;
  }

  /** Workers that still take jobs (`size` minus those retired after an error outside a job). */
  get alive(): number {
    return this.workers.length - this.retired.size;
  }

  run<R>(message: unknown, transfer: Transferable[] = []): WorkerJob<R> {
    let p!: Pending;
    const promise = new Promise<R>((resolve, reject) => {
      p = { id: this.nextId++, message, transfer, resolve: resolve as (v: unknown) => void, reject, cancelled: false };
    });
    if (this.workers.length > 0 && this.alive === 0) p.reject(this.deadError());
    else {
      this.queue.push(p);
      this.pump();
    }
    return {
      promise,
      get posted() { return p.posted === true; },
      get ms() {
        return p.ms;
      },
      cancel: () => {
        if (p.cancelled) return;
        p.cancelled = true;
        const i = this.queue.indexOf(p);
        if (i >= 0) this.queue.splice(i, 1);
        p.reject(abortError());
      },
    };
  }

  /**
   * Posts one structured copy of `message` to every worker of the pool (no transfer list): at once to a free worker,
   * right after its running job to a busy one, in either case before any queued job; two broadcasts reach a worker in
   * the order sent. Resolves when every worker has answered, rejects with the first error, and with an `AbortError`
   * after `dispose`. The replies do not count in `timing`.
   */
  broadcast(message: unknown): Promise<void> {
    if (this.workers.length === 0) return Promise.reject(abortError());
    if (this.alive === 0) return Promise.reject(this.deadError());
    const parts = this.workers.filter((w) => !this.retired.has(w)).map(
      (w) =>
        new Promise<void>((resolve, reject) => {
          const p: Pending = { id: this.nextId++, message, transfer: [], resolve: () => resolve(), reject, cancelled: false, broadcast: true };
          const list = this.direct.get(w);
          if (list) list.push(p);
          else this.direct.set(w, [p]);
        }),
    );
    this.pump();
    return Promise.all(parts).then(() => undefined);
  }

  dispose(): void {
    for (const w of this.workers) w.terminate();
    for (const list of this.direct.values()) for (const p of list) p.reject(abortError());
    this.direct.clear();
    for (const p of [...this.queue, ...this.running.values()]) if (!p.cancelled) p.reject(abortError());
    this.queue.length = 0;
    this.running.clear();
    this.workers.length = 0;
    this.idle.length = 0;
    this.retired.clear();
  }

  /**
   * Takes a worker out of service after an error outside a job: its running job (or broadcast copy) rejects with the
   * error, its waiting broadcast copies too, and it never gets another job. With no worker left, the queue rejects.
   */
  private retire(w: Worker, error: string): void {
    if (this.retired.has(w) || !this.workers.includes(w)) return;
    this.retired.add(w);
    this.lastWorkerError = error;
    const i = this.idle.indexOf(w);
    if (i >= 0) this.idle.splice(i, 1);
    const p = this.running.get(w);
    this.running.delete(w);
    const e = new Error(`worker retired: ${error}`);
    if (p && !p.cancelled) p.reject(e);
    for (const b of this.direct.get(w) ?? []) b.reject(e);
    this.direct.delete(w);
    try {
      w.terminate();
    } catch {
      // Gone already.
    }
    if (this.alive === 0) {
      const dead = this.deadError();
      for (const q of this.queue.splice(0)) if (!q.cancelled) q.reject(dead);
    }
    this.pump();
  }

  private deadError(): Error {
    return new Error(`every worker of the pool was retired; last error: ${this.lastWorkerError ?? 'unknown'}`);
  }

  private pump(): void {
    // Broadcast copies first, each to its own worker once that worker is free.
    if (this.direct.size > 0) {
      for (let i = this.idle.length - 1; i >= 0; i--) {
        const w = this.idle[i]!;
        const list = this.direct.get(w);
        if (!list) continue;
        const p = list.shift()!;
        if (list.length === 0) this.direct.delete(w);
        this.idle.splice(i, 1);
        this.running.set(w, p);
        try {
          w.postMessage({ id: p.id, message: p.message }, p.transfer);
        } catch (e) {
          this.notPosted(w, p, e);
        }
      }
    }
    while (this.idle.length > 0 && this.queue.length > 0) {
      const w = this.idle.pop()!;
      const p = this.queue.shift()!;
      this.running.set(w, p);
      // A share's callback that throws, or a message that cannot be copied: this job fails, the worker stays free.
      try {
        w.postMessage(this.envelope(w, p), p.transfer);
        p.posted = true;
      } catch (e) {
        this.notPosted(w, p, e);
      }
    }
  }

  /** A job (or broadcast copy) that never reached its worker: it rejects, the worker is free again. */
  private notPosted(w: Worker, p: Pending, error: unknown): void {
    if (this.running.get(w) === p) this.running.delete(w);
    if (!this.retired.has(w)) this.idle.push(w);
    if (!p.cancelled) p.reject(error instanceof Error ? error : new Error(String(error)));
  }

  /**
   * The posted form of a job: with the keys of shared values it needs (each with the wait of the share that named it),
   * after the shares posted what they have. A worker has one table of shared values, so two shares that name the same
   * key for one job are refused (the job rejects): keys must not overlap between the shares of a pool.
   */
  private envelope(w: Worker, p: Pending): { id: number; message: unknown } & Partial<WorkerJobNeeds> {
    if (this.shares.length === 0) return { id: p.id, message: p.message };
    const thread = this.workers.indexOf(w);
    let need: WorkerJobNeeds | null = null;
    for (const s of this.shares) {
      const n = s.beforeJob(w, thread, p.message);
      if (!n || n.keys.length === 0) continue;
      need ??= { needs: [], waits: [] };
      for (const k of n.keys) {
        if (need.needs.includes(k)) throw new Error(`shared value "${k}" is named by two shares of one pool; their keys must not overlap`);
        need.needs.push(k);
        need.waits.push(n.waitMs);
      }
    }
    return need ? { id: p.id, message: p.message, ...need } : { id: p.id, message: p.message };
  }

  private finish(w: Worker, reply: Reply): void {
    // Only the reply of the job this worker runs now changes the pool: a retired worker's late reply, or one that
    // does not match the running job, is ignored.
    if (this.retired.has(w)) return;
    const p = this.running.get(w);
    if (!p || p.id !== reply.id) return;
    this.running.delete(w);
    this.idle.push(w);
    if (reply.ms !== undefined && !p.broadcast) {
      this.timing.ms += reply.ms;
      this.timing.jobs++;
      const t = this.threads[this.workers.indexOf(w)] as WorkerThreadStats | undefined;
      if (t) {
        t.jobs++;
        t.ms += reply.ms;
        t.built += reply.built?.length ?? 0;
        t.buildMs += reply.buildMs ?? 0;
        t.waitedMs += reply.waitedMs ?? 0;
      }
    }
    p.ms = reply.ms;
    if (!p.cancelled) {
      if (reply.ok) p.resolve(reply.value);
      else p.reject(workerError(reply));
    }
    this.pump();
  }
}

/** What a worker handler returns: the reply and the buffers to transfer with it. */
export interface WorkerAnswer {
  value: unknown;
  transfer?: Transferable[];
}

interface WorkerScope {
  onmessage: ((e: MessageEvent<{ id: number; message: unknown }>) => void) | null;
  postMessage(message: unknown, transfer: Transferable[]): void;
}

/** The longest a job waits for shared values when the page names no wait, ms. */
const DEFAULT_SHARE_WAIT_MS = 20_000;

/**
 * Inside a worker script: answers every job of a `WorkerPool` with `handler`. Messages of a keyed share are taken
 * before any job; a job that needs shared values waits for them (at most the wait the share names) and then runs, its
 * handler reading them with `sharedValue`. An error thrown by the handler reaches the page with its message and stack.
 */
export function serveWorker(handler: (message: unknown) => WorkerAnswer | Promise<WorkerAnswer>): void {
  const scope = globalThis as unknown as WorkerScope;
  scope.onmessage = async (e) => {
    const data = e.data as { id: number; message: unknown } & Partial<WorkerJobNeeds>;
    if (isShareMessage(data)) {
      receiveShare(data);
      return;
    }
    const { id, message, needs } = data;
    let waitedMs = 0;
    if (needs && needs.length > 0) {
      const tw = performance.now();
      await awaitShared(needs, data.waits ?? DEFAULT_SHARE_WAIT_MS);
      waitedMs = performance.now() - tw;
    }
    beginShareReport();
    const t0 = performance.now();
    const extra = (r: ThreadShareReport): Partial<Reply> => (r.built.length > 0 ? { built: r.built, buildMs: r.buildMs, waitedMs } : { waitedMs });
    try {
      const a = await handler(message);
      const ms = performance.now() - t0;
      scope.postMessage({ id, ok: true, value: a.value, ms, ...extra(endShareReport()) } satisfies Reply, a.transfer ?? []);
    } catch (err) {
      const ms = performance.now() - t0;
      const error = err instanceof Error ? err.message : String(err);
      const stack = err instanceof Error && typeof err.stack === 'string' ? err.stack : undefined;
      scope.postMessage({ id, ok: false, error, ...(stack ? { stack } : {}), ms, ...extra(endShareReport()) } satisfies Reply, []);
    }
  };
}

/** The page's error for a failed job: the worker's message, and the worker's stack text in place of the page's. */
function workerError(reply: Reply): Error {
  const e = new Error(reply.error ?? 'worker job failed');
  if (reply.stack) e.stack = `${reply.stack}\n    (in a worker; reported on the page)`;
  return e;
}

function abortError(): Error {
  const e = new Error('job cancelled');
  e.name = 'AbortError';
  return e;
}

/** Reads a URL into bytes; rejects on an HTTP error or when the signal fires. */
export async function fetchBytes(url: string, signal: AbortSignal): Promise<ArrayBuffer> {
  const r = await fetch(url, { signal });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.arrayBuffer();
}
