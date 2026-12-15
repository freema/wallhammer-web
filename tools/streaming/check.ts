// Checks of the streaming's plumbing in plain Node (`pnpm check:streaming`): failed cell jobs (back-off, reporting,
// `stalled`, errors from workers with their stack), the generation time of worker cells (`generateMsAvg`), the keyed
// share across workers (one build per key, the same bytes with and without it, the fallback after a timeout or a
// builder that throws, a builder worker, values kept in a store), the kept stores (versions, the cap, broken entries,
// gzip) and the keeping provider (byte-identical cells, an abort honoured), and cells with declared grids (format 3)
// handed over alike by the page thread, workers, files and a store. Workers are real threads through node-worker.ts. The failure paths of the plumbing (repair-cases.ts) and the cost of frames that change nothing (frame-cost-cases.ts) and kept shadow maps (shadow-reuse-cases.ts) run too, and things that appear without a jump (fade-cases.ts). Prints one line per case
// and `streaming: N of N cases ok`; exits 1 when a case fails, runs past its deadline or leaves worker threads
// behind, and when a name given on the command line selects no case.
//
// `--numbers` also prints a measurement: N workers needing the same costly values, built once against per worker.

import { installWorkerShim, terminateAllWorkers } from './node-worker.ts';
import { REPAIR_CASES } from './repair-cases.ts';
import { aheadBudget, aheadShared } from './ahead-budget.ts';
import { FRAME_COST_CASES } from './frame-cost-cases.ts';
import { SHADOW_REUSE_CASES } from './shadow-reuse-cases.ts';
import { lateSquare } from './late-square.ts';
import { nearDetailArrival } from './near-detail-arrival.ts';
import { FADE_CASES } from './fade-cases.ts';
import type { Kit } from './repair-cases.ts';
import { WorkerPool } from '../../packages/wallhammer-web/src/platform/worker.ts';
import { keptStoreOver } from '../../packages/wallhammer-web/src/platform/kept-store.ts';
import { packEntry, unpackEntry } from '../../packages/wallhammer-web/src/platform/kept-entry.ts';
import { openFileStoreIn } from '../../packages/wallhammer-web/src/platform/file-store.ts';
import type { DirHandle } from '../../packages/wallhammer-web/src/platform/file-store.ts';
import { awaitShared, receiveShare, sharedWaits } from '../../packages/wallhammer-web/src/platform/share-thread.ts';
import { buildRegion, regionKey, regionKeys, testCell } from './test-cells.ts';
import { gridCell } from './grid-cells.ts';
import { FlatWorld, cellContentBytes, cellId, cellKey } from '../../packages/wallhammer-web/src/gen-core/index.ts';
import type { CellContent, CellId } from '../../packages/wallhammer-web/src/gen-core/index.ts';
import { KeyedShare } from '../../packages/wallhammer-web/src/platform/share.ts';
import { provideShared } from '../../packages/wallhammer-web/src/platform/share-thread.ts';
import { memoryShelf, openMemoryStore } from '../../packages/wallhammer-web/src/platform/memory-store.ts';
import type { MemoryShelf } from '../../packages/wallhammer-web/src/platform/memory-store.ts';
import { CELL_FORMAT_VERSION_GRID, CachedCellProvider, DEFAULT_STREAMING, FileCellProvider, GeneratorCellProvider, cellFilePath, decodeCell, encodeCell } from '../../packages/wallhammer-web/src/world/index.ts';
import type { CellProvider, CellResult, CellStore, StreamingConfig } from '../../packages/wallhammer-web/src/world/index.ts';
import { StreamedWorld, viewTickets } from '../../packages/wallhammer-web/src/runtime/streaming.ts';
import { WorkerCellProvider } from '../../packages/wallhammer-web/src/runtime/worker-cells.ts';
import { shareCellKeys } from '../../packages/wallhammer-web/src/runtime/cell-share.ts';
import type { Renderer } from '../../packages/wallhammer-web/src/render/index.ts';

installWorkerShim();
// The page thread builds region values itself where a generator runs here (the main-thread provider, the reference).
provideShared(buildRegion);

const CELL_THREAD = new URL('./cell-thread.ts', import.meta.url);
const GRID_CELL_THREAD = new URL('./grid-cell-thread.ts', import.meta.url);
const BUILDER_THREAD = new URL('./builder-thread.ts', import.meta.url);

interface Result {
  ok: boolean;
  detail: string;
  /** A case that could not run what it checks: reported apart, never counted as passed (and the run fails). */
  skipped?: boolean;
}
const pass = (detail: string): Result => ({ ok: true, detail });
const fail = (detail: string): Result => ({ ok: false, detail });
const verdict = (ok: boolean, detail: string): Result => ({ ok, detail });

const equalBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((v, i) => v === b[i]);
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const never = new AbortController().signal;

/** Cells of level 6 in a block of `n` × `n`, starting at (x0, y0): 4 × 4 of them share a region. */
function block(x0: number, y0: number, n: number): CellId[] {
  const out: CellId[] = [];
  for (let y = y0; y < y0 + n; y++) for (let x = x0; x < x0 + n; x++) out.push(cellId(7, 6, x, y));
  return out;
}

/** The reference bytes of a cell: generated on this thread. */
const reference = (seed: number, c: CellId): Uint8Array => encodeCell(testCell(seed, c));

// --- Kept stores ------------------------------------------------------------------------------------------------------

async function storeRoundTrip(): Promise<Result> {
  const bytes = new Uint8Array(20_000).map((_, i) => (i * 7) % 13);
  const out: string[] = [];
  for (const gzip of [false, true]) {
    const s = await openMemoryStore({ name: 't', version: '1', gzip });
    await s.put('a/b', bytes);
    const back = await s.get('a/b');
    if (!back || !equalBytes(back, bytes)) return fail(`gzip ${gzip}: the bytes did not come back`);
    out.push(`gzip ${gzip}: ${s.stats.bytes} bytes stored for ${bytes.length}`);
    if (gzip && s.gzip && s.stats.bytes >= bytes.length) return fail(`gzip did not shrink a compressible entry (${s.stats.bytes})`);
  }
  return pass(out.join(', '));
}

async function storeVersion(): Promise<Result> {
  const shelf = memoryShelf();
  const a = await openMemoryStore({ name: 't', version: 'v1', shelf });
  await a.put('k', Uint8Array.of(1, 2, 3));
  const again = await openMemoryStore({ name: 't', version: 'v1', shelf });
  const kept = await again.get('k');
  const b = await openMemoryStore({ name: 't', version: 'v2', shelf });
  const gone = await b.get('k');
  const back = await openMemoryStore({ name: 't', version: 'v1', shelf });
  const stillGone = await back.get('k');
  return verdict(!!kept && gone === null && stillGone === null && b.stats.entries === 0, `same version: ${kept ? 'hit' : 'miss'}; another version: ${gone ? 'hit' : 'miss'}, ${b.stats.entries} entries; first version again: ${stillGone ? 'hit' : 'miss'}`);
}

async function storeCap(): Promise<Result> {
  const shelf = memoryShelf();
  const one = new Uint8Array(1000);
  // Room for three entries (each 1,000 bytes and its header with the key).
  const s = await openMemoryStore({ name: 't', version: '1', maxBytes: 3 * 1040, shelf });
  await s.put('a', one);
  await s.put('b', one);
  await s.put('c', one);
  await s.get('a');
  await s.put('d', one);
  const there = await Promise.all(['a', 'b', 'c', 'd'].map(async (k) => ((await s.get(k)) ? k : '')));
  const held = there.filter(Boolean).join('');
  return verdict(held === 'acd' && s.stats.evicted === 1 && s.stats.bytes <= s.maxBytes, `held ${held} (b was least recently used), evicted ${s.stats.evicted}, ${s.stats.bytes} of ${s.maxBytes} bytes`);
}

async function storeCorrupt(): Promise<Result> {
  const shelf: MemoryShelf = memoryShelf();
  const s = await openMemoryStore({ name: 't', version: '1', shelf });
  const bytes = new Uint8Array(500).map((_, i) => i & 255);
  await s.put('x', bytes);
  await s.put('y', bytes);
  const files = shelf.get('t')!.files;
  const [fx, fy] = [...files.values()];
  // One byte of the body flipped, and one entry cut short.
  fx!.bytes[fx!.bytes.length - 3]! ^= 0xff;
  fy!.bytes = fy!.bytes.subarray(0, 100);
  const x = await s.get('x');
  const y = await s.get('y');
  // A good entry written over the broken one reads back.
  await s.put('x', bytes);
  const fixed = await s.get('x');
  return verdict(x === null && y === null && s.stats.corrupt === 2 && !!fixed && equalBytes(fixed, bytes), `flipped byte: ${x ? 'hit' : 'miss'}, cut short: ${y ? 'hit' : 'miss'}, corrupt ${s.stats.corrupt}, rewritten: ${fixed ? 'hit' : 'miss'}`);
}

