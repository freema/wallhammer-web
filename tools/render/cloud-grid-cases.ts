// Cases of check:render for the grid of the volumetric clouds (`CloudVolumeLayer` of runtime): the layer marches the
// clouds into a target smaller than the screen and keeps them in a history target of the same grid; the march, the
// accumulation and the composite map a texel of that grid to a screen pixel and back. On a screen whose width or
// height times the quality's scale is not whole, the grid's texels per pixel differ between the axes (the targets are
// rounded up on each axis), so the mapping must be one ratio per axis. A ratio shared by both axes moved the history of
// a still view by up to half a texel per frame on the other axis (stair streaks, blocks of new samples) and left the
// composite's quads short of the screen's edge.
//
// A whole engine runs on the fake WebGL context of tools/post (gl-trace.ts) at even and odd screen sizes, fractional
// scales, with and without a history; the targets the layer made and the uniforms it set for the three passes are
// read from the device, and the mapping the shaders apply is read from their text: per axis where they declare
// `u_cvGrid`, else the one ratio `u_cvView.z` on both axes (the layer before the repair). `RENDER_SRC` (a source root)
// runs the cases against another copy of the sources, e.g. a snapshot before the repair.

import { fakeCanvas, installPageStandIns } from '../post/gl-trace.ts';
import type { FakeGlState } from '../post/gl-trace.ts';
import type { Result } from './result.ts';
import { fail, pass } from './result.ts';

const SRC = new URL(process.env.RENDER_SRC ?? '../../packages/wallhammer-web/src/', import.meta.url);

type Uniform = Record<string, unknown>;
interface Fill {
  label: string;
  width: number;
  height: number;
  uniforms: Record<string, Uniform>;
}
export interface VolumeRun {
  march: Fill | null;
  accumulate: Fill | null;
  /** Uniforms set on the composite program, by name (the last value). */
  composite: Record<string, Uniform>;
  /** The picture the composite read: its size. */
  picture: [number, number] | null;
  /** Sources of the programs whose label starts with "cloud volume". */
  sources: { label: string; vs: string; fs: string }[];
  /** What `tune`'s engine handed back after the last frame (`after`). */
  after?: unknown;
}

const libs = async (): Promise<Record<'runtime' | 'gpu', Record<string, any>> & { camera: typeof import('../../packages/wallhammer-web/src/camera/index.ts'); core: typeof import('../../packages/wallhammer-web/src/core/index.ts') }> => {
  const at = (p: string): Promise<any> => import(new URL(p, SRC).href);
  return { runtime: await at('runtime/index.ts'), camera: await at('camera/index.ts'), core: await at('core/index.ts'), gpu: await at('gpu/index.ts') };
};

/** Three frames of an engine with volumetric clouds on a fake context of `width` × `height`; what the layer did in the last. */
export async function runVolume(width: number, height: number, scale: number, history: boolean, rainShafts?: number, tune?: (engine: any) => void): Promise<VolumeRun> {
  installPageStandIns();
  const L = await libs();
  const log: string[] = [];
  const state: FakeGlState = { width, height, lost: false, extensions: new Set(['EXT_clip_control', 'EXT_color_buffer_float', 'EXT_color_buffer_half_float', 'WEBGL_lose_context']) };
  const canvas = fakeCanvas(log, state);
  const view = new L.camera.PerspectiveOrbitRig({ fovYDeg: 50, minDistanceM: 5, maxDistanceM: 4000 }, { state: { yawDeg: 30, pitchDeg: -10, distance: 300 } });
  view.target = [0, 200, 0];
  const engine = L.runtime.createEngine({
    canvas,
    view,
    palette: L.core.definePalette({ a: '#808080' }),
    background: [0.1, 0.12, 0.2],
    environment: { mode: 'day', site: { latitudeDeg: 50, longitudeDeg: 0, dayOfYear: 200, utcOffsetHours: 0 }, hour: 13, weather: { cloudCover: 0.5 } },
    renderer: { depth: 'reversed' },
    cloudVolume: { quality: { scale }, history },
  });
  engine.env.day?.pause?.();
  // No rain shafts: the eye under the base then keeps the composite's quads at the layer's start (its 'tile' program).
  if (rainShafts !== undefined && engine.cloudVolume) engine.cloudVolume.rainShafts = rainShafts;
  tune?.(engine);
  // Without bounds the renderer draws no frame.
  engine.renderer.bounds = { min: [-20, -1, -20], max: [20, 6, 20] };
  const device = engine.renderer.device;
  const run: VolumeRun = { march: null, accumulate: null, composite: {}, picture: null, sources: [] };
  const labelOf = (p: unknown): string => ((p as { made?: { label?: string } }).made?.label ?? '');
  const fill = device.fill.bind(device);
  device.fill = (t: { width: number; height: number }, program: unknown, uniforms: Record<string, Uniform> = {}): void => {
    const label = labelOf(program);
    const f: Fill = { label, width: t.width, height: t.height, uniforms };
    if (label === 'cloud volume march') run.march = f;
    if (label === 'cloud volume accumulate') run.accumulate = f;
    fill(t, program, uniforms);
  };
  const proto = L.gpu.Program.prototype as { set(name: string, v: Uniform): void };
  const set = proto.set;
  proto.set = function (this: unknown, name: string, v: Uniform): void {
    if (labelOf(this).startsWith('cloud volume composite')) run.composite[name] = v;
    set.call(this, name, v);
  };
  try {
    for (let i = 0; i < 3; i++) {
      run.march = run.accumulate = null;
      run.composite = {};
      engine.renderNow();
      view.setState({ yawDeg: view.state().yawDeg + 0.001 });
    }
    const layer = engine.cloudVolume;
    run.after = (engine as { after?: () => unknown }).after?.();
    const pic = layer?.targetTextures as { width: number; height: number } | null;
    run.picture = pic ? [pic.width, pic.height] : null;
    for (const p of (device as { programs: unknown[] }).programs) {
      const made = (p as { made?: { label: string; vs: string; fs: string } }).made;
      if (made?.label.startsWith('cloud volume')) run.sources.push({ label: made.label, vs: made.vs, fs: made.fs });
    }
  } finally {
    proto.set = set;
    engine.dispose();
  }
  return run;
}

