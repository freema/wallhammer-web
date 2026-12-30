// Generic renderer: a shadow map pass from the main directional light, then the main pass, then an overlay pass.
// It knows meshes, materials and passes, nothing about what they show. Everything drawn comes from layers registered
// from outside, drawn in registration order in every pass. The shadow map is refitted only when the view, the light
// direction or `shadowKeyExtra` changes, so a static frame is a single pass. Layers whose casters move
// (`shadowCasters: 'dynamic'`) are drawn over a kept copy of the static casters' depth in the frames where they
// changed (`shadowDirty`), so a moving part costs its own triangles, not the whole scene's (in every shadow mode).
//
// Depth. The shadow pass always draws standard depth into its depth target. The main passes (`color`, `data`,
// `overlay`) follow the renderer's depth mode (`RendererOptions.depth`, default `'standard'`): the device owns the
// convention of the bound target (clear value, comparison, sign of the polygon offset, clip range), the renderer
// builds the matching view matrix (`depthViewProj`) and, in the logarithmic mode, wraps every fragment shader of the
// main target so that it writes its depth itself (`resolve`). Layers and materials are the same in every mode.
//
// Shadow modes (`RendererOptions.shadows`, default `'single'`: the one fitted map described above). `'snapped'` and
// `'cascades'` keep square areas of the light's plane in the map instead (shadow-areas.ts): fixed to the world's texel
// grid, following a focus in whole blocks and redrawn only where they newly cover something, or as a whole when the
// light or the scene changes. Beyond their reach the lookup falls back to a term baked by the material or to the
// scene's light horizon texture (`shadowHorizon`). The lookup lives in the program header (shadow-glsl.ts).
//
// Light fade (`ShadowOptions.lightFadeS`, the modes with areas). An area that takes a new light direction copies its
// part of the map into a second map first and blends from that one to the new one over the fade's time, so its
// shadows do not hop at a step. The second map is read only by the areas in a fade (`u_shadowReach[i].w`); the
// dynamic casters are drawn into both. A step that falls due during a fade waits for its end.

import type { Disposer } from '../base/dispose.ts';
import { cross, dot, normalize, orthoMatrix } from '../base/math.ts';
import type { OrthoFrame, RGB, Vec3 } from '../base/math.ts';
import { depthViewProj, newCornerRays, newOrthoFrame } from '../base/view.ts';
import type { CullVolume, DepthMode, DepthProjection, Ray, View } from '../base/view.ts';
import type { InstanceBounds, InstanceData, MeshData, TextureData } from '../base/data.ts';
import type { BakeDesc, DrawState, MaterialDesc, PassName, ShaderSource, Uniforms } from '../base/material.ts';
import type { DepthTarget, Device, InstanceBuffer, MainSamples, Mesh, PresentPass, Program, Texture, UniformBlock } from '../gpu/index.ts';
import { UBO_BINDING } from '../gpu/index.ts';
import { LOCAL_UP_DEFINE, LOCAL_UP_FLOATS, LOCAL_UP_GLSL, LOCAL_UP_MEMBER, LOG_DEPTH_EPILOGUE, LOG_DEPTH_PRELUDE, NOISE, PIXEL_SIZE_GLSL, frameBlockFloats, shaderHeader } from './glsl.ts';
import type { RadialUp } from '../base/up.ts';
import { LAYER_TEXTURE_UNITS, TEXTURE_UNITS, heldTextureUnitName } from '../base/texture-units.ts';
import type { FrameSlotSizes, FrameSlotsGlsl } from './glsl.ts';
import { DEPTH_FS, DEPTH_VS, SHADOW_AREAS_FADE_GLSL, SHADOW_AREAS_GLSL, SHADOW_AREAS_MAX, SHADOW_HORIZON_UNIT, SHADOW_PREV_UNIT, shadowAreaFloats, shadowAreaMembers } from './shadow-glsl.ts';
import { AREA_BLOCKS, AREA_REACH_BLOCKS, areaBlockRects, followFocus, ladderStep, lightFrame, newShadowArea } from './shadow-areas.ts';
import { KEPT_COARSER_STEPS, KEPT_DEPTH_STEP_M, KEPT_TILES, KEPT_WHOLE_SHARE, keptSize, keptStep, markBox, markRect, marked, maskRects } from './shadow-reuse.ts';
import type { AreaRect, ShadowArea } from './shadow-areas.ts';
import { BloomPass } from './bloom.ts';
import type { BloomOptions } from './bloom-plan.ts';
import { EMISSION_GLSL, EMISSION_OFF_GLSL } from './bloom-glsl.ts';
import { checkInclude, expandIncludes } from './includes.ts';
import type { IncludeEntry, IncludeOptions } from './includes.ts';

export type { InstanceBounds, PassName };

/** Texture unit that holds the shadow map during the `color` and `data` passes (`TEXTURE_UNITS.shadowMap` of base). */
export const SHADOW_MAP_UNIT = TEXTURE_UNITS.shadowMap;

export interface DrawContext {
  readonly device: Device;
  readonly pass: PassName;
  readonly view: View;
  /** World → light clip matrix of the shadow pass. Depth programs read it as `u_lightRender`. */
  readonly lightRender: Float32Array;
  /** Records one draw call with this many triangles in the frame statistics. */
  count(triangles: number): void;
}

export interface Layer {
  /** Optional name for profiles and statistics (`profileFrame` in `tools`). Nothing else reads it. */
  name?: string;
  /**
   * `'dynamic'`: this layer's shadow casters move; they are redrawn over the kept static shadow map. Default
   * `'static'`. With at least one dynamic layer the renderer keeps a second depth map with the static
   * casters only and, in a frame where a dynamic layer reports `shadowDirty`, copies it into the map that is sampled
   * and draws only the dynamic layers over it. Around that draw a dynamic layer's `cull` is called with the light's
   * volume (in the modes with areas once per area) and then with the view's, as at a refit.
   */
  shadowCasters?: 'static' | 'dynamic';
  /**
   * Dynamic layers only: asked once per frame; true when what the layer casts changed since it was last drawn into the
   * shadow map. The application never needs `invalidateShadows` for such a layer.
   */
  shadowDirty?(): boolean;
  /** Draws whatever this layer has for `ctx.pass`. The pass base state is set before and restored after. */
  draw(ctx: DrawContext): void;
  /**
   * Called when the shadow map is refitted: first with the light's volume (`'shadow'`) right before the shadow pass,
   * then with the view's volume (`'view'`) for the passes that follow. Returns how many instances were kept.
   * `view` is the view of the frame (for choices by distance or pixel size).
   */
  cull?(volume: CullVolume, purpose: 'shadow' | 'view', view: View): number;
  /**
   * Optional. True when the layer's culled sets are out of date (something was added or removed since the last
   * `cull`). The renderer then refits the shadow map and culls every layer again in the same frame.
   */
  cullStale?(): boolean;
  /**
   * Optional. Called once in every frame that draws the scene, after the Frame block of the frame is uploaded and
   * before the first pass: the place to draw into the layer's own targets (`Device.fill`), so that no pass is
   * interrupted for it. Programs used here see the Frame block of this frame.
   */
  prepare?(device: Device, view: View): void;
  /**
   * Optional. Frees the layer's GPU resources (meshes, textures, targets); the layer draws nothing afterwards. The
   * renderer never calls it, and `Engine.dispose` calls it only for the layers the engine made itself (sky,
   * atmosphere, cloud shadows, cloud volume, precipitation): a layer you add stays yours to dispose, after taking it
   * out of the renderer.
   */
  dispose?(): void;
}

/**
 * Hooks for measuring frames (`Renderer.probe`, used by `profileFrame` in `tools`). Unset in normal use; then the
 * renderer calls nothing of it and does no extra work.
 */
export interface RenderProbe {
  /**
   * Asked for every layer before its `draw` in a pass, and before its `prepare` (`'prepare'`). False leaves the layer
   * out of that call in this frame. Culling is not affected.
   */
  draws?(layer: Layer, pass: PassName | 'prepare'): boolean;
  /** Called after every `draw` of a layer with the triangles and calls it counted in that pass. */
  drawn?(layer: Layer, pass: PassName, triangles: number, calls: number): void;
}

/**
 * How the shadow map is laid out.
 * - `'single'` (default): one map fitted to what the view sees, redrawn whenever the view changes.
 * - `'snapped'`: one map over a square of the light's plane around the centre of the view, fixed to the world's texel
 *   grid. It is kept between frames: nothing is drawn while neither the light nor the scene changes, and a pan
 *   draws only the border it uncovers. Its size follows the scale of the view up to `reachM`. For views from above
 *   over a large scene.
 * - `'cascades'`: several maps around the eye, each reaching farther and coarser than the one before, blended into
 *   each other. Sharp shadows near the eye and shadows kilometres away in one perspective view; each map is kept
 *   until the eye has moved a sixteenth of its edge.
 * In the last two modes the light may stand straight above, and beyond the reach the lookup falls back to
 * `sunVisibilityBaked`'s term and to `Renderer.shadowHorizon`.
 */
export type ShadowMode = 'single' | 'snapped' | 'cascades';

/**
 * What kind of shadows a renderer draws, from none to the most complete; each holds still on its own, so an
 * application picks one by the machine (`ShadowOptions.kind`).
 *  - `'off'`: no shadow map is drawn; every surface is lit.
 *  - `'blob'`: no shadow map either; the casters that ask for one get a soft dark disc on the ground
 *    (`BlobShadowLayer`). Nothing in it can flicker and it costs next to nothing.
 *  - `'static'`: a kept map of the static casters round the view (areas on the world's texel grid, default two),
 *    which follows the light in steps smaller than its filter (`lightStepTexels`); layers with
 *    `shadowCasters: 'dynamic'` are not drawn into it (they get discs from a `BlobShadowLayer`).
 *  - `'full'`: areas round the eye (`'cascades'`, default four) with the static casters kept and the dynamic ones
 *    drawn over them, each area following the light in steps smaller than its filter.
 */
export type ShadowKind = 'off' | 'blob' | 'static' | 'full';

/** The shadow map's settings (`RendererOptions.shadows`). `softnessM`, `distanceM`, `penumbraTexels`, `minMapPx`, `polygonOffset`, `lightStepDeg`, `lightStepTexels`, `lightStepHeightM`, the length of `lightFadeS` and, in the mode `'cascades'`, `reachM` and `firstReachM` can change while running (`Renderer.setShadows`); the rest is fixed when the renderer is made. */
export interface ShadowOptions {
  /**
   * The kind of shadows (`ShadowKind`). Without it the renderer does what `mode` and the other options say, as
   * before. With it: `'off'` and `'blob'` draw no map (`mode` must be left out or `'single'`); `'static'` and
   * `'full'` use the mode `'cascades'` (or `'snapped'` when `mode` says so; `'single'` throws) and
   * `lightStepTexels` 0.35 and `lightFadeS` 0.25 unless given. Fixed when the renderer is made.
   */
  kind?: ShadowKind;
  /** Layout of the map. Default `'single'`. */
  mode?: ShadowMode;
  /** Penumbra width in metres. Limited by the shadow map resolution. Default 0.9. */
  softnessM?: number;
  /** Edge of the shadow map texture in pixels. Default 4096. */
  mapSizePx?: number;
  /** Perspective views only: how far from the eye shadows reach, in metres. Default Infinity: the whole scene. */
  distanceM?: number;
  /**
   * How far from the focus (the centre of the view; the eye in `'cascades'` with a perspective view) the maps reach,
   * metres. `'snapped'`: the largest reach the map grows to when the view zooms out, default 2048 (never less than
   * the reach of the finest map, which the softness and the map size give). `'cascades'`: the reach of the last
   * map, default `distanceM` when that is set, else 4000.
   */
  reachM?: number;
  /** `'cascades'`: number of maps, 2–4. Default 4. They share the shadow map, each a quarter of it. */
  cascades?: number;
  /** `'cascades'`: reach of the first map, metres. Default 48. The others follow in equal ratios up to `reachM`. */
  firstReachM?: number;
  /**
   * Keeps the shadow map between frames and draws again only what changed. Default off: every mode draws exactly as
   * without it.
   *
   * With it, `invalidateShadowsIn` (a box of render space) redraws only the part of the map the box covers (in the
   * modes with areas the blocks it touches; in `'single'` the cells of a 32 × 32 grid over the map), and the mode
   * `'single'` no longer fits its map to every view: the map is a square of the light's plane fixed to the world,
   * centred on the world's texel grid, its edge the smallest size of the ladder 16 m × 2^(k/4) that holds the view's
   * footprint with a fifth to spare. It is fitted anew (and drawn whole) only when the footprint leaves it, when it
   * is more than one step of the ladder larger than the footprint needs, when the scene leaves its depth range (kept
   * in steps of 64 m), when the light direction (in steps of 1e-4) or `shadowKeyExtra` change, on
   * `invalidateShadows` and when a static layer's culled sets are out of date. A moving render origin only moves its
   * matrices. Texels stay where they are on the world, so a kept map does not swim. When the map is at its full size
   * (`mapSizePx`) its texels are larger than those of a map fitted to the view: about 1.3 times right after a fit,
   * up to about 1.7 times before the next.
   *
   * What a layer chooses by the eye's distance in the shadow pass (levels of detail, tiers) is chosen when its part
   * of the map is drawn and kept with it, as in the modes with areas; a layer whose shadow changes with the eye
   * names the places where it does (`StreamedWorld` does so for its instances and its blend between levels).
   */
  reuse?: boolean;
  /** The penumbra covers at least this many shadow map texels: fewer gives stair-steps, more wastes resolution. Default 4.5. Sizes the map in `'single'` and `'snapped'`; no effect in `'cascades'`, whose texels follow from the reaches. */
  penumbraTexels?: number;
  /** The smallest part of the map a fit uses, a whole number of pixels along its edge, never more than `mapSizePx` (mode `'single'` only). Default 512. */
  minMapPx?: number;
  /** Depth offset of the shadow pass, `[factor, units]` scaled by the surface slope, so a surface does not shadow itself. Default `[2, 4]`. */
  polygonOffset?: readonly [number, number];
  /**
   * The shadow map is drawn for a light direction that is held and follows `Renderer.lightDirection` in steps of
   * this many degrees: while the light is within a step of the held direction no map is drawn anew for it, and a
   * still scene's shadows do not change at all. For a light that moves all the time (a sun over a day). The surfaces
   * are still lit from the light's own direction, so a shadow lags its light by less than a step. A light that jumps
   * farther than a step is followed in the same frame. Default 0: every change of the direction (in steps of 1e-4)
   * draws the map again. 0 to 10.
   */
  lightStepDeg?: number;
  /**
   * Modes `'snapped'` and `'cascades'`: each area follows the light by itself, when a shadow in it would have moved
   * by this many of the area's texels: the shadow of a caster `lightStepHeightM` high (its tip moves by the height
   * times the turn over the squared sine of the light's height over the ground). With 0.25 to 0.5 a step stays
   * under the areas' filter, so a shadow glides with its light and never jumps, while a fine near area is drawn often
   * (it is small) and a coarse far one seldom. Replaces `lightStepDeg` in these modes. Default 0: off
   * (`kind` `'static'` and `'full'`: 0.35). 0 to 8.
   */
  lightStepTexels?: number;
  /** The caster height `lightStepTexels` counts with, metres. Default 10. */
  lightStepHeightM?: number;
  /**
   * Modes `'snapped'` and `'cascades'`: an area that takes a new light direction (`lightStepTexels`, `lightStepDeg`,
   * or every change of the light without them) blends its shadows from the map of the direction before to the new
   * one over this many seconds, instead of changing them in one frame. The map before is kept in a second depth
   * texture of the same size (a third with layers of dynamic casters, which are drawn into both maps so that their
   * shadows do not leave a trace), and a point of an area in a fade costs a second lookup; outside a fade the lookup
   * is the one of a renderer without it. An area in a fade does not follow the light: a step that falls due waits for
   * the end of the fade and then takes the light's direction of that frame, so under a light that moves all the time
   * a fine area goes from one fade into the next and its shadows glide. Whether it is above 0 is fixed when the
   * renderer is made (only then do the programs carry the second lookup); `setShadows` changes its length or sets
   * it to 0. The clock is `Renderer.fadeTimeS`. No effect in the mode `'single'`. Default 0: off (`kind` `'static'`
   * and `'full'`: 0.25). 0 to 5.
   */
  lightFadeS?: number;
}

/** The part of `ShadowOptions` that `Renderer.setShadows` changes while running. */
export type ShadowSettings = Pick<ShadowOptions, 'softnessM' | 'distanceM' | 'penumbraTexels' | 'minMapPx' | 'polygonOffset' | 'lightStepDeg' | 'lightStepTexels' | 'lightStepHeightM' | 'lightFadeS' | 'reachM' | 'firstReachM'>;

/** `Renderer.shadows`: every shadow setting in effect. */
export type ShadowState = Readonly<Required<Omit<ShadowOptions, 'reachM' | 'cascades' | 'firstReachM' | 'kind'>>> & { readonly reachM?: number; readonly cascades?: number; readonly firstReachM?: number; readonly kind?: ShadowKind };


/**
 * The light horizon of the scene, the far term of the shadow modes `'snapped'` and `'cascades'`: a texture over a
 * rectangle of the x–z plane that holds, per texel, the height below which a point is hidden from the light
 * (`lightHorizon` and `horizonTexture` in `gen-tex` make one). Positions are in world coordinates (the renderer
 * subtracts `worldOrigin`). It belongs to one light direction: make a new one when the light has moved.
 */
