// Cloud cover by place, an opt-in environment slot for radial up. Without it the cloud cover is one number for the
// whole world (`weather.cloudCover`). With it the cover over a place is a profile by the angle between the place's up
// and an axis, plus drifting patches; the shadow pattern over it is the engine's cloud field. The frame's light stays
// dimmed by the global cover, so the shader divides by that dimming: a constant field equal to `weather.cloudCover`
// gives the picture without the slot.
// The slot has no GLSL of its own: the functions arrive with the lighting include (`lightingGlsl({ cloudField: true })`),
// which the environment link registers when the block holds a slot of this name.
//
// Regions (opt-in, `CloudCoverField.regions` present when the slot is made): up to four places with a cover, a cloud
// type and a cloud layer of their own (a deck over a valley, a raining deck over one country), each a disc on the
// sphere with a soft edge. Over its weight a region replaces what the field gives there; later regions lie over
// earlier ones. Everything that reads the cover by place (cloud shadows, the cloud weather map and with it the
// volumetric clouds and the cloud shell) reads the regions with it. Without `regions` the slot, its members and every
// program are as before.

import { clamp, smoothstep } from '../base/math.ts';
import type { Vec3 } from '../base/math.ts';
import type { EnvSlot } from '../base/env-slot.ts';
import { shaderValueNoise3 } from '../gen-core/shader-noise.ts';
import { cloudCoverTerms, cloudDeckClosed } from './environment.ts';
import { DEFAULT_CLOUD_WEATHER_RULES, cloudWeatherKind } from './cloud-volume.ts';
import type { CloudWeatherRules } from './cloud-volume.ts';

/**
 * A region of the cover by place: a disc on the sphere with a cover, a cloud type and a cloud layer of its own. Inside
 * `radiusM` it has its full weight, which falls to 0 over `edgeM` beyond (smoothstep), measured along the chord of the
 * sphere the field is read on.
 */
export interface CloudCoverRegion {
  /** Unit direction of the region's centre from the sphere's centre, in the frame of the field (as `axis`). */
  up: Vec3;
  /** Radius of the full weight, metres. */
  radiusM: number;
  /** Width of the soft edge beyond the radius, metres (at least 1). */
  edgeM: number;
  /** Cover 0–1 inside. */
  cover: number;
  /**
   * Deck share 0–1 inside (the weather map's G: 0 heaped clouds, 1 a flat deck in the lower part of the layer).
   * Left out: from the cover by the weather map's rules, as elsewhere.
   */
  deck?: number;
  /** Precipitation 0–1 inside (the weather map's B). Left out: from the cover by the rules. */
  rain?: number;
  /**
   * Height of the clouds' base and top above the ground inside, metres: the region's own cloud layer, which the
   * volumetric clouds and the cloud shell draw in place of their own (`CloudVolumeShape.baseM`, `topM`). Left out: the
   * layer of the volume. A layer outside the volume's own widens the span every view ray is marched over.
   */
  baseM?: number;
  topM?: number;
}

/** Most regions a cover by place carries (`CloudCoverField.regions`). */
export const CLOUD_REGION_MAX = 4;

/** A cloud cover that varies by place. */
export interface CloudCoverField {
  /** Unit axis in the frame the field is fixed in (the frame of radial up). */
  axis: Vec3;
  /** 8 covers 0–1 at |dot(up, axis)| = 0, 1/7 … 1, linear between. */
  zonal: readonly number[];
  /** 0–1: how far patches move the cover up and down. */
  patchAmount: number;
  /** Size of the patches in metres. */
  patchSizeM: number;
  /** 0 = none: one more lookup bends the patches, in patch sizes. */
  patchWarp: number;
  /** Metres the patch pattern has drifted (the app moves it with its time). */
  patchOffset: Vec3;
  /** Darkness of the cloud shadows, as `CloudConfig.darkness`. */
  darkness: number;
  /**
   * Places with a cover, a cloud type and a cloud layer of their own (`CloudCoverRegion`), at most `CLOUD_REGION_MAX`;
   * later ones lie over earlier ones. Opt-in: present (an empty list will do) when the slot is made, the Frame block
   * gets the members of `CLOUD_REGION_MAX` regions and every program the functions that read them; the list may then
   * change from frame to frame. Absent when the slot is made: no region, and the programs are as without it.
   */
  regions?: readonly CloudCoverRegion[];
}