async function cacheIdentical(): Promise<Result> {
  const seed = 11;
  const inner = new GeneratorCellProvider(seed, testCell);
  const store = await openMemoryStore({ name: 'cells', version: 'test-1', gzip: true });
  const cached = new CachedCellProvider(inner, store, 'gen-1');
  const cells = block(0, 0, 4);
  for (const c of cells) await cached.request(c, never);
  await sleep(50); // the writes are not awaited by the provider
  let same = 0;
  for (const c of cells) {
    const r = await cached.request(c, never);
    if (equalBytes(encodeCell(r.content), inner.bytes(c)) && r.bytes && equalBytes(r.bytes, inner.bytes(c))) same++;
  }
  const st = cached.stats;
  return verdict(same === cells.length && st.hits === cells.length && st.misses === cells.length && st.writes === cells.length && store.stats.hits === cells.length, `${same} of ${cells.length} cells byte-identical from the store; provider hits ${st.hits}, misses ${st.misses}, writes ${st.writes}, ${st.bytesRead} bytes read; store ${store.stats.entries} entries, ${store.stats.bytes} bytes`);
}

async function cacheEdits(): Promise<Result> {
  const cell = cellId(7, 6, 2, 3);
  const neighbour = cellId(7, 6, 3, 3);
  const files = new Map<string, Uint8Array>();
  let change = '';
  const edits = (c: CellId) => cellKey(c) === cellKey(cell) ? change : '';
  const store: CellStore = {
    get: async key => files.get(key) ?? null,
    put: async (key, bytes) => { files.set(key, bytes); },
  };
  const inner = new GeneratorCellProvider(11, (seed, c, edit) => testCell(seed + Number(edit ?? 0), c), edits);
  const cache = new CachedCellProvider(inner, store, 'world-11', edits);
  const read = async (c = cell) => encodeCell((await cache.request(c, never)).content);
  const original = await read();
  const pending = read();
  change = '3'; // The storage read has started but has not resumed yet.
  if (!equalBytes(await pending, inner.bytes(cell))) return fail('late cache hit masked the edit');
  files.clear();
  const edited = await read();
  if (equalBytes(original, edited) || files.size) return fail('edited cell entered the base cache');
  await read(neighbour);
  await read(neighbour);
  if (cache.stats.hits !== 1) return fail('edit bypassed an unrelated cell');
  change = '';
  if (!equalBytes(await read(), original)) return fail('undo after eviction changed the cell');
  files.set(cache.key(cell), inner.bytes(neighbour));
  if (!equalBytes(await read(), original) || cache.stats.broken !== 1) return fail('accepted a misplaced entry');
  const next = new CachedCellProvider(new GeneratorCellProvider(12, testCell), store, 'world-12');
  const other = await next.request(cell, never);
  return verdict(equalBytes(encodeCell(other.content), reference(12, cell)) && next.stats.hits === 0,
    'pending hit, local bypass, neighbour, undo, misplaced entry and seed change');
}

async function cacheAbort(): Promise<Result> {
  const hanging: CellStore = { get: () => new Promise(() => {}), put: async () => {} };
  const cached = new CachedCellProvider(new GeneratorCellProvider(1, testCell), hanging, 'v');
  const a = new AbortController();
  const p = cached.request(cellId(7, 6, 0, 0), a.signal);
  setTimeout(() => a.abort(), 10);
  const t0 = performance.now();
  try {
    await Promise.race([p, sleep(1000).then(() => Promise.reject(new Error('still waiting after 1 s')))]);
    return fail('resolved although the store never answered');
  } catch (e) {
    const ms = performance.now() - t0;
    return verdict((e as Error).name === 'AbortError' && ms < 500, `${(e as Error).name} after ${ms.toFixed(0)} ms`);
  }
}

// --- Failed cell jobs -------------------------------------------------------------------------------------------------

/** Just enough of a renderer for a `StreamedWorld` whose cells hold no meshes. */
function fakeRenderer(): Renderer {
  const r = {
    beforeFrame: [] as (() => void)[],
    device: { onRestored: () => () => {}, retainUploads: true, memory: () => ({ total: 0 }), deleteMesh() {}, deleteInstances() {}, shareMesh() {} },
    bounds: null,
    worldOrigin: [0, 0, 0],
    invalidateShadows() {},
    remove() {},
    createMesh() {
      return {};
    },
    createInstances() {
      return {};
    },
  };
  return r as unknown as Renderer;
}