export interface ShadowHorizon {
  /** `rg8`, linear: the height is `baseY + code / 65535 × rangeM` (high byte in red). Code 0: nothing hides a point there, whatever its height. */
  texture: Texture;
  /** World x and z of the texture's corner at coordinate (0, 0). */
  originX: number;
  originZ: number;
  /** Extent of the texture along x and z, metres. */
  sizeX: number;
  sizeZ: number;
  baseY: number;
  rangeM: number;
  /** Height over which the term fades from lit (at the horizon) to hidden (below it), metres. Default 2. */
  blendM?: number;
}

export interface RendererOptions {
  /** The shadow map: its layout, size, softness and reach (`ShadowOptions`). Default: one fitted map of 4096 px. */
  shadows?: ShadowOptions;
  /** Colour table for the Palette block (vec4 rows). */
  palette: Float32Array;
  /** The owner's slots in the Frame block: sizes in vec4 and their GLSL member declarations. Default none. */
  frameSlots?: FrameSlotSizes & { glsl: FrameSlotsGlsl };
  /**
   * How the main passes store depth (`DepthMode`). `'reversed'` and `'logarithmic'` let one perspective view hold
   * a metre and a thousand kilometres; `'reversed'` falls back to `'logarithmic'` where the browser lacks
   * `EXT_clip_control` (`Renderer.depthMode` tells which is in effect). For these two create the context with
   * `createContext(canvas, mode)`. Default: the device's mode, which is `'standard'` unless it was changed.
   */
  depth?: DepthMode;
  /** Reversed and logarithmic depth with a perspective view: distance of the near plane in metres. Default 0.1. */
  depthNearM?: number;
  /**
   * Samples per pixel of the main target: 0 (no antialiasing), 2 or 4 (`Device.setMainSamples`). Create the context
   * with the same count, `createContext(canvas, depth, samples)` (the engine does). Default: unchanged, the canvas's
   * own antialiasing in the standard depth mode, 4 samples in the others.
   */
  samples?: MainSamples;
  /**
   * Makes the depth of the main target readable in the standard depth mode (`Device.setReadableDepth`): the frame is
   * drawn offscreen and copied to the canvas, so `Device.sceneDepth()` works there too. Create the context with
   * `createContext(canvas, depth, samples, true)` (the engine does). Default off; the other depth modes can always
   * read it.
   */
  readableDepth?: boolean;
  /**
   * Up that points away from a point instead of along +y, for a world wrapped round that point (`center` in world
   * metres, as `worldOrigin` is). Program headers then define `WH_LOCAL_UP` and the Frame block ends with
   * `u_upCenter`; the header functions `localUp`, `localHeight` and `localFrame`, the lighting include, rigs and
   * instance culling follow it. Default: unset, up is +y everywhere and nothing changes.
   */
  radialUp?: RadialUp;
  /**
   * Bloom: light past white glows into its surroundings (`BloomOptions`; `true` for the defaults). The main target is
   * then drawn offscreen in half floats where the browser can (`Device.setSceneFormat`); create the context with
   * `createContext(canvas, depth, samples, true)` (the engine does). Materials take a pixel past white with the
   * `emission` include. Default off: nothing changes, not a shader nor a call to the graphics card.
   */
  bloom?: boolean | BloomOptions;
  /**
   * With `bloom`: the main target and the glow take 32 bits a pixel (`'rg11b10f'`) instead of 64. For phones: a
   * tenth of the frame time on a Mali-G52 with two samples; smooth bright gradients show faint steps. Without `bloom`
   * it has no effect: the picture is then drawn in 8 bits a channel already. Default false.
   */
  packedColor?: boolean;
  /**
   * Makes the pass that draws the finished picture to the canvas (`PresentPass` of gpu) in place of the plain copy: a
   * full-screen look such as `PalettePass`. Called once, when the renderer is made. The main target is then drawn
   * offscreen as with `readableDepth`, so the pass may read `Device.sceneDepth()`; create the context with
   * `createContext(canvas, depth, samples, true)` (the engine does). With `bloom` the pass gets the picture with the
   * glow, already graded. The `data` mode skips it. Change or leave it out while running with
   * `Renderer.setPresentPass`. Default: none, and nothing changes.
   */
  present?: (device: Device) => PresentPass;
  /**
   * What happens when a layer leaves a held texture unit (`TEXTURE_UNITS` of base: the shadow map, the cloud shadow
   * texture, the atmosphere's tables, the light horizon) with another texture after its `prepare` or `draw`. Default
   * `'restore'`: the renderer binds the held texture again, so the layers after it still find it, and writes one
   * warning per layer and unit to the console (`Renderer.heldClashes`). `'throw'`: the same, then an Error naming the
   * layer and the unit (for development builds and checks). A layer that binds over a held unit and puts the held
   * texture back is never reported.
   */
  heldUnits?: 'restore' | 'throw';
}

/** A layer that left a held texture unit with another texture (`Renderer.heldClashes`). */
export interface HeldUnitClash {
  /** `Layer.name`, else the layer's class name. */
  layer: string;
  unit: number;
}

/** The warning (or the error) for a layer that left a held unit with another texture. */
function heldClashMessage(layer: string, unit: number): string {
  const what = heldTextureUnitName(unit) ?? 'the texture held there';
  return `wallhammer: layer "${layer}" left texture unit ${unit} without ${what}, which the engine holds there for every layer after it; it was bound again. Bind a layer's own textures on units ${LAYER_TEXTURE_UNITS.first}–${LAYER_TEXTURE_UNITS.last} (LAYER_TEXTURE_UNITS, layerTextureUnit of base), or bind the held texture back after the draw.`;
}

/** Axis-aligned extent of everything drawn. */
export interface SceneBounds {
  min: Vec3;
  max: Vec3;
}

export interface FrameStats {
  /** Triangles and calls of the main passes. */
  triangles: number;
  drawCalls: number;
  /** Triangles and calls of the shadow pass when it was recomputed in this frame, otherwise 0. */
  shadowTriangles: number;
  shadowDrawCalls: number;
  /**
   * The part of `shadowTriangles` and `shadowDrawCalls` drawn by layers with `shadowCasters: 'dynamic'` over the kept
   * static map (mode `'single'`). 0 without such layers or in a frame that did not redraw them.
   */
  dynamicShadowTriangles: number;
  dynamicShadowDrawCalls: number;
  /** Processor time to assemble the frame in ms (without waiting for the graphics). */
  cpuMs: number;
  shadowMapPx: number;
  /** Instances kept by the layers' last view culling. */
  instancesVisible: number;
  /**
   * Rectangles of the shadow map drawn in this frame: 0 when the map was kept as it is, 1 for a whole map in the
   * mode `'single'`, in the other modes the number of whole areas and border strips drawn.
   */
  shadowUpdates: number;
  /** Texels of the shadow map drawn in this frame with static casters (a whole map, areas, strips or kept parts). */
  shadowTexels: number;
  /** Shadow areas that blend from the map of the light direction before in this frame (`ShadowOptions.lightFadeS`). */
  shadowFades: number;
}

/** A compiled material: a program per pass, its attribute locations and draw state. */
export class Material {
  readonly name: string;
  readonly attribs: Readonly<Record<string, number>>;
  readonly state: Partial<Record<PassName, DrawState>>;
  private readonly programs = new Map<PassName, Program>();

  /** `resolve` turns a shader source of the given pass into what is compiled (includes, see `Renderer.resolve`). */
  constructor(device: Device, desc: MaterialDesc, resolve: (src: string, pass: PassName) => string = (src) => src) {
    this.name = desc.name;
    this.attribs = desc.attribs;
    this.state = desc.state ?? {};
    for (const [pass, src] of Object.entries(desc.passes) as [PassName, ShaderSource | 'depth'][]) {
      const s = src === 'depth' ? { vs: DEPTH_VS, fs: DEPTH_FS } : { vs: resolve(src.vs, pass), fs: resolve(src.fs, pass) };
      this.programs.set(pass, device.program(`${desc.name} ${pass}`, s.vs, s.fs, desc.attribs));
    }
  }

  /** Passes this material has a program for. */
  get passes(): PassName[] {
    return [...this.programs.keys()];
  }

  /** Program for a pass. The `data` pass falls back to the `color` program. */
  program(pass: PassName): Program | null {
    return this.programs.get(pass) ?? (pass === 'data' ? (this.programs.get('color') ?? null) : null);
  }
}

/** Step by which the shadow map viewport size changes. Keeps the texel size constant when panning. */
const SHADOW_SIZE_STEP_M = 16;
/**
 * Mode `'single'`, perspective views: the map's size is kept while the view needs no more than it and at least this
 * share of it, so a camera that turns (its footprint on the light's plane grows and shrinks by about a third) does
 * not change the size of the texels in every frame. A size that must grow takes `SHADOW_SIZE_SPARE` more than needed.
 */
const SHADOW_SIZE_KEEP = 0.7;
const SHADOW_SIZE_SPARE = 0.1;
/** Default depth offset of the shadow pass (`ShadowOptions.polygonOffset`). */
const SHADOW_OFFSET: readonly [number, number] = Object.freeze([2.0, 4.0] as const);
/** `ShadowOptions` that `Renderer.setShadows` refuses: fixed when the renderer is made. */
const SHADOW_BUILD_KEYS: readonly (keyof ShadowOptions)[] = ['kind', 'mode', 'mapSizePx', 'reachM', 'cascades', 'firstReachM', 'reuse'];

/** Shadow areas: share of an area's reach over which it blends into the next area, and the last one into the far term. */
const AREA_BLEND = 0.15;
const AREA_BLEND_LAST = 0.25;
/** Shadow areas: the depth range along the light follows the scene extent in steps of this many metres. */
const AREA_DEPTH_STEP_M = 16;

/** The texel grid's shift on the light's plane (`Renderer.gridShift`). */
interface GridShift {
  set: boolean;
  right: [number, number, number];
  up: [number, number, number];
  x: number;
  y: number;
}

const newGridShift = (): GridShift => ({ set: false, right: [0, 0, 0], up: [0, 0, 0], x: 0, y: 0 });

/**
 * The light one shadow area is drawn for. Each area holds its own direction and follows the renderer's light by
 * itself (`ShadowOptions.lightStepTexels`, `lightStepDeg`), so the areas need not be drawn anew in the same frame.
 */
interface AreaLight {
  /** False until the area has taken a direction (and after `setShadows`). */
  held: boolean;
  dir: [number, number, number];
  /** The light direction in steps of 1e-4 the area took (`quantizeLightKey`); `lightKeyed` false before the first. */
  lightKey: [number, number, number];
  lightKeyed: boolean;
  frame: OrthoFrame;
  grid: GridShift;
  /** Light (`lightKey`), `shadowKeyExtra` and depth range the area's content was drawn for; `keyed` false before the first. */
  keyLight: [number, number, number];
  keyExtra: string;
  keyZMin: number;
  keyZMax: number;
  keyed: boolean;
  /** Of the current frame: the render origin along the plane's axes, the depth range's centre and half extent. */
  ox: number;
  oy: number;
  cz: number;
  halfD: number;
  /** The depth range along the light the area's content is drawn for, metres from the world origin. */
  zMin: number;
  zMax: number;
  /**
   * Light fade: the share of the map before in the area's shadows, 1 in the frame of the step and 0 at the end of
   * the fade (and outside one).
   */
  fade: number;
  /** Set in the frame a fade starts, until the area's part of the map is copied into the map before. */
  fadeStart: boolean;
  /** What the map before holds for this area (read while `fade` is above 0). */
  prev: AreaBefore;
}

/** An area as it was drawn for the light direction before its last step: what the map before holds of it. */
interface AreaBefore {
  frame: OrthoFrame;
  /** The texel grid's shift on that light's plane. */
  gridX: number;
  gridY: number;
  /** Where the area lay. */
  area: ShadowArea;
  zMin: number;
  zMax: number;
  /** Of the current frame, as in `AreaLight`. */
  ox: number;
  oy: number;
  cz: number;
  halfD: number;
}

const newAreaLight = (): AreaLight => ({
  held: false,
  dir: [0, 1, 0],
  lightKey: [0, 0, 0],
  lightKeyed: false,
  frame: lightFrame([0, 1, 0]),
  grid: newGridShift(),
  keyLight: [0, 0, 0],
  keyExtra: '',
  keyZMin: 0,
  keyZMax: 0,
  keyed: false,
  ox: 0,
  oy: 0,
  cz: 0,
  halfD: 0,
  zMin: 0,
  zMax: 0,
  fade: 0,
  fadeStart: false,
  prev: { frame: lightFrame([0, 1, 0]), gridX: 0, gridY: 0, area: newShadowArea(), zMin: 0, zMax: 0, ox: 0, oy: 0, cz: 0, halfD: 0 },
});

/** State of the shadow modes that keep areas in the map (`'snapped'`, `'cascades'`). */
interface AreaState {
  mode: 'snapped' | 'cascades';
  areas: ShadowArea[];
  /** Texels along the edge of one area in the map, and texels per block. */
  px: number;
  blockPx: number;
  reachM: number;
  firstReachM: number;
  /** `'snapped'`: the current step of the block size ladder, −1 before the first frame. */
  step: number;
  /** View key at the last view culling. */
  viewKey: string;
  /** Per area: the light it is drawn for and its place on the light's plane. */
  lights: AreaLight[];
  /** What the areas add to the end of the Frame block. */
  tail: Float32Array;
  /** Bound in place of a light horizon texture while there is none. */
  noHorizon: Texture;
  /** The light fade is built in: the programs carry the second lookup and the Frame block its members. */
  fade: boolean;
  /** The fade's clock at the last frame, seconds; null before the first. */
  clock: number | null;
}

/** What one frame does with the shadow areas. */
interface AreaPlan {
  /** Rectangles to draw, per area (each area's plane and depth range are in `AreaState.lights`). */
  draws: { area: number; rects: AreaRect[] }[];
  /** The view's own culled sets must be made anew. */
  viewStale: boolean;
  key: string;
  viewKey: string;
  /** Texels the rectangles cover. */
  texels: number;
}

/** Mode `'single'` with `ShadowOptions.reuse`: the square of the light's plane the kept map holds. */
interface KeptSingle {
  /** Fitted (false before the first frame and after `invalidateShadows`). */
  valid: boolean;
  /** The light direction in steps of 1e-4 and `shadowKeyExtra` it was drawn for. */
  lightKey: string;
  extra: string;
  frame: OrthoFrame;
  /** Step of the size ladder, the edge in metres, the texels in use along it and the texel's edge. */
  step: number;
  size: number;
  px: number;
  texel: number;
  /** The square's first corner along the light plane's axes and its depth range along the light, world metres. */
  x0: number;
  y0: number;
  zMin: number;
  zMax: number;
  /** The world origin its matrices were made for. */
  origin: [number, number, number];
  /** Cells of the grid over the map that changed this frame. */
  mask: Uint8Array;
  /** Rectangles to draw this frame: texel x, y, width, height each (filled by `planKept`). */
  rects: number[];
  /** Scratch for the matrix of one rectangle. */
  part: Float32Array;
}

function newKeptSingle(): KeptSingle {
  return {
    valid: false,
    lightKey: '',
    extra: '',
    frame: newOrthoFrame(),
    step: 0,
    size: 0,
    px: 0,
    texel: 1,
    x0: 0,
    y0: 0,
    zMin: 0,
    zMax: 0,
    origin: [NaN, NaN, NaN],
    mask: new Uint8Array(KEPT_TILES * KEPT_TILES),
    rects: [],
    part: new Float32Array(16),
  };
}

// Frozen: `passDrawState` hands them out, and a caller must not change what every layer starts from.
const BASE_STATE: Readonly<Required<DrawState>> = Object.freeze({
  depthTest: true,
  depthFunc: 'less',
  depthWrite: true,
  cullBack: true,
  cull: 'back',
  blend: null,
  alphaToCoverage: false,
  polygonOffset: null,
});
/** The shadow modes there are (`ShadowMode`). */
const SHADOW_MODES: readonly ShadowMode[] = ['single', 'snapped', 'cascades'];
const SHADOW_KINDS: readonly ShadowKind[] = ['off', 'blob', 'static', 'full'];

/**
 * Checks shadow settings, for the constructor and `Renderer.setShadows` alike; throws a `RangeError` naming the first
 * bad field and changes nothing. Every value is checked by its type first (a number or a flag written as a string is
 * refused, as is null): `mode` is one of the modes, `reuse` a boolean, lengths, `penumbraTexels` and the reaches are
 * positive numbers (`distanceM` may be Infinity), `mapSizePx` and `minMapPx` positive integers, `cascades` a finite
 * number, `polygonOffset` two finite numbers.
 */