/** What the slot hands the Frame block each frame. */
export interface CloudFieldValues {
  axis: Vec3;
  patchAmount: number;
  patchOffset: Vec3;
  invPatchSize: number;
  zonal: readonly number[];
  darkness: number;
  /** Share of the sun the frame's light keeps under the global cover (`G`). */
  frameSun: number;
  patchWarp: number;
  /** 0 when every cover is 0: the shader then returns full sun without a lookup. */
  active: number;
  /** The regions' lanes (12 per region, `CLOUD_REGION_MAX` regions), or none when the slot has no region members. */
  regions: readonly number[];
}

/** Name of the slot; the environment link switches the lighting include when a block holds it. */
export const CLOUD_FIELD_SLOT = 'cloudField';

function zonalAt(zonal: readonly number[], a: number): number {
  let c = 0;
  for (let k = 0; k < 8; k++) c += (zonal[k] ?? 0) * Math.max(1 - Math.abs(a - k), 0);
  return c;
}

/** The members of the regions in the Frame block: three per region (A, B, C), orders 1250 on. */
const REGION_FIELDS = Array.from({ length: CLOUD_REGION_MAX }, (_, i) => [
  { member: `u_cloudRegion${i}A`, order: 1250 + 30 * i, lanes: 'xyzw', doc: `region ${i}: xyz unit up of its centre, w radius in metres (−1: unused)` },
  { member: `u_cloudRegion${i}B`, order: 1260 + 30 * i, lanes: 'xyzw', doc: `region ${i}: x edge in metres, y cover, z deck share, w precipitation (z, w below 0: by the rules)` },
  { member: `u_cloudRegion${i}C`, order: 1270 + 30 * i, lanes: 'xyzw', doc: `region ${i}: x base, y top of its cloud layer in metres (below 0: the volume's), zw unused` },
]).flat();

/** The 12 lanes of a region (A, B, C), or those of an unused one. */
function regionLanes(r: CloudCoverRegion | undefined): number[] {
  if (!r) return [0, 1, 0, -1, 1, 0, -1, -1, -1, -1, 0, 0];
  const l = Math.hypot(r.up[0], r.up[1], r.up[2]) || 1;
  const keep = (v: number | undefined): number => (v === undefined || !Number.isFinite(v) ? -1 : v);
  return [
    r.up[0] / l, r.up[1] / l, r.up[2] / l, Math.max(0, r.radiusM),
    Math.max(1, r.edgeM), clamp(r.cover, 0, 1), r.deck === undefined ? -1 : clamp(r.deck, 0, 1), r.rain === undefined ? -1 : clamp(r.rain, 0, 1),
    r.baseM === undefined ? -1 : Math.max(0, keep(r.baseM)), r.topM === undefined ? -1 : Math.max(0, keep(r.topM)), 0, 0,
  ];
}

/**
 * The slot of a cloud cover by place. Its members follow those of the sky and the atmosphere (orders 1200–1240); with
 * `params.regions` present those of `CLOUD_REGION_MAX` regions follow (orders 1250–1340).
 */
