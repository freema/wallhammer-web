// Cases of `check:streaming` for failure paths of the streaming's plumbing: workers that fail to load or report an
// error outside a job, jobs that cannot be posted, retries that must not hold up healthy cells or keep frames coming,
// late and cancelled results, an error listener that throws, `stalled` after the view moved on, one generation time
// per cell, shared values that are forgotten or named by two shares, kept stores under concurrent writes and
// failures of the moment, the entry header, and the file store's folder, versions and failed writes.
//
// Each case takes the engine's parts from a kit, so the same cases can run against another build of them.

import { cellId, cellKey } from '../../packages/wallhammer-web/src/gen-core/index.ts';
import type { CellId } from '../../packages/wallhammer-web/src/gen-core/index.ts';
import type { KeptStore, KeptStoreOptions } from '../../packages/wallhammer-web/src/platform/kept-store.ts';
import type { KeptBackend } from '../../packages/wallhammer-web/src/platform/kept-store.ts';
import type { MemoryShelf } from '../../packages/wallhammer-web/src/platform/memory-store.ts';
import type { WorkerPoolShare } from '../../packages/wallhammer-web/src/platform/worker.ts';
import type { ShareMessage } from '../../packages/wallhammer-web/src/platform/share-thread.ts';
import { entryName } from '../../packages/wallhammer-web/src/platform/kept-entry.ts';
import { viewTickets } from '../../packages/wallhammer-web/src/runtime/streaming.ts';
import type { CellStore } from '../../packages/wallhammer-web/src/world/index.ts';
import type * as Platform from '../../packages/wallhammer-web/src/platform/index.ts';
import type * as Runtime from '../../packages/wallhammer-web/src/runtime/index.ts';
import type * as World from '../../packages/wallhammer-web/src/world/index.ts';
import { ControlledProvider, EMPTY, FLAT_CONFIG, FailingProvider, FakeWorker, FaultyBackend, MemDir, MemLocks, TimedBlockingProvider, fakeRenderer, withFakeWorkers } from './fakes.ts';
import { regionKey, regionKeys, buildRegion } from './test-cells.ts';

/** The engine parts the cases use. */
export interface Kit {
  WorkerPool: typeof Platform.WorkerPool;
  KeyedShare: typeof Platform.KeyedShare;
  openMemoryStore: typeof Platform.openMemoryStore;
  memoryShelf: typeof Platform.memoryShelf;
  keptStoreOver: (backend: KeptBackend, o: KeptStoreOptions, gzip: boolean) => Promise<KeptStore>;
  packEntry: (key: string, bytes: Uint8Array, gzip: boolean) => Promise<Uint8Array>;
  unpackEntry: (key: string, stored: Uint8Array) => Promise<Uint8Array | null>;
  openFileStoreIn: (root: MemDir, locks: MemLocks | null, o: KeptStoreOptions) => Promise<KeptStore | null>;
  awaitShared: (keys: readonly string[], waitMs: number) => Promise<void>;
  receiveShare: (m: ShareMessage) => void;
  /** Waits registered on this thread (the repaired build only). */
  sharedWaits?: () => number;
  StreamedWorld: typeof Runtime.StreamedWorld;
  WorkerCellProvider: typeof Runtime.WorkerCellProvider;
  shareCellKeys: typeof Runtime.shareCellKeys;
  CachedCellProvider: typeof World.CachedCellProvider;
  GeneratorCellProvider: typeof World.GeneratorCellProvider;
}

export interface Result {
  ok: boolean;
  detail: string;
}
const pass = (detail: string): Result => ({ ok: true, detail });
const fail = (detail: string): Result => ({ ok: false, detail });
const verdict = (ok: boolean, detail: string): Result => ({ ok, detail });

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const tick = (): Promise<void> => new Promise((r) => setImmediate(r));
const never = new AbortController().signal;