function checkShadowOptions(o: ShadowOptions, who: string): void {
  const bad = (name: string, v: unknown, want: string): never => {
    throw new RangeError(`${who}: shadows.${name} must be ${want}, got ${typeof v === 'string' ? `'${v}'` : String(v)}`);
  };
  const num = (v: unknown): v is number => typeof v === 'number';
  const mode: unknown = o.mode;
  if (mode !== undefined && !SHADOW_MODES.includes(mode as ShadowMode)) bad('mode', mode, SHADOW_MODES.map(m => `'${m}'`).join(', ').replace(/, ([^,]*)$/, ' or $1'));
  const kind: unknown = o.kind;
  if (kind !== undefined && !SHADOW_KINDS.includes(kind as ShadowKind)) bad('kind', kind, "'off', 'blob', 'static' or 'full'");
  if ((kind === 'off' || kind === 'blob') && mode !== undefined && mode !== 'single') bad('mode', mode, `left out or 'single' with kind '${kind}'`);
  if ((kind === 'static' || kind === 'full') && mode === 'single') bad('mode', mode, `'cascades' or 'snapped' with kind '${kind}'`);
  const reuse: unknown = o.reuse;
  if (reuse !== undefined && typeof reuse !== 'boolean') bad('reuse', reuse, 'true or false');
  for (const name of ['softnessM', 'penumbraTexels', 'reachM', 'firstReachM'] as const) {
    const v: unknown = o[name];
    if (v !== undefined && !(num(v) && v > 0 && Number.isFinite(v))) bad(name, v, 'a positive finite number');
  }
  const distanceM: unknown = o.distanceM;
  if (distanceM !== undefined && !(num(distanceM) && distanceM > 0)) bad('distanceM', distanceM, 'a positive number (Infinity: the whole scene)');
  for (const name of ['mapSizePx', 'minMapPx'] as const) {
    const v: unknown = o[name];
    if (v !== undefined && !(Number.isInteger(v) && (v as number) > 0)) bad(name, v, 'a positive integer');
  }
  const cascades: unknown = o.cascades;
  if (cascades !== undefined && !Number.isFinite(cascades)) bad('cascades', cascades, 'a finite number');
  const lightStepTexels: unknown = o.lightStepTexels;
  if (lightStepTexels !== undefined && !(num(lightStepTexels) && lightStepTexels >= 0 && lightStepTexels <= 8)) bad('lightStepTexels', lightStepTexels, 'a number from 0 to 8');
  const lightStepHeightM: unknown = o.lightStepHeightM;
  if (lightStepHeightM !== undefined && !(num(lightStepHeightM) && lightStepHeightM > 0 && Number.isFinite(lightStepHeightM))) bad('lightStepHeightM', lightStepHeightM, 'a positive finite number');
  const lightStepDeg: unknown = o.lightStepDeg;
  if (lightStepDeg !== undefined && !(num(lightStepDeg) && lightStepDeg >= 0 && lightStepDeg <= 10)) bad('lightStepDeg', lightStepDeg, 'a number from 0 to 10');
  const lightFadeS: unknown = o.lightFadeS;
  if (lightFadeS !== undefined && !(num(lightFadeS) && lightFadeS >= 0 && lightFadeS <= 5)) bad('lightFadeS', lightFadeS, 'a number from 0 to 5');
  const p = o.polygonOffset as readonly unknown[] | undefined;
  if (p !== undefined && !(Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]))) bad('polygonOffset', p, 'two finite numbers [factor, units]');
}

const shadowDrawState = (offset: readonly [number, number]): Readonly<Required<DrawState>> => Object.freeze({ ...BASE_STATE, polygonOffset: Object.freeze([offset[0], offset[1]] as const) });

/** Options of `Renderer.onBeforeFrame`. */
export interface BeforeFrameOptions {
  /** Run before every hook added so far (the environment link's among them), not after them. Default false. */
  early?: boolean;
}

export class Renderer {
  readonly device: Device;
  readonly layers: Layer[] = [];
  /** The hooks of `onBeforeFrame`, in the order they run. */
  private readonly frameHooks: ((view: View) => void)[] = [];
  /** The index of the hook running now while the hooks run, else -1 (a hook added or removed meanwhile keeps the walk right). */
  private hookAt = -1;
  private sceneBounds: SceneBounds | null = null;
  /** Whether `bounds` was ever set (a streamed world sets it, null too, before its first cell). */
  private boundsGiven = false;
  private boundsWarned = false;
  /**
   * World position of the render-space origin, for a world drawn relative to a moving origin (double precision, CPU
   * only). Shadow map texels snap to the world grid instead of the render-space grid, so a rebase does not shift them.
   */
  worldOrigin: Vec3 = [0, 0, 0];
  /**
   * The colour the frame is cleared to. An engine's environment link (`EnvironmentLink`) writes it at the start of
   * every frame from its daylight background (`Engine.setBackground`) darkened by the environment: with an engine set
   * that one, not this field.
   */
  background: RGB = [0, 0, 0];
  /** Unit direction toward the main directional light. */
  lightDirection: Vec3 = [0, 1, 0];
  /** Anything besides the view and the light direction that changes shadows (environment slots contribute to it). */
  shadowKeyExtra = '';
  /** `'data'` draws the `data` pass instead of `color` and skips `overlay`. */
  mode: 'color' | 'data' = 'color';
  /** Contents of the owner's slots in the Frame block, uploaded every frame. */
  readonly frameSlots: { afterLight: Float32Array; afterView: Float32Array };
  /**
   * The texts of the shader includes by name (`#include <name>` on a line of its own). Read only: register with
   * `defineInclude`. `header`, `noise` and `emission` are built in.
   */
  get includes(): ReadonlyMap<string, string> {
    return this.includeTexts;
  }
  private readonly includeTexts = new Map<string, string>();
  private readonly includeEntries = new Map<string, IncludeEntry>();
  lastStats: FrameStats = { triangles: 0, drawCalls: 0, shadowTriangles: 0, shadowDrawCalls: 0, dynamicShadowTriangles: 0, dynamicShadowDrawCalls: 0, cpuMs: 0, shadowMapPx: 0, instancesVisible: 0, shadowUpdates: 0, shadowTexels: 0, shadowFades: 0 };
  /** The depth mode of the main passes in effect (after the fallback from `'reversed'` to `'logarithmic'`). */
  readonly depthMode: DepthMode;
  /** Reversed and logarithmic depth with a perspective view: distance of the near plane in metres. */
  depthNearM: number;
  /** Measuring hooks (`RenderProbe`). Null in normal use; set only while profiling and reset afterwards. */
  probe: RenderProbe | null = null;
  /** `RendererOptions.heldUnits`; may be changed at any time. */
  heldUnits: 'restore' | 'throw';
  /** Every layer and held unit reported so far (`RendererOptions.heldUnits`), each once, in the order seen. */
  readonly heldClashes: HeldUnitClash[] = [];
  /** Bloom (`RendererOptions.bloom`), or null when it is off. */
  readonly bloom: BloomPass | null = null;
  /** The pass that shows the picture now (`setPresentPass`), and the one `RendererOptions.present` made. */
  private shownBy: PresentPass | null = null;
  private readonly madePresent: PresentPass | null = null;
  private presentDisposed = false;

  private shadowSoftnessM: number;
  private shadowMapSize: number;
  private shadowDistanceM: number;
  private penumbraTexels: number;
  private shadowMinPx: number;
  /** The shadow pass's base state, with `ShadowOptions.polygonOffset`. */
  private shadowState: Readonly<Required<DrawState>>;
  private readonly frameBlock: UniformBlock;
  private readonly frameData: Float32Array;
  private readonly shadowTarget: DepthTarget;
  private shadowKey = '';
  private lightRender: Float32Array = new Float32Array(16);
  private lightSample: Float32Array = new Float32Array(16);
  /** Scratch of `planAreas`: an area's matrix, and the first area's matrix as `lightSample` (copied, not handed out). */
  private readonly areaMatrix = new Float32Array(16);
  private readonly areaSample = new Float32Array(16);
  private shadowPx = 0;
  private shadowTexelM = 1;
  private instancesVisible = 0;
  private lightFit: { frame: OrthoFrame; cx: number; cy: number; half: number } | null = null;
  /** The shadow mode in effect. */
  readonly shadowMode: ShadowMode;
  /**
   * Shadow modes `'snapped'` and `'cascades'`: the scene's light horizon, used beyond the reach of the shadow map, or
   * null for none (points out there are then lit unless the material bakes its own term). May be replaced at any
   * time; the texture stays the caller's to delete.
   */
  shadowHorizon: ShadowHorizon | null = null;
  private readonly areaState: AreaState | null = null;
  /** `ShadowOptions.reuse`: the map is kept and drawn again only where `invalidateShadowsIn` says. */
  readonly shadowReuse: boolean;
  /** Boxes named by `invalidateShadowsIn` since the last frame, world metres: min x, y, z, max x, y, z each. */
  private readonly dirtyBoxes: number[] = [];
  /** Mode `'single'` with `reuse`: the kept square. */
  private readonly kept: KeptSingle | null = null;
  /** The radial up this renderer was made with, or null when up is +y. */
  readonly radialUp: RadialUp | null;

  /** With dynamic casters: the depth map that holds only the static casters; made with the first dynamic layer. */
  private staticShadow: DepthTarget | null = null;
  /** `ShadowOptions.lightStepDeg` in radians, and the direction toward the light the shadow map is drawn for. */
  private shadowLightStepRad: number;
  private readonly shadowLight: [number, number, number] = [0, 1, 0];
  private shadowLightHeld = false;
  /**
   * The grid of the shadow map's texels on the light's plane: counted from the world origin, plus this shift. When
   * the light turns, the shift is chosen so that the focus of the view keeps its place on the grid (the grid turns
   * about the focus, not about the world origin): a small turn of the light then moves a texel near the view by the
   * turn times its distance from the focus, however far the world origin is.
   */
  private readonly grid: GridShift = newGridShift();
  /** `ShadowOptions.kind`, or null when the renderer was made without one. */
  readonly shadowKind: ShadowKind | null;
  /** Kinds `'off'` and `'blob'`: no caster is drawn into the map; it is cleared once. */
  private readonly noShadowMap: boolean;
  private noShadowMapCleared = false;
  /** False in the kind `'static'`: layers with `shadowCasters: 'dynamic'` are left out of the map. */
  private readonly mapDynamic: boolean;
  /** `ShadowOptions.lightStepTexels` and `lightStepHeightM`. */
  private lightStepTexels: number;
  private lightStepHeightM: number;
  /** `ShadowOptions.lightFadeS`: 0 in the mode `'single'` and in a renderer made without it. */
  private lightFadeS: number;
  /**
   * The clock of the light fade (`ShadowOptions.lightFadeS`), seconds. Null (default): the time between frames is
   * measured by the renderer itself. A run that must repeat (a tool that plays its frames one by one) sets it before
   * every frame to the time of that frame; a clock that goes back passes no time.
   */
  fadeTimeS: number | null = null;
  /** Light fade: the map of the light direction before (what the main passes read of it), made with the first fade. */
  private prevShadow: DepthTarget | null = null;
  /** With dynamic casters: the static casters of the map before, which the dynamic ones are drawn over. */
  private prevStatic: DepthTarget | null = null;
  /** The maps hold nothing to fade from (a restored context, the first or the last dynamic layer): fades end in the next frame and none starts in it. */
  private fadeReset = false;
  /** Mode `'single'`, perspective views: the size the last fit took, metres (0: none yet). */
  private fitSizeM = 0;
  /** Whether the last frame had a dynamic layer. */
  private hadDynamic = false;
  /** Mode `'single'`: what the kept map was fitted to (view key, light direction in 1e-4 steps, `shadowKeyExtra`). */
  private singleKeyValid = false;
  private singleKeyView = '';
  private readonly singleKeyLight = new Float64Array(3);
  private singleKeyExtra = '';
  /** Instances kept by the static layers at the last view culling of a refit. */
  private staticVisible = 0;
  /** The light's volume of the last refit (mode `'single'`), and the view's volume of the last culling with its key. */
  private lightVolume: CullVolume | null = null;
  private viewVolume: CullVolume | null = null;
  private viewVolumeKey = '';
  /** Preallocated per-frame scratch, so a frame that changes nothing allocates nothing here. */
  private readonly proj: DepthProjection = { viewProj: new Float32Array(16), logScale: 0 };
  private readonly camAxes: OrthoFrame = newOrthoFrame();
  private readonly rays: Ray[] = newCornerRays();
  private readonly sceneCenter: Vec3 = [0, 0, 0];
  private readonly singleRender = new Float32Array(16);
  private readonly singleSample = new Float32Array(16);
  private readonly countMain = { tris: 0, calls: 0 };
  private readonly countShadow = { tris: 0, calls: 0 };
  private readonly countDynamic = { tris: 0, calls: 0 };
  /** The draw context handed to the layers, refilled for every pass. */
  private readonly ctx: { device: Device; pass: PassName; view: View; lightRender: Float32Array; count(triangles: number): void };
  private counting: { tris: number; calls: number } = this.countMain;

  constructor(device: Device, options: RendererOptions) {
    this.device = device;
    const shadows = options.shadows ?? {};
    checkShadowOptions(shadows, 'Renderer');
    const kind = shadows.kind ?? null;
    this.shadowKind = kind;
    this.noShadowMap = kind === 'off' || kind === 'blob';
    this.mapDynamic = kind !== 'static';
    this.lightStepTexels = shadows.lightStepTexels ?? (kind === 'static' || kind === 'full' ? 0.35 : 0);
    this.lightStepHeightM = shadows.lightStepHeightM ?? 10;
    const mode = shadows.mode ?? (kind === 'static' || kind === 'full' ? 'cascades' : 'single');
    this.lightFadeS = mode === 'single' ? 0 : (shadows.lightFadeS ?? (kind === 'static' || kind === 'full' ? 0.25 : 0));
    this.shadowSoftnessM = shadows.softnessM ?? 0.9;
    // Without a map to draw the texture is as small as it may be.
    this.shadowMapSize = this.noShadowMap ? 16 : (shadows.mapSizePx ?? 4096);
    this.shadowDistanceM = shadows.distanceM ?? Infinity;
    this.penumbraTexels = shadows.penumbraTexels ?? 4.5;
    this.shadowMinPx = this.noShadowMap ? 16 : (shadows.minMapPx ?? 512);
    this.shadowLightStepRad = ((shadows.lightStepDeg ?? 0) * Math.PI) / 180;
    this.shadowState = shadowDrawState(shadows.polygonOffset ?? SHADOW_OFFSET);
    this.depthMode = options.depth !== undefined ? device.setDepthMode(options.depth) : device.depthMode;
    if (options.samples !== undefined) device.setMainSamples(options.samples);
    if (options.readableDepth) device.setReadableDepth(true);
    if (options.bloom) {
      device.setSceneFormat(options.packedColor ? 'rg11b10f' : 'rgba16f');
      this.bloom = new BloomPass(device, options.bloom === true ? {} : options.bloom);
      // Without half floats now, the renderer stays without them: the `emission` include is fixed below, so a context
      // restored with them must not start glowing either.
      if (!this.bloom.halfFloat) device.setSceneFormat('rgba8');
    }
    if (options.present) {
      device.setReadableDepth(true);
      this.shownBy = this.madePresent = options.present(device);
    }
    this.depthNearM = options.depthNearM ?? 0.1;
    this.heldUnits = options.heldUnits ?? 'restore';
    const slots = options.frameSlots ?? { afterLight: 0, afterView: 0, glsl: { afterLight: '', afterView: '' } };
    this.shadowMode = mode;
    this.shadowReuse = (shadows.reuse ?? false) && !this.noShadowMap;
    if (this.shadowReuse && this.shadowMode === 'single') this.kept = newKeptSingle();
    // Local up: with `radialUp` one more member closes the Frame block; without it the header text is unchanged.
    this.radialUp = options.radialUp ?? null;
    const upDefines = this.radialUp ? LOCAL_UP_DEFINE : '';
    const upMember = this.radialUp ? LOCAL_UP_MEMBER : '';
    const upFloats = this.radialUp ? LOCAL_UP_FLOATS : 0;
    if (this.shadowMode === 'single') {
      this.defineInclude('header', shaderHeader(slots.glsl, this.depthMode, this.radialUp ? { defines: upDefines, frameTail: upMember } : {}) + LOCAL_UP_GLSL + PIXEL_SIZE_GLSL);
      this.frameData = new Float32Array(frameBlockFloats(slots) + upFloats);
    } else {
      // One area fills the map and is addressed around its edges; several share it in a 2 × 2 grid of parts.
      const o = shadows;
      const count = this.shadowMode === 'snapped' ? 1 : Math.max(2, Math.min(SHADOW_AREAS_MAX, Math.round(o.cascades ?? (kind === 'static' ? 2 : SHADOW_AREAS_MAX))));
      const px = Math.max(AREA_BLOCKS, Math.floor(this.shadowMapSize / (count === 1 ? 1 : 2) / AREA_BLOCKS) * AREA_BLOCKS);
      this.shadowMapSize = count === 1 ? px : px * 2;
      const reachM = o.reachM ?? (this.shadowMode === 'snapped' ? 2048 : Number.isFinite(this.shadowDistanceM) ? this.shadowDistanceM : 4000);
      const firstReachM = Math.min(Math.max(1, o.firstReachM ?? 48), reachM);
      // The light fade: a second lookup in the programs and its members in the Frame block, only when asked for.
      const fade = this.lightFadeS > 0;
      this.areaState = {
        mode: this.shadowMode,
        areas: Array.from({ length: count }, newShadowArea),
        lights: Array.from({ length: count }, newAreaLight),
        px,
        blockPx: px / AREA_BLOCKS,
        reachM,
        firstReachM,
        step: -1,
        viewKey: '',
        tail: new Float32Array(shadowAreaFloats(count, fade)),
        noHorizon: device.pixelTexture([0, 0, 0, 0]),
        fade,
        clock: null,
      };
      const header = shaderHeader(slots.glsl, this.depthMode, { defines: `#define WH_SHADOW_AREAS ${count}\n` + upDefines, frameTail: shadowAreaMembers(count, fade) + upMember });
      this.defineInclude('header', header + LOCAL_UP_GLSL + PIXEL_SIZE_GLSL + (fade ? SHADOW_AREAS_FADE_GLSL : SHADOW_AREAS_GLSL));
      this.frameData = new Float32Array(frameBlockFloats(slots) + shadowAreaFloats(count, fade) + upFloats);
      device.fixSampler('u_shadowHorizonMap', SHADOW_HORIZON_UNIT);
      if (fade) device.fixSampler('u_shadowPrevMap', SHADOW_PREV_UNIT);
    }
    this.defineInclude('noise', NOISE);
    // Light past white: something only with bloom on a half-float target; a material that adds it changes nothing else.
    this.defineInclude('emission', this.bloom?.halfFloat ? EMISSION_GLSL : EMISSION_OFF_GLSL);
    this.frameSlots = { afterLight: new Float32Array(slots.afterLight * 4), afterView: new Float32Array(slots.afterView * 4) };
    this.frameBlock = device.uniformBlock(UBO_BINDING.Frame, this.frameData, true);
    device.uniformBlock(UBO_BINDING.Palette, options.palette, false);
    this.shadowTarget = device.depthTarget(this.shadowMapSize, this.areaState?.areas.length === 1);
    // After a context loss the shadow map is empty: draw it again.
    device.onRestored(() => {
      this.noShadowMapCleared = false;
      this.fadeReset = true;
      this.invalidateShadows();
    });
    const self = this;
    this.ctx = {
      device,
      pass: 'color',
      view: null as unknown as View,
      lightRender: this.lightRender,
      count(triangles: number): void {
        self.counting.tris += triangles;
        self.counting.calls++;
      },
    };
  }

