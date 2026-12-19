// Cases of check:render for the regions of the cloud cover by place (`CloudCoverField.regions` of env): local patches
// with a cover, a cloud type and a cloud layer of their own. The CPU (`cloudFieldCover`, `cloudFieldKind`,
// `cloudFieldLayer`, `cloudRegionWeight`) and the shaders (`CLOUD_REGIONS_GLSL`) read the same lanes of the Frame
// block; the shader's arithmetic is mirrored here from its text's terms and evaluated on the lanes the slot packs, and
// held against the CPU at places inside, on the edge of and outside the regions. A whole engine on the fake WebGL
// context of tools/post (gl-trace.ts) shows that without regions the slot and the clouds' programs carry nothing of
// them, and with them the volume marches over the span of every place's layer and reads its own layer apart.
// `RENDER_SRC` (a source root) runs the cases against another copy of the sources.

import { fakeCanvas, installPageStandIns } from '../post/gl-trace.ts';
import type { FakeGlState } from '../post/gl-trace.ts';
import type { Result } from './result.ts';
import { fail, pass } from './result.ts';

const SRC = new URL(process.env.RENDER_SRC ?? '../../packages/wallhammer-web/src/', import.meta.url);
const at = (p: string): Promise<Record<string, any>> => import(new URL(p, SRC).href) as Promise<Record<string, any>>;

type V3 = [number, number, number];
const R = 100_000;
const norm = (v: V3): V3 => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};
/** The unit up `m` metres along the sphere from `c` toward `toward`. */
function walk(c: V3, toward: V3, m: number): V3 {
  const k = c[0] * toward[0] + c[1] * toward[1] + c[2] * toward[2];
  const t = norm([toward[0] - c[0] * k, toward[1] - c[1] * k, toward[2] - c[2] * k]);
  const a = m / R;
  return norm([c[0] * Math.cos(a) + t[0] * Math.sin(a), c[1] * Math.cos(a) + t[1] * Math.sin(a), c[2] * Math.cos(a) + t[2] * Math.sin(a)]);
}

const FIELD = { axis: [0, 1, 0] as V3, zonal: [0.3, 0.3, 0.35, 0.4, 0.45, 0.5, 0.5, 0.5], patchAmount: 0.3, patchSizeM: 30_000, patchWarp: 0.5, patchOffset: [0, 0, 0] as V3, darkness: 0.3 };
const A: V3 = norm([0.2, 1, 0.1]);
const B: V3 = norm([0.35, 1, -0.05]);
/** Two regions that overlap (the second laid over the first), one with a layer of its own, one with a top only. */
const REGIONS = [
  { up: A, radiusM: 9000, edgeM: 7000, cover: 1, deck: 1, rain: 0, baseM: 300, topM: 1300 },
  { up: B, radiusM: 4000, edgeM: 3000, cover: 0.2, topM: 5000 },
];
const LAYER: [number, number] = [1500, 4000];

const smoothstep = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
const step = (e: number, x: number): number => (x < e ? 0 : 1);

/** `CLOUD_REGIONS_GLSL` on the lanes of the slot (12 per region: A xyzw, B xyzw, C xyzw). */
function shaderTwin(lanes: readonly number[]) {
  const regions = Array.from({ length: lanes.length / 12 }, (_, i) => lanes.slice(i * 12, i * 12 + 12));
  const weight = (up: V3, ra: number[], edge: number): number => {
    if (ra[3]! < 0) return 0;
    return 1 - smoothstep(ra[3]!, ra[3]! + Math.max(edge, 1), R * Math.hypot(up[0] - ra[0]!, up[1] - ra[1]!, up[2] - ra[2]!));
  };
  return {
    cover: (up: V3, c: number): number => regions.reduce((acc, l) => mix(acc, l[5]!, weight(up, l.slice(0, 4), l[4]!)), c),
    kind: (up: V3, k: [number, number]): [number, number] =>
      regions.reduce<[number, number]>((acc, l) => {
        const w = weight(up, l.slice(0, 4), l[4]!);
        return [mix(acc[0], l[6]!, w * step(0, l[6]!)), mix(acc[1], l[7]!, w * step(0, l[7]!))];
      }, k),
    layer: (up: V3, layer: [number, number]): [number, number] =>
      regions.reduce<[number, number]>((acc, l) => {
        const w = weight(up, l.slice(0, 4), l[4]!);
        return [mix(acc[0], l[8]!, w * step(0, l[8]!)), mix(acc[1], l[9]!, w * step(0, l[9]!))];
      }, layer),
  };
}

