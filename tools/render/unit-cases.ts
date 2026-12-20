// Cases of check:render for the texture units the engine holds for the layers of a frame (`TEXTURE_UNITS` of base:
// the shadow map, the cloud shadow texture, the atmosphere's tables, the light horizon). The engine binds them once
// (the renderer at the start of the main passes, the cloud shadow layer and the atmosphere layer in their own calls)
// and every later layer reads them without binding them again. A layer that bound its own textures on such units and
// emptied them after its draw left every later layer without its light (black). The renderer now checks the held
// units around every layer's `prepare` and `draw`, binds a held texture back where a layer left another one, and says
// so once per layer and unit (or throws, `RendererOptions.heldUnits: 'throw'`).
//
// What a later layer finds is read from the fake WebGL context's own log (tools/post/gl-trace.ts: `activeTexture`,
// `bindTexture`, `deleteTexture`), not from the engine's bookkeeping, so the cases also run against the sources before
// the repair (`RENDER_SRC`, as in cloud-grid-cases.ts) and fail there.

import { constant, fakeCanvas, installPageStandIns } from '../post/gl-trace.ts';
import type { FakeGlState } from '../post/gl-trace.ts';
import type { Result } from './result.ts';
import { fail, pass } from './result.ts';

const SRC = new URL(process.env.RENDER_SRC ?? '../../packages/wallhammer-web/src/', import.meta.url);
const at = (p: string): Promise<Record<string, any>> => import(new URL(p, SRC).href) as Promise<Record<string, any>>;

/** The held units and what holds them. */
const HELD: readonly [number, string][] = [
  [0, 'shadow map'],
  [12, 'cloud shadow'],
  [14, "atmosphere's tables"],
  [15, 'light horizon'],
];
const R = 100_000;

/** The 2D texture on every unit after the log's first `upTo` lines (handles as `#textureN`, null for none). */
function bindingsAt(log: readonly string[], upTo: number): Map<number, string | null> {
  const T0 = constant('TEXTURE0');
  const T2D = constant('TEXTURE_2D');
  let active = 0;
  const units = new Map<number, string | null>();
  for (let i = 0; i < upTo; i++) {
    const l = log[i]!;
    if (l.startsWith('activeTexture(')) active = Number(l.slice(14, -1)) - T0;
    else if (l.startsWith(`bindTexture(${T2D},`)) {
      const h = l.slice(`bindTexture(${T2D},`.length, -1);
      units.set(active, h === 'null' ? null : h);
    }
    else if (l.startsWith('deleteTexture(')) {
      const h = l.slice(14, -1);
      for (const [u, t] of units) if (t === h) units.set(u, null);
    }
  }
  return units;
}

/** The index of the last line equal to `marker`. */
const lastIndex = (log: readonly string[], marker: string): number => log.lastIndexOf(marker);

type LayerKind = 'leaves' | 'restores' | 'none';

interface UnitRun {
  log: string[];
  warnings: string[];
  error: Error | null;
  clashes: unknown[] | undefined;
}

/**
 * An engine on a sphere with cloud shadows, the atmosphere and shadow cascades (so all four held units are bound),
 * one layer of `kind` drawn in the colour pass and a probe layer after it; `frames` frames.
 */
