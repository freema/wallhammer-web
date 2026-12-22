// Stand-ins of this check for what plain Node lacks or cannot make fail on purpose: a renderer for a `StreamedWorld`
// whose cells hold no meshes, providers that fail or answer when the case says so, a `Worker` whose replies and errors
// the case sends, the origin private file system and the Web Locks API in memory, and a kept-store backend with faults.

import { FlatWorld, cellKey } from '../../packages/wallhammer-web/src/gen-core/index.ts';
import type { CellContent, CellId } from '../../packages/wallhammer-web/src/gen-core/index.ts';
import { DEFAULT_STREAMING } from '../../packages/wallhammer-web/src/world/index.ts';
import type { CellProvider, CellResult, StreamingConfig } from '../../packages/wallhammer-web/src/world/index.ts';
import { Renderer } from '../../packages/wallhammer-web/src/render/index.ts';
import type { Device } from '../../packages/wallhammer-web/src/gpu/index.ts';
import type { View } from '../../packages/wallhammer-web/src/base/view.ts';
import type { KeptBackend, KeptFile } from '../../packages/wallhammer-web/src/platform/kept-store.ts';

/** A real renderer on a device that does nothing: the source of the pass base states (`Renderer.passDrawState`). */
export function blankRenderer(shadows: ConstructorParameters<typeof Renderer>[1]['shadows'] = {}): Renderer {
  const known: Record<string, unknown> = { lost: false, depthMode: 'standard', uniformBlock: () => ({ update() {} }), depthTarget: () => ({ texture: {} }), pixelTexture: () => ({}) };
  const device = new Proxy(known, { get: (t, k) => (typeof k === 'string' && k in t ? t[k] : () => undefined) }) as unknown as Device;
  return new Renderer(device, { palette: new Float32Array(4), shadows });
}

let states: Renderer | null = null;

/** Just enough of a renderer for a `StreamedWorld` whose cells hold no meshes. */
export function fakeRenderer(): Renderer {
  const hooks: ((view: View) => void)[] = [];
  const r = {
    passDrawState: (pass: Parameters<Renderer['passDrawState']>[0]) => (states ??= blankRenderer()).passDrawState(pass),
    // The hooks a world registers, kept so that a case can run a frame's start by hand: `frameHooks[0](view)`.
    frameHooks: hooks,
    onBeforeFrame: (fn: (view: View) => void) => {
      hooks.push(fn);
      return () => void hooks.splice(hooks.indexOf(fn), 1);
    },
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

/** Level 0 roots of 4,096 m on face 7: the cell under (2048, 2048) is 7/0/0/0. */
export const FLAT_CONFIG: StreamingConfig = { ...DEFAULT_STREAMING, shape: new FlatWorld(4096), face: 7, rootLevel: 0, leafLevel: 0, rootRange: 1.5, maxInFlight: 8, memoryBudgetBytes: 1e9 };
/**
 * Stats fields added after the committed digests of the traces were recorded (`uploadCellMsLast`, `uploadCellMsMax`),
 * left out of the traces so that they compare what the world did, not which numbers it reports besides.
 */
export const STATS_AFTER_DIGESTS = ['uploadCellMsLast', 'uploadCellMsMax'] as const;

/** The stats as the traces recorded them: without `STATS_AFTER_DIGESTS`. */
export function statsAsRecorded(stats: object): Record<string, unknown> {
  const out = { ...stats } as Record<string, unknown>;
  for (const k of STATS_AFTER_DIGESTS) delete out[k];
  return out;
}

export const EMPTY = (cell: CellId): CellContent => ({ cell, domainVersion: 1, bounds: { min: [0, 0, 0], max: [1, 1, 1] }, meshes: [], instances: [] });

/** A provider that fails every request of the cells in `bad` and answers every other at once. */
export class FailingProvider implements CellProvider {
  readonly name = 'failing';
  readonly blocking = false;
  readonly calls = new Map<string, number>();
  readonly bad: Set<string>;
  constructor(...bad: string[]) {
    this.bad = new Set(bad);
  }
  request(cell: CellId): Promise<CellResult> {
    const k = cellKey(cell);
    this.calls.set(k, (this.calls.get(k) ?? 0) + 1);
    if (this.bad.has(k)) return Promise.reject(new Error(`cell ${k} is broken`));
    return Promise.resolve({ content: EMPTY(cell), bytes: null, origin: 'generated', ms: 2 });
  }
}

/** One request of a `ControlledProvider`: the case settles it. */
export interface HeldRequest {
  cell: CellId;
  key: string;
  signal: AbortSignal;
  resolve(r: CellResult): void;
  reject(e: unknown): void;
}

/** A provider whose requests stay open until the case resolves or rejects them (also after their signal fired). */
export class ControlledProvider implements CellProvider {
  readonly name = 'controlled';
  readonly blocking = false;
  readonly requests: HeldRequest[] = [];
  request(cell: CellId, signal: AbortSignal): Promise<CellResult> {
    return new Promise<CellResult>((resolve, reject) => this.requests.push({ cell, key: cellKey(cell), signal, resolve, reject }));
  }
  of(key: string): HeldRequest[] {
    return this.requests.filter((r) => r.key === key);
  }
}

/** A blocking provider whose results report a fixed generation time. */
export class TimedBlockingProvider implements CellProvider {
  readonly name = 'timed blocking';
  readonly blocking = true;
  readonly ms: number;
  constructor(ms: number) {
    this.ms = ms;
  }
  request(cell: CellId): Promise<CellResult> {
    return Promise.resolve({ content: EMPTY(cell), bytes: null, origin: 'generated', ms: this.ms });
  }
}

// --- A Worker the case drives ----------------------------------------------------------------------------------------

interface Posted {
  id: number;
  message: unknown;
}

/**
 * A `Worker` whose answers the case sends: `reply`, `fail` (an error event outside a job). With `echo` it answers
 * every job at once with its message. A message `{ uncloneable: true }` throws at `postMessage`, as a value that
 * cannot be copied does.
 */
export class FakeWorker {
  static made: FakeWorker[] = [];
  static echo = false;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: { message: string; filename: string; lineno: number; colno: number }) => void) | null = null;
  readonly posted: Posted[] = [];
  terminated = false;
  constructor() {
    FakeWorker.made.push(this);
  }
  postMessage(m: unknown): void {
    const p = m as Posted;
    if ((p.message as { uncloneable?: boolean } | undefined)?.uncloneable) throw new Error('could not be cloned');
    this.posted.push(p);
    if (FakeWorker.echo && typeof p.id === 'number') queueMicrotask(() => this.reply(p.id, p.message));
  }
  reply(id: number, value: unknown): void {
    if (!this.terminated) this.onmessage?.({ data: { id, ok: true, value, ms: 1 } });
  }
  /** A late reply, delivered even after terminate (as a message already on its way). */
  lateReply(id: number, value: unknown): void {
    this.onmessage?.({ data: { id, ok: true, value, ms: 1 } });
  }
  fail(message: string): void {
    this.onerror?.({ message, filename: 'fake.js', lineno: 1, colno: 1 });
  }
  terminate(): void {
    this.terminated = true;
  }
}