export function cloudFieldSlot(params: CloudCoverField): EnvSlot<CloudCoverField, CloudFieldValues> {
  const withRegions = params.regions !== undefined;
  return {
    name: CLOUD_FIELD_SLOT,
    params,
    fields: [
      { member: 'u_cloudFieldAxis', order: 1200, lanes: 'xyzw', doc: 'xyz axis of the cover profile, w patch amount' },
      { member: 'u_cloudFieldPatch', order: 1210, lanes: 'xyzw', doc: 'xyz patch drift in metres, w 1 / patch size' },
      { member: 'u_cloudFieldZonalA', order: 1220, lanes: 'xyzw', doc: 'covers at |up · axis| 0, 1/7, 2/7, 3/7' },
      { member: 'u_cloudFieldZonalB', order: 1230, lanes: 'xyzw', doc: 'covers at |up · axis| 4/7, 5/7, 6/7, 1' },
      { member: 'u_cloudFieldLight', order: 1240, lanes: 'xyzw', doc: 'x shadow darkness, y sun share of the frame, z warp, w 0 = no cover' },
      ...(withRegions ? REGION_FIELDS : []),
    ],
    compute(env, p) {
      const zonal = Array.from({ length: 8 }, (_, k) => clamp(p.zonal[k] ?? 0, 0, 1));
      const list = withRegions ? (p.regions ?? []).slice(0, CLOUD_REGION_MAX) : [];
      const any = zonal.some((z) => z > 0) || p.patchAmount > 0 || list.some((r) => r.cover > 0);
      return {
        axis: p.axis,
        patchAmount: clamp(p.patchAmount, 0, 1),
        patchOffset: p.patchOffset,
        invPatchSize: p.patchSizeM > 0 ? 1 / p.patchSizeM : 0,
        zonal,
        darkness: p.darkness,
        frameSun: cloudCoverTerms(env.cloudCover, p.darkness).sunShare,
        patchWarp: Math.max(p.patchWarp, 0),
        active: any ? 1 : 0,
        regions: withRegions ? Array.from({ length: CLOUD_REGION_MAX }, (_, i) => regionLanes(list[i])).flat() : [],
      };
    },
    lanes: (v) => [
      v.axis[0], v.axis[1], v.axis[2], v.patchAmount,
      v.patchOffset[0], v.patchOffset[1], v.patchOffset[2], v.invPatchSize,
      v.zonal[0]!, v.zonal[1]!, v.zonal[2]!, v.zonal[3]!,
      v.zonal[4]!, v.zonal[5]!, v.zonal[6]!, v.zonal[7]!,
      v.darkness, v.frameSun, v.patchWarp, v.active,
      ...v.regions,
    ],
  };
}

/** True when a cover by place was made with regions (`CloudCoverField.regions` present): its programs read them. */
export function cloudFieldHasRegions(slot: { readonly fields: readonly { member: string }[] }): boolean {
  return slot.fields.some((f) => f.member === 'u_cloudRegion0A');
}

// The value noise of the shader include `noise` on the CPU: `shaderValueNoise3` of gen-core.

/** The shader's cloud cover 0–1 at unit up `up` on a sphere of radius `radiusM`, in the frame of the field. */
export function cloudFieldCover(f: CloudCoverField, up: Vec3, radiusM: number): number {
  const a = Math.abs(up[0] * f.axis[0] + up[1] * f.axis[1] + up[2] * f.axis[2]) * 7;
  let c = zonalAt(f.zonal.map((z) => clamp(z, 0, 1)), a);
  const amount = clamp(f.patchAmount, 0, 1);
  if (amount > 0 && f.patchSizeM > 0) {
    const inv = 1 / f.patchSizeM;
    let qx = (up[0] * radiusM - f.patchOffset[0]) * inv;
    let qy = (up[1] * radiusM - f.patchOffset[1]) * inv;
    let qz = (up[2] * radiusM - f.patchOffset[2]) * inv;
    if (f.patchWarp > 0) {
      const w = f.patchWarp * (shaderValueNoise3(qx * 0.6 + 31, qy * 0.6 + 31, qz * 0.6 + 31, 73) - 0.5);
      qx += w;
      qy += w;
      qz += w;
    }
    const p = 0.65 * shaderValueNoise3(qx, qy, qz, 71) + 0.35 * shaderValueNoise3(qx * 2.3 + 17, qy * 2.3 + 17, qz * 2.3 + 17, 72);
    c += amount * (2 * p - 1);
  }
  c = clamp(c, 0, 1);
  for (const r of regionsOf(f)) c += (clamp(r.cover, 0, 1) - c) * cloudRegionWeight(r, up, radiusM);
  return c;
}