async function unitRun(kind: LayerKind, o: { heldUnits?: 'restore' | 'throw'; frames?: number; cloudVolume?: boolean; precipitation?: boolean } = {}): Promise<UnitRun> {
  installPageStandIns();
  const runtime = await at('runtime/index.ts');
  const camera = await at('camera/index.ts') as typeof import('../../packages/wallhammer-web/src/camera/index.ts');
  const core = await at('core/index.ts') as typeof import('../../packages/wallhammer-web/src/core/index.ts');
  const env = await at('env/index.ts');
  const log: string[] = [];
  const state: FakeGlState = { width: 320, height: 180, lost: false, extensions: new Set(['EXT_clip_control', 'EXT_color_buffer_float', 'EXT_color_buffer_half_float', 'WEBGL_lose_context']) };
  const canvas = fakeCanvas(log, state);
  const view = new camera.PerspectiveOrbitRig({ fovYDeg: 50, minDistanceM: 5, maxDistanceM: 4000 }, { state: { yawDeg: 30, pitchDeg: 20, distance: 300 } });
  view.target = [0, 20, 0];
  const engine = runtime.createEngine({
    canvas,
    view,
    palette: core.definePalette({ a: '#808080' }),
    background: [0.1, 0.12, 0.2],
    environment: { mode: 'day', site: { latitudeDeg: 50, longitudeDeg: 0, dayOfYear: 200, utcOffsetHours: 0 }, hour: 13, weather: { cloudCover: 0.5 } },
    renderer: { depth: 'reversed', radialUp: { center: [0, -R, 0], radiusM: R }, shadows: { mode: 'cascades' }, ...(o.heldUnits ? { heldUnits: o.heldUnits } : {}) },
    atmosphere: env.atmosphereFor(R, 30_000),
    cloudShadows: true,
    ...(o.cloudVolume ? { cloudVolume: true } : {}),
    ...(o.precipitation ? { precipitation: true } : {}),
  });
  engine.env.day?.pause?.();
  const renderer = engine.renderer;
  renderer.bounds = { min: [-200, -10, -200], max: [200, 60, 200] };
  const device = renderer.device;
  const own = device.pixelTexture([255, 0, 255, 255]);
  const layer = {
    name: 'own-units',
    prepare(d: any): void {
      if (kind !== 'leaves') return;
      // In its own prepare too: its own texture on the cloud shadow's unit, emptied afterwards.
      d.texture(12, own);
      d.texture(12, null);
    },
    draw(ctx: any): void {
      if (ctx.pass !== 'color') return;
      log.push('— own-units draw');
      const d = ctx.device;
      if (kind === 'leaves') {
        // Three textures of its own on the held units 12, 14 and 15, the units emptied after the draw.
        d.texture(12, own);
        d.texture(14, own);
        d.texture(15, own);
        d.texture(12, null);
        d.texture(14, null);
        d.texture(15, null);
      } else if (kind === 'restores') {
        // Its own texture on the cloud shadow's unit for its draw, and the cloud shadow texture put back after.
        d.texture(12, own);
        d.texture(12, engine.cloudShadows.texture);
      }
      log.push('— own-units done');
    },
  };
  const probe = {
    name: 'probe',
    draw(ctx: any): void {
      if (ctx.pass === 'color') log.push('— probe draw');
    },
  };
  engine.add(layer);
  engine.add(probe);
  const warnings: string[] = [];
  const warn = console.warn;
  console.warn = (...a: unknown[]): void => void warnings.push(a.map(String).join(' '));
  let error: Error | null = null;
  try {
    for (let i = 0; i < (o.frames ?? 3); i++) {
      log.push(`— frame ${i}`);
      try {
        engine.renderNow();
      } catch (e) {
        error ??= e as Error;
      }
      view.setState({ yawDeg: view.state().yawDeg + 1 });
    }
  } finally {
    console.warn = warn;
  }
  const clashes = (renderer as { heldClashes?: unknown[] }).heldClashes;
  engine.dispose();
  return { log, warnings, error, clashes };
}

/** What the probe found on the held units against what they held when the layer began, in the last frame. */
function compare(r: UnitRun): { lost: string[]; held: string[] } {
  const start = lastIndex(r.log, '— own-units draw');
  const probe = lastIndex(r.log, '— probe draw');
  if (start < 0 || probe < start) return { lost: ['the layer or the probe was not drawn'], held: [] };
  const before = bindingsAt(r.log, start);
  const after = bindingsAt(r.log, probe);
  const lost: string[] = [];
  const held: string[] = [];
  for (const [unit, what] of HELD) {
    const b = before.get(unit) ?? null;
    const a = after.get(unit) ?? null;
    if (b === null) lost.push(`unit ${unit} (${what}) held nothing before the layer`);
    else if (a !== b) lost.push(`unit ${unit} (${what}): ${b} before the layer, ${a} at the probe`);
    else held.push(`${unit} ${b}`);
  }
  return { lost, held };
}

async function plan(): Promise<Result> {
  const base = await at('base/index.ts');
  const render = await at('render/index.ts');
  const env = await at('env/index.ts');
  const U = base.TEXTURE_UNITS;
  if (!U) return fail('no TEXTURE_UNITS in base');
  const problems: string[] = [];
  const pairs: [string, number, number][] = [
    ['SHADOW_MAP_UNIT', render.SHADOW_MAP_UNIT, U.shadowMap],
    ['SHADOW_HORIZON_UNIT', render.SHADOW_HORIZON_UNIT, U.shadowHorizon],
    ['SHADOW_PREV_UNIT', render.SHADOW_PREV_UNIT, U.shadowMapPrev],
    ['CLOUD_SHADOW_UNIT', env.CLOUD_SHADOW_UNIT, U.cloudShadow],
    ['ATMOSPHERE_TABLE_UNIT', env.ATMOSPHERE_TABLE_UNIT, U.atmosphereTables],
  ];
  for (const [name, a, b] of pairs) if (a !== b) problems.push(`${name} ${a} ≠ TEXTURE_UNITS ${b}`);
  const held = [...base.HELD_TEXTURE_UNITS].join(',');
  if (held !== '0,12,14,15,16') problems.push(`HELD_TEXTURE_UNITS ${held}`);
  const { first, last } = base.LAYER_TEXTURE_UNITS;
  if (first !== 1 || last !== 11) problems.push(`LAYER_TEXTURE_UNITS ${first}–${last}`);
  for (let i = 0; i <= last - first; i++) if (base.layerTextureUnit(i) !== first + i) problems.push(`layerTextureUnit(${i}) = ${base.layerTextureUnit(i)}`);
  for (const bad of [-1, 11, 1.5, Number.NaN]) {
    let threw = false;
    try {
      base.layerTextureUnit(bad);
    } catch {
      threw = true;
    }
    if (!threw) problems.push(`layerTextureUnit(${bad}) did not throw`);
  }
  for (const u of base.HELD_TEXTURE_UNITS) if (u >= first && u <= last) problems.push(`held unit ${u} lies among a layer's own`);
  if (U.spare >= first && U.spare <= last) problems.push('the spare unit lies among a layer\'s own');
  if (problems.length) return fail(problems.join('; '));
  return pass(`held ${held} (shadow map, cloud shadow, tables, horizon), spare ${U.spare}, a layer's own ${first}–${last}; the older constants agree; layerTextureUnit hands out 1–11 and throws past them`);
}