/** The shader's region functions are the text the mirror above follows. */
const GLSL_TERMS = [
  'float cloudRegionWeight(vec3 up, float radiusM, vec4 a, float edge)',
  'if (a.w < 0.0) return 0.0;',
  'return 1.0 - smoothstep(a.w, a.w + max(edge, 1.0), radiusM * length(up - a.xyz));',
  'c = mix(c, rb[i].y, cloudRegionWeight(up, radiusM, ra[i], rb[i].x));',
  'kind = mix(kind, rb[i].zw, w * step(0.0, rb[i].zw));',
  'layer = mix(layer, rc[i].xy, w * step(0.0, rc[i].xy));',
];

/** The CPU twin and the shader's arithmetic on the packed lanes agree inside, on the edge of and outside the regions. */
async function twin(): Promise<Result> {
  const env = await at('env/index.ts');
  const problems: string[] = [];
  const glsl: unknown = env.CLOUD_REGIONS_GLSL;
  if (typeof glsl !== 'string') return fail('no CLOUD_REGIONS_GLSL in env');
  for (const t of GLSL_TERMS) if (!glsl.includes(t)) problems.push(`the GLSL lacks "${t}"`);
  const field = { ...FIELD, regions: REGIONS };
  const slot = env.cloudFieldSlot(field);
  const values = slot.compute({ cloudCover: 0.5 }, field);
  const lanes: number[] = slot.lanes(values);
  const regionLanes = lanes.slice(20);
  if (regionLanes.length !== 12 * env.CLOUD_REGION_MAX) problems.push(`${regionLanes.length} region lanes, want ${12 * env.CLOUD_REGION_MAX}`);
  const shader = shaderTwin(regionLanes);
  const plain = { ...FIELD };
  let worst = 0;
  let places = 0;
  const check = (up: V3): void => {
    places++;
    const base = env.cloudFieldCover(plain, up, R) as number;
    // The weather map's fill takes the type by the rules from the cover with the regions laid over it, then lays the
    // regions' own types over that.
    const kindBase = env.cloudWeatherKind(shader.cover(up, base)) as [number, number];
    const pairs: [number, number][] = [
      [env.cloudFieldCover(field, up, R), shader.cover(up, base)],
      ...(env.cloudFieldKind(field, up, R) as number[]).map((v, i) => [v, shader.kind(up, kindBase)[i]!] as [number, number]),
      ...(env.cloudFieldLayer(field, up, R, LAYER) as number[]).map((v, i) => [v, shader.layer(up, LAYER)[i]!] as [number, number]),
    ];
    for (const [cpu, gpu] of pairs) worst = Math.max(worst, Math.abs(cpu - gpu) / Math.max(1, Math.abs(cpu)));
  };
  for (const c of [A, B]) for (const m of [0, 2000, 8999, 9000, 12_000, 15_999, 16_000, 20_000, 40_000]) for (const toward of [[1, 0, 0], [0, 0, 1], [-1, 0.2, 0.3]] as V3[]) check(walk(c, toward, m));
  if (worst > 1e-5) problems.push(`CPU and shader twin differ by ${worst.toExponential(2)}`);
  // The numbers the docs promise: the region's own inside, the field's beyond the edge, halfway on the edge's middle.
  const inside = walk(A, [0, 0, -1], 1000);
  const outside = walk(A, [0, 0, -1], 30_000);
  const near = (a: number, b: number): boolean => Math.abs(a - b) < 1e-5;
  if (!near(env.cloudFieldCover({ ...FIELD, regions: [REGIONS[0]] }, inside, R), 1)) problems.push('cover inside the region is not its own');
  if (!near(env.cloudFieldCover({ ...FIELD, regions: [REGIONS[0]] }, outside, R), env.cloudFieldCover(plain, outside, R))) problems.push('cover beyond the edge is not the field\'s');
  // The distance is along the chord: the middle of the edge 12.5 km away along it.
  const mid = walk(A, [1, 0, 0], 2 * R * Math.asin(12_500 / (2 * R)));
  if (!near(env.cloudRegionWeight(REGIONS[0], mid, R), 0.5)) problems.push(`weight on the middle of the edge ${env.cloudRegionWeight(REGIONS[0], mid, R)}`);
  const lay = env.cloudFieldLayer({ ...FIELD, regions: [REGIONS[0]] }, inside, R, LAYER) as number[];
  if (!near(lay[0]!, 300) || !near(lay[1]!, 1300)) problems.push(`layer inside ${lay.join('–')}`);
  const span = env.cloudFieldLayerSpan(field, LAYER) as number[];
  if (span[0] !== 300 || span[1] !== 5000) problems.push(`span ${span.join('–')}`);
  // A region with no cover laid over (cover 0, no deck) clears the cover inside.
  if (!near(env.cloudFieldCover({ ...FIELD, regions: [{ up: A, radiusM: 5000, edgeM: 100, cover: 0 }] }, inside, R), 0)) problems.push('a clear region does not clear');
  // More than CLOUD_REGION_MAX regions: the rest are left out on both sides.
  const many = Array.from({ length: env.CLOUD_REGION_MAX + 2 }, (_, i) => ({ up: walk(A, [1, 0, 0], i * 1000), radiusM: 300, edgeM: 100, cover: i / 10 }));
  const manyLanes = env.cloudFieldSlot({ ...FIELD, regions: many }).lanes(env.cloudFieldSlot({ ...FIELD, regions: many }).compute({ cloudCover: 0.5 }, { ...FIELD, regions: many }));
  if (manyLanes.length !== lanes.length) problems.push('more regions than CLOUD_REGION_MAX change the block');
  return problems.length ? fail(problems.join('; ')) : pass(`${places} places, CPU and shader twin within ${worst.toExponential(1)}`);
}