/** Resolves as `p` or rejects with "still waiting" after `ms`. */
function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    p.finally(() => clearTimeout(timer)),
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what}: still waiting after ${ms} ms`)), ms);
    }),
  ]);
}

/** How a promise ended within `ms`: its value, its error, or "hung". */
async function outcome(p: Promise<unknown>, ms: number): Promise<string> {
  try {
    return `resolved ${JSON.stringify(await within(p, ms, 'job'))}`;
  } catch (e) {
    const m = (e as Error).message;
    return m.includes('still waiting') ? 'hung' : `rejected "${m}"`;
  }
}

const CELL_THREAD = new URL('./cell-thread.ts', import.meta.url);
const BROKEN_THREAD = new URL('./broken-thread.ts', import.meta.url);
const SLOW_THREAD = new URL('./slow-thread.ts', import.meta.url);
const BAD = cellKey(cellId(7, 0, 0, 0));
const NEAR = viewTickets([2048, 0, 2048], 100, [0, 1]);

// --- Worker pool -----------------------------------------------------------------------------------------------------

/** Finding 2 (A): a worker script that fails to load gets no further jobs; every job rejects, none hangs. */
async function poolLoadFailure(k: Kit): Promise<Result> {
  const pool = new k.WorkerPool(BROKEN_THREAD, 2);
  try {
    const ends: string[] = [];
    for (let i = 0; i < 4; i++) ends.push(await outcome(pool.run(i).promise, 3000));
    const later = await outcome(pool.run('later').promise, 1000);
    const alive = (pool as { alive?: number }).alive;
    const ok = ends.every((e) => e.startsWith('rejected')) && later.startsWith('rejected') && alive === 0;
    return verdict(ok, `4 jobs on 2 workers whose script fails to load: ${ends.map((e) => e.split(':')[0]).join(', ')}; a job after: ${later.split(':')[0]}; workers alive ${alive}`);
  } finally {
    pool.dispose();
  }
}

/** Finding 2 (B): after an error outside a job, the errored worker's late reply must not take the next job's place. */
async function poolLateReply(k: Kit): Promise<Result> {
  const pool = withFakeWorkers(() => new k.WorkerPool('fake.js', 2));
  const [w0, w1] = FakeWorker.made as [FakeWorker, FakeWorker];
  const a = pool.run<string>('A');
  const c = pool.run<string>('C');
  const wa = w0.posted.some((p) => p.message === 'A') ? w0 : w1;
  const wc = wa === w0 ? w1 : w0;
  const idA = wa.posted.find((p) => p.message === 'A')!.id;
  const idC = wc.posted.find((p) => p.message === 'C')!.id;
  wa.fail('uncaught error in a timer');
  const aEnd = await outcome(a.promise, 200);
  const d = pool.run<string>('D');
  wa.lateReply(idA, 'A');
  wc.reply(idC, 'C');
  await tick();
  // D's reply comes from whichever worker got it.
  for (const w of FakeWorker.made) for (const p of w.posted) if (p.message === 'D') w.lateReply(p.id, 'D');
  const dEnd = await outcome(d.promise, 500);
  const cEnd = await outcome(c.promise, 200);
  pool.dispose();
  return verdict(aEnd.startsWith('rejected') && dEnd === 'resolved "D"' && cEnd === 'resolved "C"', `job A on the worker that errored: ${aEnd}; its late reply arrived, then job D: ${dEnd}; job C on the other worker: ${cEnd}`);
}

/** Finding 3: a share's callback that throws, or a message that cannot be copied, fails that job only. */
async function poolPostErrors(k: Kit): Promise<Result> {
  const pool = withFakeWorkers(() => new k.WorkerPool('fake.js', 1), true);
  const share: WorkerPoolShare = {
    beforeJob: (_w, _t, m) => {
      if (m === 'bad') throw new Error('needs() threw');
      return null;
    },
  };
  pool.attachShare(share);
  const run = (m: unknown): Promise<string> => {
    try {
      return outcome(pool.run(m).promise, 500);
    } catch (e) {
      return Promise.resolve(`threw at run "${(e as Error).message}"`);
    }
  };
  const bad = await run('bad');
  const good = await run('good');
  const copy = await run({ uncloneable: true });
  const good2 = await run('good again');
  pool.dispose();
  return verdict(bad.startsWith('rejected') && good === 'resolved "good"' && copy.startsWith('rejected') && good2 === 'resolved "good again"', `share callback throws: ${bad}; next job ${good}; message not copyable: ${copy}; next job ${good2}`);
}

/** Finding 14: a job posted while the worker script still loads is answered (the Node stand-in keeps it). */
async function shimEarlyJob(k: Kit): Promise<Result> {
  const p = new k.WorkerCellProvider(SLOW_THREAD, 5, 1);
  try {
    const end = await outcome(p.request(cellId(7, 6, 1, 1), never).then((r) => r.bytes?.length ?? 0), 5000);
    return verdict(end.startsWith('resolved'), `a cell job posted at once to a worker that loads for 300 ms: ${end} bytes`);
  } finally {
    p.dispose();
  }
}

// --- Keyed share -----------------------------------------------------------------------------------------------------

/** Finding 11: two shares naming the same key for one job are refused; each key waits only its own share's wait. */
async function shareTwoShares(k: Kit): Promise<Result> {
  const seed = 26;
  const cell = cellId(7, 6, 0, 0);
  const p1 = new k.WorkerCellProvider(CELL_THREAD, seed, 1);
  const a = new k.KeyedShare({ build: buildRegion });
  const b = new k.KeyedShare({ build: (key) => buildRegion(key).map((v) => v + 1) });
  k.shareCellKeys(p1, a, regionKeys);
  k.shareCellKeys(p1, b, regionKeys);
  const collide = await outcome(p1.request(cell, never), 3000);
  a.dispose();
  b.dispose();
  p1.dispose();
  // A key that never comes with a wait of 50 ms beside one that comes at once with a wait of 5 s.
  const p2 = new k.WorkerCellProvider(CELL_THREAD, seed, 1);
  const slow = new k.KeyedShare({ build: () => new Promise(() => {}), waitMs: 50 });
  const fast = new k.KeyedShare({ build: buildRegion, waitMs: 5000 });
  k.shareCellKeys(p2, slow, (s, c) => [`extra/${regionKey(s, c)}`]);
  k.shareCellKeys(p2, fast, regionKeys);
  const t0 = performance.now();
  const end = await outcome(p2.request(cell, never), 8000);
  const ms = performance.now() - t0;
  const waited = p2.pool.threads[0]?.waitedMs ?? NaN;
  slow.dispose();
  fast.dispose();
  p2.dispose();
  return verdict(collide.startsWith('rejected') && collide.includes('two shares') && end.startsWith('resolved') && waited < 1000, `two shares naming one key: ${collide.slice(0, 90)}; a 50 ms key that never comes beside a 5 s key that does: the job waited ${waited.toFixed(0)} ms (${ms.toFixed(0)} ms in all)`);
}

/** Finding 10: forget reaches a worker that built the value itself, and wakes a job waiting for a forgotten key. */
async function shareForget(k: Kit): Promise<Result> {
  const seed = 27;
  // A worker that timed out and built the value itself is told to drop it: the next job builds it again.
  const p = new k.WorkerCellProvider(CELL_THREAD, seed, 1);
  const s = new k.KeyedShare({ build: () => new Promise(() => {}), waitMs: 30 });
  k.shareCellKeys(p, s, regionKeys);
  await p.request(cellId(7, 6, 0, 0), never);
  const builtFirst = p.pool.threads[0]!.built;
  s.forget(regionKey(seed, cellId(7, 6, 0, 0)));
  await p.request(cellId(7, 6, 1, 0), never);
  const builtAfter = p.pool.threads[0]!.built;
  s.dispose();
  p.dispose();
  // A job waiting (10 s) for a key that is forgotten stops waiting and builds it.
  const q = new k.WorkerCellProvider(CELL_THREAD, seed, 1);
  const t = new k.KeyedShare({ build: () => new Promise(() => {}), waitMs: 10_000 });
  k.shareCellKeys(q, t, regionKeys);
  const t0 = performance.now();
  const job = q.request(cellId(7, 6, 0, 0), never);
  await sleep(100);
  t.forget(regionKey(seed, cellId(7, 6, 0, 0)));
  const end = await outcome(job, 3000);
  const ms = performance.now() - t0;
  t.dispose();
  q.dispose();
  return verdict(builtFirst === 1 && builtAfter === 2 && end.startsWith('resolved') && ms < 3000, `worker built it itself ${builtFirst}×, after forget ${builtAfter}× (dropped there too); a job waiting 10 s for a key forgotten after 100 ms: ${end.split(' ')[0]} after ${ms.toFixed(0)} ms`);
}

/** Finding 10 (thread side): a wait that timed out leaves nothing behind; a drop ends a wait. */
async function shareThreadWaits(k: Kit): Promise<Result> {
  await k.awaitShared(['repair/never-1', 'repair/never-2'], 20);
  const left = k.sharedWaits ? k.sharedWaits() : NaN;
  const t0 = performance.now();
  const waiting = k.awaitShared(['repair/dropped'], 5000);
  setTimeout(() => k.receiveShare({ wh: 'share', key: 'repair/dropped', drop: true }), 20);
  const end = await outcome(waiting, 2000);
  const ms = performance.now() - t0;
  return verdict(left === 0 && end.startsWith('resolved') && ms < 1000, `waits left after two timed out: ${left}; a 5 s wait whose key was dropped after 20 ms ended after ${ms.toFixed(0)} ms (${end.split(' ')[0]})`);
}

// --- Streamed world: retries, late results, listeners, stalled, timing ------------------------------------------------

async function frames(world: Runtime.StreamedWorld, n: number, clock: { t: number }, each?: (f: number) => boolean | void): Promise<number> {
  for (let f = 0; f < n; f++) {
    world.step();
    await tick();
    clock.t += 1000 / 60;
    if (each?.(f)) return f + 1;
  }
  return n;
}

/** Finding 4: a failing cell waiting for its retry takes no slot from a healthy cell and asks for no frames. */
async function retryDoesNotBlock(k: Kit): Promise<Result> {
  const clock = { t: 0 };
  const provider = new FailingProvider(BAD);
  let asked = 0;
  const world = new k.StreamedWorld({ renderer: fakeRenderer(), config: { ...FLAT_CONFIG, maxInFlight: 1 }, provider, materials: {}, now: () => clock.t, retry: { firstMs: 10_000, maxMs: 10_000 }, onActivity: () => void asked++, onCellError: () => {} });
  try {
    world.setTickets(NEAR);
    await frames(world, 120, clock);
    const first = new Set(world.manager.wanted().map(cellKey));
    if (!first.has(BAD) || (provider.calls.get(BAD) ?? 0) < 1) return fail(`setup: the failing cell is not wanted or not tried (${[...first].join(' ')})`);
    // Only the failing cell's wait is left: no frame should be asked for.
    asked = 0;
    await frames(world, 60, clock);
    const quiet = asked;
    // A healthy cell becomes wanted while the failing one still waits (8 s of its 10 s left).
    world.setTickets(viewTickets([2048 + 4096, 0, 2048], 100, [0, 1]));
    world.step();
    await tick();
    const now = world.manager.wanted().map(cellKey);
    const fresh = now.filter((key) => !first.has(key));
    if (!now.includes(BAD) || fresh.length === 0) return fail(`setup: after the move the failing cell is ${now.includes(BAD) ? '' : 'not '}wanted, ${fresh.length} new cells`);
    const took = await frames(world, 300, clock, () => fresh.every((key) => (provider.calls.get(key) ?? 0) > 0));
    return verdict(quiet === 0 && took <= 10, `maxInFlight 1, the failing cell waits 10 s: frames asked for while only it waits ${quiet}; ${fresh.length} healthy cells newly wanted were requested within ${took} frames`);
  } finally {
    world.dispose();
  }
}

/** Finding 5: stale results and rejections change nothing; an AbortError with a live signal is a failure. */
async function lateResults(k: Kit): Promise<Result> {
  const clock = { t: 0 };
  const provider = new ControlledProvider();
  const errors: number[] = [];
  const world = new k.StreamedWorld({ renderer: fakeRenderer(), config: FLAT_CONFIG, provider, materials: {}, now: () => clock.t, retry: { firstMs: 0, maxMs: 0 }, onCellError: (_c, _e, n) => void errors.push(n) });
  const target = cellId(7, 0, 0, 0);
  const others = (): void => {
    for (const r of provider.requests.splice(0)) {
      if (r.key === BAD) provider.requests.push(r);
      else r.resolve({ content: EMPTY(r.cell), bytes: null, origin: 'generated' });
    }
  };
  const jobs = (): number => provider.of(BAD).length;
  const until = async (n: number): Promise<boolean> => (await frames(world, 300, clock, () => (others(), jobs() >= n))) < 300;
  const out: string[] = [];
  try {
    world.setTickets(NEAR);
    if (!(await until(1))) return fail('setup: the target cell was never requested');
    provider.of(BAD)[0]!.reject(new Error('first failure'));
    if (!(await until(2))) return fail('setup: the failed cell was not requested again');
    // The view leaves (job 2 is cancelled; the cell's retry state stays) and comes back (job 3).
    const away = viewTickets([400_000, 0, 400_000], 100, [0, 1]);
    world.setTickets(away);
    await frames(world, 2, clock);
    world.setTickets(NEAR);
    if (!(await until(3))) return fail('setup: no new job after coming back');
    const [, job2, job3] = provider.of(BAD) as [unknown, (typeof provider.requests)[0], (typeof provider.requests)[0]];
    if (!job2.signal.aborted) return fail('setup: job 2 was not cancelled when the view left');
    const staleBefore = world.stats().stale;
    // A: the cancelled job succeeds late.
    job2.resolve({ content: EMPTY(target), bytes: null, origin: 'generated' });
    await frames(world, 3, clock, () => void others());
    const sA = world.stats();
    // Other cells' jobs cancelled by the same move are answered late too, so stale grows by at least one.
    const okA = sA.failingCells === 1 && sA.stale >= staleBefore + 1 && world.manager.state(target) !== 'RESIDENT';
    out.push(`A: a cancelled job's late success: failing cells ${sA.failingCells}, stale +${sA.stale - staleBefore}, cell ${world.manager.state(target)}`);
    world.setTickets(away);
    await frames(world, 2, clock);
    const okA2 = job3.signal.aborted;
    out.push(`its successor cancelled when the view left: ${okA2}`);
    // B: back again, the cell succeeds; then the cancelled job fails late.
    world.setTickets(NEAR);
    if (!(await until(4))) return fail('setup: no job after coming back');
    provider.of(BAD)[3]!.resolve({ content: EMPTY(target), bytes: null, origin: 'generated' });
    await frames(world, 3, clock, () => void others());
    const reportsBefore = errors.length;
    job3.reject(new Error('late failure'));
    await frames(world, 3, clock, () => void others());
    const sB = world.stats();
    const okB = sB.failingCells === 0 && errors.length === reportsBefore && world.manager.state(target) === 'RESIDENT';
    out.push(`B: after recovery a cancelled job's late failure: failing cells ${sB.failingCells}, reports +${errors.length - reportsBefore}, cell ${world.manager.state(target)}`);
    // C: a rejection named AbortError while the signal is live is a failure (and the cell is tried again).
    world.refresh([target]);
    if (!(await until(5))) return fail('setup: no job after the second refresh');
    const abortish = new Error('the provider gave up');
    abortish.name = 'AbortError';
    provider.of(BAD)[4]!.reject(abortish);
    const again = await until(6);
    const sC = world.stats();
    out.push(`C: AbortError with a live signal: failing cells ${sC.failingCells}, requested again ${again}`);
    return verdict(okA && okA2 && okB && again, out.join('; '));
  } finally {
    world.dispose();
  }
}