const FLAT_CONFIG: StreamingConfig = { ...DEFAULT_STREAMING, shape: new FlatWorld(4096), face: 7, rootLevel: 0, leafLevel: 0, rootRange: 1.5, maxInFlight: 8, memoryBudgetBytes: 1e9 };
const EMPTY = (cell: CellId): CellContent => ({ cell, domainVersion: 1, bounds: { min: [0, 0, 0], max: [1, 1, 1] }, meshes: [], instances: [] });

/** A provider that fails every request of one cell and answers every other at once. */
class FailingProvider implements CellProvider {
  readonly name = 'failing';
  readonly blocking = false;
  readonly calls = new Map<string, number>();
  readonly bad: string;
  constructor(bad: string) {
    this.bad = bad;
  }
  request(cell: CellId): Promise<CellResult> {
    const k = cellKey(cell);
    this.calls.set(k, (this.calls.get(k) ?? 0) + 1);
    if (k === this.bad) return Promise.reject(new Error(`cell ${k} is broken`));
    return Promise.resolve({ content: EMPTY(cell), bytes: null, origin: 'generated', ms: 2 });
  }
}

async function failuresBackOff(): Promise<Result> {
  let clock = 0;
  const bad = cellKey(cellId(7, 0, 0, 0));
  const provider = new FailingProvider(bad);
  const reports: number[] = [];
  const world = new StreamedWorld({ renderer: fakeRenderer(), config: FLAT_CONFIG, provider, materials: {}, now: () => clock, onCellError: (c, e, attempt) => void (cellKey(c) === bad && e.message.includes('broken') && reports.push(attempt)) });
  const near = viewTickets([2048, 0, 2048], 100, [0, 1]);
  const away = viewTickets([400_000, 0, 400_000], 100, [0, 1]);
  let stalledSeen = false;
  // 60 s at 60 frames a second; every 5 s the view leaves for one frame and comes back (the manager forgets the cell).
  for (let f = 0; f < 3600; f++) {
    world.setTickets(f % 300 === 150 ? away : near);
    world.step();
    await new Promise((r) => setImmediate(r));
    if (world.stalled) stalledSeen = true;
    clock += 1000 / 60;
  }
  const attempts = provider.calls.get(bad) ?? 0;
  const s = world.stats();
  const others = [...provider.calls].filter(([k]) => k !== bad).every(([, n]) => n >= 1);
  // Waits 1, 2, 4, 8, 16, 30 s: attempts at 0, 1, 3, 7, 15, 31 s and 61 s, so 6 or 7 in the first 60 s.
  const okAttempts = attempts >= 5 && attempts <= 7;
  const reported = reports.length;
  const okReports = reported === attempts && reports.slice(0, reported).every((a, i) => a === i + 1);
  const listed = s.failures[0];
  const okStats = s.failingCells === 1 && listed?.key === bad && listed.attempts === attempts && listed.message.includes('broken');
  // A refresh (or retryFailed) forgets the failure: a request that waits for its retry goes to the provider at once.
  const before = provider.calls.get(bad) ?? 0;
  world.retryFailed();
  for (let f = 0; f < 5; f++) {
    world.step();
    await new Promise((r) => setImmediate(r));
    clock += 1000 / 60;
  }
  const retried = (provider.calls.get(bad) ?? 0) > before;
  world.dispose();
  return verdict(okAttempts && okReports && okStats && stalledSeen && !s.settled && others && retried, `${attempts} attempts of the failing cell in 60 s (a view that leaves and comes back every 5 s), onCellError attempts ${reports.join(',')}; stats: failing ${s.failingCells}, listed ${listed?.key} ×${listed?.attempts} "${listed?.message}"; stalled seen ${stalledSeen}, settled ${s.settled}; retryFailed tries at once: ${retried}`);
}

async function failuresWarnOnce(): Promise<Result> {
  let clock = 0;
  const bad = cellKey(cellId(7, 0, 0, 0));
  const provider = new FailingProvider(bad);
  const warnings: unknown[][] = [];
  const warn = console.warn;
  console.warn = (...a: unknown[]) => void warnings.push(a);
  try {
    const world = new StreamedWorld({ renderer: fakeRenderer(), config: FLAT_CONFIG, provider, materials: {}, now: () => clock, retry: { firstMs: 100, maxMs: 400 } });
    world.setTickets(viewTickets([2048, 0, 2048], 100, [0, 1]));
    for (let f = 0; f < 600; f++) {
      world.step();
      await new Promise((r) => setImmediate(r));
      clock += 1000 / 60;
    }
    world.dispose();
  } finally {
    console.warn = warn;
  }
  const attempts = provider.calls.get(bad) ?? 0;
  const text = String(warnings[0]?.[0] ?? '');
  return verdict(attempts >= 3 && warnings.length === 1 && text.includes(bad), `${attempts} attempts in 10 s, ${warnings.length} console warning: "${text}"`);
}

