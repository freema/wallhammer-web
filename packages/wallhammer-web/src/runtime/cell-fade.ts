// The bookkeeping of things that come and go in a streamed world without a jump (`StreamedWorldOptions.fade`): the
// blend bands at the distances where an archetype changes form or ends, and the timed coming-in and going-out of the
// cells that join or leave the drawn cover. Pure: it holds no GPU object and reads no clock (the caller passes the
// time), so its arithmetic is checked in plain Node. The pixels are decided by the dither of core (`dither-fade.ts`).

/** The blend of a streamed world (`StreamedWorldOptions.fade`). Every part is optional. */
export interface StreamFadeOptions {
  /**
   * Width of the band at every `maxDistanceM` of an archetype, in metres. Overrides `bandShare`. A form change is
   * centred on its distance (the old form goes out and the new one comes in from `d − w/2` to `d + w/2`); the end of
   * the last form lies before it (the form goes out from `d − w` to `d`, so nothing reaches beyond `maxDistanceM`).
   * Bands are narrowed where neighbouring distances leave no room. 0 switches every copy on its own at the distance.
   */
  bandM?: number;
  /** Width of the band as a share of its distance (default 0.1). */
  bandShare?: number;
  /**
   * Time a cell takes to come in after it joins the drawn cover, and to go out after it leaves it, in ms (default
   * 400). A parent and the children that replace it change in the same frame and so cross over with complementary
   * pixels. 0: cells join and leave at once.
   */
  durationMs?: number;
  /**
   * Ceiling of the GPU bytes of cells the manager has released that stay drawn while they go out (default 64 MiB).
   * Over it the cells that left first are deleted at once.
   */
  maxLeavingBytes?: number;
  /**
   * The shadow pass: `'dither'` draws the same pattern into the shadow map (the filter softens it into a partial
   * shadow; the pattern is stable where the map's texels are fixed to the world: kept maps or the area modes),
   * `'step'` switches each shadow whole half way through a fade and each copy's shadow at the middle of its band
   * (one form per copy, the one the colour shows outside the band), for a single map refitted to the view every frame. `'auto'` (default): `'dither'` with kept maps
   * (`ShadowOptions.reuse`) or an area mode, otherwise `'step'`.
   */
  shadow?: 'dither' | 'step' | 'auto';
}

export interface ResolvedFade {
  bandM: number | null;
  bandShare: number;
  durationMs: number;
  maxLeavingBytes: number;
  shadow: 'dither' | 'step' | 'auto';
}

/** The options with their defaults. */
export function resolveFade(o: StreamFadeOptions): ResolvedFade {
  const pos = (v: number | undefined, d: number): number => (v !== undefined && Number.isFinite(v) && v >= 0 ? v : d);
  return {
    bandM: o.bandM !== undefined && Number.isFinite(o.bandM) && o.bandM >= 0 ? o.bandM : null,
    bandShare: pos(o.bandShare, 0.1),
    durationMs: pos(o.durationMs, 400),
    maxLeavingBytes: pos(o.maxLeavingBytes, 64 * 1024 * 1024),
    shadow: o.shadow ?? 'auto',
  };
}

/**
 * Where one form of an archetype is drawn: from `from` to `to` (eye distance in metres), with its in ramp and its
 * out ramp as `u_whFadeBand` ([in start, in slope, out start, out slope]; slope 0 = no ramp on that side).
 */
export interface FormBand {
  from: number;
  to: number;
  band: [number, number, number, number];
}

/** The smallest band a width of 0 is drawn with, where there is room: copies switch on their own, at the distance. */
const MIN_BAND_M = 1e-3;

const F32 = new Float32Array(1);
const U32 = new Uint32Array(F32.buffer);

/** The next 32-bit float above `v` (a finite 32-bit float). */
function f32Above(v: number): number {
  if (v === 0) return 1.401298464324817e-45;
  F32[0] = v;
  U32[0] = U32[0]! + (v > 0 ? 1 : -1);
  return F32[0]!;
}

/** The next 32-bit float below `v` (a finite 32-bit float). */
function f32Below(v: number): number {
  return -f32Above(-v);
}

/**
 * The bands of a level-of-detail chain (`maxDistanceM` per form, ascending; `Infinity` for a form without an end).
 * Form k comes in over the band at `maxDistanceM[k − 1]` and goes out over the band at `maxDistanceM[k]`; the two forms
 * that meet at a distance get the same numbers there.
 */
