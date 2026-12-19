import type { PassName } from '../base/material.ts';
import type { AdaptiveLod, AdaptiveLodUpdate } from '../core/adaptive-lod.ts';
import type { MeshLayer } from './renderer.ts';

/**
 * A resident proxy and a complete set of replacements. Add each layer to the renderer as usual.
 * This group owns their pass masks. It never allocates, disposes or schedules a mesh.
 * Only the proxy casts a shadow, even when all children draw.
 */
export class MeshLodGroup {
  private readonly passes: PassName[];
  private readonly children: readonly MeshLayer[];
  private readonly proxy: MeshLayer;
  readonly lod: AdaptiveLod;
  private detailed = false;
  private count = 0;
  private pending = 0;

  constructor(proxy: MeshLayer, children: readonly MeshLayer[], lod: AdaptiveLod) {
    if (!proxy.mesh || !proxy.passes.has('color')) throw new Error('Expected a resident colour proxy');
    if (!children.length || new Set([proxy, ...children]).size !== children.length + 1) {
      throw new Error('Expected distinct child layers');
    }
    this.passes = [...proxy.passes].filter(p => p !== 'shadow');
    for (const layer of children) {
      for (const pass of this.passes) {
        if (!layer.passes.has(pass) || !layer.material.program(pass)) throw new Error('Missing child pass: ' + pass);
      }
    }
    this.proxy = proxy;
    this.children = children.slice();
    this.lod = lod;
    for (const layer of children) layer.passes.clear();
  }

  /** Children whose mesh and all required programs were ready at the last update. */
  get readyCount(): number { return this.count; }
  /** Uploaded children still waiting for a program. A demand-driven renderer can schedule another frame. */
  get pendingPrograms(): number { return this.pending; }

  /**
   * Call before drawing, including after uploads and evictions at a stationary camera, with the group's radius and
   * distance and the view's height and vertical field of view (`AdaptiveLod.update`, which throws on an invalid view).
   */
  update(o: Omit<AdaptiveLodUpdate, 'childrenReady'>): boolean {
    let ready = 0, pending = 0;
    for (const layer of this.children) {
      if (!layer.mesh) continue;
      let complete = true;
      for (const pass of this.passes) {
        if (!layer.material.program(pass)!.isComplete()) { complete = false; break; }
      }
      if (complete) ++ready;
      else ++pending;
    }
    // The selector checks the view first: a refused view throws here and leaves the group as it was.
    const detail = this.lod.update({ ...o, childrenReady: ready === this.children.length });
    this.count = ready;
    this.pending = pending;
    if (detail !== this.detailed) {
      for (const pass of this.passes) {
        if (detail) this.proxy.passes.delete(pass);
        else this.proxy.passes.add(pass);
        for (const layer of this.children) {
          if (detail) layer.passes.add(pass);
          else layer.passes.delete(pass);
        }
      }
      this.detailed = detail;
    }
    return detail;
  }
}