/** Runs `make` with `FakeWorker` as the global `Worker`, then puts the previous one back. */
export function withFakeWorkers<T>(make: () => T, echo = false): T {
  const g = globalThis as { Worker?: unknown };
  const before = g.Worker;
  FakeWorker.made = [];
  FakeWorker.echo = echo;
  g.Worker = FakeWorker;
  try {
    return make();
  } finally {
    g.Worker = before;
  }
}

// --- The origin private file system in memory ------------------------------------------------------------------------

function domError(name: string, message: string): Error {
  const e = new Error(message);
  e.name = name;
  return e;
}

class MemFile {
  bytes = new Uint8Array(0);
  time = 0;
}

let fileClock = 0;

/** Faults a case can switch on in the file system. */
export interface MemFaults {
  /** Writes of a writable stream fail. */
  failWrites: boolean;
  /** Writable streams aborted. */
  aborted: number;
}

class MemFileHandle {
  readonly kind = 'file' as const;
  private readonly file: MemFile;
  private readonly alive: () => boolean;
  private readonly faults: MemFaults;
  constructor(file: MemFile, alive: () => boolean, faults: MemFaults) {
    this.file = file;
    this.alive = alive;
    this.faults = faults;
  }
  async getFile(): Promise<{ size: number; lastModified: number; arrayBuffer(): Promise<ArrayBuffer> }> {
    if (!this.alive()) throw domError('NotFoundError', 'gone');
    const b = this.file.bytes.slice();
    return { size: b.length, lastModified: this.file.time, arrayBuffer: async () => b.buffer };
  }
  async createWritable(): Promise<{ write(d: Uint8Array): Promise<void>; close(): Promise<void>; abort(): Promise<void> }> {
    if (!this.alive()) throw domError('NotFoundError', 'gone');
    let side = new Uint8Array(0);
    return {
      write: async (d) => {
        if (this.faults.failWrites) throw domError('QuotaExceededError', 'full');
        side = new Uint8Array(d);
      },
      close: async () => {
        if (!this.alive()) throw domError('NotFoundError', 'gone');
        this.file.bytes = side;
        this.file.time = ++fileClock;
      },
      abort: async () => {
        this.faults.aborted++;
      },
    };
  }
}