async function workerErrorStack(): Promise<Result> {
  const p = new WorkerCellProvider(CELL_THREAD, 3, 1);
  try {
    await p.request(cellId(7, 6, 999, 0), never);
    return fail('the failing cell resolved');
  } catch (e) {
    const err = e as Error;
    return verdict(err.message === 'cell 999 fails on purpose' && (err.stack ?? '').includes('generatorThatFails'), `message "${err.message}", stack names the worker's function: ${(err.stack ?? '').includes('generatorThatFails')}`);
  } finally {
    p.dispose();
  }
}

// --- Generation time ------------------------------------------------------------------------------------------------

async function generateMsAvg(): Promise<Result> {
  const provider = new WorkerCellProvider(CELL_THREAD, 5, 2);
  const config: StreamingConfig = { ...FLAT_CONFIG, shape: new FlatWorld(4096) };
  // The test cells live on level 6; a flat world of level 0 roots asks for cells of level 0, which the thread makes too.
  const dot = { layout: { stride: 12, attribs: [] }, vertices: new Float32Array(9), indices: null, count: 3 };
  const world = new StreamedWorld({ renderer: fakeRenderer(), config, provider, materials: { m: {} as never }, archetypes: { dot: { material: 'm', lods: [{ mesh: dot, maxDistance: 1e9 }] } } });
  world.setTickets(viewTickets([2048, 0, 2048], 100, [0, 1]));
  for (let i = 0; i < 400 && !(world.settled && !world.busy); i++) {
    world.step();
    await sleep(2);
  }
  const s = world.stats();
  const pool = provider.pool.timing;
  world.dispose();
  provider.dispose();
  // Every cell came from a worker: the world's samples are the pool's jobs, and the two averages are the same.
  const poolAvg = pool.ms / Math.max(1, pool.jobs);
  const ok = s.settled && s.completed > 0 && s.generateSamples === s.completed && pool.jobs === s.completed && s.generateMsAvg > 0 && Math.abs(s.generateMsAvg - poolAvg) <= 1e-9 * Math.max(1, poolAvg);
  return verdict(ok, `settled ${s.settled}, ${s.completed} cells from 2 workers, generateMsAvg ${s.generateMsAvg.toFixed(4)} ms over ${s.generateSamples} samples; pool timing ${poolAvg.toFixed(4)} ms over ${pool.jobs} jobs`);
}

// --- Declared grids (format 3) -----------------------------------------------------------------------------------------

/** The content of a cell as the comparison sees it: every mesh's vertices, index type and values, count and declaration. */
function contentKey(c: CellContent): string {
  const meshes = c.meshes.map((m) => {
    const v = new Uint8Array(m.mesh.vertices.buffer, m.mesh.vertices.byteOffset, m.mesh.vertices.byteLength);
    let h = 0;
    for (let k = 0; k < v.length; k++) h = (Math.imul(h, 31) + v[k]!) | 0;
    const ix = m.mesh.indices;
    return [m.material, m.mesh.count, h, ix ? ix.constructor.name : 'none', ix ? Array.from(ix).join(',') : '', m.gridTopology ? [m.gridTopology.quads, m.gridTopology.skirt, Array.from(m.gridTopology.diagonals ?? []), Array.from(m.gridTopology.keep ?? [])] : null];
  });
  return JSON.stringify([c.shapeHash, c.error, meshes, c.instances.map((i) => [i.archetype, Array.from(i.data.data), Array.from(i.ids)]), cellContentBytes(c)]);
}