export function formBands(maxDistances: readonly number[], o: { bandM: number | null; bandShare: number }): FormBand[] {
  const n = maxDistances.length;
  // The band [a, b] at each distance: centred, except the last form's end, which lies before its distance.
  const edges: { a: number; b: number }[] = [];
  let prevEnd = 0;
  for (let k = 0; k < n; k++) {
    const d = maxDistances[k]!;
    if (!Number.isFinite(d)) {
      edges.push({ a: Infinity, b: Infinity });
      continue;
    }
    const last = k === n - 1;
    // The width asked for (at least the smallest band), then narrowed to the room: the band must start after the
    // previous one ended, and a centred one must leave room before the next.
    let w = Math.max(MIN_BAND_M, o.bandM ?? o.bandShare * d);
    const next = k + 1 < n ? maxDistances[k + 1]! : Infinity;
    w = Math.min(w, last ? d - prevEnd : 2 * (d - prevEnd));
    if (!last && Number.isFinite(next)) w = Math.min(w, next - d);
    w = Math.max(0, w);
    // The edges as the shader's 32-bit floats hold them, in order and at least one float step apart (so the ramp's
    // slope is finite and the CPU's numbers are the GPU's): the last form still ends at its distance.
    let a: number;
    let b: number;
    if (last) {
      b = Math.fround(d);
      a = Math.max(Math.fround(prevEnd), Math.min(Math.fround(d - w), f32Below(b)));
      if (!(a < b)) b = f32Above(a);
    } else {
      a = Math.max(Math.fround(prevEnd), Math.fround(d - w / 2));
      b = Math.max(Math.fround(d + w / 2), f32Above(a));
    }
    edges.push({ a, b });
    prevEnd = b;
  }
  const out: FormBand[] = [];
  for (let k = 0; k < n; k++) {
    const inEdge = k > 0 ? edges[k - 1]! : null;
    const outEdge = edges[k]!;
    const band: [number, number, number, number] = [0, 0, 0, 0];
    if (inEdge && Number.isFinite(inEdge.a)) {
      band[0] = inEdge.a;
      band[1] = 1 / (inEdge.b - inEdge.a);
    }
    if (Number.isFinite(outEdge.a)) {
      band[2] = outEdge.a;
      band[3] = 1 / (outEdge.b - outEdge.a);
    }
    out.push({ from: inEdge ? inEdge.a : -Infinity, to: outEdge.b, band });
  }
  return out;
}

/** The forms whose span meets the distances `near` … `far` (a cell's box seen from the eye), in ascending order (a chain of any length). */
export function formsBetween(bands: readonly FormBand[], near: number, far: number): number[] {
  const out: number[] = [];
  for (let k = 0; k < bands.length; k++) {
    const b = bands[k]!;
    if (near <= b.to && far >= b.from) out.push(k);
  }
  return out;
}

/** Whether the distances `near` … `far` meet a band of the chain (where two forms, or a form and nothing, share pixels). */
export function inBands(bands: readonly FormBand[], near: number, far: number): boolean {
  for (const b of bands) {
    if (b.band[1] > 0 && near <= b.band[0] + 1 / b.band[1] && far >= b.band[0]) return true;
    if (b.band[3] > 0 && near <= b.band[2] + 1 / b.band[3] && far >= b.band[2]) return true;
  }
  return false;
}

/**
 * One item that comes in or goes out. Its pixels are one end of the dither's pattern: `side` 'in' keeps the
 * thresholds below t, 'out' those at or above t (`u_whFade`). t moves from `t0` at `atMs` by `dir` / duration per ms
 * and the item is whole (coming in) or gone (going out) when t reaches the end it moves to. A reversal keeps the side
 * and turns the direction, so the pixels an item shows only grow while it comes in and only shrink while it goes out.
 */
interface Fading {
  side: 'in' | 'out';
  t0: number;
  atMs: number;
  dir: 1 | -1;
  /** Going out only: released by its owner, so deleting it is up to the book. */
  owned: boolean;
  bytes: number;
  /** Going out only: order of departure (the ceiling deletes the earliest first). */
  seq: number;
}