/** A folder of the in-memory file system. Handles of a removed folder fail with NotFoundError, as OPFS does. */
export class MemDir {
  readonly kind = 'directory' as const;
  readonly dirs = new Map<string, MemDir>();
  readonly files = new Map<string, MemFile>();
  removed = false;
  readonly faults: MemFaults;
  constructor(faults: MemFaults = { failWrites: false, aborted: 0 }) {
    this.faults = faults;
  }
  private check(): void {
    if (this.removed) throw domError('NotFoundError', 'folder removed');
  }
  async getDirectoryHandle(name: string, o: { create?: boolean } = {}): Promise<MemDir> {
    this.check();
    let d = this.dirs.get(name);
    if (!d) {
      if (!o.create) throw domError('NotFoundError', name);
      if (this.files.has(name)) throw domError('TypeMismatchError', name);
      d = new MemDir(this.faults);
      this.dirs.set(name, d);
    }
    return d;
  }
  async getFileHandle(name: string, o: { create?: boolean } = {}): Promise<MemFileHandle> {
    this.check();
    let f = this.files.get(name);
    if (!f) {
      if (!o.create) throw domError('NotFoundError', name);
      f = new MemFile();
      this.files.set(name, f);
    }
    const file = f;
    return new MemFileHandle(file, () => !this.removed && this.files.get(name) === file, this.faults);
  }
  async removeEntry(name: string, o: { recursive?: boolean } = {}): Promise<void> {
    this.check();
    const d = this.dirs.get(name);
    if (d) {
      if (!o.recursive && (d.dirs.size > 0 || d.files.size > 0)) throw domError('InvalidModificationError', name);
      d.markRemoved();
      this.dirs.delete(name);
      return;
    }
    if (!this.files.delete(name)) throw domError('NotFoundError', name);
  }
  private markRemoved(): void {
    this.removed = true;
    for (const d of this.dirs.values()) d.markRemoved();
  }
  async *entries(): AsyncIterable<[string, MemDir | MemFileHandle]> {
    this.check();
    for (const [n, d] of [...this.dirs]) yield [n, d];
    for (const n of [...this.files.keys()]) yield [n, await this.getFileHandle(n)];
  }
  /** The folder at a path of names, or null. */
  at(...path: string[]): MemDir | null {
    let d: MemDir | undefined = this;
    for (const p of path) d = d?.dirs.get(p);
    return d ?? null;
  }
}

/** The Web Locks API in memory: shared and exclusive locks by name, `ifAvailable`, waiting in order of request. */
export class MemLocks {
  private readonly held = new Map<string, { mode: 'shared' | 'exclusive'; count: number }>();
  private readonly queue: { name: string; mode: 'shared' | 'exclusive'; go: () => void }[] = [];
  private grantable(name: string, mode: 'shared' | 'exclusive'): boolean {
    const h = this.held.get(name);
    return !h || (h.mode === 'shared' && mode === 'shared');
  }
  async request(name: string, o: { mode: 'shared' | 'exclusive'; ifAvailable?: boolean }, cb: (lock: unknown) => Promise<void> | void): Promise<unknown> {
    if (!this.grantable(name, o.mode)) {
      if (o.ifAvailable) return cb(null);
      await new Promise<void>((go) => this.queue.push({ name, mode: o.mode, go }));
    }
    const h = this.held.get(name);
    if (h) h.count++;
    else this.held.set(name, { mode: o.mode, count: 1 });
    try {
      return await cb({ name, mode: o.mode });
    } finally {
      const now = this.held.get(name)!;
      if (--now.count === 0) this.held.delete(name);
      // The first waiter that can have it now goes on (it takes the lock when it resumes).
      const i = this.queue.findIndex((q) => q.name === name && this.grantable(name, q.mode));
      if (i >= 0) this.queue.splice(i, 1)[0]!.go();
    }
  }
}

// --- A kept-store backend with faults --------------------------------------------------------------------------------

/**
 * Files in memory with faults by name: `removeFails` names whose removal throws (the file stays), `readFails` names
 * whose read throws (the file is there). `bytes()` is what it really holds.
 */
export class FaultyBackend implements KeptBackend {
  readonly files = new Map<string, { bytes: Uint8Array; time: number }>();
  readonly removeFails = new Set<string>();
  readonly readFails = new Set<string>();
  private clock = 0;
  async list(): Promise<KeptFile[]> {
    return [...this.files].map(([name, f]) => ({ name, size: f.bytes.length, time: f.time }));
  }
  async read(name: string): Promise<Uint8Array | null> {
    if (this.readFails.has(name)) throw new Error('held by another page');
    return this.files.get(name)?.bytes.slice() ?? null;
  }
  async write(name: string, bytes: Uint8Array): Promise<void> {
    await new Promise((r) => setTimeout(r, 1));
    this.files.set(name, { bytes: bytes.slice(), time: ++this.clock });
  }
  async remove(name: string): Promise<void> {
    if (this.removeFails.has(name)) throw new Error('held by another page');
    this.files.delete(name);
  }
  close(): void {}
  bytes(): number {
    let n = 0;
    for (const f of this.files.values()) n += f.bytes.length;
    return n;
  }
}