interface EngineRun {
  members: string[];
  sources: { label: string; text: string }[];
  march: Record<string, { vec4?: number[] }> | null;
}

/** Four frames of an engine with radial up, a cover by place, the cloud shell and the volume on a fake context. */
async function runPlanet(regions: readonly unknown[] | undefined): Promise<EngineRun> {
  installPageStandIns();
  const runtime = await at('runtime/index.ts');
  const camera = await at('camera/index.ts') as typeof import('../../packages/wallhammer-web/src/camera/index.ts');
  const core = await at('core/index.ts') as typeof import('../../packages/wallhammer-web/src/core/index.ts');
  const env = await at('env/index.ts');
  const log: string[] = [];
  const state: FakeGlState = { width: 320, height: 180, lost: false, extensions: new Set(['EXT_clip_control', 'EXT_color_buffer_float', 'EXT_color_buffer_half_float', 'WEBGL_lose_context']) };
  const view = new camera.PerspectiveOrbitRig({ fovYDeg: 50, minDistanceM: 5, maxDistanceM: 4000 }, { state: { yawDeg: 30, pitchDeg: -10, distance: 300 } });
  view.target = [0, 200, 0];
  const slot = env.cloudFieldSlot({ ...FIELD, ...(regions ? { regions } : {}) });
  const engine = runtime.createEngine({
    canvas: fakeCanvas(log, state),
    view,
    slots: [slot],
    palette: core.definePalette({ a: '#808080' }),
    background: [0.1, 0.12, 0.2],
    environment: { mode: 'day', site: { latitudeDeg: 50, longitudeDeg: 0, dayOfYear: 200, utcOffsetHours: 0 }, hour: 13, weather: { cloudCover: 0.5 } },
    renderer: { depth: 'reversed', radialUp: { center: [0, -R, 0], radiusM: R } },
    cloudVolume: true,
    cloudShadows: true,
  });
  const shell = new runtime.CloudShellLayer(engine.renderer, engine.link);
  shell.baseRadiusM = R;
  shell.center = [0, -R, 0];
  engine.add(shell);
  engine.cloudVolume.shell = shell;
  engine.renderer.bounds = { min: [-20, -1, -20], max: [20, 6, 20] };
  const device = engine.renderer.device;
  const run: EngineRun = { members: slot.fields.map((f: { member: string }) => f.member), sources: [], march: null };
  const fill = device.fill.bind(device);
  device.fill = (t: unknown, program: { made?: { label?: string } }, uniforms: Record<string, { vec4?: number[] }> = {}): void => {
    if (program?.made?.label === 'cloud volume march') run.march = uniforms;
    fill(t, program, uniforms);
  };
  try {
    for (let i = 0; i < 4; i++) engine.renderNow();
    for (let i = 0; i < 400 && !engine.cloudVolume.noise.ready; i++) engine.renderNow();
    for (let i = 0; i < 4; i++) engine.renderNow();
    for (const p of (device as { programs: unknown[] }).programs) {
      const made = (p as { made?: { label: string; vs: string; fs: string } }).made;
      if (made && /cloud/.test(made.label)) run.sources.push({ label: made.label, text: made.vs + made.fs });
    }
  } finally {
    engine.dispose();
  }
  return run;
}

