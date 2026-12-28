// Copies that stand, each with a transform of its own, by the thousand: instance sets (`instance-sets.ts`, the same
// records and shader include) sorted into chunks of space and culled by them. `InstanceSetLayer` draws every record of
// its sets in every pass, which suits a few that move; `InstancedLayer` and `InstanceCellLayer` cull, but place a copy
// by position and turn, not by a matrix.
//
// A set stays one draw per pass: the records of the chunks that reach into the volume are copied one after another into
// a buffer for the view and one for the shadow pass. An orthographic volume is chosen for with a margin of half a chunk
// and kept while it stays inside, so most frames of a pan test nothing and upload nothing; under a frustum the copy is
// skipped while the same chunks are chosen. A set marked `dirty` is sorted again whole; that is meant for a change now and
// then (something was put up or taken down), not for motion.

import type { MeshData } from '../base/data.ts';
import type { Disposer } from '../base/dispose.ts';
import type { Vec3 } from '../base/math.ts';
import { boxInVolume } from '../base/view.ts';
import type { Box3, CullBox, CullVolume } from '../base/view.ts';
import type { Device, InstanceBuffer, Mesh } from '../gpu/index.ts';
import { INSTANCE_SET_FLOATS, INSTANCE_SET_LAYOUT } from './instance-sets.ts';
import type { InstanceSet } from './instance-sets.ts';
import type { PointLightSet } from './point-lights.ts';
import { MeshLayer } from './renderer.ts';
import type { DrawContext, MeshLayerOptions, Renderer } from './renderer.ts';

export interface StandingSetLayerOptions extends Omit<MeshLayerOptions, 'mesh'> {
  /**
   * Edge of a chunk in metres: records are grouped by where the middle of their copy lies. Smaller chunks draw less
   * beside the picture and are tested one by one; about a quarter of what the view shows across is a good size.
   * Default 32.
   */
  chunkM?: number;
  /** Point lights: every draw sees the whole selection of the set (`PointLightSet.bindAll`). Default none. */
  lights?: PointLightSet | null;
}

/** Records `start` to `start + count` of the sorted ones, and the box around their copies. */
interface Chunk extends Box3 {
  start: number;
  count: number;
}

/** What one pass draws of a set: a buffer of its own with the records of the chosen chunks. */
interface Selection {
  mesh: Mesh;
  instances: InstanceBuffer;
  /** The records in the buffer; also what a restored context uploads again. */
  data: Float32Array;
  /** 1 for each chunk that is in the buffer; its length differs from the chunks' after a new sort. */
  chosen: Uint8Array;
  valid: boolean;
}

interface Entry {
  set: InstanceSet;
  /** The box of the mesh in its own coordinates. */
  local: Box3;
  sorted: Float32Array;
  chunks: Chunk[];
  view: Selection;
  shadow: Selection | null;
  shown: boolean;
  casts: boolean;
}

/** Whether `v` still lies in the volume `kept` the choice was made for, and that one is not much larger (a view zoomed in). */
function stillIn(v: CullBox, kept: CullBox, marginM: number): boolean {
  const a = v.axes;
  const b = kept.axes;
  for (let i = 0; i < 3; i++) if (a.right[i] !== b.right[i] || a.up[i] !== b.up[i]) return false;
  if (Math.abs(v.cx - kept.cx) + v.halfW > kept.halfW || Math.abs(v.cy - kept.cy) + v.halfH > kept.halfH) return false;
  return kept.halfW <= v.halfW + 2 * marginM && kept.halfH <= v.halfH + 2 * marginM;
}

/** The box of a mesh's `a_pos` in its own coordinates. */
function positionBox(mesh: MeshData): Box3 {
  const pos = mesh.layout.attribs.find((a) => a.name === 'a_pos');
  if (!pos || pos.type !== 'f32' || pos.size < 3) throw new Error('StandingSetLayer: the mesh needs a_pos of three f32, or give its box with `add(set, box)`');
  const v = mesh.vertices;
  const bytes = new DataView(v.buffer, v.byteOffset, v.byteLength);
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let at = pos.offset; at + 12 <= v.byteLength; at += mesh.layout.stride) {
    for (let i = 0; i < 3; i++) {
      const x = bytes.getFloat32(at + i * 4, true);
      if (x < min[i]!) min[i] = x;
      if (x > max[i]!) max[i] = x;
    }
  }
  return { min, max };
}

/**
 * Instance sets whose copies stand, culled by chunks: static casters of the shadow map, one instanced draw per set and
 * pass. The material is that of an `InstanceSetLayer` (`INSTANCE_SET_GLSL`, or `instanced` of the ready materials). A
 * set belongs to one layer. Changing a set (`dirty`, `visible`, `castShadow`) selects again and draws the shadow map
 * again, which the layer asks for itself.
 */