const vec = (u: Uniform | undefined, n: 'vec2' | 'vec4'): number[] | null => (u && Array.isArray(u[n]) ? (u[n] as number[]) : null);

/**
 * The texels of the layer's grid per screen pixel that the shaders apply, per axis: `u_cvGrid` where the program
 * declares it, else `u_cvView.z` on both axes.
 */
function gridOf(uniforms: Record<string, Uniform>, source: string): [number, number] | null {
  if (/uniform\s+vec2\s+u_cvGrid\s*;/.test(source)) {
    const g = vec(uniforms.u_cvGrid, 'vec2');
    return g ? [g[0]!, g[1]!] : null;
  }
  const v = vec(uniforms.u_cvView, 'vec4');
  return v ? [v[2]!, v[2]!] : null;
}

/**
 * How far (in texels of the grid) the place a still view finds a grid texel at in the last frame's picture lies from
 * the texel itself, at worst over the axis: a texel t's ray goes through the pixel (t + 0.5) / g, the screen place
 * pixel / size, and the history is read at place · texels − 0.5.
 */
function worstOffset(texels: number, size: number, g: number): number {
  let worst = 0;
  for (const t of [0, texels >> 1, texels - 1]) {
    const pixel = (t + 0.5) / g;
    worst = Math.max(worst, Math.abs((pixel / size) * texels - 0.5 - t));
  }
  return worst;
}

/** Screen sizes: the even baseline, an odd width, an odd height, both odd, and sizes whose grid height is a whole number of tiles. */
const SIZES: readonly [number, number][] = [
  [320, 180],
  [321, 180],
  [320, 181],
  [321, 181],
  [321, 176],
  [998, 377],
];
/** Fractional scales of the clouds' grid: the medium and the low quality's, and one in between. */
const SCALES = [0.5, 0.35, 0.7];