/** Finding 8: an error listener that throws loses no failure and holds no slot; one that calls retryFailed is obeyed. */
async function listenerThrows(k: Kit): Promise<Result> {
  const clock = { t: 0 };
  const bad2 = cellKey(cellId(7, 0, 1, 0));
  const provider = new FailingProvider(BAD, bad2);
  const logged = console.error;
  console.error = () => {};
  let throws = 0;
  let s!: ReturnType<Runtime.StreamedWorld['stats']>;
  const world = new k.StreamedWorld({
    renderer: fakeRenderer(),
    config: FLAT_CONFIG,
    provider,
    materials: {},
    now: () => clock.t,
    retry: { firstMs: 100, maxMs: 100 },
    onCellError: () => {
      throw new Error('listener bug');
    },
  });
  try {
    world.setTickets(NEAR);
    for (let f = 0; f < 120; f++) {
      try {
        world.step();
      } catch {
        throws++;
      }
      await tick();
      clock.t += 1000 / 60;
    }
    s = world.stats();
  } finally {
    world.dispose();
    console.error = logged;
  }
  const calls = [provider.calls.get(BAD) ?? 0, provider.calls.get(bad2) ?? 0];
  // A listener that calls retryFailed on the first failure: the cell is tried again at once.
  const clock2 = { t: 0 };
  const p2 = new FailingProvider(BAD);
  let firstAt = -1;
  let frame = 0;
  const w2: Runtime.StreamedWorld = new k.StreamedWorld({
    renderer: fakeRenderer(),
    config: FLAT_CONFIG,
    provider: p2,
    materials: {},
    now: () => clock2.t,
    retry: { firstMs: 10_000 },
    onCellError: (_c, _e, n) => {
      if (n === 1) {
        firstAt = frame;
        w2.retryFailed();
      }
    },
  });
  let againAt = -1;
  try {
    w2.setTickets(NEAR);
    for (frame = 0; frame < 120 && againAt < 0; frame++) {
      w2.step();
      await tick();
      clock2.t += 1000 / 60;
      if (firstAt >= 0 && (p2.calls.get(BAD) ?? 0) >= 2) againAt = frame;
    }
  } finally {
    w2.dispose();
  }
  const ok = throws === 0 && s.failingCells === 2 && calls[0]! >= 3 && calls[1]! >= 3 && againAt >= 0 && againAt - firstAt <= 5;
  return verdict(ok, `a listener that throws: steps that threw ${throws}, failing cells ${s.failingCells}, attempts ${calls.join(' and ')} in 2 s; a listener calling retryFailed on attempt 1: tried again ${againAt >= 0 ? `${againAt - firstAt} frames later` : 'not within 120 frames'}`);
}

