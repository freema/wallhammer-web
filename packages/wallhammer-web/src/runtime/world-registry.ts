import type { MeshData } from '../base/data.ts';
import type { StreamArchetype } from './streaming.ts';

/** Two synchronous, shared meshes. The caller owns their shape and placement. */
export type WorldRegistration = {
  id: string;
  generate(seed: number, detail: 0 | 1): MeshData;
  /** Stable radius and height in metres across both variants, used for projected size. */
  bounds: { radius: number; height: number };
  /** Positive projected-size multiplier, default 1. Does not affect scheduling or residency. */
  importance?: number;
} & (
  | {
      /** Remove the last distance cutoff while the cell is resident and drawn. The generator owns the outline. */
      preserveSilhouette: true;
      maxDistance?: never;
    }
  | { preserveSilhouette?: false; maxDistance: number }
);

export interface WorldArchetypeOptions {
  seed: number;
  material: string;
  /** Weighted projected extent at the fine/coarse split, in pixels. */
  detailPixels: number;
  onDrawLevel?(level: number): void;
}

function positive(value: number, field: string): number {
  if (!(Number.isFinite(value) && value > 0)) throw new RangeError('Expected positive finite ' + field);
  return value;
}

/** Per-engine recipes. Only StreamedWorld owns GPU meshes, cell residency and the selection of a level. */
export class WorldRegistry {
  private readonly recipes = new Map<string, { generate: WorldRegistration['generate']; extent: number; limit: number }>();

  register(recipe: WorldRegistration): void {
    const { id, bounds, generate } = recipe;
    if (!id.trim() || this.recipes.has(id)) throw new Error('Empty or duplicate world id: ' + id);
    const size = Math.max(2 * positive(bounds.radius, 'radius'), positive(bounds.height, 'height'));
    const extent = positive(size * positive(recipe.importance ?? 1, 'importance'), 'weighted extent');
    if (recipe.preserveSilhouette !== undefined && typeof recipe.preserveSilhouette !== 'boolean') {
      throw new TypeError('Expected boolean preserveSilhouette');
    }
    if (recipe.preserveSilhouette && recipe.maxDistance !== undefined) {
      throw new RangeError('Cannot combine preserveSilhouette with maxDistance');
    }
    const limit = recipe.preserveSilhouette ? Infinity : positive(recipe.maxDistance, 'maxDistance');
    this.recipes.set(id, { generate, extent, limit });
  }

  /** Each call generates both meshes. Bind once per shared seed before constructing the stream. */
  archetype(id: string, options: WorldArchetypeOptions): StreamArchetype {
    const recipe = this.recipes.get(id);
    if (!recipe) throw new Error('Unknown world id: ' + id);
    const { seed, material, detailPixels, onDrawLevel } = options;
    if (!Number.isFinite(seed)) throw new RangeError('Expected a finite seed');
    // Author a normal chain at a fixed scale. instanceDistances applies the live projection and cap.
    const referencePixelsPerRadian = 1000;
    const split = recipe.extent * referencePixelsPerRadian / positive(detailPixels, 'detailPixels');
    if (!(split > 0 && split < recipe.limit)) throw new RangeError('Detail split must be inside the visibility range');
    const lods = ([0, 1] as const).map(detail => {
      const mesh = recipe.generate(seed, detail);
      if (!Number.isSafeInteger(mesh.count) || mesh.count <= 0) throw new Error('Invalid world mesh count: ' + id + ' level ' + detail);
      return { mesh, maxDistance: detail === 0 ? split : recipe.limit };
    });
    return { material, referencePixelsPerRadian, lods, ...(onDrawLevel && { onDrawLevel }) };
  }
}
