import type { MeshData } from '../base/data.ts';
import type { StreamArchetype } from './streaming.ts';

/** Two synchronous, shared meshes. The caller owns their shape and placement. */
export type WorldRegistration = {
  id: string;
  generate(seed: number, detail: 0 | 1): MeshData;
  /** Stable radius and height in metres across both variants, used for projected size. */
  extent: { radiusM: number; heightM: number };
  /** Positive projected-size multiplier, default 1. Does not affect scheduling or residency. */
  importance?: number;
} & (
  | {
      /** Remove the last distance cutoff while the cell is resident and drawn. The generator owns the outline. */
      preserveSilhouette: true;
      maxDistanceM?: never;
    }
  | {
      preserveSilhouette?: false;
      /** Beyond this distance from the eye, metres, nothing is drawn. */
      maxDistanceM: number;
    }
);

export interface WorldArchetypeOptions {
  seed: number;
  material: string;
  /** Weighted projected extent at the fine/coarse split, in pixels. */
  detailPixels: number;
  onDrawLevel?(level: number): void;
  /**
   * The projection the fine/coarse split distance is written at (`StreamArchetype.referencePixelsPerRadian`); the
   * streamed world rescales it to the live view, so the value changes no picture (the cap of the rescaling,
   * `StreamArchetype.lastSplitCapM`, is written from the recipe alone). Default 1000.
   */
  referencePixelsPerRadian?: number;
}

/** The default of `WorldArchetypeOptions.referencePixelsPerRadian`, and the projection the cap of the split is taken at. */
const DEFAULT_REFERENCE = 1000;

function positive(value: number, field: string): number {
  if (!(Number.isFinite(value) && value > 0)) throw new RangeError('Expected positive finite ' + field);
  return value;
}

/** Per-engine recipes. Only StreamedWorld owns GPU meshes, cell residency and the selection of a level. */
export class WorldRegistry {
  private readonly recipes = new Map<string, { generate: WorldRegistration['generate']; extent: number; limit: number }>();

  register(recipe: WorldRegistration): void {
    const { id, extent: given, generate } = recipe;
    if (!id.trim() || this.recipes.has(id)) throw new Error('Empty or duplicate world id: ' + id);
    const size = Math.max(2 * positive(given.radiusM, 'extent.radiusM'), positive(given.heightM, 'extent.heightM'));
    const extent = positive(size * positive(recipe.importance ?? 1, 'importance'), 'weighted extent');
    if (recipe.preserveSilhouette !== undefined && typeof recipe.preserveSilhouette !== 'boolean') {
      throw new TypeError('Expected boolean preserveSilhouette');
    }
    if (recipe.preserveSilhouette && recipe.maxDistanceM !== undefined) {
      throw new RangeError('Cannot combine preserveSilhouette with maxDistanceM');
    }
    const limit = recipe.preserveSilhouette ? Infinity : positive(recipe.maxDistanceM, 'maxDistanceM');
    this.recipes.set(id, { generate, extent, limit });
  }

  /** Each call generates both meshes. Bind once per shared seed before constructing the stream. */
  archetype(id: string, options: WorldArchetypeOptions): StreamArchetype {
    const recipe = this.recipes.get(id);
    if (!recipe) throw new Error('Unknown world id: ' + id);
    const { seed, material, detailPixels, onDrawLevel } = options;
    if (!Number.isFinite(seed)) throw new RangeError('Expected a finite seed');
    // Author a normal chain at a fixed scale. instanceDistances applies the live projection and cap.
    const referencePixelsPerRadian = positive(options.referencePixelsPerRadian ?? DEFAULT_REFERENCE, 'referencePixelsPerRadian');
    const split = recipe.extent * referencePixelsPerRadian / positive(detailPixels, 'detailPixels');
    if (!(split > 0 && split < recipe.limit)) throw new RangeError('Detail split must be inside the visibility range');
    // The cap is a distance of the recipe, not of the reference the split is written at: half way from the split at
    // the default reference to the limit, where instanceDistances puts it for a chain written at that reference.
    const lastSplitCapM = (recipe.extent * DEFAULT_REFERENCE / detailPixels + recipe.limit) / 2;
    const lods = ([0, 1] as const).map(detail => {
      const mesh = recipe.generate(seed, detail);
      if (!Number.isSafeInteger(mesh.count) || mesh.count <= 0) throw new Error('Invalid world mesh count: ' + id + ' level ' + detail);
      return { mesh, maxDistanceM: detail === 0 ? split : recipe.limit };
    });
    return { material, referencePixelsPerRadian, lastSplitCapM, lods, ...(onDrawLevel && { onDrawLevel }) };
  }
}