  /** Edge of the shadow map texture in pixels (`FrameStats.shadowMapPx` is the part of it in use). */
  get shadowMapEdgePx(): number {
    return this.shadowMapSize;
  }

  /**
   * The depth projection of the frame being drawn (from the start of `render` on; the last frame's between frames):
   * the world → clip matrix in render space and the logarithmic scale, see `depthViewProj` of base. Read only; the
   * object is overwritten by the next frame, so a layer that needs it later copies what it needs.
   */
  get projection(): Readonly<DepthProjection> {
    return this.proj;
  }

  /**
   * With `radialUp`: the point up points away from, in render space (relative to `worldOrigin`). Null when up is +y.
   * Layers that place or cull upright things on the CPU read it.
   */
  upCenter(): Vec3 | null {
    const u = this.radialUp;
    if (!u) return null;
    return [u.center[0] - this.worldOrigin[0], u.center[1] - this.worldOrigin[1], u.center[2] - this.worldOrigin[2]];
  }

  /**
   * Registers the shader include `name` (replacing one of that name): `#include <name>` on a line of its own then
   * stands for `glsl`. `needs` names the includes it calls into; a source that includes it gets them written before
   * it where it has not included them yet. Register an include before compiling a material that uses it.
   */
  defineInclude(name: string, glsl: string, options: IncludeOptions = {}): void {
    const needs = [...(options.needs ?? [])];
    checkInclude(name, needs);
    this.includeTexts.set(name, glsl);
    this.includeEntries.set(name, { glsl, needs });
  }

  /**
   * Replaces include lines with the registered snippets: every include once, each after the includes it needs
   * (`defineInclude`). `into` says where the program draws: `'main'` (default) for the main target, `'other'` for a
   * depth target (the shadow pass) or a bake. The device keeps where each line came from (`noteSourceOrigins`), so
   * the faults of a program made from the result name the include of a line.
   *
   * In the logarithmic depth mode a fragment shader of the main target that starts from `<header>` is also wrapped
   * (`LOG_DEPTH_PRELUDE`, `LOG_DEPTH_EPILOGUE`), so that it writes its depth itself. A source that never mentions
   * `gl_Position` counts as a fragment shader. A fragment shader with its own `#version` line instead of `<header>`
   * is left alone and keeps the depth of the pipeline: use it only for draws without the depth test.
   */
  resolve(src: string, into: 'main' | 'other' = 'main'): string {
    const find = (name: string): IncludeEntry | undefined => this.includeEntries.get(name);
    let out = expandIncludes(src, find);
    // Only a fragment shader of the main target that starts from the header is wrapped (the wrapper reads the Frame block).
    if (this.depthMode === 'logarithmic' && into === 'main' && !/\bgl_Position\b/.test(out.text) && /^#include <header>\n/m.test(src)) {
      const wrapped = expandIncludes(src, find, LOG_DEPTH_PRELUDE);
      // The epilogue starts with a newline: its text begins on the line after the source's last.
      const lines = wrapped.text.split('\n').length;
      out = { text: wrapped.text + LOG_DEPTH_EPILOGUE, stretches: [...wrapped.stretches, { at: lines + 1, include: 'header', line: 1 }] };
    }
    this.device.noteSourceOrigins(out.text, out.stretches);
    return out.text;
  }

  /** Compiles a material description. */
  material(desc: MaterialDesc): Material {
    return new Material(this.device, desc, (src, pass) => this.resolve(src, pass === 'shadow' ? 'other' : 'main'));
  }

  /** Uploads a mesh for a material (the material fixes attribute locations). */
  createMesh(data: MeshData, material: Material, instances?: InstanceBuffer): Mesh {
    return this.device.createMesh(data, material.attribs, instances);
  }

  createInstances(data: InstanceData): InstanceBuffer {
    return this.device.createInstances(data);
  }

  createTexture(data: TextureData): Texture {
    return this.device.createTexture(data);
  }

  /** Runs a texture bake on the graphics card and returns its targets. */
  bake(desc: BakeDesc): Texture[] {
    return this.device.bake(desc.name, this.resolve(desc.fs, 'other'), desc.width, desc.height, desc.inputs, desc.uniforms ?? {}, desc.targets);
  }

  /**
   * Extent of the scene, which the shadow map is fitted to; `null` (the default) draws only the background. Set it
   * once for a fixed scene (`EngineOptions.bounds`); a streamed world sets it every frame. The first frame drawn with
   * layers while it was never set warns once in the console.
   */
  get bounds(): SceneBounds | null {
    return this.sceneBounds;
  }
  set bounds(b: SceneBounds | null) {
    this.sceneBounds = b;
    this.boundsGiven = true;
  }