async function leaves(): Promise<Result> {
  const r = await unitRun('leaves');
  if (r.error) return fail(`threw: ${r.error.message}`);
  const { lost, held } = compare(r);
  const problems = [...lost];
  // One warning per layer and unit over three frames (the prepare's unit 12 and the draw's 12, 14, 15).
  const named = r.warnings.filter((w) => w.includes('"own-units"'));
  const units = named.map((w) => Number(/texture unit (\d+)/.exec(w)?.[1])).sort((a, b) => a - b).join(',');
  if (units !== '12,14,15') problems.push(`warnings for units [${units}] (${r.warnings.length} in all), wanted one each for 12, 14, 15`);
  if (r.warnings.length !== named.length) problems.push(`warnings about other layers: ${r.warnings.filter((w) => !named.includes(w)).join(' | ')}`);
  if (!Array.isArray(r.clashes) || r.clashes.length !== 3) problems.push(`heldClashes ${JSON.stringify(r.clashes)}`);
  if (problems.length) return fail(problems.join('; '));
  return pass(`a layer that empties units 12, 14 and 15 after its draw (and 12 after its prepare): the next layer still finds the held textures (${held.join(', ')}); one warning per unit over 3 frames: ${named[0]!.slice(0, 120)}…`);
}

async function throws(): Promise<Result> {
  const r = await unitRun('leaves', { heldUnits: 'throw', frames: 2 });
  if (!r.error) return fail('no error with heldUnits: throw');
  const m = r.error.message;
  if (!m.includes('"own-units"') || !/texture unit 12\b/.test(m)) return fail(`error does not name the layer and unit 12: ${m}`);
  if (r.warnings.length > 0) return fail(`warnings besides the error: ${r.warnings.join(' | ')}`);
  return pass(`heldUnits 'throw': ${m.slice(0, 140)}…`);
}

async function restores(): Promise<Result> {
  const r = await unitRun('restores');
  if (r.error) return fail(`threw: ${r.error.message}`);
  const { lost } = compare(r);
  if (lost.length) return fail(lost.join('; '));
  if (r.warnings.length) return fail(`warnings: ${r.warnings.join(' | ')}`);
  // Nothing bound for it: between the layer's end and the probe no texture call.
  const end = lastIndex(r.log, '— own-units done');
  const probe = lastIndex(r.log, '— probe draw');
  const between = r.log.slice(end, probe).filter((l) => l.startsWith('activeTexture(') || l.startsWith('bindTexture('));
  if (between.length) return fail(`${between.length} texture calls after a layer that put the held texture back: ${between.join(' ')}`);
  return pass('a layer that binds over unit 12 and puts the cloud shadow texture back: no warning, no texture call added after it');
}

async function quiet(): Promise<Result> {
  const r = await unitRun('none', { heldUnits: 'throw', frames: 4, cloudVolume: true, precipitation: true });
  if (r.error) return fail(`the engine's own layers broke a held unit: ${r.error.message}`);
  if (r.warnings.length) return fail(`warnings: ${r.warnings.join(' | ')}`);
  const probe = lastIndex(r.log, '— probe draw');
  const at = bindingsAt(r.log, probe);
  const empty = HELD.filter(([u]) => (at.get(u) ?? null) === null).map(([u, w]) => `${u} (${w})`);
  if (empty.length) return fail(`held units empty at the end of the colour pass: ${empty.join(', ')}`);
  return pass(`the engine's own layers (sky and atmosphere, cloud shadows, volumetric clouds, precipitation, shadow cascades) over 4 frames with heldUnits 'throw': no clash, every held unit holds its texture at the end of the colour pass`);
}

export const UNIT_CASES: [string, () => Promise<Result>][] = [
  ['units-plan', plan],
  ['units-layer-leaves', leaves],
  ['units-layer-throws', throws],
  ['units-layer-restores', restores],
  ['units-engine-quiet', quiet],
];