/** Without regions the slot has no region members and no cloud program reads anything of them. */
async function off(): Promise<Result> {
  const r = await runPlanet(undefined);
  const problems: string[] = [];
  if (r.members.some((m) => m.startsWith('u_cloudRegion'))) problems.push('the slot has region members');
  for (const s of r.sources) if (/cloudRegion|u_cvLayer|cvLayerAt/.test(s.text)) problems.push(`"${s.label}" reads regions`);
  for (const want of ['cloud volume march', 'cloud shell (volume)']) if (!r.sources.some((s) => s.label === want)) problems.push(`no program "${want}"`);
  const slab = r.march?.u_cvSlab?.vec4;
  if (!slab || slab[0] !== 1500 || slab[1] !== 4000) problems.push(`u_cvSlab ${slab?.join(', ')}`);
  if (r.march && 'u_cvLayer' in r.march) problems.push('the march sets u_cvLayer');
  return problems.length ? fail(problems.join('; ')) : pass(`${r.sources.length} cloud programs, none reads regions`);
}

/** With regions the volume's march, the shell and the shadow read the layer by place over the span of every layer. */
async function on(): Promise<Result> {
  const r = await runPlanet(REGIONS);
  const problems: string[] = [];
  const members = r.members.filter((m) => m.startsWith('u_cloudRegion'));
  if (members.length !== 12) problems.push(`${members.length} region members`);
  for (const want of ['cloud volume march', 'cloud shell (volume)']) {
    const s = r.sources.find((x) => x.label === want);
    if (!s) problems.push(`no program "${want}"`);
    else for (const t of ['cvLayerAt(', 'cvLayerClip(', 'cloudRegionsLayer(']) if (!s.text.includes(t)) problems.push(`"${want}" lacks ${t}`);
  }
  if (!r.sources.some((s) => s.label.startsWith('cloud shadow') && s.text.includes('cvLayerClip('))) problems.push('the cloud shadow does not read the layer by place');
  // The volume's own layer is 1500–4000 (the default shape); the regions reach down to 300 and up to 5000.
  const slab = r.march?.u_cvSlab?.vec4;
  const layer = r.march?.u_cvLayer?.vec4;
  if (!slab || slab[0] !== 300 || slab[1] !== 5000) problems.push(`u_cvSlab ${slab?.join(', ')}, want the span 300, 5000`);
  if (!layer || layer[0] !== 1500 || layer[1] !== 4000) problems.push(`u_cvLayer ${layer?.join(', ')}, want the volume's own 1500, 4000`);
  return problems.length ? fail(problems.join('; ')) : pass('march, shell and shadow read the layer by place; slab the span, layer the own');
}

export const CLOUD_REGION_CASES: [string, () => Promise<Result>][] = [
  ['cloud regions: the CPU and the shader twin agree on cover, type and layer', twin],
  ['cloud regions: without regions nothing of them in the slot or the programs', off],
  ['cloud regions: with regions the clouds read the layer by place', on],
];