export class StandingSetLayer extends MeshLayer {
  readonly chunkM: number;
  /** Point lights for the colour pass. */
  lights: PointLightSet | null;
  /** Records in all visible sets, and those drawn in the last colour (or data) pass. */
  instances = 0;
  drawnInstances = 0;
  /** Selections copied to the GPU so far; it stands still while the same chunks are chosen. */
  uploads = 0;

  private readonly entries: Entry[] = [];
  private readonly renderer: Renderer;
  private readonly device: Device;
  private stale = false;
  /** The volume each selection was made for, with its margin; null when it has to be made again. */
  private readonly keptFor: { view: CullBox | null; shadow: CullBox | null } = { view: null, shadow: null };
  private readonly stopUpload: Disposer;

  constructor(renderer: Renderer, o: StandingSetLayerOptions) {
    super(o);
    this.renderer = renderer;
    this.device = renderer.device;
    this.lights = o.lights ?? null;
    this.chunkM = o.chunkM ?? 32;
    if (!(this.chunkM > 0) || !Number.isFinite(this.chunkM)) throw new Error('StandingSetLayer: chunkM must be a positive number');
    this.stopUpload = renderer.onBeforeFrame(() => this.sort());
  }

  /** The sets in the order they were added. */
  get sets(): readonly InstanceSet[] {
    return this.entries.map((e) => e.set);
  }

  /** Chunks of all sets. */
  get chunks(): number {
    return this.entries.reduce((n, e) => n + e.chunks.length, 0);
  }

  /** Bytes of the instance buffers (the meshes' own are not counted). */
  get bytes(): number {
    return this.entries.reduce((n, e) => n + e.view.data.byteLength + (e.shadow?.data.byteLength ?? 0), 0);
  }

  /**
   * Adds a set. `box` is the box of its mesh in the mesh's own coordinates; it is read from `a_pos` when left out (a
   * shader that moves the vertices further needs a larger one). Empty meshes and sets without capacity are ignored.
   */
  add(set: InstanceSet, box?: Box3): void {
    if (set.mesh.count === 0 || set.capacity === 0) return;
    if (this.entries.some((e) => e.set === set)) throw new Error('StandingSetLayer: the set is already in the layer');
    const local = box ?? positionBox(set.mesh);
    const view = this.selection(set, null);
    const shadow = this.passes.has('shadow') ? this.selection(set, view.mesh) : null;
    const entry: Entry = { set, local, sorted: new Float32Array(0), chunks: [], view, shadow, shown: set.visible, casts: set.castShadow };
    this.entries.push(entry);
    this.sortEntry(entry);
  }

  /** Takes a set out and deletes its GPU objects. Returns whether it was there. */
  remove(set: InstanceSet): boolean {
    const i = this.entries.findIndex((e) => e.set === set);
    if (i < 0) return false;
    const e = this.entries[i]!;
    this.entries.splice(i, 1);
    for (const s of [e.shadow, e.view]) {
      if (!s) continue;
      this.device.deleteMesh(s.mesh);
      this.device.deleteInstances(s.instances);
    }
    this.selectAgain();
    return true;
  }

  /** Stops the per-frame hook and deletes the GPU objects of every set. */
  dispose(): void {
    this.stopUpload();
    for (const e of [...this.entries]) this.remove(e.set);
  }

  private selectAgain(): void {
    this.stale = true;
    this.keptFor.view = null;
    this.keptFor.shadow = null;
  }

  private selection(set: InstanceSet, base: Mesh | null): Selection {
    const data = new Float32Array(set.capacity * INSTANCE_SET_FLOATS);
    const instances = this.renderer.createInstances({ layout: INSTANCE_SET_LAYOUT, data });
    const mesh = base ? this.device.shareMesh(base, this.material.attribs, instances) : this.renderer.createMesh(set.mesh, this.material, instances);
    mesh.instances = 0;
    return { mesh, instances, data, chosen: new Uint8Array(0), valid: false };
  }

  /** Sorts the changed sets into chunks again. Runs at the start of every frame. */
  private sort(): void {
    for (const e of this.entries) {
      const s = e.set;
      if (s.dirty) this.sortEntry(e);
      if (s.visible !== e.shown || s.castShadow !== e.casts) {
        e.shown = s.visible;
        e.casts = s.castShadow;
        this.selectAgain();
      }
    }
  }