/** Finding 9: `stalled` is false once no wanted cell is failing (the view moved away, no tickets). */
async function stalledAfterLeaving(k: Kit): Promise<Result> {
  const clock = { t: 0 };
  const world = new k.StreamedWorld({ renderer: fakeRenderer(), config: FLAT_CONFIG, provider: new FailingProvider(BAD), materials: {}, now: () => clock.t, onCellError: () => {} });
  try {
    world.setTickets(NEAR);
    let before = false;
    await frames(world, 30, clock, () => void (before ||= world.stalled));
    world.setTickets([]);
    let after = 0;
    await frames(world, 30, clock, () => void (world.stalled && after++));
    world.setTickets(viewTickets([400_000, 0, 400_000], 100, [0, 1]));
    let away = 0;
    await frames(world, 30, clock, () => void (world.stalled && away++));
    return verdict(before && after === 0 && away === 0, `stalled while the failing cell is wanted: ${before}; frames stalled with no tickets ${after}, with the view elsewhere ${away}`);
  } finally {
    world.dispose();
  }
}

/** Finding 13: one generation time per generated cell; cells read back are no samples. */
async function generationSamples(k: Kit): Promise<Result> {
  const settle = async (world: Runtime.StreamedWorld): Promise<void> => {
    world.setTickets(NEAR);
    for (let i = 0; i < 400 && !(world.settled && !world.busy); i++) {
      world.step();
      await sleep(1);
    }
  };
  const timed = new k.StreamedWorld({ renderer: fakeRenderer(), config: FLAT_CONFIG, provider: new TimedBlockingProvider(50), materials: {} });
  await settle(timed);
  const a = timed.stats();
  timed.dispose();
  const store = await k.openMemoryStore({ name: 'cells', version: '1' });
  const gen = new k.GeneratorCellProvider(1, (_s: number, c: CellId) => EMPTY(c));
  const cold = new k.StreamedWorld({ renderer: fakeRenderer(), config: FLAT_CONFIG, provider: new k.CachedCellProvider(gen, store as CellStore, 'v'), materials: {} });
  await settle(cold);
  cold.dispose();
  await sleep(20);
  const cached = new k.CachedCellProvider(gen, store as CellStore, 'v');
  const warm = new k.StreamedWorld({ renderer: fakeRenderer(), config: FLAT_CONFIG, provider: cached, materials: {} });
  await settle(warm);
  const b = warm.stats();
  warm.dispose();
  const samplesA = (a as { generateSamples?: number }).generateSamples;
  const samplesB = (b as { generateSamples?: number }).generateSamples;
  const ok = a.settled && Math.abs(a.generateMsAvg - 50) < 1e-9 && samplesA === a.completed && b.settled && cached.stats.hits === b.completed && b.completed > 0 && samplesB === 0;
  return verdict(ok, `blocking provider reporting 50 ms: average ${a.generateMsAvg.toFixed(3)} ms over ${samplesA} samples for ${a.completed} cells; all from the store: ${b.completed} cells (${cached.stats.hits} hits), ${samplesB} samples, average ${b.generateMsAvg}`);
}

