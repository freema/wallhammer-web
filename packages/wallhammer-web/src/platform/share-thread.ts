// The thread side of a keyed share (share.ts): values by key that jobs need, adopted from the page or built here.
// Every thread (a worker of a `WorkerPool`, or the page itself when a generator runs on the main thread) keeps one
// table of such values. A job reads them with `sharedValue(key)`; `serveWorker` waits, before the job starts, for the
// keys the page said the job needs. A value that does not arrive in time (or that the page could not build) is built
// here by the builder given to `provideShared`, so a job never depends on the share: the builder is a pure function of
// the key, and an adopted value equals the one built here.
//
// One table per thread: the keys of every share that serves the thread's pool live side by side, so they must not
// overlap, and the thread's one builder (`provideShared`) must give the value any share would give for a key. A value
// travels as a structured copy, so it must survive one (typed arrays, plain objects; no functions or classes).
//
// A drop (`forget` on the page) takes effect between jobs: a job that is running keeps what it read. A job that waits
// for a dropped key stops waiting and builds it itself.
//
// Nothing here touches the Worker API; it runs in Node as it is.

/** A message of the page to a thread about one key (posted by `KeyedShare`). */
export interface ShareMessage {
  readonly wh: 'share';
  readonly key: string;
  /** The built value (a structured copy). */
  readonly value?: unknown;
  /** The page could not build the key: build it here at once instead of waiting. */
  readonly failed?: boolean;
  /** The page forgets the key: drop it here too. */
  readonly drop?: boolean;
}

/** Is this message for the share rather than a job? */
export function isShareMessage(m: unknown): m is ShareMessage {
  return typeof m === 'object' && m !== null && (m as { wh?: unknown }).wh === 'share' && typeof (m as { key?: unknown }).key === 'string';
}

/** What this thread did for the share during one job (handed back with the job's reply). */
export interface ThreadShareReport {
  /** Keys built here because they were not adopted. */
  built: string[];
  /** Time spent making them, ms. */
  buildMs: number;
}

const values = new Map<string, unknown>();
/** Keys the page could not build: no waiting for them. */
const failedOnPage = new Set<string>();
const waiting = new Map<string, (() => void)[]>();
let builder: ((key: string) => unknown) | null = null;
let report: ThreadShareReport = { built: [], buildMs: 0 };
/** Every key this thread built itself, and the time it took (for its whole life). */
const totals = { built: 0, buildMs: 0, adopted: 0 };

/**
 * Gives this thread the builder of shared values: a pure function of the key (the same key always gives an equal
 * value), used when a value is needed and was not adopted from the page. One builder per thread; a later call
 * replaces it. A thread that serves several kinds of keys tells them apart in its builder (by a prefix of the key).
 */
export function provideShared(build: (key: string) => unknown): void {
  builder = build;
}

/**
 * The value of `key` on this thread: adopted from the page, or built here now (once) by the builder of
 * `provideShared`. Throws when it is neither here nor can be built.
 */
export function sharedValue<T = unknown>(key: string): T {
  if (values.has(key)) return values.get(key) as T;
  if (!builder) throw new Error(`shared value "${key}" is not here and this thread has no builder (provideShared)`);
  const t0 = performance.now();
  const v = builder(key);
  const ms = performance.now() - t0;
  values.set(key, v);
  report.built.push(key);
  report.buildMs += ms;
  totals.built++;
  totals.buildMs += ms;
  return v as T;
}

/** Is the value of `key` on this thread already (adopted or built)? */
export function hasSharedValue(key: string): boolean {
  return values.has(key);
}

/** Drops the value of `key` on this thread (it is adopted or built again when next needed). */
export function forgetSharedValue(key: string): void {
  values.delete(key);
  failedOnPage.delete(key);
}

/** What this thread holds and did for the share so far: values held, adopted and built here, build time in ms. */
export function threadShareTotals(): { held: number; adopted: number; built: number; buildMs: number } {
  return { held: values.size, adopted: totals.adopted, built: totals.built, buildMs: totals.buildMs };
}

/**
 * Takes a message of the page (`isShareMessage`). A value that arrives after this thread built its own is ignored. A
 * drop forgets the key and ends every wait for it (the waiting job builds it itself).
 */
export function receiveShare(m: ShareMessage): void {
  if (m.drop) forgetSharedValue(m.key);
  else if (m.failed) failedOnPage.add(m.key);
  else if (!values.has(m.key)) {
    values.set(m.key, m.value);
    totals.adopted++;
  }
  wake(m.key);
}

/** Ends every wait for `key`. */
function wake(key: string): void {
  const list = waiting.get(key);
  if (!list) return;
  waiting.delete(key);
  for (const w of list) w();
}

/** Removes one wait for `key` (its time ran out). */
function unwait(key: string, w: () => void): void {
  const list = waiting.get(key);
  if (!list) return;
  const i = list.indexOf(w);
  if (i >= 0) list.splice(i, 1);
  if (list.length === 0) waiting.delete(key);
}

/** Waits registered on this thread now, summed over the keys (for checks: none is left once every wait ended). */
export function sharedWaits(): number {
  let n = 0;
  for (const list of waiting.values()) n += list.length;
  return n;
}

/**
 * Waits for each key until it is here, the page said it cannot build it, or the page dropped it, but at most its own
 * wait (`waitMs`: one for all keys, or one per key in the order of `keys`). Resolves either way: what is still missing
 * is built by `sharedValue` when the job reads it. A key whose wait ran out is no longer waited for.
 */
export function awaitShared(keys: readonly string[], waitMs: number | readonly number[]): Promise<void> {
  const waitOf = (i: number): number => Math.max(0, typeof waitMs === 'number' ? waitMs : (waitMs[i] ?? 0));
  const missing = keys.map((k, i) => ({ k, ms: waitOf(i) })).filter(({ k }) => !values.has(k) && !failedOnPage.has(k));
  if (missing.length === 0) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let left = missing.length;
    const one = (): void => {
      if (--left === 0) resolve();
    };
    for (const { k, ms } of missing) {
      let done = false;
      const end = (): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        unwait(k, end);
        one();
      };
      const timer = setTimeout(end, ms);
      const list = waiting.get(k) ?? [];
      list.push(end);
      waiting.set(k, list);
    }
  });
}

/** Starts the report of one job (what it built itself). */
export function beginShareReport(): void {
  report = { built: [], buildMs: 0 };
}

/** Ends the report of one job. */
export function endShareReport(): ThreadShareReport {
  const r = report;
  report = { built: [], buildMs: 0 };
  return r;
}