  /**
   * Runs `fn(view)` at the start of every frame, before anything is read from the renderer's fields: the place to hand
   * the frame's view to what the frame reads (a render origin, a streaming step, an upload). Hooks run in the order
   * they were added; `early` puts `fn` before every hook added so far (an engine's environment link and its sky,
   * atmosphere and cloud-shadow hooks among them), so it runs before the environment is computed for the frame. A
   * hook added while the hooks run runs in the same frame when it goes last, from the next frame when early. Returns
   * the function that removes it (at once; removing a hook while the hooks run skips no other).
   */
  onBeforeFrame(fn: (view: View) => void, options: BeforeFrameOptions = {}): Disposer {
    const hooks = this.frameHooks;
    if (options.early) {
      hooks.unshift(fn);
      if (this.hookAt >= 0) this.hookAt++;
    } else hooks.push(fn);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      const i = hooks.indexOf(fn);
      if (i < 0) return;
      hooks.splice(i, 1);
      if (i <= this.hookAt) this.hookAt--;
    };
  }

  /** Removes every hook of `onBeforeFrame` (`Engine.dispose` calls it). */
  removeFrameHooks(): void {
    this.frameHooks.length = 0;
  }

  add(layer: Layer): void {
    this.layers.push(layer);
  }

  /** Registers a layer to draw just before `before` (at the end when `before` is not registered). */
  addBefore(layer: Layer, before: Layer): void {
    const i = this.layers.indexOf(before);
    if (i < 0) this.layers.push(layer);
    else this.layers.splice(i, 0, layer);
  }

  remove(layer: Layer): void {
    const i = this.layers.indexOf(layer);
    if (i >= 0) this.layers.splice(i, 1);
  }

  /** After a scene or light change forces a new shadow computation. */
  invalidateShadows(): void {
    this.shadowKey = '';
    this.singleKeyValid = false;
  }

  /**
   * What casts shadows changed within this box of render space (relative to `worldOrigin` now): with
   * `ShadowOptions.reuse` the part of the map that the box covers is drawn again in the next frame, otherwise it is
   * `invalidateShadows`.
   */
  invalidateShadowsIn(min: readonly number[], max: readonly number[]): void {
    if (!this.shadowReuse) {
      this.invalidateShadows();
      return;
    }
    const wo = this.worldOrigin;
    this.dirtyBoxes.push(min[0]! + wo[0], min[1]! + wo[1], min[2]! + wo[2], max[0]! + wo[0], max[1]! + wo[1], max[2]! + wo[2]);
  }

  /**
   * Changes shadow settings while running and draws the shadows again: the penumbra width (`softnessM`), in mode
   * `'single'` how far from the eye shadows reach (`distanceM`; Infinity: the whole scene), and `penumbraTexels`,
   * `minMapPx`, `polygonOffset`. A short reach with a small softness gives sharp shadows of small things near the eye
   * (a figure seen from close by); `shadows` read before the change puts the look back. In the mode `'cascades'`
   * `reachM` and `firstReachM` change the areas' reaches (an eye that climbs high over the ground needs its areas to
   * reach the ground; every area is drawn again with new texels, so change them in held steps); in `'snapped'` the
   * reach stays as built. Throws on a new value for a setting fixed at construction (`mode`, `mapSizePx`, `cascades`,
   * `reuse`, and outside `'cascades'` `reachM` and `firstReachM`; their present values, as `shadows` returns them, pass) and,
   * with a `RangeError`, on a value the constructor refuses too (a length that is not positive, a `minMapPx` that is
   * not a positive integer, a `polygonOffset` that is not two finite numbers). A call that throws changes nothing.
   *
   * Every call redraws the whole map and moves its texels, so change the fit in held steps (on entering a mode, at a
   * few thresholds of the view's distance), not every frame: a fit that follows the view continuously makes the
   * shadow edges swim.
   */
  setShadows(o: ShadowSettings | ShadowState): void {
    // Everything is checked before anything is stored: a refused call leaves the renderer as it was. The values
    // first, so a value that is not valid is a RangeError also in a field that is fixed.
    checkShadowOptions(o, 'Renderer.setShadows');
    const now = this.shadows;
    // The mode 'cascades' takes new reaches while running: its areas are laid out from them in every frame.
    const reaches = this.shadowMode === 'cascades';
    for (const key of SHADOW_BUILD_KEYS) if (!(reaches && (key === 'reachM' || key === 'firstReachM')) && (o as ShadowOptions)[key] !== undefined && (o as ShadowOptions)[key] !== now[key]) throw new Error(`Renderer.setShadows: '${key}' is fixed when the renderer is made (RendererOptions.shadows)`);
    if (o.lightFadeS !== undefined && o.lightFadeS > 0 && !this.areaState?.fade) throw new Error("Renderer.setShadows: 'lightFadeS' above 0 needs a renderer made with it, in a mode with areas (RendererOptions.shadows)");
    if (o.softnessM !== undefined) this.shadowSoftnessM = o.softnessM;
    if (o.distanceM !== undefined) this.shadowDistanceM = o.distanceM;
    if (o.penumbraTexels !== undefined) this.penumbraTexels = o.penumbraTexels;
    if (o.minMapPx !== undefined) this.shadowMinPx = o.minMapPx;
    if (o.lightStepDeg !== undefined) this.shadowLightStepRad = (o.lightStepDeg * Math.PI) / 180;
    if (o.lightStepTexels !== undefined) this.lightStepTexels = o.lightStepTexels;
    if (o.lightStepHeightM !== undefined) this.lightStepHeightM = o.lightStepHeightM;
    if (o.lightFadeS !== undefined) this.lightFadeS = o.lightFadeS;
    if (reaches && this.areaState) {
      const st = this.areaState;
      if (o.reachM !== undefined) st.reachM = o.reachM;
      if (o.firstReachM !== undefined || o.reachM !== undefined) st.firstReachM = Math.min(Math.max(1, o.firstReachM ?? st.firstReachM), st.reachM);
    }
    if (o.polygonOffset !== undefined && o.polygonOffset !== this.shadowState.polygonOffset) this.shadowState = shadowDrawState(o.polygonOffset);
    // The next fit takes the size and the light direction of its own frame.
    this.fitSizeM = 0;
    this.shadowLightHeld = false;
    // Every area takes the light anew, at once: a fade that runs ends here.
    if (this.areaState) {
      for (const l of this.areaState.lights) {
        l.held = false;
        l.fade = 0;
        l.fadeStart = false;
      }
    }
    this.invalidateShadows();
  }

  /** The shadow settings in effect (`RendererOptions.shadows`, `setShadows`); `reachM`, `cascades` and `firstReachM` only in the modes with areas. */
  get shadows(): ShadowState {
    const st = this.areaState;
    return {
      mode: this.shadowMode,
      softnessM: this.shadowSoftnessM,
      mapSizePx: this.shadowMapSize,
      distanceM: this.shadowDistanceM,
      reuse: this.shadowReuse,
      penumbraTexels: this.penumbraTexels,
      minMapPx: this.shadowMinPx,
      polygonOffset: this.shadowState.polygonOffset as readonly [number, number],
      lightStepDeg: (this.shadowLightStepRad * 180) / Math.PI,
      lightStepTexels: this.lightStepTexels,
      lightStepHeightM: this.lightStepHeightM,
      lightFadeS: this.lightFadeS,
      ...(this.shadowKind ? { kind: this.shadowKind } : {}),
      ...(st ? { reachM: st.reachM, cascades: st.areas.length, firstReachM: st.firstReachM } : {}),
    };
  }

  /**
   * Light fade (`ShadowOptions.lightFadeS`): per shadow area the share of the map of the light direction before in
   * the frame drawn last, 1 in the frame of a step, 0 outside a fade. Empty in the mode `'single'`.
   */
  get shadowFade(): readonly number[] {
    return this.areaState ? this.areaState.lights.map((l) => l.fade) : [];
  }

  /** Whether a shadow area is in a light fade: the frames that follow still change the picture (`Engine` keeps drawing). */
  get shadowFading(): boolean {
    const st = this.areaState;
    if (st) for (const l of st.lights) if (l.fade > 0) return true;
    return false;
  }

  /**
   * The draw state this renderer sets before every layer of `pass` (the shadow pass adds `ShadowOptions.polygonOffset`).
   * A layer that draws several materials sets it again, under each material's own state, so that no material inherits
   * what the one before it changed (`StreamedWorld` does). The object and its polygon offset are frozen: copy before
   * changing.
   */
  passDrawState(pass: PassName): Readonly<Required<DrawState>> {
    return pass === 'shadow' ? this.shadowState : BASE_STATE;
  }
  /**
   * The direction toward the light the shadow map is drawn for in this frame (`ShadowOptions.lightStepDeg`): the
   * light's own without a step, else the held one while the light is within a step of it.
   */
  private shadowLightFor(toLight: Vec3): Vec3 {
    const step = this.shadowLightStepRad;
    if (!(step > 0)) return toLight;
    const h = this.shadowLight;
    if (this.shadowLightHeld) {
      const cx = toLight[1] * h[2] - toLight[2] * h[1];
      const cy = toLight[2] * h[0] - toLight[0] * h[2];
      const cz = toLight[0] * h[1] - toLight[1] * h[0];
      if (Math.atan2(Math.hypot(cx, cy, cz), dot(toLight, h)) < step) return h;
    }
    h[0] = toLight[0];
    h[1] = toLight[1];
    h[2] = toLight[2];
    this.shadowLightHeld = true;
    return h;
  }

  /**
   * The shift of the texel grid on the light's plane for the axes `frame` (see `grid`). `focus`: the point of the
   * world (world metres) that keeps its place on the grid when the axes have turned since the last call.
   */
  private gridShift(frame: OrthoFrame, focus: () => Vec3, g: GridShift = this.grid): { x: number; y: number } {
    const r = frame.right;
    const u = frame.up;
    if (g.set && r[0] === g.right[0] && r[1] === g.right[1] && r[2] === g.right[2] && u[0] === g.up[0] && u[1] === g.up[1] && u[2] === g.up[2]) return g;
    if (g.set) {
      const f = focus();
      g.x += dot(g.right, f) - dot(r, f);
      g.y += dot(g.up, f) - dot(u, f);
    }
    g.right[0] = r[0];
    g.right[1] = r[1];
    g.right[2] = r[2];
    g.up[0] = u[0];
    g.up[1] = u[1];
    g.up[2] = u[2];
    g.set = true;
    return g;
  }

  /** The focus of a view's footprint on the light's plane as a point of the world: the eye, or the middle of the footprint. */
  private focusOf(frame: OrthoFrame, eye: Vec3 | null, x: number, y: number, z: number): Vec3 {
    const wo = this.worldOrigin;
    if (eye) return [eye[0] + wo[0], eye[1] + wo[1], eye[2] + wo[2]];
    const { right, up, forward } = frame;
    return [right[0] * x + up[0] * y + forward[0] * z + wo[0], right[1] * x + up[1] * y + forward[1] * z + wo[1], right[2] * x + up[2] * y + forward[2] * z + wo[2]];
  }

  /**
   * Fits the light's orthographic projection to what the view sees: the projection of the visible volume (corner rays cut by
   * the bottom and top of the scene) onto the plane perpendicular to the light, clipped by the scene extent and snapped
   * to texels so shadows do not shimmer when panning.
   */
  private fitLight(view: View, bounds: SceneBounds, toLight: Vec3): { frame: OrthoFrame; cx: number; cy: number; cz: number; half: number; halfD: number } {
    const forward: Vec3 = [-toLight[0], -toLight[1], -toLight[2]];
    const right = normalize(cross(forward, [0, 1, 0]));
    const up = cross(right, forward);
    const frame: OrthoFrame = { right, up, forward };

    let vMinX = Infinity;
    let vMaxX = -Infinity;
    let vMinY = Infinity;
    let vMaxY = -Infinity;
    // A perspective corner ray starts at the eye: where it never reaches a plane (or reaches it behind the eye), it runs
    // on to the far end of the scene (or to `shadowDistanceM`). An orthographic corner ray is a line and is used both ways.
    const perspective = view.pixelGrowth > 0;
    const rays = view.cornerRays(this.rays);
    for (const ray of rays) {
      const reach = perspective ? Math.min(farthestCorner(ray.origin, bounds), this.shadowDistanceM) : 0;
      // In perspective the eye itself (the apex of the visible volume) counts too, as the third target with t = 0.
      for (let target = 0; target < (perspective ? 3 : 2); target++) {
        const yTarget = target === 0 ? bounds.min[1] : target === 1 ? bounds.max[1] : NaN;
        let t = (yTarget - ray.origin[1]) / ray.dir[1];
        if (perspective) t = Number.isNaN(yTarget) ? 0 : t >= 0 && t <= reach ? t : reach;
        const p: Vec3 = [ray.origin[0] + ray.dir[0] * t, perspective ? ray.origin[1] + ray.dir[1] * t : yTarget, ray.origin[2] + ray.dir[2] * t];
        const lx = dot(right, p);
        const ly = dot(up, p);
        vMinX = Math.min(vMinX, lx);
        vMaxX = Math.max(vMaxX, lx);
        vMinY = Math.min(vMinY, ly);
        vMaxY = Math.max(vMaxY, ly);
      }
    }
    let sMinX = Infinity;
    let sMaxX = -Infinity;
    let sMinY = Infinity;
    let sMaxY = -Infinity;
    let sMinZ = Infinity;
    let sMaxZ = -Infinity;
    for (let k = 0; k < 8; k++) {
      const p: Vec3 = [k & 1 ? bounds.max[0] : bounds.min[0], k & 2 ? bounds.max[1] : bounds.min[1], k & 4 ? bounds.max[2] : bounds.min[2]];
      const lx = dot(right, p);
      const ly = dot(up, p);
      const lz = dot(forward, p);
      sMinX = Math.min(sMinX, lx);
      sMaxX = Math.max(sMaxX, lx);
      sMinY = Math.min(sMinY, ly);
      sMaxY = Math.max(sMaxY, ly);
      sMinZ = Math.min(sMinZ, lz);
      sMaxZ = Math.max(sMaxZ, lz);
    }
    const minX = Math.max(vMinX, sMinX);
    const maxX = Math.min(vMaxX, sMaxX);
    const minY = Math.max(vMinY, sMinY);
    const maxY = Math.min(vMaxY, sMaxY);
    const span = Math.max(maxX - minX, maxY - minY, SHADOW_SIZE_STEP_M);
    let size = Math.ceil(span / SHADOW_SIZE_STEP_M) * SHADOW_SIZE_STEP_M + SHADOW_SIZE_STEP_M;
    if (perspective) {
      // The size is held while it fits (`SHADOW_SIZE_KEEP`): a view that turns keeps the size of its texels.
      const held = this.fitSizeM;
      if (held > 0 && size <= held && size >= held * SHADOW_SIZE_KEEP) size = held;
      else if (held > 0 && size > held) size = Math.ceil((size * (1 + SHADOW_SIZE_SPARE)) / SHADOW_SIZE_STEP_M) * SHADOW_SIZE_STEP_M;
      this.fitSizeM = size;
    }
    // Resolution: the penumbra should come out at a fixed number of texels, more is not needed.
    const wanted = Math.ceil(size / (this.shadowSoftnessM / this.penumbraTexels));
    this.shadowPx = Math.min(this.shadowMapSize, Math.max(this.shadowMinPx, wanted));
    const texel = size / this.shadowPx;
    this.shadowTexelM = texel;
    const wo = this.worldOrigin;
    const atZero = wo[0] === 0 && wo[1] === 0 && wo[2] === 0;
    const eye = perspective ? rays[0]!.origin : null;
    const grid = this.gridShift(frame, () => this.focusOf(frame, eye, (minX + maxX) / 2, (minY + maxY) / 2, (sMinZ + sMaxZ) / 2));
    const ox = (atZero ? 0 : dot(right, wo)) + grid.x;
    const oy = (atZero ? 0 : dot(up, wo)) + grid.y;
    const cx = Math.round(((minX + maxX) / 2 + ox) / texel) * texel - ox;
    const cy = Math.round(((minY + maxY) / 2 + oy) / texel) * texel - oy;
    return { frame, cx, cy, cz: (sMinZ + sMaxZ) / 2, half: size / 2, halfD: (sMaxZ - sMinZ) / 2 + 10 };
  }

  /**
   * What the view sees and what the scene spans, along the axes of a light frame (render space): the rectangle of the
   * light's plane the visible volume projects to, cut to the scene extent, the scene's range along the light, and the
   * eye of a perspective view. The visible volume is taken as in `fitLight`; `reachM` limits a perspective view.
   */
  private viewFootprint(view: View, bounds: SceneBounds, frame: OrthoFrame, reachM: number): { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number; eye: Vec3 | null } {
    const { right, up, forward } = frame;
    let vMinX = Infinity;
    let vMaxX = -Infinity;
    let vMinY = Infinity;
    let vMaxY = -Infinity;
    const perspective = view.pixelGrowth > 0;
    const rays = view.cornerRays(this.rays);
    for (const ray of rays) {
      const reach = perspective ? Math.min(farthestCorner(ray.origin, bounds), reachM) : 0;
      for (let target = 0; target < (perspective ? 3 : 2); target++) {
        const yTarget = target === 0 ? bounds.min[1] : target === 1 ? bounds.max[1] : NaN;
        let t = (yTarget - ray.origin[1]) / ray.dir[1];
        if (perspective) t = Number.isNaN(yTarget) ? 0 : t >= 0 && t <= reach ? t : reach;
        else if (!Number.isFinite(t)) continue;
        const p: Vec3 = [ray.origin[0] + ray.dir[0] * t, perspective ? ray.origin[1] + ray.dir[1] * t : yTarget, ray.origin[2] + ray.dir[2] * t];
        const lx = dot(right, p);
        const ly = dot(up, p);
        vMinX = Math.min(vMinX, lx);
        vMaxX = Math.max(vMaxX, lx);
        vMinY = Math.min(vMinY, ly);
        vMaxY = Math.max(vMaxY, ly);
      }
    }
    let sMinX = Infinity;
    let sMaxX = -Infinity;
    let sMinY = Infinity;
    let sMaxY = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let k = 0; k < 8; k++) {
      const p: Vec3 = [k & 1 ? bounds.max[0] : bounds.min[0], k & 2 ? bounds.max[1] : bounds.min[1], k & 4 ? bounds.max[2] : bounds.min[2]];
      const lx = dot(right, p);
      const ly = dot(up, p);
      const lz = dot(forward, p);
      sMinX = Math.min(sMinX, lx);
      sMaxX = Math.max(sMaxX, lx);
      sMinY = Math.min(sMinY, ly);
      sMaxY = Math.max(sMaxY, ly);
      minZ = Math.min(minZ, lz);
      maxZ = Math.max(maxZ, lz);
    }
    const eye: Vec3 | null = perspective ? [rays[0]!.origin[0], rays[0]!.origin[1], rays[0]!.origin[2]] : null;
    if (!(vMinX <= vMaxX) || !(vMinY <= vMaxY)) return { minX: sMinX, maxX: sMaxX, minY: sMinY, maxY: sMaxY, minZ, maxZ, eye };
    // A view that looks past the scene keeps its own rectangle: there is nothing to cut it to.
    const cut = Math.max(vMinX, sMinX) <= Math.min(vMaxX, sMaxX) && Math.max(vMinY, sMinY) <= Math.min(vMaxY, sMaxY);
    if (!cut) return { minX: vMinX, maxX: vMaxX, minY: vMinY, maxY: vMaxY, minZ, maxZ, eye };
    return { minX: Math.max(vMinX, sMinX), maxX: Math.min(vMaxX, sMaxX), minY: Math.max(vMinY, sMinY), maxY: Math.min(vMaxY, sMaxY), minZ, maxZ, eye };
  }

  /**
   * Shadow areas, first half of a frame: places every area around the focus of the view, decides what of the map
   * must be drawn and fills the areas' part of the Frame block. Positions on the block grid are counted from the
   * world origin (`worldOrigin`), so neither a moving render origin nor a pan shifts a texel against the world.
   */
  private planAreas(st: AreaState, view: View, bounds: SceneBounds, toLight: Vec3): AreaPlan {
    // The light's plane is laid by the direction as the cache key holds it (4 decimals), not by the exact one: a light
    // that drifts by less than the key resolves must not turn the plane under a map that is kept as it is.
    // Kept in numbers (`quantizeLightKey`, equal to `Number(x.toFixed(4))`) and compared with `Object.is`, which tells
    // the same as the text the key was before (−0.0000 differs from 0.0000 there too).
    const kx = quantizeLightKey(toLight[0]);
    const ky = quantizeLightKey(toLight[1]);
    const kz = quantizeLightKey(toLight[2]);
    let keyed: Vec3 | null = null;
    const wo = this.worldOrigin;
    // `invalidateShadows` (and a first or last dynamic layer): every area is drawn again.
    let all = this.shadowKey === '';
    for (const layer of this.layers) if (layer.shadowCasters !== 'dynamic' && layer.cullStale?.()) all = true;
    // How far the tip of a shadow moves per radian the light turns, metres (`lightStepTexels`).
    const stepTexels = this.lightStepTexels;
    let lever = 0;
    if (stepTexels > 0) {
      const c = this.upCenter();
      let sinH = toLight[1];
      if (c && view.pixelGrowth > 0) {
        const e = view.cornerRays(this.rays)[0]!.origin;
        const l = Math.hypot(e[0] - c[0], e[1] - c[1], e[2] - c[2]) || 1;
        sinH = (toLight[0] * (e[0] - c[0]) + toLight[1] * (e[1] - c[1]) + toLight[2] * (e[2] - c[2])) / l;
      }
      const sin = Math.max(Math.abs(sinH), 0.05);
      lever = this.lightStepHeightM / (sin * sin);
    }

    const n = st.areas.length;
    const draws: AreaPlan['draws'] = [];
    const dirty = this.dirtyBoxes;
    const t = st.tail;
    const mapPx = this.shadowMapSize;
    const o = n * 24;
    let anyRedraw = false;
    // The light fade: the time since the last frame, and whether a fade may start in this one.
    const fadeS = st.fade ? this.lightFadeS : 0;
    let passed = 0;
    if (fadeS > 0) {
      const now = this.fadeTimeS ?? performance.now() / 1000;
      passed = st.clock === null ? 0 : Math.max(0, now - st.clock);
      st.clock = now;
    } else st.clock = null;
    const noFade = this.fadeReset;
    this.fadeReset = false;
    for (let i = 0; i < n; i++) {
      const a = st.areas[i]!;
      const L = st.lights[i]!;
      // A fade that runs goes on by the time that passed; it ends at once when there is nothing to fade from.
      if (L.fade > 0) L.fade = fadeS > 0 && !noFade ? Math.max(0, L.fade - passed / fadeS) : 0;
      if (L.fade < 1e-6) L.fade = 0;
      // The area takes the light's direction at first, and then when the light has left its step. An area in a fade
      // does not follow: its step waits for the end of the fade.
      const first = !L.held;
      let follow = first;
      const LK = L.lightKey;
      const sameLight = L.lightKeyed && Object.is(kx, LK[0]) && Object.is(ky, LK[1]) && Object.is(kz, LK[2]);
      if (!follow && !sameLight && L.fade === 0) {
        const step = stepTexels > 0 ? (stepTexels * ((a.blockM * AREA_BLOCKS) / st.px)) / lever : this.shadowLightStepRad;
        if (step > 0) {
          const d = L.dir;
          const cx = toLight[1] * d[2] - toLight[2] * d[1];
          const cy = toLight[2] * d[0] - toLight[0] * d[2];
          const cz = toLight[0] * d[1] - toLight[1] * d[0];
          follow = Math.atan2(Math.hypot(cx, cy, cz), dot(toLight, d)) >= step;
        } else follow = true;
      }
      if (follow) {
        if (!first && fadeS > 0 && !noFade && a.blockM > 0) {
          // What the map holds of this area now is what the fade starts from (`drawAreas` copies it).
          const P = L.prev;
          P.frame = L.frame;
          P.gridX = L.grid.x;
          P.gridY = L.grid.y;
          P.area.blockM = a.blockM;
          P.area.bx = a.bx;
          P.area.by = a.by;
          P.area.startX = a.startX;
          P.area.startY = a.startY;
          P.zMin = L.zMin;
          P.zMax = L.zMax;
          L.fade = 1;
          L.fadeStart = true;
        }
        L.held = true;
        keyed ??= kx === 0 && ky === 0 && kz === 0 ? toLight : normalize([kx, ky, kz]);
        L.dir = [keyed[0], keyed[1], keyed[2]];
        LK[0] = kx;
        LK[1] = ky;
        LK[2] = kz;
        L.lightKeyed = true;
        L.frame = lightFrame(keyed);
      }
      const frame = L.frame;
      const fp = this.viewFootprint(view, bounds, frame, st.reachM);
      const grid = this.gridShift(frame, () => this.focusOf(frame, fp.eye, (fp.minX + fp.maxX) / 2, (fp.minY + fp.maxY) / 2, (fp.minZ + fp.maxZ) / 2), L.grid);
      const ox = dot(frame.right, wo) + grid.x;
      const oy = dot(frame.up, wo) + grid.y;
      const oz = dot(frame.forward, wo);
      // The depth range follows the scene extent in coarse steps, so that it rarely changes (a change redraws the map).
      const q = AREA_DEPTH_STEP_M;
      const zMin = Math.floor((fp.minZ + oz) / q) * q - 10;
      const zMax = Math.ceil((fp.maxZ + oz) / q) * q + 10;
      // The area's key: its light, `shadowKeyExtra` and depth range (compared as the text `light|extra|zMin,zMax` was).
      const KL = L.keyLight;
      const extra = this.shadowKeyExtra;
      const sameKey = L.keyed && Object.is(KL[0], LK[0]) && Object.is(KL[1], LK[1]) && Object.is(KL[2], LK[2]) && extra === L.keyExtra && sameNumber(zMin, L.keyZMin) && sameNumber(zMax, L.keyZMax);
      const redraw = all || !sameKey;
      KL[0] = LK[0];
      KL[1] = LK[1];
      KL[2] = LK[2];
      L.keyExtra = extra;
      L.keyZMin = zMin;
      L.keyZMax = zMax;
      L.keyed = L.lightKeyed;
      if (redraw) anyRedraw = true;

      // The focus (render space, in the light's plane) and the block size of the area.
      let fx = (fp.minX + fp.maxX) / 2;
      let fy = (fp.minY + fp.maxY) / 2;
      let blockM: number;
      if (st.mode === 'snapped') {
        // The finest map has the texel the softness asks for; from there the map grows with the view.
        const base = (st.px * (this.shadowSoftnessM / this.penumbraTexels)) / AREA_BLOCKS;
        const top = Math.max(0, Math.floor(2 * Math.log2(st.reachM / (base * AREA_REACH_BLOCKS))));
        const halfSpan = Math.max(fp.maxX - fp.minX, fp.maxY - fp.minY) / 2;
        const shown = 1 - AREA_BLEND_LAST;
        st.step = ladderStep(halfSpan, base, top, shown, redraw && st.step >= 0 ? -1 : st.step);
        blockM = base * 2 ** (st.step / 2);
        // A perspective view that sees more than the map holds keeps the map around the eye.
        if (fp.eye && halfSpan > blockM * AREA_REACH_BLOCKS * shown) {
          fx = dot(frame.right, fp.eye);
          fy = dot(frame.up, fp.eye);
        }
      } else {
        if (fp.eye) {
          fx = dot(frame.right, fp.eye);
          fy = dot(frame.up, fp.eye);
        }
        blockM = (st.firstReachM * (st.reachM / st.firstReachM) ** (i / (n - 1))) / AREA_REACH_BLOCKS;
      }

      let rects = followFocus(a, fx + ox, fy + oy, blockM, redraw, n === 1);
      // `reuse`: the blocks that the changed places cover are drawn again too, merged with the strips of the step.
      if (dirty.length > 0 && !redraw) rects = this.withDirtyBlocks(a, frame, rects, L.grid);
      if (rects.length > 0) draws.push({ area: i, rects });

      // The area's part of the Frame block, in the member order of `shadowAreaMembers`.
      const cz = (zMin + zMax) / 2 - oz;
      const halfD = (zMax - zMin) / 2;
      L.ox = ox;
      L.oy = oy;
      L.cz = cz;
      L.halfD = halfD;
      L.zMin = zMin;
      L.zMax = zMax;
      const size = a.blockM * AREA_BLOCKS;
      const m = orthoMatrix(frame, a.bx * a.blockM + size / 2 - ox, a.by * a.blockM + size / 2 - oy, cz, size / 2, size / 2, halfD, this.areaMatrix);
      if (i === 0) {
        this.areaSample.set(m);
        this.lightSample = this.areaSample;
      }
      toUnitRange(m);
      t.set(m, i * 16);
      const texel = size / st.px;
      const soft = Math.min(Math.max(0.6, (this.shadowSoftnessM / texel - 1) / 3), 1.3);
      const partX = n === 1 ? 0 : (i % 2) * st.px;
      const partY = n === 1 ? 0 : Math.floor(i / 2) * st.px;
      set4(t, n * 16 + i * 4, (partX + a.startX * st.blockPx) / mapPx, (partY + a.startY * st.blockPx) / mapPx, st.px / mapPx, soft / mapPx);
      const reach = a.blockM * AREA_REACH_BLOCKS;
      const blend = (i === n - 1 ? AREA_BLEND_LAST : AREA_BLEND) * reach;
      set4(t, n * 20 + i * 4, reach, 1 / blend, texel, L.fade);
      if (L.fade > 0) {
        // The area as the map before holds it: its own plane, place and depth range, under the render origin of now.
        const P = L.prev;
        const b = P.area;
        P.ox = dot(P.frame.right, wo) + P.gridX;
        P.oy = dot(P.frame.up, wo) + P.gridY;
        P.cz = (P.zMin + P.zMax) / 2 - dot(P.frame.forward, wo);
        P.halfD = (P.zMax - P.zMin) / 2;
        const sizeB = b.blockM * AREA_BLOCKS;
        const mb = orthoMatrix(P.frame, b.bx * b.blockM + sizeB / 2 - P.ox, b.by * b.blockM + sizeB / 2 - P.oy, P.cz, sizeB / 2, sizeB / 2, P.halfD, this.areaMatrix);
        toUnitRange(mb);
        const softB = Math.min(Math.max(0.6, (this.shadowSoftnessM / (sizeB / st.px) - 1) / 3), 1.3);
        t.set(mb, o + 20 + i * 16);
        set4(t, o + 20 + n * 16 + i * 4, (partX + b.startX * st.blockPx) / mapPx, (partY + b.startY * st.blockPx) / mapPx, st.px / mapPx, softB / mapPx);
      }
      if (i === 0) {
        this.shadowTexelM = texel;
        // Which area answers for a point is decided on the first area's plane (the planes differ by less than a step).
        set4(t, o, fx, fy, 0, 0);
        set4(t, o + 4, frame.right[0], frame.right[1], frame.right[2], 0);
        set4(t, o + 8, frame.up[0], frame.up[1], frame.up[2], 0);
      }
    }
    dirty.length = 0;
    let texels = 0;
    for (const d of draws) for (const r of d.rects) texels += (r.x1 - r.x0) * (r.y1 - r.y0) * st.blockPx * st.blockPx;
    const h = this.shadowHorizon;
    if (h) {
      set4(t, o + 12, (wo[0] - h.originX) / h.sizeX, (wo[2] - h.originZ) / h.sizeZ, 1 / h.sizeX, 1 / h.sizeZ);
      set4(t, o + 16, h.baseY - wo[1], h.rangeM, 1 / Math.max(h.blendM ?? 2, 1e-3), 1);
    } else t.fill(0, o + 12, o + 20);
    this.shadowPx = mapPx;
    const viewKey = view.key();
    return { draws, viewStale: anyRedraw || draws.length > 0 || viewKey !== st.viewKey, key: 'areas', viewKey, texels };
  }

  /** The rectangles of an area to draw: those of its step and the blocks the boxes of `invalidateShadowsIn` touch. */
  private withDirtyBlocks(a: ShadowArea, frame: OrthoFrame, rects: AreaRect[], grid: GridShift): AreaRect[] {
    const N = AREA_BLOCKS;
    const mask = new Uint8Array(N * N);
    for (const r of rects) markRect(mask, N, r);
    if (marked(mask) === N * N) return rects;
    const d = this.dirtyBoxes;
    let fresh = 0;
    for (let i = 0; i < d.length; i += 6) fresh += markBox(mask, N, frame, a.bx * a.blockM - grid.x, a.by * a.blockM - grid.y, a.blockM, [d[i]!, d[i + 1]!, d[i + 2]!], [d[i + 3]!, d[i + 4]!, d[i + 5]!]);
    if (fresh === 0) return rects;
    const out: AreaRect[] = [];
    for (const g of maskRects(mask, N)) out.push(...areaBlockRects(g.x0, g.x1, g.y0, g.y1, a));
    return out;
  }

  /**
   * Mode `'single'` with `reuse`, first half of a frame: keeps the square or fits a new one (`whole`), makes its
   * matrices when it or the world origin changed, and lays the boxes of `invalidateShadowsIn` onto its grid
   * (`rects`, texel rectangles of the parts to draw).
   */
  private planKept(k: KeptSingle, view: View, bounds: SceneBounds, toLight: Vec3, stale: boolean): { whole: boolean; rects: readonly number[] } {
    const lightKey = `${Math.round(toLight[0] * 1e4)},${Math.round(toLight[1] * 1e4)},${Math.round(toLight[2] * 1e4)}`;
    const q = [Math.round(toLight[0] * 1e4) / 1e4, Math.round(toLight[1] * 1e4) / 1e4, Math.round(toLight[2] * 1e4) / 1e4] as const;
    const frame = lightKey === k.lightKey && k.valid ? k.frame : lightFrame(q[0] === 0 && q[1] === 0 && q[2] === 0 ? toLight : normalize([q[0], q[1], q[2]]));
    const wo = this.worldOrigin;
    const fp = this.viewFootprint(view, bounds, frame, this.shadowDistanceM);
    const grid = this.gridShift(frame, () => this.focusOf(frame, fp.eye, (fp.minX + fp.maxX) / 2, (fp.minY + fp.maxY) / 2, (fp.minZ + fp.maxZ) / 2));
    const ox = dot(frame.right, wo) + grid.x;
    const oy = dot(frame.up, wo) + grid.y;
    const oz = dot(frame.forward, wo);
    const minX = fp.minX + ox;
    const maxX = fp.maxX + ox;
    const minY = fp.minY + oy;
    const maxY = fp.maxY + oy;
    const step = keptStep(Math.max(maxX - minX, maxY - minY));
    let whole =
      stale ||
      !k.valid ||
      lightKey !== k.lightKey ||
      this.shadowKeyExtra !== k.extra ||
      step > k.step ||
      step + KEPT_COARSER_STEPS < k.step ||
      minX < k.x0 ||
      maxX > k.x0 + k.size ||
      minY < k.y0 ||
      maxY > k.y0 + k.size ||
      fp.minZ + oz < k.zMin ||
      fp.maxZ + oz > k.zMax;
    const fresh = whole;
    if (whole) {
      const size = keptSize(step);
      const px = Math.min(this.shadowMapSize, Math.max(this.shadowMinPx, Math.ceil(size / (this.shadowSoftnessM / this.penumbraTexels))));
      const texel = size / px;
      k.valid = true;
      k.lightKey = lightKey;
      k.extra = this.shadowKeyExtra;
      k.frame = frame;
      k.step = step;
      k.size = size;
      k.px = px;
      k.texel = texel;
      // On the world's texel grid, so a new fit does not shift the texels of a world that stays.
      k.x0 = Math.round(((minX + maxX) / 2 - size / 2) / texel) * texel;
      k.y0 = Math.round(((minY + maxY) / 2 - size / 2) / texel) * texel;
      const zq = KEPT_DEPTH_STEP_M;
      k.zMin = Math.floor((fp.minZ + oz) / zq) * zq - zq;
      k.zMax = Math.ceil((fp.maxZ + oz) / zq) * zq + zq;
    }
    if (fresh || k.origin[0] !== wo[0] || k.origin[1] !== wo[1] || k.origin[2] !== wo[2]) {
      k.origin = [wo[0], wo[1], wo[2]];
      const half = k.size / 2;
      const cx = k.x0 + half - ox;
      const cy = k.y0 + half - oy;
      const cz = (k.zMin + k.zMax) / 2 - oz;
      const halfD = (k.zMax - k.zMin) / 2;
      this.lightRender = orthoMatrix(k.frame, cx, cy, cz, half, half, halfD, this.singleRender);
      this.shadowPx = k.px;
      this.shadowTexelM = k.texel;
      const sq = this.shadowPx / this.shadowMapSize;
      const smp = this.singleSample;
      smp.set(this.lightRender);
      for (let col = 0; col < 16; col += 4) {
        smp[col] = smp[col]! * sq;
        smp[col + 1] = smp[col + 1]! * sq;
      }
      smp[12] = smp[12]! + (sq - 1);
      smp[13] = smp[13]! + (sq - 1);
      this.lightSample = smp;
      this.lightFit = { frame: k.frame, cx, cy, half };
      this.lightVolume = { kind: 'box', axes: k.frame, cx, cy, halfW: half, halfH: half };
    }
    const rects = k.rects;
    rects.length = 0;
    const d = this.dirtyBoxes;
    if (!whole && d.length > 0) {
      // Cells of whole texels; the last row and column may be cut by the edge of the square.
      const cell = Math.ceil(k.px / KEPT_TILES);
      const n = Math.ceil(k.px / cell);
      const mask = k.mask;
      mask.fill(0);
      for (let i = 0; i < d.length; i += 6) markBox(mask, n, k.frame, k.x0 - this.grid.x, k.y0 - this.grid.y, cell * k.texel, [d[i]!, d[i + 1]!, d[i + 2]!], [d[i + 3]!, d[i + 4]!, d[i + 5]!]);
      if (marked(mask) > KEPT_WHOLE_SHARE * n * n) whole = true;
      else {
        for (const g of maskRects(mask, n)) {
          const x = g.x0 * cell;
          const y = g.y0 * cell;
          rects.push(x, y, Math.min(k.px, g.x1 * cell) - x, Math.min(k.px, g.y1 * cell) - y);
        }
      }
    }
    d.length = 0;
    return { whole, rects };
  }

  /**
   * Mode `'single'` with `reuse`: draws the parts of the kept map that changed into the bound target, each with the
   * casters the light's volume over it selects (`casters`: every layer, or the static ones over a kept static map).
   * Returns the texels drawn.
   */
  private drawKeptParts(k: KeptSingle, rects: readonly number[], view: View, stats: { tris: number; calls: number }, casters: 'all' | 'static'): number {
    const device = this.device;
    const wo = this.worldOrigin;
    const ox = dot(k.frame.right, wo);
    const oy = dot(k.frame.up, wo);
    const oz = dot(k.frame.forward, wo);
    const cz = (k.zMin + k.zMax) / 2 - oz;
    const halfD = (k.zMax - k.zMin) / 2;
    let texels = 0;
    for (let i = 0; i < rects.length; i += 4) {
      const x = rects[i]!;
      const y = rects[i + 1]!;
      const w = rects[i + 2]!;
      const h = rects[i + 3]!;
      const halfW = (w * k.texel) / 2;
      const halfH = (h * k.texel) / 2;
      const cx = k.x0 + x * k.texel + halfW - ox;
      const cy = k.y0 + y * k.texel + halfH - oy;
      this.lightRender = orthoMatrix(k.frame, cx, cy, cz, halfW, halfH, halfD, k.part);
      const volume: CullVolume = { kind: 'box', axes: k.frame, cx, cy, halfW, halfH };
      for (const layer of this.layers) if (casters === 'all' || layer.shadowCasters !== 'dynamic') layer.cull?.(volume, 'shadow', view);
      device.clearDepthRect(x, y, w, h);
      device.viewport(x, y, w, h);
      this.drawPass('shadow', view, stats, casters);
      texels += w * h;
    }
    // The dynamic casters (and the frame's sampling) use the whole square again.
    this.lightRender = this.singleRender;
    return texels;
  }

  /**
   * Shadow areas, second half of a frame: draws the planned rectangles into the map (each with the casters the
   * light's volume over that rectangle selects), then lets the layers select for the view again.
   * With dynamic layers (`split`) the rectangles hold the static casters alone and go into a map that is kept; the
   * sampled map is that map's copy with the dynamic casters drawn over every area, made again in a frame that drew
   * a rectangle or whose dynamic casters changed (`dynamicDirty`). Returns the number of rectangles drawn.
   */
  private drawAreas(st: AreaState, plan: AreaPlan, view: View, stats: { tris: number; calls: number }, split: boolean, dynamicDirty: boolean, dynamic: { tris: number; calls: number }): number {
    const device = this.device;
    const n = st.areas.length;
    let drawn = 0;
    const target = split ? (this.staticShadow ??= device.depthTarget(this.shadowMapSize)) : this.shadowTarget;
    // A fade that starts: what the map holds of the area goes into the map before, ahead of the area's new draw.
    let fades = 0;
    for (let i = 0; i < n; i++) {
      const L = st.lights[i]!;
      if (L.fade > 0) fades++;
      if (!L.fadeStart) continue;
      L.fadeStart = false;
      const x = n === 1 ? 0 : (i % 2) * st.px;
      const y = n === 1 ? 0 : Math.floor(i / 2) * st.px;
      device.copyDepthRect(this.shadowTarget, (this.prevShadow ??= device.depthTarget(this.shadowMapSize, n === 1)), x, y, st.px, st.px);
      if (split) device.copyDepthRect(target, (this.prevStatic ??= device.depthTarget(this.shadowMapSize)), x, y, st.px, st.px);
    }
    if (plan.draws.length > 0) device.target(target);
    const statics = split || !this.mapDynamic;
    for (const d of plan.draws) {
      const a = st.areas[d.area]!;
      const L = st.lights[d.area]!;
      const partX = n === 1 ? 0 : (d.area % 2) * st.px;
      const partY = n === 1 ? 0 : Math.floor(d.area / 2) * st.px;
      for (const r of d.rects) {
        const halfW = ((r.x1 - r.x0) * a.blockM) / 2;
        const halfH = ((r.y1 - r.y0) * a.blockM) / 2;
        const cx = (a.bx + r.x0) * a.blockM + halfW - L.ox;
        const cy = (a.by + r.y0) * a.blockM + halfH - L.oy;
        this.lightRender = orthoMatrix(L.frame, cx, cy, L.cz, halfW, halfH, L.halfD);
        const volume: CullVolume = { kind: 'box', axes: L.frame, cx, cy, halfW, halfH };
        for (const layer of this.layers) if (!statics || layer.shadowCasters !== 'dynamic') layer.cull?.(volume, 'shadow', view);
        const x = partX + r.tx * st.blockPx;
        const y = partY + r.ty * st.blockPx;
        const w = (r.x1 - r.x0) * st.blockPx;
        const hgt = (r.y1 - r.y0) * st.blockPx;
        device.clearDepthRect(x, y, w, hgt);
        device.viewport(x, y, w, hgt);
        this.drawPass('shadow', view, stats, statics ? 'static' : 'all');
        drawn++;
      }
    }
    let dynamicDrawn = false;
    if (split && (drawn > 0 || dynamicDirty)) {
      // The sampled map: the kept static depth, then the dynamic casters over every area.
      device.target(this.shadowTarget);
      device.copyDepth(target, this.shadowTarget, this.shadowMapSize);
      for (let i = 0; i < n; i++) {
        const L = st.lights[i]!;
        this.drawDynamicOver(st, i, st.areas[i]!, L.frame, L.ox, L.oy, L.cz, L.halfD, view, dynamic);
      }
      // The areas in a fade: the dynamic casters of now over the static ones of the map before too, each with that
      // map's own plane, so that a moving caster has its one shadow in both maps and leaves no trace in the blend.
      const before = this.prevShadow;
      const beforeStatic = this.prevStatic;
      if (fades > 0 && dynamicDirty && before && beforeStatic) {
        device.target(before);
        for (let i = 0; i < n; i++) {
          const L = st.lights[i]!;
          if (!(L.fade > 0)) continue;
          const P = L.prev;
          device.copyDepthRect(beforeStatic, before, n === 1 ? 0 : (i % 2) * st.px, n === 1 ? 0 : Math.floor(i / 2) * st.px, st.px, st.px);
          this.drawDynamicOver(st, i, P.area, P.frame, P.ox, P.oy, P.cz, P.halfD, view, dynamic);
        }
      }
      stats.tris += dynamic.tris;
      stats.calls += dynamic.calls;
      dynamicDrawn = true;
    }
    this.shadowKey = plan.key;
    if (plan.viewStale) {
      const viewVolume = view.cullVolume();
      let visible = 0;
      for (const layer of this.layers) visible += layer.cull?.(viewVolume, 'view', view) ?? 0;
      this.instancesVisible = visible;
      st.viewKey = plan.viewKey;
    } else if (dynamicDrawn) {
      // The dynamic layers were culled for the light: they select for the view again (the static ones kept theirs).
      const viewVolume = view.cullVolume();
      for (const layer of this.layers) if (layer.shadowCasters === 'dynamic') layer.cull?.(viewVolume, 'view', view);
    }
    return drawn + (dynamicDrawn ? 1 : 0);
  }

  /**
   * The dynamic casters over one whole area of the bound map: the area as it lies (`a`) on the plane `frame`, with
   * the render origin along the plane (`ox`, `oy`) and the depth range (`cz`, `halfD`) of this frame.
   */
  private drawDynamicOver(st: AreaState, i: number, a: ShadowArea, frame: OrthoFrame, ox: number, oy: number, cz: number, halfD: number, view: View, dynamic: { tris: number; calls: number }): void {
    const device = this.device;
    const n = st.areas.length;
    const partX = n === 1 ? 0 : (i % 2) * st.px;
    const partY = n === 1 ? 0 : Math.floor(i / 2) * st.px;
    for (const r of areaBlockRects(0, AREA_BLOCKS, 0, AREA_BLOCKS, a)) {
      const halfW = ((r.x1 - r.x0) * a.blockM) / 2;
      const halfH = ((r.y1 - r.y0) * a.blockM) / 2;
      const cx = (a.bx + r.x0) * a.blockM + halfW - ox;
      const cy = (a.by + r.y0) * a.blockM + halfH - oy;
      this.lightRender = orthoMatrix(frame, cx, cy, cz, halfW, halfH, halfD);
      const volume: CullVolume = { kind: 'box', axes: frame, cx, cy, halfW, halfH };
      for (const layer of this.layers) if (layer.shadowCasters === 'dynamic') layer.cull?.(volume, 'shadow', view);
      device.viewport(partX + r.tx * st.blockPx, partY + r.ty * st.blockPx, (r.x1 - r.x0) * st.blockPx, (r.y1 - r.y0) * st.blockPx);
      this.drawPass('shadow', view, dynamic, 'dynamic');
    }
  }

  /**
   * Draws one pass of every layer. `casters` (shadow pass only) limits it to the layers with that `shadowCasters`
   * (unset counts as `'static'`); `'all'` draws every layer.
   */
  private drawPass(pass: PassName, view: View, stats: { tris: number; calls: number }, casters: 'all' | 'static' | 'dynamic' = 'all'): void {
    const device = this.device;
    const base = this.passDrawState(pass);
    // Kinds without a map: the pass that clears it draws no caster.
    if (pass === 'shadow' && this.noShadowMap) return;
    const ctx = this.ctx;
    ctx.pass = pass;
    ctx.view = view;
    ctx.lightRender = this.lightRender;
    this.counting = stats;
    const probe = this.probe;
    for (const layer of this.layers) {
      if (casters !== 'all' && (layer.shadowCasters === 'dynamic') !== (casters === 'dynamic')) continue;
      if (probe) {
        this.drawProbed(probe, layer, ctx, base, stats);
        continue;
      }
      device.setState(base);
      const held = device.heldIntact();
      layer.draw(ctx);
      if (held !== 0) this.checkHeld(layer, held);
    }
    device.setState(base);
  }

  /**
   * After a layer's `prepare` or `draw`: the held units that held their texture before the call (`before`, from
   * `Device.heldIntact`) and do not now are reported and bound again (`heldUnits`).
   */
  private checkHeld(layer: Layer, before: number): void {
    const broken = before & ~this.device.heldIntact();
    if (broken === 0) return;
    const name = layer.name ?? (layer as { constructor?: { name?: string } }).constructor?.name ?? 'a layer';
    let first = '';
    for (let unit = 0; unit < 32; unit++) {
      if (!(broken & (1 << unit))) continue;
      const message = heldClashMessage(name, unit);
      first ||= message;
      if (this.heldClashes.some((c) => c.layer === name && c.unit === unit)) continue;
      this.heldClashes.push({ layer: name, unit });
      if (this.heldUnits !== 'throw') console.warn(message);
    }
    this.device.restoreHeld(broken);
    if (this.heldUnits === 'throw') throw new Error(first);
  }

  /** `drawPass` for one layer while a probe is set: may leave the layer out, reports what it counted. */
  private drawProbed(probe: RenderProbe, layer: Layer, ctx: DrawContext, base: Required<DrawState>, stats: { tris: number; calls: number }): void {
    if (probe.draws && !probe.draws(layer, ctx.pass)) return;
    const tris = stats.tris;
    const calls = stats.calls;
    this.device.setState(base);
    const held = this.device.heldIntact();
    layer.draw(ctx);
    if (held !== 0) this.checkHeld(layer, held);
    probe.drawn?.(layer, ctx.pass, stats.tris - tris, stats.calls - calls);
  }

  /**
   * Changes the settings of bloom (fields left out keep their value). Returns true when something changed, so the
   * frame should be drawn again. Without bloom (`RendererOptions.bloom` unset) it does nothing and returns false.
   */
  setBloom(o: BloomOptions): boolean {
    return this.bloom?.set(o) ?? false;
  }

  /** The pass that draws the finished picture to the canvas, or null for the plain copy. */
  get presentPass(): PresentPass | null {
    return this.shownBy;
  }

  /**
   * Shows the frames from the next one on through `pass`, or as they are with null. Returns whether that changed
   * something, so the frame should be drawn again. A renderer made without `RendererOptions.present` draws its main
   * target offscreen from here on; its canvas was made for drawing into and keeps antialiasing and depth it no longer
   * needs, so give the option where a pass will be used. The pass stays the caller's to dispose.
   */
  setPresentPass(pass: PresentPass | null): boolean {
    if (pass === this.shownBy) return false;
    if (pass) this.device.setReadableDepth(true);
    this.shownBy = pass;
    return true;
  }

  /**
   * Takes the present pass out and disposes the one `RendererOptions.present` made (`Engine.dispose` calls it). Frames
   * drawn afterwards are shown without a pass.
   */
  disposePresentPass(): void {
    this.shownBy = null;
    if (this.presentDisposed) return;
    this.presentDisposed = true;
    this.madePresent?.dispose?.();
  }

  /** Shows the frame: through bloom, then the present pass, where they are on (not for the `data` pass). */
  private present(view: View): void {
    if (this.mode !== 'color') {
      this.bloom?.skip();
      this.device.present();
      return;
    }
    const pass = this.shownBy ?? undefined;
    pass?.setProjection?.(this.sceneBounds ? this.proj : null);
    if (this.bloom) this.bloom.present(view, pass);
    else this.device.present(pass);
  }

  /** Renders one frame. Called synchronously, independent of the browser's timer. */
  render(view: View): FrameStats {
    const device = this.device;
    // Without a graphics context there is nothing to draw into; the frame after its restore draws everything again.
    if (device.lost) return this.lastStats;
    const t0 = performance.now();
    // Every hold is the frame's own: the holders hold their units again in this frame.
    device.releaseHeld();
    const hooks = this.frameHooks;
    try {
      for (this.hookAt = 0; this.hookAt < hooks.length; this.hookAt++) hooks[this.hookAt]!(view);
    } finally {
      this.hookAt = -1;
    }
    const bounds = this.sceneBounds;
    const bg = this.background;
    // Code outside the device (texture bakes) may have changed the context state since the last frame.
    device.setState(BASE_STATE, true);
    if (!bounds) {
      if (!this.boundsGiven && !this.boundsWarned && this.layers.length > 0) {
        this.boundsWarned = true;
        console.warn('Renderer: the scene bounds were never set, so the frame shows only the background; set renderer.bounds (or createEngine({ bounds }))');
      }
      device.target(null);
      device.viewport(0, 0, view.width, view.height);
      device.clear(bg, true);
      this.present(view);
      return this.lastStats;
    }

    const toLight = this.lightDirection;
    const mapSize = this.shadowMapSize;
    const sceneCenter = this.sceneCenter;
    sceneCenter[0] = (bounds.min[0] + bounds.max[0]) / 2;
    sceneCenter[1] = (bounds.min[1] + bounds.max[1]) / 2;
    sceneCenter[2] = (bounds.min[2] + bounds.max[2]) / 2;
    const radius = Math.hypot(bounds.max[0] - bounds.min[0], bounds.max[1] - bounds.min[1], bounds.max[2] - bounds.min[2]) / 2;
    // Standard depth: the view's own matrix, untouched. Reversed and logarithmic depth: see `depthViewProj`.
    const proj = depthViewProj(view, this.depthMode, sceneCenter, radius + 10, this.depthNearM, this.proj);
    const viewProj = proj.viewProj;

    // Layers whose casters move: asked once per frame whether their shadow changed (and whether their culled sets
    // are out of date). Without such layers nothing here is asked and the frame is exactly as before.
    let hasDynamic = false;
    let dynamicDirty = false;
    for (const layer of this.layers) {
      // Kinds without a map, and `'static'`, which leaves the dynamic layers out of its map: none is asked.
      if (layer.shadowCasters !== 'dynamic' || this.noShadowMap || !this.mapDynamic) continue;
      hasDynamic = true;
      if (layer.shadowDirty?.()) dynamicDirty = true;
      if (layer.cullStale?.()) dynamicDirty = true;
    }

    // The shadow modes with areas plan their own updates; the single fitted map below is then skipped. With dynamic
    // layers they keep a map of the static casters, as the single map does: the first dynamic layer coming (that map
    // is still empty) and the last one going (the sampled map still holds its casters) draw everything again.
    const areaState = this.areaState;
    if (areaState && hasDynamic !== this.hadDynamic) {
      this.shadowKey = '';
      // The map before was made with other casters than the maps of now.
      this.fadeReset = true;
    }
    // `reuse`: places named by `invalidateShadowsIn` changed what the layers hold. Their shadow may touch no part of the
    // map (a cell beyond the shadows' reach), but the layers select for the view again in any case, or the colour pass
    // would draw the list from before the change (a cell that arrived missing, one that left still drawn).
    const named = this.dirtyBoxes.length > 0;
    // The direction the shadow map is drawn for: the light's, or one held in steps (`ShadowOptions.lightStepDeg`).
    const shadowLight = this.shadowLightFor(toLight);
    // The areas follow the light each by itself (`planAreas`).
    const plan = areaState ? this.planAreas(areaState, view, bounds, toLight) : null;
    if (plan && named) plan.viewStale = true;
    // Shadows depend on the view, the light direction and whatever the owner adds. Animation time is not in the key.
    // A kept map (`reuse`) does not depend on the view key: it is checked against the view's footprint instead.
    const kept = this.kept;
    let shadowStale = !plan && (kept ? !this.singleKeyValid : !this.singleKeyHolds(view, shadowLight));
    if (!plan && !shadowStale) for (const layer of this.layers) if (layer.shadowCasters !== 'dynamic' && layer.cullStale?.()) shadowStale = true;
    // The first dynamic layer (the kept static map is still empty) and the last one gone (the sampled map still
    // holds its casters) both need a whole new map.
    if (!plan && hasDynamic !== this.hadDynamic) shadowStale = true;
    this.hadDynamic = hasDynamic;
    // Without a map (`kind` `'off'`, `'blob'`): one fit whose pass draws no caster clears the map, then nothing.
    // The layers still select for the view, whenever it moved or one of their lists changed.
    let selectAgain = named;
    if (this.noShadowMap) {
      for (const layer of this.layers) if (layer.cullStale?.()) selectAgain = true;
      shadowStale = !this.noShadowMapCleared;
      this.noShadowMapCleared = true;
    }
    let keptRects: readonly number[] | null = null;
    if (kept) {
      const k = this.planKept(kept, view, bounds, shadowLight, shadowStale);
      shadowStale = k.whole;
      keptRects = k.rects;
    } else if (shadowStale) {
      const fit = this.fitLight(view, bounds, shadowLight);
      this.lightRender = orthoMatrix(fit.frame, fit.cx, fit.cy, fit.cz, fit.half, fit.half, fit.halfD, this.singleRender);
      // Reading matrix: the same projection, just squeezed into the used part of the texture.
      const k = this.shadowPx / mapSize;
      const s = this.singleSample;
      s.set(this.lightRender);
      for (let col = 0; col < 16; col += 4) {
        s[col] = s[col]! * k;
        s[col + 1] = s[col + 1]! * k;
      }
      s[12] = s[12]! + (k - 1);
      s[13] = s[13]! + (k - 1);
      this.lightSample = s;
      this.lightFit = fit;
      this.lightVolume = { kind: 'box', axes: fit.frame, cx: fit.cx, cy: fit.cy, halfW: fit.half, halfH: fit.half };
    }

    // Frame block, in the member order of `shaderHeader`.
    const f = this.frameData;
    const cam = view.axes(this.camAxes);
    f.set(viewProj, 0);
    f.set(this.lightSample, 16);
    f[32] = toLight[0];
    f[33] = toLight[1];
    f[34] = toLight[2];
    f[35] = this.shadowPx / mapSize;
    f.set(this.frameSlots.afterLight, 36);
    let o = 36 + this.frameSlots.afterLight.length;
    const softTexels = Math.max(0.6, (this.shadowSoftnessM / this.shadowTexelM - 1) / 3);
    putVec4(f, o, view.metresPerPixel, this.shadowTexelM, Math.min(softTexels, 1.3), 1 / mapSize);
    putVec4(f, o + 4, cam.right[0], cam.right[1], cam.right[2], view.pixelGrowth);
    putVec4(f, o + 8, cam.up[0], cam.up[1], cam.up[2], proj.logScale);
    putVec4(f, o + 12, cam.forward[0], cam.forward[1], cam.forward[2], view.refDepth);
    o += 16;
    f.set(this.frameSlots.afterView, o);
    if (areaState) f.set(areaState.tail, o + this.frameSlots.afterView.length);
    // Local up: the last member, the centre in render space (a difference of doubles) and the base radius.
    const ru = this.radialUp;
    if (ru) {
      const wo = this.worldOrigin;
      putVec4(f, f.length - LOCAL_UP_FLOATS, ru.center[0] - wo[0], ru.center[1] - wo[1], ru.center[2] - wo[2], ru.radiusM);
    }
    this.frameBlock.update(f);
    // Layers draw their own targets now, with the block of this frame and before any pass has begun.
    const probe = this.probe;
    for (const layer of this.layers) {
      if (!layer.prepare || (probe?.draws && !probe.draws(layer, 'prepare'))) continue;
      const held = device.heldIntact();
      layer.prepare(device, view);
      if (held !== 0) this.checkHeld(layer, held);
    }
    // A layer that filled a target changed the draw state; the clears below need the depth mask of the base state.
    device.setState(BASE_STATE);

    const shadow = this.countShadow;
    const dynamic = this.countDynamic;
    shadow.tris = shadow.calls = 0;
    dynamic.tris = dynamic.calls = 0;
    let shadowUpdates = 0;
    let shadowTexels = 0;
    let shadowFades = 0;
    const lightVolume = this.lightVolume;
    const parts = keptRects && keptRects.length > 0 && !shadowStale ? keptRects : null;
    if (!plan && this.lightFit && lightVolume && (shadowStale || parts || (hasDynamic && dynamicDirty))) {
      // A refit culls and draws everything; a frame where only dynamic casters changed touches only those layers.
      const all = shadowStale;
      if (all) shadowTexels = this.shadowPx * this.shadowPx;
      // Whatever casts shadows into the image may stand outside it, so the light's volume selects for the shadow pass.
      for (const layer of this.layers) if (all || layer.shadowCasters === 'dynamic') layer.cull?.(lightVolume, 'shadow', view);
      if (!hasDynamic) {
        device.target(this.shadowTarget);
        if (parts && kept) shadowTexels = this.drawKeptParts(kept, parts, view, shadow, 'all');
        else {
          device.viewport(0, 0, mapSize, mapSize);
          device.clear(null, true);
          device.viewport(0, 0, this.shadowPx, this.shadowPx);
          this.drawPass('shadow', view, shadow);
        }
      } else {
        const keptStatic = (this.staticShadow ??= device.depthTarget(mapSize));
        if (all) {
          // The static casters alone, into the map that is kept.
          device.target(keptStatic);
          device.viewport(0, 0, mapSize, mapSize);
          device.clear(null, true);
          device.viewport(0, 0, this.shadowPx, this.shadowPx);
          this.drawPass('shadow', view, shadow, 'static');
        } else if (parts && kept) {
          // The changed parts of the static map that is kept.
          device.target(keptStatic);
          shadowTexels = this.drawKeptParts(kept, parts, view, shadow, 'static');
        }
        // The sampled map: the kept static depth, then the dynamic casters over it.
        device.target(this.shadowTarget);
        if (all) {
          device.viewport(0, 0, mapSize, mapSize);
          device.clear(null, true);
        }
        device.copyDepth(keptStatic, this.shadowTarget, this.shadowPx);
        device.viewport(0, 0, this.shadowPx, this.shadowPx);
        this.drawPass('shadow', view, dynamic, 'dynamic');
        shadow.tris += dynamic.tris;
        shadow.calls += dynamic.calls;
      }
      if (all) this.keepSingleKey(view, shadowLight);
      // For the passes that follow only what is actually in the image.
      const key = view.key();
      const viewMoved = !this.viewVolume || key !== this.viewVolumeKey;
      if (all || viewMoved || !this.viewVolume) {
        this.viewVolume = view.cullVolume();
        this.viewVolumeKey = key;
      }
      const viewVolume = this.viewVolume;
      let staticVisible = 0;
      let dynamicVisible = 0;
      // Kept parts culled the static layers for the shadow pass, so they select for the view again too.
      // A kept map may also be kept while the view moves.
      const again = all || parts !== null || (kept !== null && viewMoved) || named;
      for (const layer of this.layers) {
        if (layer.shadowCasters === 'dynamic') dynamicVisible += layer.cull?.(viewVolume, 'view', view) ?? 0;
        else if (again) staticVisible += layer.cull?.(viewVolume, 'view', view) ?? 0;
      }
      if (again) this.staticVisible = staticVisible;
      this.instancesVisible = this.staticVisible + dynamicVisible;
      shadowUpdates = parts ? parts.length / 4 + (hasDynamic ? 1 : 0) : 1;
    } else if ((kept || this.noShadowMap) && !plan && this.lightVolume && (selectAgain || view.key() !== this.viewVolumeKey)) {
      // A kept map with nothing to draw, or no map, while the view moved or the layers changed: they select for the
      // view again.
      const viewVolume = (this.viewVolume = view.cullVolume());
      this.viewVolumeKey = view.key();
      let staticVisible = 0;
      let dynamicVisible = 0;
      for (const layer of this.layers) {
        const n = layer.cull?.(viewVolume, 'view', view) ?? 0;
        if (layer.shadowCasters === 'dynamic') dynamicVisible += n;
        else staticVisible += n;
      }
      this.staticVisible = staticVisible;
      this.instancesVisible = staticVisible + dynamicVisible;
    }
    if (areaState && plan) {
      shadowUpdates = this.drawAreas(areaState, plan, view, shadow, hasDynamic, dynamicDirty, dynamic);
      shadowTexels = plan.texels;
      for (const l of areaState.lights) if (l.fade > 0) shadowFades++;
    }

    // Main passes.
    const main = this.countMain;
    main.tris = main.calls = 0;
    device.target(null);
    device.viewport(0, 0, view.width, view.height);
    device.clear(bg, true);
    // Held for every layer of the main passes (`TEXTURE_UNITS`): a layer that leaves them is caught (`heldUnits`).
    if (areaState) device.holdTexture(SHADOW_HORIZON_UNIT, this.shadowHorizon?.texture ?? areaState.noHorizon);
    device.holdTexture(SHADOW_MAP_UNIT, this.shadowTarget.texture);
    // The map before, for the areas in a light fade; no other lookup reads it, so outside a fade the map itself stands in.
    if (areaState?.fade) device.holdTexture(SHADOW_PREV_UNIT, (this.prevShadow ?? this.shadowTarget).texture);
    if (this.mode === 'data') this.drawPass('data', view, main);
    else {
      this.drawPass('color', view, main);
      this.drawPass('overlay', view, main);
    }

    device.unbindMesh();
    // Reversed and logarithmic depth draw into the device's own target; this copies it to the drawing surface.
    this.present(view);
    this.lastStats = {
      triangles: main.tris,
      drawCalls: main.calls,
      shadowTriangles: shadow.tris,
      shadowDrawCalls: shadow.calls,
      dynamicShadowTriangles: dynamic.tris,
      dynamicShadowDrawCalls: dynamic.calls,
      cpuMs: performance.now() - t0,
      shadowMapPx: this.shadowPx,
      instancesVisible: this.instancesVisible,
      shadowUpdates,
      shadowTexels,
      shadowFades,
    };
    return this.lastStats;
  }

  /** Mode `'single'`: is the kept map still fitted to this view, light direction and `shadowKeyExtra`? */
  private singleKeyHolds(view: View, toLight: Vec3): boolean {
    if (!this.singleKeyValid) return false;
    const l = this.singleKeyLight;
    // The light direction counts in steps of 1e-4, as it always did.
    if (Math.round(toLight[0] * 1e4) !== l[0] || Math.round(toLight[1] * 1e4) !== l[1] || Math.round(toLight[2] * 1e4) !== l[2]) return false;
    return this.shadowKeyExtra === this.singleKeyExtra && view.key() === this.singleKeyView;
  }

  private keepSingleKey(view: View, toLight: Vec3): void {
    this.singleKeyValid = true;
    this.singleKeyView = view.key();
    this.singleKeyLight[0] = Math.round(toLight[0] * 1e4);
    this.singleKeyLight[1] = Math.round(toLight[1] * 1e4);
    this.singleKeyLight[2] = Math.round(toLight[2] * 1e4);
    this.singleKeyExtra = this.shadowKeyExtra;
  }

  /**
   * Renders n frames and waits for the graphics. Returns the average time of one frame in ms including the graphics work.
   * `step` is called before each frame, typically advances the clocks by a fixed step so that animation is measured.
   */
  benchmark(view: View, n: number, step?: (index: number) => void): number {
    this.render(view);
    this.device.finish();
    const t0 = performance.now();
    for (let i = 0; i < n; i++) {
      step?.(i);
      this.render(view);
      this.device.flush();
    }
    this.device.finish();
    return (performance.now() - t0) / n;
  }
}