async function gridCellsParity(): Promise<Result> {
  const seed = 31;
  const cells: CellId[] = [];
  for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) cells.push(cellId(2, 5, 8 + x, 12 + y));
  const gen = new GeneratorCellProvider(seed, gridCell);
  const ref = new Map(cells.map((c) => [cellKey(c), gen.generateNow(c)]));
  const refBytes = new Map(cells.map((c) => [cellKey(c), gen.bytes(c)]));
  const v3 = [...refBytes.values()].every((b) => new DataView(b.buffer, b.byteOffset).getUint32(4, true) === CELL_FORMAT_VERSION_GRID);
  const workers = new WorkerCellProvider(GRID_CELL_THREAD, seed, 3);
  const files = new FileCellProvider('/cells', async (url) => {
    const c = cells.find((k) => url === `/cells/${cellFilePath(k)}`);
    const b = c ? refBytes.get(cellKey(c))! : null;
    if (!b) throw new Error(`no file ${url}`);
    return b.slice().buffer;
  });
  const store = await openMemoryStore({ name: 'grid-cells', version: '1' });
  const cached = new CachedCellProvider(gen, store, 'grid-1');
  let same = 0;
  const differ: string[] = [];
  for (const c of cells) {
    const want = contentKey(ref.get(cellKey(c))!);
    const fromWorker = await workers.request(c, never);
    const fromFile = await files.request(c, never);
    await cached.request(c, never);
    await sleep(5);
    const fromStore = await cached.request(c, never);
    const bytesSame = !!fromWorker.bytes && equalBytes(fromWorker.bytes, refBytes.get(cellKey(c))!) && equalBytes(encodeCell(fromFile.content), refBytes.get(cellKey(c))!);
    const got = [fromWorker.content, fromFile.content, fromStore.content, decodeCell(refBytes.get(cellKey(c))!)].map(contentKey);
    if (bytesSame && got.every((g) => g === want)) same++;
    else differ.push(cellKey(c));
  }
  workers.dispose();
  const filtered = [...ref.values()].filter((c) => c.meshes[0]!.gridTopology?.keep).length;
  return verdict(v3 && same === cells.length && cached.stats.hits === cells.length, `${cells.length} cells in format 3 (${filtered} filtered): page thread, 3 workers, files and a store give the same content (indices restored, declarations, cellContentBytes) for ${same}${differ.length ? `; differ: ${differ.join(' ')}` : ''}; store hits ${cached.stats.hits}`);
}

// --- Keyed share ------------------------------------------------------------------------------------------------------

/** Requests every cell through the provider; returns the bytes by cell key. */
async function fetchAll(p: CellProvider, cells: readonly CellId[]): Promise<Map<string, Uint8Array>> {
  const out = new Map<string, Uint8Array>();
  await Promise.all(cells.map(async (c) => out.set(cellKey(c), (await p.request(c, never)).bytes!)));
  return out;
}

function sameAsReference(seed: number, cells: readonly CellId[], got: Map<string, Uint8Array>): number {
  return cells.filter((c) => {
    const b = got.get(cellKey(c));
    return b && equalBytes(b, reference(seed, c));
  }).length;
}

async function shareOnce(): Promise<Result> {
  const seed = 21;
  const cells = block(0, 0, 12); // 9 regions, 144 cells
  const keys = new Set(cells.map((c) => regionKey(seed, c)));
  let builds = 0;
  const share = new KeyedShare({ build: (k) => (builds++, buildRegion(k)) });
  const provider = new WorkerCellProvider(CELL_THREAD, seed, 4);
  const stop = shareCellKeys(provider, share, regionKeys);
  const got = await fetchAll(provider, cells);
  const st = share.stats();
  stop();
  share.dispose();
  provider.dispose();
  const same = sameAsReference(seed, cells, got);
  return verdict(builds === keys.size && st.built === keys.size && st.selfBuilt === 0 && same === cells.length, `${cells.length} cells on 4 workers needing ${keys.size} keys: ${builds} builds, ${st.adopted} copies adopted, ${st.selfBuilt} built by workers; ${same} cells equal the reference bytes`);
}

async function shareWithout(): Promise<Result> {
  const seed = 21;
  const cells = block(0, 0, 12);
  const provider = new WorkerCellProvider(CELL_THREAD, seed, 4);
  const got = await fetchAll(provider, cells);
  const selfBuilt = provider.pool.threads.reduce((s, t) => s + t.built, 0);
  provider.dispose();
  const same = sameAsReference(seed, cells, got);
  return verdict(same === cells.length && selfBuilt >= 9, `no share: workers built ${selfBuilt} values themselves (${provider.pool.threads.map((t) => t.built).join('+')}); ${same} of ${cells.length} cells equal the reference bytes`);
}

async function shareTimeout(): Promise<Result> {
  const seed = 22;
  const cells = block(0, 0, 8);
  const share = new KeyedShare({ build: () => new Promise(() => {}), waitMs: 50 });
  const provider = new WorkerCellProvider(CELL_THREAD, seed, 3);
  shareCellKeys(provider, share, regionKeys);
  const got = await fetchAll(provider, cells);
  const st = share.stats();
  share.dispose();
  provider.dispose();
  const waited = Math.min(...st.threads.filter((t) => t.jobs > 0).map((t) => t.waitedMs));
  const same = sameAsReference(seed, cells, got);
  return verdict(same === cells.length && st.selfBuilt >= 4 && st.pending === 4 && waited >= 40, `a builder that never answers, wait 50 ms: workers built ${st.selfBuilt} values themselves, least wait of a worker ${waited.toFixed(0)} ms; ${same} of ${cells.length} cells equal the reference bytes`);
}