async function grid(history: boolean): Promise<Result> {
  const env = await import(new URL('env/index.ts', SRC).href);
  const problems: string[] = [];
  const seen: string[] = [];
  let runs = 0;
  for (const [W, H] of SIZES) {
    for (const scale of SCALES) {
      const r = await runVolume(W, H, scale, history);
      runs++;
      const tag = `${W}×${H} at ${scale}${history ? '' : ' without history'}`;
      if (!r.march || !r.picture) {
        problems.push(`${tag}: the layer did not march (march ${r.march ? 'yes' : 'no'}, picture ${r.picture ? 'yes' : 'no'})`);
        continue;
      }
      if (history && !r.accumulate) {
        problems.push(`${tag}: no accumulation`);
        continue;
      }
      // The grid: the history target, or without one the march target (the picture either way).
      const [gw, gh] = r.picture;
      const [tw, th] = env.cloudVolumeTargetSize(W, H, scale) as [number, number];
      if (history && (gw !== tw || gh !== th)) problems.push(`${tag}: history ${gw}×${gh}, wanted ${tw}×${th}`);
      if (!history && (r.march.width !== gw || r.march.height !== gh)) problems.push(`${tag}: march ${r.march.width}×${r.march.height} is not the picture ${gw}×${gh}`);
      if (history && (r.march.width * 2 < gw || r.march.height * 2 < gh)) problems.push(`${tag}: the march ${r.march.width}×${r.march.height} does not reach every texel of ${gw}×${gh}`);
      const passes: [string, Record<string, Uniform>, string][] = [
        ['march', r.march.uniforms, r.sources.find((s) => s.label === 'cloud volume march')?.fs ?? ''],
        ...(r.accumulate ? [['accumulation', r.accumulate.uniforms, r.sources.find((s) => s.label === 'cloud volume accumulate')?.fs ?? ''] as [string, Record<string, Uniform>, string]] : []),
        ['composite', r.composite, r.sources.filter((s) => s.label.startsWith('cloud volume composite')).map((s) => s.vs + s.fs).join('\n')],
      ];
      for (const [name, uniforms, source] of passes) {
        const g = gridOf(uniforms, source);
        if (!g) {
          problems.push(`${tag}: ${name} has no grid ratio`);
          continue;
        }
        const ox = worstOffset(gw, W, g[0]);
        const oy = worstOffset(gh, H, g[1]);
        if (ox > 1e-3 || oy > 1e-3) problems.push(`${tag}: ${name} maps grid texels ${ox.toFixed(3)} (across) and ${oy.toFixed(3)} (down) texels off their place`);
      }
      // The composite's quads: one per tile of the picture, together over the screen. The edge of a quad in pixels is
      // `u_cvTiling.y / u_cvGrid` per axis where the vertex shader says so, else `u_cvTiling.y` on both axes.
      const tiling = vec(r.composite.u_cvTiling, 'vec4');
      const vs = r.sources.filter((s) => s.label.startsWith('cloud volume composite')).map((s) => s.vs).join('\n');
      const g = gridOf(r.composite, vs);
      if (tiling && g) {
        const [tx, ty] = env.cloudVolumeTiles(gw, gh) as [number, number];
        if (tiling[0] !== tx) problems.push(`${tag}: ${tiling[0]} tiles across, wanted ${tx}`);
        const perAxis = vs.includes('u_cvTiling.y / u_cvGrid');
        const ex = perAxis ? tiling[1]! / g[0] : tiling[1]!;
        const ey = perAxis ? tiling[1]! / g[1] : tiling[1]!;
        if (tx * ex < W - 1e-6 || ty * ey < H - 1e-6) problems.push(`${tag}: the quads reach ${(tx * ex).toFixed(2)} × ${(ty * ey).toFixed(2)} pixels of ${W} × ${H}`);
        if ((tx - 1) * ex >= W || (ty - 1) * ey >= H) problems.push(`${tag}: a row or column of quads lies off the screen`);
      } else problems.push(`${tag}: no tiling of the composite`);
      if (seen.length < 4) seen.push(`${W}×${H}@${scale}: grid ${gw}×${gh}`);
    }
  }
  const all = process.env.RENDER_ALL === '1';
  if (problems.length) return fail(`${problems.length} problem(s) in ${runs} runs: ${problems.slice(0, all ? problems.length : 8).join('; ')}${problems.length > 8 && !all ? '; …' : ''}`);
  return pass(`${runs} runs (${SIZES.map(([w, h]) => `${w}×${h}`).join(', ')} at scales ${SCALES.join(', ')}): every grid texel of the march, the accumulation and the composite maps to its own place within 0.001 texel on both axes, the quads cover the screen (${seen.join('; ')}, …)`);
}

/** The three passes apply one ratio per axis: no pass reads `u_cvView.z`, every pass that maps declares `u_cvGrid`. */
async function shaderText(): Promise<Result> {
  const a = await runVolume(321, 181, 0.5, true);
  const b = await runVolume(321, 181, 0.5, true, 0);
  const r = { sources: [...a.sources, ...b.sources.filter((s) => !a.sources.some((o) => o.label === s.label))] };
  const problems: string[] = [];
  const names = r.sources.map((s) => s.label);
  for (const want of ['cloud volume composite (tile)', 'cloud volume composite (fragment)']) if (!names.includes(want)) problems.push(`no program "${want}"`);
  for (const want of ['cloud volume march', 'cloud volume accumulate']) if (!names.includes(want)) problems.push(`no program "${want}"`);
  if (!names.some((n) => n.startsWith('cloud volume composite'))) problems.push('no composite program');
  for (const s of r.sources) {
    for (const [stage, text] of [['vs', s.vs], ['fs', s.fs]] as const) {
      if (/u_cvView\.z/.test(text)) problems.push(`${s.label} (${stage}) reads u_cvView.z, one ratio for both axes`);
      const maps = /cvRay\(|gl_FragCoord\.xy\s*\*|u_cvTiling/.test(text.replace(/\/\/[^\n]*/g, ''));
      if (maps && !/uniform\s+vec2\s+u_cvGrid\s*;/.test(text)) problems.push(`${s.label} (${stage}) maps pixels without u_cvGrid`);
    }
  }
  if (problems.length) return fail(problems.join('; '));
  return pass(`${names.join(', ')}: per-axis u_cvGrid, no u_cvView.z`);
}

export const CLOUD_GRID_CASES: [string, () => Promise<Result>][] = [
  ['cloud-grid-history', () => grid(true)],
  ['cloud-grid-no-history', () => grid(false)],
  ['cloud-grid-shader-text', shaderText],
];