/**
 * The cells that come in and go out, by identity. `T` is the caller's record of a drawn cell. The book does not
 * draw or delete anything: `update` and `trim` return the released items to delete.
 *
 * An item that comes in where items go out (by `relation`: a parent and its children, or a cell and a new copy of
 * itself) takes the other end of the pattern and the same moving threshold as the closest related item going out
 * (the smallest relation; the one that left first among equals), so at every frame each pixel shared by the two
 * shows one of them: the replacement is one transition, also when it starts in the middle of another one. Without a
 * related item an item comes in from nothing ('in', t rising from 0) and goes out from whole ('out', t rising from 0).
 */
export class FadeBook<T> {
  readonly durationMs: number;
  readonly maxLeavingBytes: number;
  /** Changes whenever the set of items going out changes. */
  revision = 0;
  private readonly relation: (a: T, b: T) => number;
  private readonly joining = new Map<T, Fading>();
  private readonly leaving = new Map<T, Fading>();
  private leavingBytes = 0;
  private seq = 0;

  /**
   * `relation(a, b)`: how close two items are as one place, a number of at least 0 (the smallest is chosen), or
   * Infinity when they are not one place. Default: never related.
   */
  constructor(durationMs: number, maxLeavingBytes: number, relation: (a: T, b: T) => number = () => Infinity) {
    this.durationMs = durationMs;
    this.maxLeavingBytes = maxLeavingBytes;
    this.relation = relation;
  }

  /** The drawn list changed: what joined comes in, what left goes out, each continuing a fade it was in. */
  changed(before: readonly T[], after: readonly T[], nowMs: number): void {
    if (!(this.durationMs > 0)) return;
    const was = new Set(before);
    const now = new Set(after);
    const joined = after.filter((g) => !was.has(g));
    const left = before.filter((g) => !now.has(g));
    // 1. Reversals: an item back while going out, or leaving while coming in, keeps its pixels and turns.
    const fresh: T[] = [];
    for (const g of joined) {
      const out = this.leaving.get(g);
      if (!out) {
        fresh.push(g);
        continue;
      }
      this.dropLeaving(g);
      this.joining.set(g, { ...this.turned(out, nowMs), owned: false, bytes: 0, seq: 0 });
    }
    const freshOut: T[] = [];
    for (const g of left) {
      if (this.leaving.has(g)) continue;
      if (this.joining.has(g)) this.toLeaving(g, nowMs);
      else freshOut.push(g);
    }
    // 2. Whole items that go out: the transition of a related item coming in, or from whole.
    for (const g of freshOut) this.addLeaving(g, this.partnerOf(g, this.joining, nowMs) ?? { side: 'out', t0: 0, atMs: nowMs, dir: 1 });
    // 3. New items that come in: the transition of a related item going out, or from nothing.
    for (const g of fresh) {
      const p = this.partnerOf(g, this.leaving, nowMs) ?? { side: 'in' as const, t0: 0, atMs: nowMs, dir: 1 as const };
      this.joining.set(g, { ...p, owned: false, bytes: 0, seq: 0 });
    }
  }

  /**
   * The owner released `g` (its GPU data would be deleted now). Returns true when the book keeps it for its going-out
   * (it is drawn now or going out): `g` is then deleted when `update` or `trim` hands it back. `bytes` count toward
   * the ceiling; a release that would pass it is not kept (with a ceiling of 0 nothing is kept).
   */
  release(g: T, drawn: boolean, bytes: number, nowMs: number): boolean {
    if (!(this.durationMs > 0)) return false;
    if (!this.leaving.has(g)) {
      if (!drawn) return false;
      if (this.joining.has(g)) this.toLeaving(g, nowMs);
      else this.addLeaving(g, this.partnerOf(g, this.joining, nowMs) ?? { side: 'out', t0: 0, atMs: nowMs, dir: 1 });
    }
    const e = this.leaving.get(g)!;
    if (!e.owned) {
      e.owned = true;
      e.bytes = bytes;
      this.leavingBytes += bytes;
    }
    return true;
  }

  /**
   * Over the byte ceiling: the released items that left first are dropped until the rest fits. Returns them, for the
   * caller to delete now (before it allocates what replaces them).
   */
  trim(): T[] {
    const done: T[] = [];
    if (this.leavingBytes <= this.maxLeavingBytes) return done;
    const owned = [...this.leaving].filter(([, e]) => e.owned).sort((x, y) => x[1].seq - y[1].seq);
    for (const [g] of owned) {
      if (this.leavingBytes <= this.maxLeavingBytes) break;
      done.push(g);
      this.dropLeaving(g);
    }
    return done;
  }