// --- Kept stores -----------------------------------------------------------------------------------------------------

function shelfBytes(shelf: MemoryShelf, name: string): number {
  let n = 0;
  for (const f of shelf.get(name)?.files.values() ?? []) n += f.bytes.length;
  return n;
}

/** Finding 6: overlapping writes and a reopen with a smaller cap stay within the cap. */
async function keptCapConcurrent(k: Kit): Promise<Result> {
  const one = new Uint8Array(1000);
  const shelf = k.memoryShelf();
  const s = await k.openMemoryStore({ name: 't', version: '1', maxBytes: 1500, shelf });
  await Promise.all([s.put('a', one), s.put('b', one), s.put('c', one)]);
  const concurrent = shelfBytes(shelf, 't');
  const big = await k.openMemoryStore({ name: 'u', version: '1', maxBytes: 10_000, shelf });
  for (const key of ['a', 'b', 'c', 'd']) await big.put(key, one);
  const small = await k.openMemoryStore({ name: 'u', version: '1', maxBytes: 2500, shelf });
  const reopened = shelfBytes(shelf, 'u');
  const ok = concurrent <= 1500 && s.stats.bytes === concurrent && reopened <= 2500 && small.stats.bytes === reopened;
  return verdict(ok, `three writes at once with room for one: ${concurrent} bytes held, ${s.stats.bytes} counted (cap 1500); four entries reopened with a cap of 2500: ${reopened} held, ${small.stats.bytes} counted`);
}