export interface MeshLayerOptions {
  material: Material;
  /** Name for profiles and statistics (`Layer.name`). */
  name?: string;
  mesh?: Mesh | null;
  /** Passes the layer draws in. Default: every pass the material has a program for. */
  passes?: Iterable<PassName>;
  /** Extra draw state per pass, on top of the material's state. */
  state?: Partial<Record<PassName, DrawState>>;
  /** Uniforms set before every draw. May be replaced at any time. */
  uniforms?: Uniforms;
  /** Samplers bound before every draw, to the units 1, 2, … in order (unit 0 holds the shadow map). */
  textures?: Record<string, Texture | null>;
  /** Sets anything else for the program of the current pass, right before the draw. */
  bind?: (program: Program, ctx: DrawContext) => void;
}

/** Sets the shared uniforms and binds samplers for one draw. */
export function applyInputs(ctx: DrawContext, program: Program, uniforms: Uniforms, textures: Record<string, Texture | null>): void {
  if (ctx.pass === 'shadow') program.mat4('u_lightRender', ctx.lightRender);
  else program.int('u_shadowMap', SHADOW_MAP_UNIT);
  let unit = SHADOW_MAP_UNIT + 1;
  for (const name in textures) {
    ctx.device.texture(unit, textures[name]!);
    program.int(name, unit++);
  }
  for (const name in uniforms) program.set(name, uniforms[name]!);
}