async function shareBuilderThrows(): Promise<Result> {
  const seed = 23;
  const cells = block(0, 0, 8);
  const share = new KeyedShare({
    build: () => {
      throw new Error('no plans today');
    },
    waitMs: 10_000,
  });
  const provider = new WorkerCellProvider(CELL_THREAD, seed, 3);
  shareCellKeys(provider, share, regionKeys);
  const t0 = performance.now();
  const got = await fetchAll(provider, cells);
  const ms = performance.now() - t0;
  const st = share.stats();
  share.dispose();
  provider.dispose();
  const same = sameAsReference(seed, cells, got);
  return verdict(same === cells.length && st.failed === 4 && st.entries[0]?.error === 'no plans today' && ms < 5000, `a builder that throws: ${st.failed} keys failed ("${st.entries[0]?.error}"), workers built ${st.selfBuilt} themselves without waiting out the 10 s (${ms.toFixed(0)} ms); ${same} of ${cells.length} cells equal the reference bytes`);
}

async function shareBuilderWorker(): Promise<Result> {
  const seed = 24;
  const cells = block(0, 0, 8);
  const share = new KeyedShare({ builderUrl: BUILDER_THREAD, builders: 2 });
  share.want(cells.map((c) => regionKey(seed, c)));
  const provider = new WorkerCellProvider(CELL_THREAD, seed, 3);
  shareCellKeys(provider, share, regionKeys);
  const got = await fetchAll(provider, cells);
  const st = share.stats();
  share.dispose();
  provider.dispose();
  const same = sameAsReference(seed, cells, got);
  return verdict(same === cells.length && st.built === 4 && st.selfBuilt === 0, `two builder workers, keys asked ahead: ${st.built} built there, ${st.selfBuilt} by the cell workers; ${same} of ${cells.length} cells equal the reference bytes`);
}

async function shareStore(): Promise<Result> {
  const seed = 25;
  const cells = block(0, 0, 8);
  const shelf = memoryShelf();
  const codec = { encode: (v: unknown) => new Uint8Array((v as Float32Array).buffer.slice(0)), decode: (b: Uint8Array) => new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)) };
  const visit = async (): Promise<{ built: number; fromStore: number; same: number }> => {
    const store = await openMemoryStore({ name: 'plans', version: 'test-1', shelf });
    const share = new KeyedShare({ build: buildRegion, store, codec });
    const provider = new WorkerCellProvider(CELL_THREAD, seed, 2);
    shareCellKeys(provider, share, regionKeys);
    const got = await fetchAll(provider, cells);
    await sleep(20); // the writes are not awaited by the share
    const st = share.stats();
    share.dispose();
    provider.dispose();
    return { built: st.built, fromStore: st.fromStore, same: sameAsReference(seed, cells, got) };
  };
  const first = await visit();
  const second = await visit();
  return verdict(first.built === 4 && first.fromStore === 0 && second.built === 0 && second.fromStore === 4 && first.same === cells.length && second.same === cells.length, `first visit: built ${first.built}, from the store ${first.fromStore}; second visit: built ${second.built}, from the store ${second.fromStore}; cells equal the reference ${first.same} and ${second.same} of ${cells.length}`);
}

/** Built once against per worker: 6 workers, 96 cells needing 6 costly values. Prints wall time and the CPU spent on the values. */
async function numbers(): Promise<string> {
  const units = 4_000_000;
  const seed = units * 1000 + 31;
  const cells = block(0, 0, 8).concat(block(8, 0, 4)).concat(block(0, 8, 4)).slice(0, 96);
  const keys = new Set(cells.map((c) => regionKey(seed, c)));
  const lines: string[] = [];
  for (const mode of ['per worker', 'built once'] as const) {
    const provider = new WorkerCellProvider(CELL_THREAD, seed, 6);
    let share: KeyedShare | null = null;
    let pageMs = 0;
    if (mode === 'built once') {
      share = new KeyedShare({ builderUrl: BUILDER_THREAD, builders: 2 });
      shareCellKeys(provider, share, regionKeys);
    }
    const t0 = performance.now();
    await fetchAll(provider, cells);
    const wall = performance.now() - t0;
    const threads = provider.pool.threads;
    const selfMs = threads.reduce((s, t) => s + t.buildMs, 0);
    const self = threads.reduce((s, t) => s + t.built, 0);
    if (share) pageMs = share.stats().entries.reduce((s, e) => s + e.ms, 0);
    lines.push(`  ${mode}: ${cells.length} cells, ${keys.size} values, 6 workers: ${wall.toFixed(0)} ms to the last cell; values built ${share ? `${share.stats().built} times in the builder workers (${pageMs.toFixed(0)} ms from need to value, summed)` : `${self} times in the cell workers (${selfMs.toFixed(0)} ms of their time)`}`);
    share?.dispose();
    provider.dispose();
  }
  return lines.join('\n');
}