/** Finding 7: a removal or read that fails for the moment keeps the entry counted; counts equal what is held. */
async function keptUncertain(k: Kit): Promise<Result> {
  const one = new Uint8Array(1000);
  const backend = new FaultyBackend();
  const s = await k.keptStoreOver(backend, { name: 't', version: '1', maxBytes: 2100 }, false);
  await s.put('a', one);
  await s.put('b', one);
  backend.removeFails.add(entryName('a'));
  await s.put('c', one);
  const evict = { held: backend.bytes(), counted: s.stats.bytes };
  backend.readFails.add(entryName('c'));
  const miss = await s.get('c');
  const read = { held: backend.bytes(), counted: s.stats.bytes };
  await s.clear();
  const cleared = { held: backend.bytes(), counted: s.stats.bytes };
  const ok = evict.held <= 2100 && evict.counted === evict.held && miss === null && read.counted === read.held && cleared.counted === cleared.held && cleared.held > 0;
  return verdict(ok, `eviction while one file cannot be removed: ${evict.held} bytes held, ${evict.counted} counted (cap 2100); a read that fails for the moment: ${read.held} held, ${read.counted} counted; clear with one file stuck: ${cleared.held} held, ${cleared.counted} counted`);
}

/** Finding 18: unknown flag bits and reserved bytes of the header make a miss. */
async function keptHeader(k: Kit): Promise<Result> {
  const bytes = new Uint8Array(64).map((_, i) => i);
  const good = await k.packEntry('key', bytes, false);
  const mutate = async (at: number, value: number): Promise<boolean> => {
    const m = good.slice();
    m[at] = value;
    return (await k.unpackEntry('key', m)) === null;
  };
  const intact = (await k.unpackEntry('key', good)) !== null;
  const flag = await mutate(4, 2);
  const reserved = [await mutate(5, 1), await mutate(6, 0x80), await mutate(7, 1)];
  return verdict(intact && flag && reserved.every(Boolean), `intact entry reads: ${intact}; unknown flag bit refused: ${flag}; reserved bytes 5, 6, 7 refused: ${reserved.join(', ')}`);
}

