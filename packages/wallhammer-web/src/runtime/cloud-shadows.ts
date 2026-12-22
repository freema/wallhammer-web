// Cloud shadows from a texture and the cloud weather map: two layers that draw nothing in the passes and fill their
// own targets in `prepare`.
//
// `CloudShadowLayer` draws the cloud shadow texture of the slot `cloudShadowSlot` (see env/cloud-shadow.ts): 512²
// texels over a square of 24 cloud sizes across the light around the eye, every few frames, snapped to whole texels.
// `cloudLight` then costs one lookup where the texture reaches instead of the noise octaves of the cloud pattern.
// With a source (the volumetric clouds) the texture holds the shadows of the source's clouds instead of the pattern.
// `CloudWeatherMap` holds the weather of the clouds over every place: a cube map under radial up, a tile around the
// eye on a flat world, with the cover, the cloud type and the precipitation. The volumetric clouds and the cloud shell
// read it.

import type { Disposer } from '../base/dispose.ts';
import type { Vec3 } from '../base/math.ts';
import { newCornerRays } from '../base/view.ts';
import type { View } from '../base/view.ts';
import type { EnvSlot } from '../base/env-slot.ts';
import type { ColorTarget, CubeTarget, Device, Program, Texture } from '../gpu/index.ts';
import type { Uniforms } from '../base/material.ts';
import type { DrawContext, Layer, Renderer } from '../render/index.ts';
import { CLOUD_FIELD_SLOT, CLOUD_SHADOW_UNIT, DEFAULT_CLOUD_WEATHER_RULES, cloudFieldHasRegions, cloudShadowFillFs, cloudWeatherFillFs } from '../env/index.ts';
import type { CloudFieldValues, CloudShadowParams, CloudShadowValues, CloudWeatherRules } from '../env/index.ts';
import type { EnvironmentLink } from './environment-link.ts';