const CASES: [string, () => Promise<Result>][] = [
  ['near-arrival-stable', lateSquare],
  ['near-arrival-workers', nearDetailArrival],
  ['store-round-trip', storeRoundTrip],
  ['store-version', storeVersion],
  ['store-cap-lru', storeCap],
  ['store-corrupt-entry', storeCorrupt],
  ['keeping-provider-identical', cacheIdentical],
  ['keeping-provider-edits', cacheEdits],
  ['keeping-provider-abort', cacheAbort],
  ['ahead-budget-shared', aheadShared],
  ['ahead-budget-screen', () => aheadBudget(true)],
  ['ahead-budget-fixed', () => aheadBudget(false)],
  ['failures-back-off', failuresBackOff],
  ['failures-warn-once', failuresWarnOnce],
  ['failures-worker-stack', workerErrorStack],
  ['generate-ms-avg-workers', generateMsAvg],
  ['share-built-once', shareOnce],
  ['share-without', shareWithout],
  ['share-timeout', shareTimeout],
  ['share-builder-throws', shareBuilderThrows],
  ['share-builder-worker', shareBuilderWorker],
  ['share-kept-in-store', shareStore],
  ['grid-cells-parity', gridCellsParity],
];

/** The engine parts of this repository's sources, for the cases of repair-cases.ts. */
const KIT: Kit = {
  WorkerPool,
  KeyedShare,
  openMemoryStore,
  memoryShelf,
  keptStoreOver,
  packEntry,
  unpackEntry,
  openFileStoreIn: (root, locks, o) => openFileStoreIn(root as unknown as DirHandle, locks, o),
  awaitShared,
  receiveShare,
  sharedWaits,
  StreamedWorld,
  WorkerCellProvider,
  shareCellKeys,
  CachedCellProvider,
  GeneratorCellProvider,
};

/** Deadline of a case without one of its own, ms. */
const DEADLINE_MS = 30_000;
type Case = [string, () => Promise<Result>, number];
const ALL: Case[] = [...CASES.map(([name, run]): Case => [name, run, DEADLINE_MS]), ...REPAIR_CASES.map(([name, run, ms]): Case => [name, () => run(KIT), ms]), ...FRAME_COST_CASES, ...SHADOW_REUSE_CASES, ...FADE_CASES];

/** Runs a case within its deadline; a case past it fails (its worker threads are ended after it). */
async function runCase(run: () => Promise<Result>, ms: number): Promise<Result> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([run(), new Promise<Result>((resolve) => (timer = setTimeout(() => resolve(fail(`still running after its deadline of ${ms} ms`)), ms)))]);
  } catch (e) {
    return fail(`threw: ${(e as Error).stack ?? String(e)}`);
  } finally {
    clearTimeout(timer);
  }
}

const t0 = performance.now();
const only = process.argv.slice(2).find((a) => !a.startsWith('--'));
let ok = 0;
let skipped = 0;
let n = 0;
for (const [name, run, ms] of ALL) {
  if (only && !name.includes(only)) continue;
  n++;
  let r = await runCase(run, ms);
  // Worker threads a case left behind are ended; a case that leaves any fails.
  const left = terminateAllWorkers();
  if (left > 0) r = fail(`${r.detail}; left ${left} worker thread(s) running`);
  if (r.skipped) skipped++;
  else if (r.ok) ok++;
  console.log(`${r.skipped ? 'SKIP' : r.ok ? 'ok  ' : 'FAIL'} ${name}: ${r.detail}`);
}
if (n === 0) console.log(`FAIL no case matches "${only}"`);
if (process.argv.includes('--numbers')) console.log(`numbers:\n${await numbers()}`);
console.log(`streaming: ${ok} of ${n} cases ok${skipped > 0 ? `, ${skipped} skipped (not passed)` : ''}, ${(performance.now() - t0).toFixed(0)} ms`);
// Worker threads that a failed case left behind must not keep the process alive.
process.exit(n > 0 && ok === n ? 0 : 1);