// --- File store ------------------------------------------------------------------------------------------------------

/** Finding 1: the file store keeps to its own folder, and two pages with different versions both keep working. */
async function fileStoreFolders(k: Kit): Promise<Result> {
  const root = new MemDir();
  const locks = new MemLocks();
  // Another part of the page keeps files in a folder that happens to have the store's name.
  const theirs = await root.getDirectoryHandle('cells', { create: true });
  await theirs.getFileHandle('notes.txt', { create: true });
  await theirs.getDirectoryHandle('drafts', { create: true });
  const a = await k.openFileStoreIn(root, locks, { name: 'cells', version: 'one' });
  if (!a) return fail('the store did not open');
  await a.put('x', Uint8Array.of(1, 2, 3));
  const untouched = !!root.at('cells')?.files.has('notes.txt') && !!root.at('cells', 'drafts');
  // A second page opens another version while the first is open.
  const b = await k.openFileStoreIn(root, locks, { name: 'cells', version: 'two' });
  const stillA = (await a.get('x')) !== null;
  await a.put('y', Uint8Array.of(4));
  const writesA = (await a.get('y')) !== null;
  await b?.put('z', Uint8Array.of(5));
  const readsB = (await b?.get('z')) != null;
  const folders = (): number => [...(root.at('wallhammer-kept', 'cells')?.dirs.keys() ?? root.at('cells')?.dirs.keys() ?? [])].filter((n) => n.startsWith('v-')).length;
  const both = folders();
  // Once the first page closes, the next open removes its version.
  a.close();
  const c = await k.openFileStoreIn(root, locks, { name: 'cells', version: 'two' });
  const after = folders();
  // Without Web Locks no other version is removed.
  const d = await k.openFileStoreIn(root, null, { name: 'cells', version: 'three' });
  const noLocks = folders();
  b?.close();
  c?.close();
  d?.close();
  const ok = untouched && stillA && writesA && readsB && both === 2 && after === 1 && noLocks === 2;
  return verdict(ok, `another component's files beside the store kept: ${untouched}; while a second version is open the first still reads ${stillA} and writes ${writesA}, the second works ${readsB}; version folders ${both}, after the first closed and the next open ${after}, opened without Web Locks ${noLocks}`);
}