/**
 * One mesh drawn with one material. In the shadow pass the program gets `u_lightRender`, in the others `u_shadowMap`.
 */
export class MeshLayer implements Layer {
  name?: string;
  readonly material: Material;
  mesh: Mesh | null;
  passes: Set<PassName>;
  uniforms: Uniforms;
  textures: Record<string, Texture | null>;
  readonly state: Partial<Record<PassName, DrawState>>;
  private readonly bind: ((program: Program, ctx: DrawContext) => void) | undefined;

  constructor(o: MeshLayerOptions) {
    this.material = o.material;
    this.mesh = o.mesh ?? null;
    this.passes = new Set(o.passes ?? o.material.passes);
    this.state = { ...o.material.state, ...o.state };
    this.uniforms = o.uniforms ?? {};
    this.textures = o.textures ?? {};
    this.bind = o.bind;
    if (o.name !== undefined) this.name = o.name;
  }

  draw(ctx: DrawContext): void {
    const mesh = this.mesh;
    if (!mesh) return;
    if (!this.begin(ctx)) return;
    ctx.device.draw(mesh);
    ctx.count(mesh.triangles);
  }

  /**
   * Sets this layer's draw state, program, uniforms and textures for `ctx.pass`. Returns the program, or null when the
   * layer does not draw in this pass. Subclasses that draw several meshes call it once and then draw each mesh.
   */
  protected begin(ctx: DrawContext): Program | null {
    if (!this.passes.has(ctx.pass)) return null;
    const program = this.material.program(ctx.pass);
    if (!program) return null;
    const state = this.state[ctx.pass];
    if (state) ctx.device.setState(state);
    ctx.device.use(program);
    applyInputs(ctx, program, this.uniforms, this.textures);
    this.bind?.(program, ctx);
    return program;
  }
}

