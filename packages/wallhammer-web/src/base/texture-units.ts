// The plan of the texture units in a frame. Some units are held: the engine binds a texture on them once (for the
// whole frame, or from the start of the main passes) and every layer drawn later reads it from there without binding
// it again. A layer binds its own textures on the units of `LAYER_TEXTURE_UNITS` during its own draws and leaves a
// held unit as it found it. The renderer checks that around every layer's `prepare` and `draw`
// (`RendererOptions.heldUnits`).

/**
 * The units the engine holds, by what holds them. The values of the older constants of the same units
 * (`SHADOW_MAP_UNIT` and `SHADOW_HORIZON_UNIT` of render, `CLOUD_SHADOW_UNIT` and `ATMOSPHERE_TABLE_UNIT` of env) are
 * taken from here.
 */
export const TEXTURE_UNITS = {
  /** The shadow map: bound by the renderer at the start of the main passes (`color`, `overlay`, `data`). */
  shadowMap: 0,
  /** The cloud shadow texture: bound by the cloud shadow layer in its `prepare`, for the rest of the frame. */
  cloudShadow: 12,
  /**
   * Kept empty: the unit the engine's layers select after their binds, so that a texture made or uploaded later in
   * the frame (it lands on the selected unit) does not take a held unit over. Read nothing from it.
   */
  spare: 13,
  /** The atmosphere's tables: bound by the atmosphere layer for the colour pass (and by its readers in `prepare`). */
  atmosphereTables: 14,
  /** The light horizon: bound by the renderer at the start of the main passes, with a shadow mode that has areas. */
  shadowHorizon: 15,
  /**
   * The shadow map of the light direction before the last step: bound by the renderer at the start of the main
   * passes when the light fade is built in (`ShadowOptions.lightFadeS`); outside a fade the shadow map itself.
   */
  shadowMapPrev: 16,
} as const;

/** The units that hold a texture every later layer reads: the shadow map, the cloud shadow, the tables, the horizon, the shadow map of the light fade. */
export const HELD_TEXTURE_UNITS: readonly number[] = [TEXTURE_UNITS.shadowMap, TEXTURE_UNITS.cloudShadow, TEXTURE_UNITS.atmosphereTables, TEXTURE_UNITS.shadowHorizon, TEXTURE_UNITS.shadowMapPrev];

/**
 * The units a layer binds its own textures on during its own `prepare` or `draw`, `first` to `last` inclusive. They
 * are free again after the call: whatever a layer leaves there, the next layer binds its own over it. (`MeshLayer`
 * binds its `textures` from `first` up.)
 */
export const LAYER_TEXTURE_UNITS = { first: 1, last: 11 } as const;

/**
 * The unit of a layer's own texture number `index` (0, 1, 2, …): `LAYER_TEXTURE_UNITS.first + index`. Throws past
 * `LAYER_TEXTURE_UNITS.last` (more than 11 textures in one draw), instead of handing out a held unit.
 */
export function layerTextureUnit(index: number): number {
  const unit = LAYER_TEXTURE_UNITS.first + index;
  if (!Number.isInteger(index) || index < 0 || unit > LAYER_TEXTURE_UNITS.last) {
    throw new Error(`layerTextureUnit: texture ${index} of a layer has no unit (a layer binds its own textures on units ${LAYER_TEXTURE_UNITS.first}–${LAYER_TEXTURE_UNITS.last})`);
  }
  return unit;
}

/** What holds a held unit, in words (for messages), or null for a unit no one holds. */
export function heldTextureUnitName(unit: number): string | null {
  switch (unit) {
    case TEXTURE_UNITS.shadowMap:
      return 'the shadow map';
    case TEXTURE_UNITS.cloudShadow:
      return 'the cloud shadow texture';
    case TEXTURE_UNITS.atmosphereTables:
      return "the atmosphere's tables";
    case TEXTURE_UNITS.shadowHorizon:
      return 'the light horizon';
    case TEXTURE_UNITS.shadowMapPrev:
      return 'the shadow map of the light fade';
    default:
      return null;
  }
}