/** Finding 19: a write that fails after the writable stream was opened is aborted; the old entry stays readable. */
async function fileStoreFailedWrite(k: Kit): Promise<Result> {
  const root = new MemDir();
  const s = await k.openFileStoreIn(root, new MemLocks(), { name: 'w', version: '1' });
  if (!s) return fail('the store did not open');
  await s.put('k', Uint8Array.of(1, 2, 3));
  root.faults.failWrites = true;
  await s.put('k', Uint8Array.of(9, 9));
  root.faults.failWrites = false;
  const back = await s.get('k');
  s.close();
  const ok = s.stats.failedWrites === 1 && root.faults.aborted === 1 && back !== null && back.length === 3;
  return verdict(ok, `failed writes ${s.stats.failedWrites}, streams aborted ${root.faults.aborted}, the earlier entry reads back: ${back ? [...back].join(',') : 'miss'}`);
}

/** The cases, with a deadline each (ms). */
export const REPAIR_CASES: [string, (k: Kit) => Promise<Result>, number][] = [
  ['pool-load-failure', poolLoadFailure, 20_000],
  ['pool-late-reply', poolLateReply, 5_000],
  ['pool-post-errors', poolPostErrors, 5_000],
  ['shim-early-job', shimEarlyJob, 10_000],
  ['share-two-shares', shareTwoShares, 15_000],
  ['share-forget', shareForget, 15_000],
  ['share-thread-waits', shareThreadWaits, 5_000],
  ['retry-does-not-block', retryDoesNotBlock, 20_000],
  ['late-results', lateResults, 20_000],
  ['listener-throws', listenerThrows, 20_000],
  ['stalled-after-leaving', stalledAfterLeaving, 10_000],
  ['generation-samples', generationSamples, 15_000],
  ['kept-cap-concurrent', keptCapConcurrent, 5_000],
  ['kept-uncertain', keptUncertain, 5_000],
  ['kept-header', keptHeader, 5_000],
  ['file-store-folders', fileStoreFolders, 5_000],
  ['file-store-failed-write', fileStoreFailedWrite, 5_000],
];