/** A shape drawn many times: levels of detail sharing one instance buffer, and that buffer's full contents. */
export interface InstanceBatch {
  /** Meshes from the coarsest to the finest, all bound to `instances`. */
  lods: Mesh[];
  instances: InstanceBuffer;
  /** Every instance; culling copies the kept ones into the buffer. */
  all: Float32Array;
  /** Uniforms of this batch, set before its draw. May be replaced at any time. */
  uniforms: Uniforms;
}

export interface InstancedLayerOptions {
  material: Material;
  /** Name for profiles and statistics (`Layer.name`). */
  name?: string;
  bounds: InstanceBounds;
  /** Level of detail for the colour pass, asked whenever the visible set is recomputed. The shadow pass uses level 0. */
  levelOfDetail?: () => number;
  passes?: Iterable<PassName>;
  uniforms?: Uniforms;
  /**
   * For a renderer with radial up: the render-space point the instances stand away from, asked at every culling
   * (pass `() => renderer.upCenter()`). Default: unset, instances stand along +y.
   */
  upCenter?: () => readonly [number, number, number] | null;
}

/**
 * Instanced batches with per-volume culling. An instance is an upright segment from its base point up by its height,
 * widened by its radius; whatever reaches into the volume is kept.
 */
export class InstancedLayer implements Layer {
  name?: string;
  readonly material: Material;
  batches: InstanceBatch[] = [];
  passes: Set<PassName>;
  uniforms: Uniforms;
  /** Extra draw state per pass, on top of the material's state. May be replaced at any time. */
  state: Partial<Record<PassName, DrawState>>;
  private readonly device: Device;
  private readonly bounds: InstanceBounds;
  private readonly levelOfDetail: () => number;
  private readonly upCenter: (() => readonly [number, number, number] | null) | null;
  private scratch = new Float32Array(0);
  private lodNow = 0;

  constructor(device: Device, o: InstancedLayerOptions) {
    this.device = device;
    this.material = o.material;
    this.bounds = o.bounds;
    this.levelOfDetail = o.levelOfDetail ?? ((): number => 0);
    this.upCenter = o.upCenter ?? null;
    this.passes = new Set(o.passes ?? o.material.passes);
    this.uniforms = o.uniforms ?? {};
    this.state = {};
    if (o.name !== undefined) this.name = o.name;
  }

  cull(volume: CullVolume, purpose: 'shadow' | 'view'): number {
    if (purpose === 'view') this.lodNow = this.levelOfDetail();
    let total = 0;
    for (const batch of this.batches) {
      const stride = batch.instances.layout.stride / 4;
      if (this.scratch.length < batch.all.length) this.scratch = new Float32Array(batch.all.length);
      const n = cullInstances(volume, batch.all, stride, this.bounds, this.scratch, this.upCenter ? this.upCenter() : null);
      this.device.writeBuffer(batch.instances.buffer, this.scratch, n);
      const count = n / stride;
      for (const m of batch.lods) m.instances = count;
      total += count;
    }
    return total;
  }

  draw(ctx: DrawContext): void {
    if (!this.passes.has(ctx.pass)) return;
    const program = this.material.program(ctx.pass);
    if (!program) return;
    // The material's state, then the layer's own on top: the same fields end up set as with one merged object.
    const ms = this.material.state[ctx.pass];
    const ls = this.state[ctx.pass];
    if (ms) ctx.device.setState(ms);
    if (ls) ctx.device.setState(ls);
    ctx.device.use(program);
    applyInputs(ctx, program, this.uniforms, {});
    const lod = ctx.pass === 'shadow' ? 0 : this.lodNow;
    for (const batch of this.batches) {
      const m = batch.lods[Math.min(lod, batch.lods.length - 1)]!;
      if (m.instances === 0) continue;
      for (const name in batch.uniforms) program.set(name, batch.uniforms[name]!);
      ctx.device.draw(m);
      ctx.count(m.triangles * m.instances);
    }
  }
}

/** Turns a matrix into clip space (−1…1) into one into 0…1 on all three axes, in place. */
/**
 * A component of the light direction in steps of 1e-4: `Number(x.toFixed(4))`, bit for bit (−0 included), without
 * making the text. Away from a rounding tie `Math.round(x * 1e4) / 1e4` gives the same number (the product's error is far
 * below the distance to the tie, and the division rounds as the parse of the text does); near a tie `toFixed` decides.
 */
export function quantizeLightKey(x: number): number {
  if (x === 0) return 0;
  const y = x * 1e4;
  if (!(Math.abs(y) < 1e15)) return Number(x.toFixed(4));
  const f = y - Math.floor(y);
  if (Math.abs(f - 0.5) < 1e-6) return Number(x.toFixed(4));
  return Math.round(y) / 1e4;
}

/** Numbers equal as their text is (`${a}` === `${b}`): −0 equals 0, NaN equals NaN. */
function sameNumber(a: number, b: number): boolean {
  return a === b || (a !== a && b !== b);
}

/** Writes four numbers into `t` at `at`, as `t.set([a, b, c, d], at)` does, without the array. */
function set4(t: Float32Array, at: number, a: number, b: number, c: number, d: number): void {
  t[at] = a;
  t[at + 1] = b;
  t[at + 2] = c;
  t[at + 3] = d;
}

function toUnitRange(m: Float32Array): void {
  for (let c = 0; c < 16; c += 4) for (let r = 0; r < 3; r++) m[c + r] = m[c + r]! * 0.5;
  m[12] = m[12]! + 0.5;
  m[13] = m[13]! + 0.5;
  m[14] = m[14]! + 0.5;
}

/** Writes four floats at `o`. */
function putVec4(f: Float32Array, o: number, x: number, y: number, z: number, w: number): void {
  f[o] = x;
  f[o + 1] = y;
  f[o + 2] = z;
  f[o + 3] = w;
}

/** Distance from a point to the farthest corner of the scene bounds. */
function farthestCorner(p: Vec3, b: SceneBounds): number {
  const dx = Math.max(Math.abs(p[0] - b.min[0]), Math.abs(p[0] - b.max[0]));
  const dy = Math.max(Math.abs(p[1] - b.min[1]), Math.abs(p[1] - b.max[1]));
  const dz = Math.max(Math.abs(p[2] - b.min[2]), Math.abs(p[2] - b.max[2]));
  return Math.hypot(dx, dy, dz);
}

/**
 * Copies the instances that reach into the volume into `out`; returns the number of floats written. With `upCenter`
 * (a point in the space of the instance positions) every instance stands away from that point instead of along +y.
 */
export function cullInstances(volume: CullVolume, src: Float32Array, stride: number, b: InstanceBounds, out: Float32Array, upCenter: readonly [number, number, number] | null = null): number {
  if (upCenter) return cullInstancesRadial(volume, src, stride, b, out, upCenter);
  if (volume.kind === 'frustum') return cullInstancesFrustum(volume.planes, src, stride, b, out);
  const { right, up } = volume.axes;
  const { cx, cy, halfW, halfH } = volume;
  let n = 0;
  for (let i = 0; i < src.length; i += stride) {
    const x = src[i + b.position]!;
    const y = src[i + b.position + 1]!;
    const z = src[i + b.position + 2]!;
    const r = src[i + b.radius]!;
    const h = src[i + b.height]!;
    const lx = right[0] * x + right[1] * y + right[2] * z - cx;
    if (Math.abs(lx + right[1] * h * 0.5) > halfW + r + Math.abs(right[1]) * h * 0.5) continue;
    const ly0 = up[0] * x + up[1] * y + up[2] * z - cy;
    const ly1 = ly0 + up[1] * h;
    if (Math.max(ly0, ly1) < -halfH - r || Math.min(ly0, ly1) > halfH + r) continue;
    for (let k = 0; k < stride; k++) out[n + k] = src[i + k]!;
    n += stride;
  }
  return n;
}

/** `cullInstances` for instances that stand away from a point: the segment runs from the base along the local up. */
function cullInstancesRadial(volume: CullVolume, src: Float32Array, stride: number, b: InstanceBounds, out: Float32Array, c: readonly [number, number, number]): number {
  let n = 0;
  outer: for (let i = 0; i < src.length; i += stride) {
    const x = src[i + b.position]!;
    const y = src[i + b.position + 1]!;
    const z = src[i + b.position + 2]!;
    const r = src[i + b.radius]!;
    const h = src[i + b.height]!;
    let ux = x - c[0];
    let uy = y - c[1];
    let uz = z - c[2];
    const l = Math.sqrt(ux * ux + uy * uy + uz * uz);
    // The segment from the base to the top, as a vector.
    const k = l > 0 ? h / l : 0;
    ux *= k;
    uy = l > 0 ? uy * k : h;
    uz *= k;
    if (volume.kind === 'frustum') {
      for (const [nx, ny, nz, d] of volume.planes) {
        const s0 = nx * x + ny * y + nz * z + d;
        if (Math.max(s0, s0 + nx * ux + ny * uy + nz * uz) < -r) continue outer;
      }
    } else {
      const { right, up } = volume.axes;
      const lx0 = right[0] * x + right[1] * y + right[2] * z - volume.cx;
      const lx1 = lx0 + right[0] * ux + right[1] * uy + right[2] * uz;
      if (Math.max(lx0, lx1) < -volume.halfW - r || Math.min(lx0, lx1) > volume.halfW + r) continue;
      const ly0 = up[0] * x + up[1] * y + up[2] * z - volume.cy;
      const ly1 = ly0 + up[0] * ux + up[1] * uy + up[2] * uz;
      if (Math.max(ly0, ly1) < -volume.halfH - r || Math.min(ly0, ly1) > volume.halfH + r) continue;
    }
    for (let q = 0; q < stride; q++) out[n + q] = src[i + q]!;
    n += stride;
  }
  return n;
}

/** Frustum variant of `cullInstances`: the upright segment, widened by its radius, must not lie wholly outside a plane. */
function cullInstancesFrustum(
  planes: readonly (readonly [number, number, number, number])[],
  src: Float32Array,
  stride: number,
  b: InstanceBounds,
  out: Float32Array,
): number {
  let n = 0;
  outer: for (let i = 0; i < src.length; i += stride) {
    const x = src[i + b.position]!;
    const y = src[i + b.position + 1]!;
    const z = src[i + b.position + 2]!;
    const r = src[i + b.radius]!;
    const h = src[i + b.height]!;
    for (const [nx, ny, nz, d] of planes) {
      const s0 = nx * x + ny * y + nz * z + d;
      if (Math.max(s0, s0 + ny * h) < -r) continue outer;
    }
    for (let k = 0; k < stride; k++) out[n + k] = src[i + k]!;
    n += stride;
  }
  return n;
}