  /**
   * Ends the fades that are over at `nowMs` and, over the byte ceiling, the oldest released ones. Returns the released
   * items to delete now.
   */
  update(nowMs: number): T[] {
    const done: T[] = [];
    for (const [g, e] of this.joining) if (this.over(e, nowMs)) this.joining.delete(g);
    for (const [g, e] of this.leaving) {
      if (!this.over(e, nowMs)) continue;
      if (e.owned) done.push(g);
      this.dropLeaving(g);
    }
    done.push(...this.trim());
    return done;
  }

  /** The fade of `g` now: its side and threshold (`u_whFade` x, y), or null when it is drawn whole. */
  fadeOf(g: T, nowMs: number): { side: 'in' | 'out'; t: number } | null {
    const e = this.joining.get(g) ?? this.leaving.get(g);
    return e ? { side: e.side, t: this.tOf(e, nowMs) } : null;
  }

  /** The share of its pixels `g` shows now: 1 when the book does not hold it (drawn whole, or not drawn at all). */
  coverOf(g: T, nowMs: number): number {
    const e = this.joining.get(g) ?? this.leaving.get(g);
    if (!e) return 1;
    const t = this.tOf(e, nowMs);
    return e.side === 'in' ? t : 1 - t;
  }

  private tOf(e: Fading, nowMs: number): number {
    if (!(this.durationMs > 0)) return e.dir > 0 ? 1 : 0;
    return Math.min(1, Math.max(0, e.t0 + (e.dir * (nowMs - e.atMs)) / this.durationMs));
  }

  private over(e: Fading, nowMs: number): boolean {
    const t = this.tOf(e, nowMs);
    return e.dir > 0 ? t >= 1 : t <= 0;
  }

  /** The same pixels, moving the other way from now. */
  private turned(e: Fading, nowMs: number): Pick<Fading, 'side' | 't0' | 'atMs' | 'dir'> {
    return { side: e.side, t0: this.tOf(e, nowMs), atMs: nowMs, dir: e.dir > 0 ? -1 : 1 };
  }

  /** The transition of the closest item of `from` related to `g`, from the other end of the pattern. */
  private partnerOf(g: T, from: ReadonlyMap<T, Fading>, nowMs: number): Pick<Fading, 'side' | 't0' | 'atMs' | 'dir'> | null {
    let best: Fading | null = null;
    let bestR = Infinity;
    for (const [h, e] of from) {
      if (h === g) continue;
      const r = this.relation(g, h);
      if (r < bestR) {
        bestR = r;
        best = e;
      }
    }
    return best ? { side: best.side === 'in' ? 'out' : 'in', t0: this.tOf(best, nowMs), atMs: nowMs, dir: best.dir } : null;
  }

  private toLeaving(g: T, nowMs: number): void {
    const inn = this.joining.get(g)!;
    this.joining.delete(g);
    this.addLeaving(g, this.turned(inn, nowMs));
  }

  private addLeaving(g: T, p: Pick<Fading, 'side' | 't0' | 'atMs' | 'dir'>): void {
    this.leaving.set(g, { ...p, owned: false, bytes: 0, seq: this.seq++ });
    this.revision++;
  }

  /** The items going out (drawn on top of the list, with materials that take the fade only). */
  outgoing(): IterableIterator<T> {
    return this.leaving.keys();
  }

  /** The items coming in. */
  incoming(): IterableIterator<T> {
    return this.joining.keys();
  }

  isLeaving(g: T): boolean {
    return this.leaving.has(g);
  }

  /** True while anything comes in or goes out: frames are still needed. */
  get active(): boolean {
    return this.joining.size > 0 || this.leaving.size > 0;
  }

  counts(): { incoming: number; outgoing: number; outgoingBytes: number } {
    return { incoming: this.joining.size, outgoing: this.leaving.size, outgoingBytes: this.leavingBytes };
  }

  /** Ends every fade now; returns the released items to delete. */
  finish(): T[] {
    const done: T[] = [];
    for (const [g, e] of this.leaving) if (e.owned) done.push(g);
    if (this.leaving.size > 0) this.revision++;
    this.joining.clear();
    this.leaving.clear();
    this.leavingBytes = 0;
    return done;
  }

  private dropLeaving(g: T): void {
    const e = this.leaving.get(g);
    if (!e) return;
    if (e.owned) this.leavingBytes -= e.bytes;
    this.leaving.delete(g);
    this.revision++;
  }
}