const FILL_VS = /* glsl */ `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

/** The eye of a perspective view, or null for an orthographic one. */
function viewEye(view: View): Vec3 | null {
  if (view.pixelGrowth <= 0) return null;
  const o = view.cornerRays()[0]!.origin;
  return [o[0], o[1], o[2]];
}

export interface CloudShadowOptions {
  /** Edge of the texture's square in metres. Default 24 cloud sizes (`CloudConfig.sizeM`; 57.6 km for 2400 m). */
  extentM?: number;
  /** Texels along each edge. Default 512. */
  size?: number;
  /** The texture is drawn again every this many frames (and when the eye has left an eighth of the square). Default 4. */
  interval?: number;
}

/** Clouds that cast the shadows of the cloud shadow texture (`CloudShadowLayer.source`): the volumetric clouds. */
export interface CloudShadowSource {
  /**
   * GLSL that defines `vec2 cloudShadowDepth(vec3 point, vec3 L)` with what it reads: the clouds' optical depth along
   * the light from a point of the base surface (render space) and how much it replaces the pattern (see
   * `cloudShadowFillFs`'s `depth`). Read once.
   */
  readonly shadowDepthGlsl: string;
  /**
   * Brings what `bindShadowDepth` binds up to this frame, when the source makes it in its own `prepare`, which may
   * come later in the frame than the draw of the texture (the volumetric clouds' weather map). Called before
   * `bindShadowDepth` in every frame that draws the texture; the source must then not make it a second time in that
   * frame. Optional: a source whose textures do not change needs none.
   */
  prepareShadowDepth?(device: Device, view: View): void;
  /**
   * Binds the source's textures for a draw of the texture and returns its uniforms, or null when the pattern alone
   * should make this draw (the source is faded out or not ready).
   */
  bindShadowDepth(device: Device): Uniforms | null;
  /** Takes the textures of `bindShadowDepth` off their units after the draw. */
  unbindShadowDepth(device: Device): void;
}

/**
 * Draws the cloud shadow texture for the slot it is given (which must be part of the link's Frame block, so the link
 * registered the texture variant of `cloudLight`). Add it like any layer; `enabled = false` makes `cloudLight`
 * compute the share everywhere again (the same picture, at the old cost), for comparisons.
 */
export class CloudShadowLayer implements Layer {
  /** Name in profiles (`Layer.name`). */
  readonly name: string = 'cloud-shadows';
  readonly slot: EnvSlot<CloudShadowParams, CloudShadowValues>;
  /** Frames between two draws of the texture. */
  interval: number;
  /** Times the texture has been drawn. */
  draws = 0;
  /**
   * Clouds whose shadows the texture holds instead of the pattern's, or null (`createEngine` sets the volumetric
   * clouds here when it makes both). Beyond the texture `cloudLight` still follows the pattern.
   */
  source: CloudShadowSource | null = null;
  private readonly link: EnvironmentLink;
  private readonly renderer: Renderer;
  /** The texture's target, or null where it cannot be made (or after `dispose`). */
  private target: ColorTarget | null;
  private readonly program: Program | null;
  private readonly byPlace: boolean;
  /** The cover by place carries regions (`CloudCoverField.regions`). */
  private readonly regions: boolean;
  /** The program with the source's depth, and the source it was made for. */
  private sourceProgram: { source: CloudShadowSource; program: Program } | null = null;
  private _enabled = true;
  private sinceDraw = Infinity;
  /** `Environment.weatherChanges` at the last frame handed over. */
  private weatherSeen: number;
  private disposed = false;
  private readonly stopFrame: Disposer;
  /** Takes the listener of a context restore off the device. */
  private readonly unlistenRestore: () => void;

  constructor(renderer: Renderer, link: EnvironmentLink, slot: EnvSlot<CloudShadowParams, CloudShadowValues>, o: CloudShadowOptions = {}) {
    this.slot = slot;
    this.link = link;
    this.renderer = renderer;
    this.interval = Math.max(1, o.interval ?? 4);
    this.weatherSeen = link.env.weatherChanges;
    const p = slot.params;
    if (o.extentM !== undefined) p.extentM = o.extentM;
    if (o.size !== undefined) p.size = o.size;
    this.target = renderer.device.colorTarget(p.size, p.size, 1, 'rgba8');
    const fieldSlot = link.block.slots.find((s) => s.name === CLOUD_FIELD_SLOT);
    const byPlace = fieldSlot !== undefined;
    this.byPlace = byPlace;
    this.regions = fieldSlot !== undefined && cloudFieldHasRegions(fieldSlot);
    this.program = this.target ? renderer.device.program('cloud shadow', FILL_VS, renderer.resolve(cloudShadowFillFs(this.fillOptions()), 'other')) : null;
    // A fresh context holds an empty texture.
    this.unlistenRestore = renderer.device.onRestored(() => (this.sinceDraw = Infinity));
    // Before the environment is packed, so this frame's eye and draw decision go into this frame's block.
    this.stopFrame = renderer.onBeforeFrame(this.handFrame, { early: true });
  }

  /** Hands this frame's eye, reference and draw decision to the slot. */
  private readonly handFrame = (view: View): void => {
    const p = this.slot.params;
    const renderer = this.renderer;
    p.active = this._enabled && this.target !== null;
    p.eye = viewEye(view);
    const c = renderer.upCenter();
    const wo = renderer.worldOrigin;
    p.reference = c ?? [-wo[0], -wo[1], -wo[2]];
    p.radiusM = c && renderer.radialUp ? renderer.radialUp.radiusM : null;
    // A weather set through `Environment.setWeather` is in the texture of the same frame.
    const weatherChanges = this.link.env.weatherChanges;
    if (weatherChanges !== this.weatherSeen) {
      this.weatherSeen = weatherChanges;
      this.sinceDraw = Infinity;
    }
    this.sinceDraw++;
    p.redraw = this.sinceDraw >= this.interval || this.eyeLeft(p);
  };

  /**
   * Deletes the texture's target, takes the layer's hooks out of the renderer's frame and of the device's restore,
   * and turns the slot's texture off (`cloudLight` computes the share everywhere again, as with `enabled` false);
   * `texture` is null afterwards. Its programs stay with the device, which keeps every program it made. Calling it
   * again does nothing.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopFrame();
    this.unlistenRestore();
    this.slot.params.active = false;
    this.slot.params.redraw = false;
    if (this.target) this.renderer.device.deleteColorTarget(this.target);
    this.target = null;
  }

  /** The options of the fill's program: the cover by place, and its regions only where the slot has them. */
  private fillOptions(): { cloudField: boolean; cloudRegions?: boolean } {
    return this.regions ? { cloudField: this.byPlace, cloudRegions: true } : { cloudField: this.byPlace };
  }

  /** True while `cloudLight` reads the texture. */
  get enabled(): boolean {
    return this._enabled;
  }

  set enabled(on: boolean) {
    if (on && !this._enabled) this.sinceDraw = Infinity;
    this._enabled = on;
  }

  /** The texture (R: the share of the sun), or null where it cannot be made. Read it when it is used: a restore replaces it. */
  get texture(): Texture | null {
    return this.target ? this.target.textures[0]! : null;
  }

  /** Draws the texture at once in the next frame (after the light or the clouds jumped). */
  invalidate(): void {
    this.sinceDraw = Infinity;
  }

  /** True when the eye's place on the base surface is more than an eighth of the square from its centre. */
  private eyeLeft(p: CloudShadowParams): boolean {
    const last = p.last;
    if (!last || !p.eye) return true;
    const ref = p.reference;
    const e: Vec3 = [p.eye[0] - ref[0], p.eye[1] - ref[1], p.eye[2] - ref[2]];
    let g: Vec3;
    if (p.radiusM !== null) {
      const l = Math.hypot(e[0], e[1], e[2]) || 1;
      g = [(e[0] / l) * p.radiusM, (e[1] / l) * p.radiusM, (e[2] / l) * p.radiusM];
    } else g = [e[0], 0, e[2]];
    const d: Vec3 = [g[0] - last.origin[0], g[1] - last.origin[1], g[2] - last.origin[2]];
    const du = d[0] * last.axisU[0] + d[1] * last.axisU[1] + d[2] * last.axisU[2];
    const dv = d[0] * last.axisV[0] + d[1] * last.axisV[1] + d[2] * last.axisV[2];
    return Math.max(Math.abs(du), Math.abs(dv)) > last.extentM / 8;
  }

  prepare(device: Device, view: View): void {
    if (this.disposed) return;
    const v = this.link.value(this.slot);
    if (v?.redraw && v.projection && this.target && this.program) {
      // The texture must not be read on its unit while it is drawn into.
      device.texture(CLOUD_SHADOW_UNIT, null);
      const texels = { u_cloudShadowTexels: { float: this.target.width } };
      const source = this.source;
      // The source's layer is prepared after this one: what its shadows read must be this frame's already (a weather
      // that was set is in the clouds and in their shadows in the same frame).
      source?.prepareShadowDepth?.(device, view);
      const extra = source ? source.bindShadowDepth(device) : null;
      if (source && extra) {
        if (this.sourceProgram?.source !== source) {
          const fs = this.renderer.resolve(cloudShadowFillFs({ ...this.fillOptions(), depth: source.shadowDepthGlsl }), 'other');
          this.sourceProgram = { source, program: device.program('cloud shadow (source)', FILL_VS, fs) };
        }
        device.fill(this.target, this.sourceProgram.program, { ...texels, ...extra });
        source.unbindShadowDepth(device);
      } else device.fill(this.target, this.program, texels);
      this.slot.params.last = v.projection;
      this.sinceDraw = 0;
      this.draws++;
    }
    // Held on its unit for every layer of the frame (`Device.holdTexture`); the unit selected afterwards is a spare one.
    device.holdTexture(CLOUD_SHADOW_UNIT, this.texture);
    device.texture(CLOUD_SHADOW_UNIT + 1, null);
  }

  draw(_ctx: DrawContext): void {}
}

/** `CloudWeatherMap.madeFrom` of a map whose faces were drawn from several inputs; no text of `inputs` equals it. */
const MIXED = 'mixed';

export interface CloudWeatherMapOptions {
  /** Texels along each edge of a cube face (radial up) or of the tile (flat). Default 256 and 128. */
  size?: number;
  /** Edge of the tile around the eye on a flat world, in metres. Default 64 km. */
  tileM?: number;
  /** Frames between two refreshes while what the map is made of changes. Default 30. */
  interval?: number;
}

/**
 * The cloud weather map: cloud cover (R), cloud type (G: the deck share, 0 heaped clouds, 1 a flat deck) and
 * precipitation (B) over every place; G and B follow from the cover by `rules` (`cloudWeatherKind`). Radial
 * up: a cube map indexed by unit up in render space (about 6 × 256² texels, 1.5 MB); the cover is the slot
 * `cloudFieldSlot`'s cover by place when the block holds it, otherwise the frame's cover. Flat: a tile of `tileM`
 * around the eye with the frame's cover. It is made whole in the first frame and after a context loss; while its
 * inputs change it is refreshed every `interval` frames, one cube face per frame. Read it with `CLOUD_WEATHER_GLSL`
 * after `bind`. `dispose` deletes its target.
 */
export class CloudWeatherMap implements Layer {
  readonly name: string = 'cloud-weather';
  interval: number;
  /**
   * How the clouds of a place are typed by its cover: where they flatten into a deck, where they start to rain or
   * snow and how much of that rain falls from tall clouds. Set it to match the app's own weather (the cover from which
   * its places have precipitation). Change it at any time: the map is refreshed as for a change of the cover.
   */
  rules: CloudWeatherRules = { ...DEFAULT_CLOUD_WEATHER_RULES };
  /** Cube faces (or tiles) drawn so far. */
  draws = 0;
  /** Flat worlds: (centre x, centre z in render space, edge in metres, 0) of the tile, for `cloudWeatherTile`. */
  readonly tile: [number, number, number, number] = [0, 0, 0, 0];
  /** The cube map (radial up), or null: on a flat world, where it cannot be made, and after `dispose`. */
  readonly cube: CubeTarget | null;
  private flat: ColorTarget | null;
  private readonly program: Program | null;
  private readonly size: number;
  private readonly tileM: number;
  private readonly fieldSlot: EnvSlot<any, CloudFieldValues> | null;
  private readonly link: EnvironmentLink;
  private readonly renderer: Renderer;
  /** Faces still to draw in this refresh. */
  private pending: number[] = [];
  /**
   * The inputs every face of the map was drawn from, or is being drawn from in the refresh under way: '' before the
   * first frame and after a context loss, `MIXED` once a face of the refresh under way was drawn from other inputs
   * than the faces before it (the map then matches no inputs until it is drawn anew).
   */
  private madeFrom = '';
  /** The last text of `inputs` and the numbers it was made of (`inputNumbers`); null before the first. */
  private inputText: string | null = null;
  private readonly inputNums: number[] = [];
  private readonly corners = newCornerRays();
  private sigAt = 0;
  private sigSame = true;
  private sinceRefresh = Infinity;
  /** `Environment.weatherChanges` at the last frame prepared. */
  private weatherSeen: number;
  private disposed = false;
  /** Takes the listener of a context restore off the device. */
  private readonly unlistenRestore: () => void;

  constructor(renderer: Renderer, link: EnvironmentLink, o: CloudWeatherMapOptions = {}) {
    this.renderer = renderer;
    this.link = link;
    this.interval = Math.max(1, o.interval ?? 30);
    this.weatherSeen = link.env.weatherChanges;
    const radial = renderer.radialUp !== null;
    this.size = o.size ?? (radial ? 256 : 128);
    this.tileM = o.tileM ?? 64000;
    this.fieldSlot = (link.block.slots.find((s) => s.name === CLOUD_FIELD_SLOT) as EnvSlot<any, CloudFieldValues> | undefined) ?? null;
    this.cube = radial ? renderer.device.cubeTarget(this.size, 'rgba8') : null;
    this.flat = radial ? null : renderer.device.colorTarget(this.size, this.size, 1, 'rgba8');
    const byPlace = radial && this.fieldSlot !== null;
    const regions = byPlace && cloudFieldHasRegions(this.fieldSlot!);
    this.program = this.cube || this.flat ? renderer.device.program('cloud weather', FILL_VS, renderer.resolve(cloudWeatherFillFs(regions ? { cloudField: byPlace, cloudRegions: true } : { cloudField: byPlace }), 'other')) : null;
    this.unlistenRestore = renderer.device.onRestored(() => (this.madeFrom = ''));
  }

  /**
   * Deletes the map's target and takes its listener off the device's restore; `cube` is null afterwards, `bind` binds
   * nothing and `prepare` does nothing. Its program stays with the device, which keeps every program it made. Calling
   * it again does nothing.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unlistenRestore();
    const device = this.renderer.device;
    if (this.cube) device.deleteLayeredTarget(this.cube);
    if (this.flat) device.deleteColorTarget(this.flat);
    (this as { cube: CubeTarget | null }).cube = null;
    this.flat = null;
    this.pending.length = 0;
  }

  /**
   * What the map is made of in this frame, as text: a change starts a refresh. The text is made again only when one
   * of the numbers it is made of changed (`inputNumbers`), so a frame whose inputs hold allocates no text.
   */
  private inputs(view: View): string {
    const cover = this.link.frame?.cloudCover ?? 0;
    if (this.inputNumbers(view, cover) && this.inputText !== null) return this.inputText;
    const k = this.rules;
    const rules = `${k.deckCover.join(',')}|${k.rainCover.join(',')}|${k.convection}`;
    this.inputText = `${rules}|${this.coverInputs(view, cover)}`;
    return this.inputText;
  }

  /**
   * Writes every number the text of `inputs` is made of (with the lengths of the lists and which form the text takes)
   * into `inputNums`; true when they all equal those of the last call (`Object.is`). Equal numbers give equal text.
   */
  private inputNumbers(view: View, cover: number): boolean {
    this.sigAt = 0;
    this.sigSame = true;
    const k = this.rules;
    this.sigList(k.deckCover);
    this.sigList(k.rainCover);
    this.sigPut(k.convection);
    if (!this.cube) {
      this.sigPut(0);
      this.sigPut(cover);
      const step = this.tileM / 8;
      const o = view.pixelGrowth > 0 ? view.cornerRays(this.corners)[0]!.origin : null;
      this.sigPut(Math.round((o ? o[0] : 0) / step));
      this.sigPut(Math.round((o ? o[2] : 0) / step));
    } else {
      const f = this.fieldSlot ? this.link.value(this.fieldSlot) : undefined;
      const r = this.renderer.radialUp?.radiusM ?? 0;
      if (!f) {
        this.sigPut(1);
        this.sigPut(cover);
        this.sigPut(r);
      } else {
        this.sigPut(2);
        this.sigList(f.axis);
        this.sigPut(f.patchAmount);
        this.sigList(f.patchOffset);
        this.sigPut(f.invPatchSize);
        this.sigList(f.zonal);
        this.sigPut(f.patchWarp);
        this.sigPut(r);
        this.sigList(f.regions);
      }
    }
    const n = this.inputNums;
    if (this.sigAt !== n.length) {
      n.length = this.sigAt;
      this.sigSame = false;
    }
    return this.sigSame;
  }

  private sigPut(v: number): void {
    const n = this.inputNums;
    const at = this.sigAt++;
    if (at < n.length) {
      if (!Object.is(n[at], v)) {
        n[at] = v;
        this.sigSame = false;
      }
    } else {
      n.push(v);
      this.sigSame = false;
    }
  }

  private sigList(l: readonly number[]): void {
    this.sigPut(l.length);
    for (let i = 0; i < l.length; i++) this.sigPut(l[i]!);
  }

  private coverInputs(view: View, cover: number): string {
    if (!this.cube) {
      const eye = viewEye(view) ?? [0, 0, 0];
      const step = this.tileM / 8;
      return `${cover}|${Math.round(eye[0] / step)}|${Math.round(eye[2] / step)}`;
    }
    const f = this.fieldSlot ? this.link.value(this.fieldSlot) : undefined;
    const r = this.renderer.radialUp?.radiusM ?? 0;
    if (!f) return `${cover}|${r}`;
    return [f.axis.join(','), f.patchAmount, f.patchOffset.join(','), f.invPatchSize, f.zonal.join(','), f.patchWarp, r, ...(f.regions.length ? [f.regions.join(',')] : [])].join('|');
  }

  prepare(device: Device, view: View): void {
    if (!this.program || this.disposed) return;
    this.sinceRefresh++;
    const now = this.inputs(view);
    // A weather set through `Environment.setWeather` that changes the map's inputs is in the whole map in this frame:
    // the one frame the engine draws for the change must not leave old faces beside a new one. (A refresh whose faces
    // are of several inputs matches none, so it is made whole as well.)
    const weatherChanges = this.link.env.weatherChanges;
    const jump = weatherChanges !== this.weatherSeen && now !== this.madeFrom;
    this.weatherSeen = weatherChanges;
    // First frame, a fresh context or a weather that was set: every face in this frame. Later, while the inputs
    // change by themselves, one face per frame.
    const whole = this.madeFrom === '';
    if (whole || jump || (now !== this.madeFrom && this.pending.length === 0 && this.sinceRefresh >= this.interval)) {
      this.pending = this.cube ? [0, 1, 2, 3, 4, 5] : [0];
      this.madeFrom = now;
      this.sinceRefresh = 0;
      if (this.flat) this.placeTile(view);
    }
    if (this.pending.length === 0) return;
    // The inputs moved on inside this refresh: its faces are of several inputs. Marked, so that the inputs coming back
    // to those of its first face do not pass the map off as made from them; the next refresh makes it whole.
    if (now !== this.madeFrom) this.madeFrom = MIXED;
    const k = this.rules;
    const uniforms = {
      u_weatherTexels: { float: this.size },
      u_weatherTile: { vec4: this.tile },
      u_weatherRules: { vec4: [k.deckCover[0], k.deckCover[1], k.rainCover[0], k.rainCover[1]] },
      u_weatherConvection: { float: k.convection },
    } as const;
    if (this.flat) {
      this.pending.length = 0;
      device.fill(this.flat, this.program, uniforms);
      this.draws++;
      return;
    }
    const n = whole || jump ? 6 : 1;
    for (let i = 0; i < n && this.pending.length > 0; i++) {
      const face = this.pending.shift()!;
      device.fillLayer(this.cube!, face, this.program, { ...uniforms, u_weatherFace: { int: face } });
      this.draws++;
    }
  }

  private placeTile(view: View): void {
    const eye = viewEye(view) ?? [0, 0, 0];
    const step = this.tileM / this.size;
    this.tile[0] = Math.round(eye[0] / step) * step;
    this.tile[1] = Math.round(eye[2] / step) * step;
    this.tile[2] = this.tileM;
  }

  /** Binds the map to a texture unit: the cube map (radial up, a `samplerCube`) or the tile (a `sampler2D`). */
  bind(device: Device, unit: number): void {
    if (this.cube) device.cubeTexture(unit, this.cube);
    else device.texture(unit, this.flat ? this.flat.textures[0]! : null);
  }

  draw(_ctx: DrawContext): void {}
}