  private sortEntry(e: Entry): void {
    const s = e.set;
    const n = Math.min(s.count, s.capacity);
    const F = INSTANCE_SET_FLOATS;
    const d = s.data;
    const { min, max } = e.local;
    const c: Vec3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
    const h: Vec3 = [(max[0] - min[0]) / 2, (max[1] - min[1]) / 2, (max[2] - min[2]) / 2];
    // The records of each chunk, in the order the chunks are met: the same records always give the same buffer.
    const byKey = new Map<string, { chunk: Chunk; records: number[] }>();
    const at: Vec3 = [0, 0, 0];
    const half: Vec3 = [0, 0, 0];
    for (let i = 0; i < n; i++) {
      const o = i * F;
      for (let k = 0; k < 3; k++) {
        const a = d[o + k]!;
        const b = d[o + 3 + k]!;
        const g = d[o + 6 + k]!;
        at[k] = a * c[0] + b * c[1] + g * c[2] + d[o + 9 + k]!;
        half[k] = Math.abs(a) * h[0] + Math.abs(b) * h[1] + Math.abs(g) * h[2];
      }
      const key = `${Math.floor(at[0] / this.chunkM)},${Math.floor(at[1] / this.chunkM)},${Math.floor(at[2] / this.chunkM)}`;
      let group = byKey.get(key);
      if (!group) byKey.set(key, (group = { chunk: { start: 0, count: 0, min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }, records: [] }));
      for (let k = 0; k < 3; k++) {
        group.chunk.min[k] = Math.min(group.chunk.min[k]!, at[k]! - half[k]!);
        group.chunk.max[k] = Math.max(group.chunk.max[k]!, at[k]! + half[k]!);
      }
      group.records.push(i);
    }
    e.sorted = new Float32Array(n * F);
    e.chunks = [];
    let put = 0;
    for (const { chunk, records } of byKey.values()) {
      chunk.start = put;
      chunk.count = records.length;
      for (const i of records) e.sorted.set(d.subarray(i * F, i * F + F), put++ * F);
      e.chunks.push(chunk);
    }
    for (const x of [e.view, e.shadow]) {
      if (!x) continue;
      x.chosen = new Uint8Array(e.chunks.length);
      x.valid = false;
    }
    s.dirty = false;
    this.selectAgain();
  }

  cullStale(): boolean {
    return this.stale;
  }

  cull(volume: CullVolume, purpose: 'shadow' | 'view'): number {
    let kept = 0;
    let all = 0;
    const last = this.keptFor[purpose];
    if (last && volume.kind === 'box' && stillIn(volume, last, this.chunkM / 2)) {
      if (purpose === 'view') for (const e of this.entries) kept += e.view.mesh.instances;
      return kept;
    }
    let within = volume;
    if (volume.kind === 'box') {
      const { right, up, forward } = volume.axes;
      // The view may write its axes into the same arrays again: these are kept.
      within = { ...volume, axes: { right: [...right], up: [...up], forward: [...forward] }, halfW: volume.halfW + this.chunkM / 2, halfH: volume.halfH + this.chunkM / 2 };
    }
    this.keptFor[purpose] = within.kind === 'box' ? within : null;
    for (const e of this.entries) {
      if (e.set.visible) all += e.sorted.length / INSTANCE_SET_FLOATS;
      const s = purpose === 'view' ? e.view : e.shadow;
      if (!s) continue;
      const on = e.set.visible && (purpose === 'view' || e.set.castShadow);
      let same = s.valid;
      for (let i = 0; i < e.chunks.length; i++) {
        const keep = on && boxInVolume(e.chunks[i]!, within) ? 1 : 0;
        if (s.chosen[i] !== keep) {
          s.chosen[i] = keep;
          same = false;
        }
      }
      if (!same) this.copy(e, s);
      kept += s.mesh.instances;
    }
    if (purpose === 'shadow') return 0;
    this.instances = all;
    this.stale = false;
    return kept;
  }

  /** Copies the records of the chosen chunks into the selection's buffer. */
  private copy(e: Entry, s: Selection): void {
    const F = INSTANCE_SET_FLOATS;
    let n = 0;
    for (let i = 0; i < e.chunks.length; i++) {
      if (!s.chosen[i]) continue;
      const c = e.chunks[i]!;
      s.data.set(e.sorted.subarray(c.start * F, (c.start + c.count) * F), n * F);
      n += c.count;
    }
    if (n > 0) {
      this.device.writeBuffer(s.instances.buffer, s.data, n * F);
      this.uploads++;
    }
    s.mesh.instances = n;
    s.valid = true;
  }

  override draw(ctx: DrawContext): void {
    const shadow = ctx.pass === 'shadow';
    const colour = ctx.pass === 'color' || ctx.pass === 'data';
    let drawn = 0;
    let program = null;
    for (const e of this.entries) {
      const mesh = shadow ? e.shadow?.mesh : e.view.mesh;
      // A mesh with 0 instances would be drawn once without instancing.
      if (!mesh || mesh.instances <= 0) continue;
      if (!program) {
        program = this.begin(ctx);
        if (!program) return;
        if (ctx.pass === 'color' && this.lights) this.lights.bindAll(program);
      }
      ctx.device.draw(mesh);
      ctx.count(mesh.triangles * mesh.instances);
      drawn += mesh.instances;
    }
    if (colour) this.drawnInstances = drawn;
  }
}