const regionsOf = (f: CloudCoverField): readonly CloudCoverRegion[] => (f.regions ? f.regions.slice(0, CLOUD_REGION_MAX) : []);

/**
 * The weight of a region at unit up `up` (the frame of the field) on a sphere of radius `radiusM`: 1 within its
 * radius, falling smoothly to 0 over its edge, measured along the chord. The shader's `cloudRegionWeight`.
 */
export function cloudRegionWeight(r: CloudCoverRegion, up: Vec3, radiusM: number): number {
  const l = Math.hypot(r.up[0], r.up[1], r.up[2]) || 1;
  const d = radiusM * Math.hypot(up[0] - r.up[0] / l, up[1] - r.up[1] / l, up[2] - r.up[2] / l);
  const radius = Math.max(0, r.radiusM);
  return 1 - smoothstep(radius, radius + Math.max(1, r.edgeM), d);
}

/**
 * The cloud type the cloud weather map holds at unit up `up`: [deck share, precipitation] from the cover there by
 * `rules` (`cloudWeatherKind`), then each region's own deck share and precipitation over its weight where it gives
 * them. The shader's twin is the weather map's fill.
 */
export function cloudFieldKind(f: CloudCoverField, up: Vec3, radiusM: number, rules: Readonly<CloudWeatherRules> = DEFAULT_CLOUD_WEATHER_RULES): [number, number] {
  const k = cloudWeatherKind(cloudFieldCover(f, up, radiusM), rules);
  for (const r of regionsOf(f)) {
    const w = cloudRegionWeight(r, up, radiusM);
    if (r.deck !== undefined) k[0] += (clamp(r.deck, 0, 1) - k[0]) * w;
    if (r.rain !== undefined) k[1] += (clamp(r.rain, 0, 1) - k[1]) * w;
  }
  return k;
}

/**
 * The cloud layer [base, top] in metres above the ground at unit up `up`: `layer` (the volume's own) where no region
 * lies, each region's own base and top over its weight where it gives them. The shader's `cloudRegionsLayer`.
 */
export function cloudFieldLayer(f: CloudCoverField, up: Vec3, radiusM: number, layer: readonly [number, number]): [number, number] {
  const out: [number, number] = [layer[0], layer[1]];
  for (const r of regionsOf(f)) {
    const w = cloudRegionWeight(r, up, radiusM);
    if (r.baseM !== undefined) out[0] += (Math.max(0, r.baseM) - out[0]) * w;
    if (r.topM !== undefined) out[1] += (Math.max(0, r.topM) - out[1]) * w;
  }
  return out;
}

/**
 * The span of heights every place's cloud layer lies in: [the lowest base, the highest top] of `layer` and the regions'
 * own layers. The volumetric clouds march a view ray over it.
 */
export function cloudFieldLayerSpan(f: CloudCoverField, layer: readonly [number, number]): [number, number] {
  const out: [number, number] = [layer[0], layer[1]];
  for (const r of regionsOf(f)) {
    if (r.baseM !== undefined) out[0] = Math.min(out[0], Math.max(0, r.baseM));
    if (r.topM !== undefined) out[1] = Math.max(out[1], Math.max(0, r.topM));
  }
  return out;
}

/**
 * Sun share S under a cloud cover where the shadow pattern has the value `noise` (0–1): the pattern's darkness and
 * thresholds and the overcast dimming of `cloudCoverTerms` for that cover. Under a closing deck (cover from 0.7 to
 * 0.78) the pattern's gaps close too, so from 0.78 the share no longer depends on `noise`.
 */
export function cloudFieldSun(cover: number, noise: number, darkness: number): number {
  const t = cloudCoverTerms(cover, darkness);
  const s = smoothstep(t.lo, t.hi, noise);
  return (1 - t.darkness * (s + (1 - s) * cloudDeckClosed(cover))) * t.sunShare;
}
