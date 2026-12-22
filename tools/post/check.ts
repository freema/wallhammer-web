// Headless check of bloom (render/bloom-plan.ts, bloom-glsl.ts, bloom.ts and the half-float main target of the device),
// in plain Node, without a browser or graphics. One line per case; exit code 1 when a case fails.
//
//   node tools/post/check.ts           all cases      (pnpm check:post)
//   node tools/post/check.ts trace     only cases whose name contains "trace"
//
// What it checks: the filter weights sum to 1; the level sizes and their count from the radius at several pixel
// ratios; the resolution of options; the soft threshold; energy (a constant picture below the threshold gives no glow,
// one above it a flat glow of the right height, strength 0 adds nothing in the processor twin); the shaders are written from
// the same tables; with bloom off every WebGL call equals the engine before bloom (committed digest off-trace.json,
// recorded by internal/release-0.9/make-bloom-off-trace.ts from a snapshot of the sources); with bloom on the context,
// the main target, the chain and its fills, strength 0 (no fill; still the half-float target and the emission), the
// fallback without half floats, a resize and a context loss; frames are asked for only when a setting changes. Then the
// failures and the other modes: main, resolve and chain targets that cannot be made (no failed frame, no leaked
// object), a chain a restore left incomplete, the restore between a context with and one without half floats, NaN and
// infinities in the picture, the depth modes, a grade and the data mode with bloom on (one colour resolve before the
// fills, live objects through a resize, a restore and the engine's dispose, the timer's queries). A filter that selects
// no case is a failure, not a pass.

import { existsSync, readFileSync } from 'node:fs';
import {
  BLOOM_MAX_LEVELS,
  DEFAULT_BLOOM,
  DOWN_BOXES,
  DOWN_TAPS,
  UP_TAPS,
  bloomCpu,
  bloomLevels,
  compositeCpu,
  resolveBloom,
  softThreshold,
} from '../../packages/wallhammer-web/src/render/bloom-plan.ts';
import type { FloatImage } from '../../packages/wallhammer-web/src/render/bloom-plan.ts';
import { BLOOM_DOWN_FS, BLOOM_PREFILTER_FS, BLOOM_UP_FS, EMISSION_GLSL, EMISSION_OFF_GLSL, bloomCompositeFs } from '../../packages/wallhammer-web/src/render/bloom-glsl.ts';
import { GRADE_GLSL } from '../../packages/wallhammer-web/src/gpu/index.ts';
import { structureMaterial, massingMaterial } from '../../packages/wallhammer-web/src/gen-arch/index.ts';
import { constant, fakeCanvas, installPageStandIns, traceDigest, traceRun, traceRuns } from './gl-trace.ts';
import type { FakeGlState, TraceRun } from './gl-trace.ts';

type Result = { ok: boolean; detail: string };
const pass = (detail: string): Result => ({ ok: true, detail });
const fail = (detail: string): Result => ({ ok: false, detail });
const near = (a: number, b: number, eps = 1e-9): boolean => Math.abs(a - b) <= eps;

// `POST_SRC` (a source root) runs the engine cases against another copy of the sources, e.g. a snapshot before a repair.
const SRC = new URL(process.env.POST_SRC ?? '../../packages/wallhammer-web/src/', import.meta.url);

function weights(): Result {
  const down = DOWN_TAPS.reduce((s, t) => s + t.w, 0);
  const boxes = DOWN_BOXES.reduce((s, b) => s + b.w, 0);
  const up = UP_TAPS.reduce((s, t) => s + t.w, 0);
  if (DOWN_TAPS.length !== 13 || UP_TAPS.length !== 9) return fail(`${DOWN_TAPS.length} down taps, ${UP_TAPS.length} up taps`);
  if (!near(down, 1) || !near(boxes, 1) || !near(up, 1)) return fail(`sums: down ${down}, boxes ${boxes}, up ${up}`);
  // Symmetric: the mirror of every tap has the same weight, so the filters do not shift the picture.
  for (const set of [DOWN_TAPS, UP_TAPS]) {
    for (const t of set) {
      for (const [mx, my] of [[-1, 1], [1, -1], [-1, -1]] as const) {
        const m = set.find((o) => o.x === t.x * mx && o.y === t.y * my);
        if (!m || !near(m.w, t.w)) return fail(`tap ${t.x},${t.y} has no mirror of the same weight`);
      }
    }
  }
  const mean = (set: typeof DOWN_TAPS): number => set.reduce((s, t) => s + t.w * (t.x * t.x + t.y * t.y), 0);
  return pass(`13 down taps sum ${down.toFixed(12)}, 5 boxes ${boxes}, 9 up taps ${up}; symmetric; spread² down ${mean(DOWN_TAPS).toFixed(3)}, up ${mean(UP_TAPS).toFixed(3)} texels`);
}

function levelSizes(): Result {
  const s = DEFAULT_BLOOM;
  const a = bloomLevels(1600, 900, s);
  const want = '800×450 400×225 200×113 100×57 50×29';
  const got = a.map((l) => `${l.width}×${l.height}`).join(' ');
  if (got !== want) return fail(`1600×900: ${got}, wanted ${want}`);
  // The reach (the texel of the last level as a share of the height) is the radius within a factor √2 (the level
  // count is whole) at every pixel ratio.
  const reach = (w: number, h: number): number => {
    const l = bloomLevels(w, h, s);
    return 1 / l[l.length - 1]!.height;
  };
  const seen: string[] = [];
  for (const k of [1, 1.25, 1.5, 2, 2.5, 3]) {
    const r = reach(1600 * k, 900 * k);
    seen.push(r.toFixed(4));
    if (Math.abs(Math.log2(r / s.radius)) > 0.5 + 0.05) return fail(`pixel ratio ${k}: reach ${r.toFixed(4)} against the radius ${s.radius}`);
  }
  for (const [w, h] of [[1, 1], [7, 3], [64, 8], [8192, 8192]] as const) {
    const l = bloomLevels(w, h, { radius: 0.5, resolution: 1 });
    if (l.length < 1 || l.length > BLOOM_MAX_LEVELS) return fail(`${w}×${h}: ${l.length} levels`);
    for (let i = 1; i < l.length; i++) if (l[i]!.width < 2 || l[i]!.height < 2) return fail(`${w}×${h}: level ${i} is ${l[i]!.width}×${l[i]!.height}`);
  }
  const big = bloomLevels(3200, 1800, s).length;
  return pass(`1600×900: ${got}; 3200×1800: ${big} levels; reach at pixel ratios 1–3 ${seen.join(', ')} (radius ${s.radius}, within √2); tiny and huge surfaces keep 1–${BLOOM_MAX_LEVELS} levels of at least 2 texels`);
}

function options(): Result {
  const d = resolveBloom();
  if (JSON.stringify(d) !== JSON.stringify(DEFAULT_BLOOM)) return fail(`defaults ${JSON.stringify(d)}`);
  const bad = resolveBloom({ strength: NaN, threshold: -3, knee: Infinity, radius: 9, resolution: 0.01 });
  if (bad.strength !== DEFAULT_BLOOM.strength || bad.threshold !== 0 || bad.knee !== DEFAULT_BLOOM.knee || bad.radius !== 0.5 || bad.resolution !== 0.125) return fail(`bad input → ${JSON.stringify(bad)}`);
  const base = resolveBloom({ strength: 0.8, radius: 0.05 });
  const next = resolveBloom({ threshold: 1.2 }, base);
  if (next.strength !== 0.8 || next.radius !== 0.05 || next.threshold !== 1.2 || next.knee !== DEFAULT_BLOOM.knee) return fail(`partial change → ${JSON.stringify(next)}`);
  return pass(`defaults ${JSON.stringify(d)}; NaN and infinities fall back, values clamp; a partial change keeps the other fields`);
}

function threshold(): Result {
  const t = 1;
  const k = 0.5;
  for (const b of [0, 0.5, 0.999, 1]) if (softThreshold(b, t, k) !== 0) return fail(`b = ${b} gives ${softThreshold(b, t, k)}`);
  const e = 1e-7;
  for (const at of [t, t + k]) {
    const lo = softThreshold(at - e, t, k);
    const hi = softThreshold(at + e, t, k);
    if (Math.abs(hi - lo) > 1e-6) return fail(`jump at ${at}`);
    const s1 = (softThreshold(at, t, k) - softThreshold(at - e, t, k)) / e;
    const s2 = (softThreshold(at + e, t, k) - softThreshold(at, t, k)) / e;
    if (Math.abs(s1 - s2) > 1e-3) return fail(`slope jumps at ${at}: ${s1} → ${s2}`);
  }
  if (softThreshold(3, t, k) !== 3 - t - k / 2) return fail('linear above the knee');
  if (softThreshold(1.5, 1, 0) !== 0.5 || softThreshold(0.9, 1, 0) !== 0) return fail('hard cut');
  return pass('0 up to the threshold, continuous with its slope at both ends of the knee, b − t − k/2 above, a hard cut with knee 0');
}

const flat = (w: number, h: number, v: number): FloatImage => ({ width: w, height: h, rgb: new Float32Array(w * h * 3).fill(v) });

function energy(): Result {
  const s = resolveBloom({ radius: 0.2, resolution: 0.5 });
  const W = 64;
  const H = 48;
  const levels = bloomLevels(W, H, s);
  if (levels.length < 3) return fail(`only ${levels.length} levels for the test`);
  // Below the threshold (everything an ordinary lit surface gives): nothing at all.
  for (const v of [0, 0.4, 0.92, 1]) {
    const g = bloomCpu(flat(W, H, v), s, levels);
    const max = g.rgb.reduce((m, x) => Math.max(m, x), 0);
    if (max !== 0) return fail(`a flat ${v} gives glow up to ${max}`);
  }
  // Above it: a flat glow of the height of the soft threshold, everywhere (the chain neither loses nor adds).
  for (const v of [1.3, 2, 6]) {
    const want = softThreshold(v, s.threshold, s.knee);
    const g = bloomCpu(flat(W, H, v), s, levels);
    for (const x of g.rgb) if (Math.abs(x - want) > 1e-4 * Math.max(1, want)) return fail(`a flat ${v}: glow ${x}, wanted ${want}`);
  }
  // Strength 0 shows the picture as it is (clamped to 0–1, as the canvas would).
  const scene: FloatImage = { width: W, height: H, rgb: new Float32Array(W * H * 3).map((_, i) => ((i * 7919) % 300) / 150) };
  const glow = bloomCpu(scene, s, levels);
  const c0 = compositeCpu(scene, glow, 0);
  for (let i = 0; i < scene.rgb.length; i++) if (c0.rgb[i] !== Math.min(1, scene.rgb[i]!)) return fail(`strength 0 changes texel ${i}`);
  // One bright texel: its glow is centred on it and falls off outward.
  const dot = flat(W, H, 0);
  const cx = 31;
  const cy = 23;
  for (let k = 0; k < 3; k++) dot.rgb[(cy * W + cx) * 3 + k] = 40;
  const g = bloomCpu(dot, s, levels);
  const gw = g.width;
  const at = (x: number, y: number): number => g.rgb[(y * gw + x) * 3]!;
  const mx = Math.floor((cx + 0.5) / 2);
  const my = Math.floor((cy + 0.5) / 2);
  if (!(at(mx, my) > at(mx + 4, my) && at(mx + 4, my) > at(mx + 10, my) && at(mx + 10, my) >= 0)) return fail(`glow of a dot: ${at(mx, my)}, ${at(mx + 4, my)}, ${at(mx + 10, my)}`);
  return pass(`${levels.length} levels at ${W}×${H}: flat 0–1 gives exactly 0; flat 1.3, 2, 6 give the soft threshold within 1e-4; strength 0 is the clamped picture; a dot glows round itself and falls off`);
}

function glslTables(): Result {
  for (const t of DOWN_TAPS) {
    const tap = `vec2(${Number.isInteger(t.x) ? t.x.toFixed(1) : t.x}, ${Number.isInteger(t.y) ? t.y.toFixed(1) : t.y})`;
    if (!BLOOM_DOWN_FS.includes(tap) || !BLOOM_PREFILTER_FS.includes(tap)) return fail(`down tap ${tap} missing`);
  }
  for (const w of new Set(DOWN_TAPS.map((t) => t.w))) if (!BLOOM_DOWN_FS.includes(`* ${w}`)) return fail(`down weight ${w} missing`);
  for (const t of UP_TAPS) if (!BLOOM_UP_FS.includes(`* ${t.w}`)) return fail(`up weight ${t.w} missing`);
  if ((BLOOM_DOWN_FS.match(/texture\(u_src/g) ?? []).length !== 13 || (BLOOM_PREFILTER_FS.match(/texture\(u_src/g) ?? []).length !== 13) return fail('not 13 reads');
  if ((BLOOM_UP_FS.match(/texture\(s,/g) ?? []).length !== 9) return fail('not 9 tent reads');
  if (!bloomCompositeFs(true).includes(GRADE_GLSL) || bloomCompositeFs(false).includes('u_grade')) return fail('the composite does not carry the grade as the device does');
  if (!EMISSION_GLSL.includes('vec3 emission(vec3 c)') || !EMISSION_OFF_GLSL.includes('vec3 emission(vec3 c)')) return fail('emission include');
  // The opt-in of gen-arch: only with `emission` does the text change.
  const dims = { plinthHeight: 0.5, wallBaseShadeHeight: 1.2, parapetHeight: 0.9 };
  const fs = (m: { passes: Record<string, unknown> }): string => (m.passes.color as { fs: string }).fs;
  const plain = fs(structureMaterial(dims));
  const lit = fs(structureMaterial(dims, { emission: true }));
  const mPlain = fs(massingMaterial(dims));
  const mLit = fs(massingMaterial(dims, { emission: true }));
  if (plain.includes('emission') || mPlain.includes('emission')) return fail('plain structure text names emission');
  if (!lit.includes('#include <emission>') || !lit.includes('+ emission(') || !mLit.includes('+ emission(')) return fail('emission variant lacks the include or the term');
  return pass('the 13 + 9 taps and their weights are those of the tables; the composite carries the grade text of the device; gen-arch adds emission only when asked');
}

/** With bloom off, every WebGL call of the scripted runs equals the engine before bloom. */
async function offTrace(): Promise<Result> {
  const file = new URL('./off-trace.json', import.meta.url);
  if (!existsSync(file)) return fail(`no digest of the engine before bloom at ${file.pathname}`);
  const want = JSON.parse(readFileSync(file, 'utf8')) as ReturnType<typeof traceDigest>;
  if (want.calls === 0 || want.draws === 0) return fail('the committed digest is empty');
  // Since then the frame gives up its depth and samples once they are resolved: hints that change no pixel.
  const got = traceDigest((await traceRuns(SRC)).filter((l) => !l.startsWith('invalidateFramebuffer(')));
  if (got.sha256 !== want.sha256 || got.calls !== want.calls) {
    const chunk = got.chunks.findIndex((c, i) => c !== want.chunks[i]);
    return fail(`${got.calls} calls (${got.draws} draws) against ${want.calls} (${want.draws}); first differing chunk ${chunk} (calls ${chunk * want.chunkCalls} …)`);
  }
  return pass(`11 scripted runs (depth modes, samples, readable depth, grade, data pass, resize, context loss, gen-arch materials): ${want.calls} calls (${want.draws} draw lines) equal to the engine before bloom`);
}

/** Lines of a trace between a frame marker and the next. */
function frame(log: readonly string[], marker: string): string[] {
  const i = log.findIndex((l) => l.startsWith(`— ${marker}`));
  if (i < 0) return [];
  const j = log.findIndex((l, k) => k > i && l.startsWith('— '));
  return log.slice(i + 1, j < 0 ? log.length : j);
}
const draws = (lines: readonly string[]): number => lines.filter((l) => l.startsWith('drawArrays(') || l.startsWith('drawElements(') || l.startsWith('drawArraysInstanced(') || l.startsWith('drawElementsInstanced(')).length;

async function onTrace(): Promise<Result> {
  const off = await traceRun(SRC, { name: 'off', readableDepth: true });
  const on = await traceRun(SRC, { name: 'on', renderer: { bloom: true } });
  let zeroStats: any = null;
  let zeroEmission = '';
  const zero = await traceRun(SRC, {
    name: 'zero',
    renderer: { bloom: { strength: 0 } },
    afterFrame: (marker, _s, engine) => {
      if (marker !== '— frame 2') return;
      zeroStats = engine.renderer.bloom.stats();
      zeroEmission = engine.renderer.includes.get('emission');
    },
  });
  const ctx = on.find((l) => l.startsWith('getContext('))!;
  if (!ctx.includes('"antialias":false') || !ctx.includes('"depth":false')) return fail(`context ${ctx}`);
  const rbs = on.filter((l) => l.startsWith('renderbufferStorageMultisample('));
  if (rbs.length === 0) return fail('no main target');
  const levels = bloomLevels(320, 180, DEFAULT_BLOOM).length;
  const dOff = draws(frame(off, 'frame 2'));
  const dOn = draws(frame(on, 'frame 2'));
  const dZero = draws(frame(zero, 'frame 2'));
  if (dOn - dOff !== 2 * levels - 1) return fail(`bloom adds ${dOn - dOff} draws, wanted ${2 * levels - 1} for ${levels} levels`);
  if (dZero !== dOff) return fail(`strength 0 draws ${dZero}, without bloom ${dOff}`);
  // What strength 0 is: no chain, but still the half-float target and the emission include (so not bloom off).
  if (zeroStats?.active || zeroStats?.format !== 'rgba16f' || zeroEmission !== EMISSION_GLSL) return fail(`strength 0: ${JSON.stringify(zeroStats)}, emission ${zeroEmission === EMISSION_GLSL ? 'on' : 'off'}`);
  const sources = on.filter((l) => l.startsWith('shaderSource(')).length;
  const offSources = off.filter((l) => l.startsWith('shaderSource(')).length;
  if (sources <= offSources) return fail('no shaders of their own');
  // A resize makes the chain again at the new size: the same number of fills.
  const dResized = draws(frame(on, 'frame 3'));
  if (dResized - draws(frame(off, 'frame 3')) !== 2 * bloomLevels(256, 160, DEFAULT_BLOOM).length - 1) return fail('the resized frame does not run the chain');
  return pass(`plain canvas; half-float main target; ${levels} levels at 320×180 add ${2 * levels - 1} fills (${dOff} → ${dOn} draws); strength 0 adds no fill (as many draws as an offscreen RGBA8 run without bloom; it keeps the half-float target and the emission, so its picture is not compared with bloom off); the chain follows a resize`);
}

async function fallbackAndRestore(): Promise<Result> {
  installPageStandIns();
  const runtime = (await import(new URL('runtime/index.ts', SRC).href)) as Record<string, any>;
  const camera = (await import(new URL('camera/index.ts', SRC).href)) as typeof import('../../packages/wallhammer-web/src/camera/index.ts');
  const core = (await import(new URL('core/index.ts', SRC).href)) as typeof import('../../packages/wallhammer-web/src/core/index.ts');
  const make = (exts: string[]): { engine: any; state: FakeGlState; canvas: any; log: string[] } => {
    const log: string[] = [];
    const state: FakeGlState = { width: 200, height: 120, lost: false, extensions: new Set(exts) };
    const canvas = fakeCanvas(log, state);
    const view = new camera.PerspectiveOrbitRig({ fovYDeg: 45, minDistanceM: 5, maxDistanceM: 400 }, { state: { yawDeg: 30, pitchDeg: 25, distance: 40 } });
    const engine = runtime.createEngine({ canvas, view, palette: core.definePalette({ a: '#808080' }), background: [0, 0, 0], renderer: { bloom: { strength: 0.6 } }, contextRecovery: true });
    engine.renderer.bounds = { min: [-1, -1, -1], max: [1, 1, 1] };
    return { engine, state, canvas, log };
  };
  // Without half floats: an RGBA8 main target, the emission include adds nothing, no chain.
  const a = make(['WEBGL_lose_context']);
  a.engine.renderNow();
  const sa = a.engine.renderer.bloom.stats();
  if (sa.format !== 'rgba8' || sa.active || a.engine.renderer.includes.get('emission') !== EMISSION_OFF_GLSL) return fail(`fallback: ${JSON.stringify(sa)}`);
  a.engine.dispose();
  // With them: active; after a loss and a restore still active, with the chain made again.
  const b = make(['EXT_color_buffer_float', 'WEBGL_lose_context']);
  b.engine.renderNow();
  if (!b.engine.renderer.bloom.stats().active || b.engine.renderer.includes.get('emission') !== EMISSION_GLSL) return fail('not active with half floats');
  b.state.lost = true;
  b.canvas.fire('webglcontextlost');
  b.engine.renderNow();
  b.state.lost = false;
  b.canvas.fire('webglcontextrestored');
  b.engine.renderNow();
  const sb = b.engine.renderer.bloom.stats();
  if (!sb.active || sb.format !== 'rgba16f') return fail(`after restore: ${JSON.stringify(sb)}`);
  // A restored context without half floats: the frame is shown without the glow, nothing fails.
  b.state.extensions.delete('EXT_color_buffer_float');
  b.state.lost = true;
  b.canvas.fire('webglcontextlost');
  b.state.lost = false;
  b.canvas.fire('webglcontextrestored');
  b.engine.renderNow();
  const sc = b.engine.renderer.bloom.stats();
  if (sc.active || sc.format !== 'rgba8') return fail(`restore without half floats: ${JSON.stringify(sc)}`);
  b.engine.dispose();
  return pass(`no half floats: rgba8, inactive, emission adds nothing; with them active (${sb.levels} levels, first ${sb.first}, ${sb.bytes} bytes), again after a restore; a restore without them falls back`);
}

async function framesAsked(): Promise<Result> {
  installPageStandIns();
  const runtime = (await import(new URL('runtime/index.ts', SRC).href)) as Record<string, any>;
  const camera = (await import(new URL('camera/index.ts', SRC).href)) as typeof import('../../packages/wallhammer-web/src/camera/index.ts');
  const core = (await import(new URL('core/index.ts', SRC).href)) as typeof import('../../packages/wallhammer-web/src/core/index.ts');
  const log: string[] = [];
  const state: FakeGlState = { width: 200, height: 120, lost: false, extensions: new Set(['EXT_color_buffer_float']) };
  const view = new camera.PerspectiveOrbitRig({ fovYDeg: 45, minDistanceM: 5, maxDistanceM: 400 }, { state: { yawDeg: 30, pitchDeg: 25, distance: 40 } });
  const make = (bloom: unknown): any => runtime.createEngine({ canvas: fakeCanvas(log, state), view, palette: core.definePalette({ a: '#808080' }), background: [0, 0, 0], ...(bloom ? { renderer: { bloom } } : {}) });
  const e = make(true);
  let asked = 0;
  e.loop.invalidate = () => void asked++;
  e.setBloom({ strength: DEFAULT_BLOOM.strength });
  if (asked !== 0) return fail('an unchanged setting asks for a frame');
  e.setBloom({ strength: 0.8 });
  e.setBloom({ radius: 0.05 });
  if ((asked as number) !== 2) return fail(`two changes asked ${asked} frames`);
  if (e.renderer.bloom.options.strength !== 0.8 || e.renderer.bloom.options.radius !== 0.05) return fail('settings not kept');
  // Bloom does not keep the loop running: the frame clock is not animating because of it.
  e.dispose();
  const f = make(false);
  let fAsked = 0;
  f.loop.invalidate = () => void fAsked++;
  f.setBloom({ strength: 1 });
  f.dispose();
  if (fAsked !== 0) return fail('without bloom setBloom asks for a frame');
  return pass('setBloom asks for one frame per change and none for an unchanged value or without bloom; nothing in bloom moves with time, so the loop stays on demand');
}

// ---- Failures, restores and the other modes with bloom on (review 6) ----

const RGBA16F = String(constant('RGBA16F'));
const RGBA8 = String(constant('RGBA8'));
const DEPTH32F = constant('DEPTH_COMPONENT32F');
const COLOR_BIT = String(constant('COLOR_BUFFER_BIT'));
const KINDS = ['framebuffer', 'renderbuffer', 'texture', 'query'] as const;

/** Arguments of one trace line, as text. */
const argsOf = (line: string): string[] => line.slice(line.indexOf('(') + 1, line.lastIndexOf(')')).split(',');
/** Live handles by kind, as one comparable text. */
const liveText = (live: ReadonlyMap<number, string>): string => KINDS.map((k) => `${k} ${[...live.values()].filter((v) => v === k).length}`).join(', ');

/** Which framebuffer a `checkFramebufferStatus` checks, from the call before it. */
function checkKind(log: readonly string[]): 'main' | 'resolve' | 'chain' | 'other' {
  const prev = log[log.length - 2] ?? '';
  if (prev.startsWith('framebufferRenderbuffer(')) return 'main';
  if (prev.startsWith('drawBuffers(')) return 'chain';
  if (prev.startsWith('framebufferTexture2D(')) return lastSceneColor(log)?.samples === 0 ? 'main' : 'resolve';
  return 'other';
}
/** True when that framebuffer has just got the scene's texture as its colour: the resolve target, or the main target without samples. */
const takesTexture = (log: readonly string[]): boolean => (log[log.length - 2] ?? '').startsWith('framebufferTexture2D(');
/** The colour storage of the main target allocated last: its format constant and samples. */
function lastSceneColor(log: readonly string[]): { format: string; samples: number } | null {
  for (let i = log.length - 1; i >= 0; i--) {
    if (!log[i]!.startsWith('renderbufferStorageMultisample(')) continue;
    const a = argsOf(log[i]!);
    // Without samples the scene is drawn into the texture made right after the depth.
    if (Number(a[1]) === 0) {
      const made = log.slice(i).find((l) => l.startsWith('texImage2D(') || l.startsWith('texStorage2D('));
      if (made) return { format: argsOf(made)[2]!, samples: 0 };
    }
    if (a[2] === RGBA16F || a[2] === RGBA8) return { format: a[2], samples: Number(a[1]) };
  }
  return null;
}

/** An engine with bloom and nothing drawn but the copy to the canvas, over the fake context with live handles. */
async function bloomEngine(exts: string[], hooks: Partial<FakeGlState> = {}, bloom: unknown = { strength: 0.6 }): Promise<{ engine: any; state: FakeGlState; canvas: any; log: string[]; frame: () => string[] }> {
  installPageStandIns();
  const runtime = (await import(new URL('runtime/index.ts', SRC).href)) as Record<string, any>;
  const camera = (await import(new URL('camera/index.ts', SRC).href)) as typeof import('../../packages/wallhammer-web/src/camera/index.ts');
  const core = (await import(new URL('core/index.ts', SRC).href)) as typeof import('../../packages/wallhammer-web/src/core/index.ts');
  const log: string[] = [];
  const state: FakeGlState = { width: 200, height: 120, lost: false, extensions: new Set(exts), live: new Map(), ...hooks };
  const canvas = fakeCanvas(log, state);
  const view = new camera.PerspectiveOrbitRig({ fovYDeg: 45, minDistanceM: 5, maxDistanceM: 400 }, { state: { yawDeg: 30, pitchDeg: 25, distance: 40 } });
  const engine = runtime.createEngine({ canvas, view, palette: core.definePalette({ a: '#808080' }), background: [0, 0, 0], renderer: { bloom }, contextRecovery: true });
  engine.renderer.bounds = { min: [-1, -1, -1], max: [1, 1, 1] };
  const frame = (): string[] => {
    const from = log.length;
    engine.renderNow();
    return log.slice(from);
  };
  return { engine, state, canvas, log, frame };
}
const fills = (lines: readonly string[]): number => lines.filter((l) => l.startsWith('drawArrays(')).length - 1;
const lose = (b: { state: FakeGlState; canvas: any }): void => {
  b.state.lost = true;
  b.canvas.fire('webglcontextlost');
};
const restore = (b: { state: FakeGlState; canvas: any }): void => {
  b.state.lost = false;
  b.state.live?.clear();
  b.canvas.fire('webglcontextrestored');
};

/** Finding 1: a main target, resolve target or chain target that cannot be made falls back without a failed frame or a leak. */
async function targetFailures(): Promise<Result> {
  const FLOAT = ['EXT_color_buffer_float', 'WEBGL_lose_context'];
  const PLAIN = ['WEBGL_lose_context'];
  const ref = async (exts: string[], bloom?: unknown): Promise<string> => {
    const b = await bloomEngine(exts, {}, bloom);
    b.frame();
    const t = liveText(b.state.live!);
    b.engine.dispose();
    return t;
  };
  const refOn = await ref(FLOAT);
  const refPlain = await ref(PLAIN);
  const refZero = await ref(FLOAT, { strength: 0 });
  const seen: string[] = [];
  type V = { name: string; hooks: () => Partial<FakeGlState>; format: string; active: boolean; samples?: number; live: string };
  const variants: V[] = [
    { name: 'main target incomplete with samples', hooks: () => ({ status: (log) => !(checkKind(log) === 'main' && lastSceneColor(log)?.format === RGBA16F && lastSceneColor(log)!.samples > 0) }), format: 'rgba16f', active: true, samples: 0, live: refOn },
    { name: 'main target incomplete in half floats', hooks: () => ({ status: (log) => !(checkKind(log) === 'main' && lastSceneColor(log)?.format === RGBA16F) }), format: 'rgba8', active: false, live: refPlain },
    { name: 'resolve target incomplete in half floats', hooks: () => ({ status: (log) => !(takesTexture(log) && lastSceneColor(log)?.format === RGBA16F) }), format: 'rgba8', active: false, live: refPlain },
    {
      name: 'second chain target incomplete',
      hooks: () => {
        let n = 0;
        return { status: (log) => !(checkKind(log) === 'chain' && n++ === 1) };
      },
      format: 'rgba16f',
      active: false,
      live: refZero,
    },
    {
      name: 'no framebuffer for a chain target',
      hooks: () => {
        let armed = false;
        let failed = false;
        return {
          status: (log) => {
            if (checkKind(log) === 'resolve') armed = true;
            return true;
          },
          failCreate: (kind) => (armed && !failed && kind === 'framebuffer' ? (failed = true) : false),
        };
      },
      format: 'rgba16f',
      active: false,
      live: refZero,
    },
    // Review 7: `createTexture` returning null, at the main target's resolve texture and at a later chain level.
    {
      name: 'no texture for the resolve target',
      hooks: () => {
        let armed = false;
        let failed = false;
        return {
          status: (log) => {
            if (checkKind(log) === 'main' && lastSceneColor(log)?.format === RGBA16F) armed = true;
            return true;
          },
          failCreate: (kind) => (armed && !failed && kind === 'texture' ? (failed = true) : false),
        };
      },
      format: 'rgba16f',
      active: true,
      samples: 0,
      live: refOn,
    },
    {
      name: 'no texture for the third chain level',
      hooks: () => {
        let armed = false;
        let n = 0;
        return {
          status: (log) => {
            if (checkKind(log) === 'resolve') armed = true;
            return true;
          },
          failCreate: (kind) => armed && kind === 'texture' && n++ === 2,
        };
      },
      format: 'rgba16f',
      active: false,
      live: refZero,
    },
    // Review 7: a driver that completes RGBA8 only without samples (and no half-float target at all).
    {
      name: 'RGBA8 complete only without samples',
      hooks: () => ({ status: (log) => !(checkKind(log) === 'main' && (lastSceneColor(log)?.format === RGBA16F || lastSceneColor(log)!.samples > 0)) }),
      format: 'rgba8',
      active: false,
      samples: 0,
      live: refPlain,
    },
  ];
  // Every variant is tried; the problems of all of them are reported together.
  const problems: string[] = [];
  for (const v of variants) {
    const b = await bloomEngine(FLOAT, v.hooks());
    try {
      b.frame();
    } catch (e) {
      problems.push(`${v.name}: the frame threw (${(e as Error).message})`);
      continue;
    }
    const s = b.engine.renderer.bloom.stats();
    const live = liveText(b.state.live!);
    if (s.format !== v.format || s.active !== v.active) problems.push(`${v.name}: format ${s.format}, active ${s.active}; wanted ${v.format}, ${v.active}`);
    else if (v.samples !== undefined && b.engine.device.mainSamples() !== v.samples) problems.push(`${v.name}: mainSamples ${b.engine.device.mainSamples()}, wanted ${v.samples}`);
    else if (live !== v.live) problems.push(`${v.name}: live ${live}; a clean engine of the same outcome has ${v.live}`);
    else {
      // The next frame (nothing fails any more in the one-off variants) works too.
      b.frame();
      seen.push(`${v.name} → ${s.format}${s.active ? ' with glow' : ''}`);
    }
    b.engine.dispose();
  }
  // Colour and depth get one sample count that both formats allow.
  const s16 = await bloomEngine(FLOAT, { samples: (f) => (f === DEPTH32F ? [2] : [4, 2]) });
  s16.frame();
  const storage = s16.log.filter((l) => l.startsWith('renderbufferStorageMultisample(')).map((l) => Number(argsOf(l)[1]));
  s16.engine.dispose();
  if (storage.length < 2 || storage.some((n) => n !== 2)) problems.push(`RGBA16F [4, 2] and depth [2]: storage with samples ${storage.join(', ')}, wanted 2 for both`);
  // Review 7: a main target that no format completes is an error that says so, told apart from a context lost while
  // the target was made.
  const thrown = async (hooks: (state: () => FakeGlState) => Partial<FakeGlState>): Promise<string> => {
    let st: FakeGlState | null = null;
    const b = await bloomEngine(FLOAT, hooks(() => st!));
    st = b.state;
    let message = '';
    try {
      b.frame();
    } catch (e) {
      message = (e as Error).message;
    }
    b.state.lost = false;
    b.engine.dispose();
    return message;
  };
  const exhausted = await thrown(() => ({ status: (log) => checkKind(log) !== 'main' }));
  const lostWhile = await thrown((st) => {
    let armed = false;
    return {
      status: (log) => {
        if (checkKind(log) === 'main') armed = true;
        return checkKind(log) !== 'main';
      },
      failCreate: (kind) => {
        if (!armed || kind !== 'framebuffer') return false;
        st().lost = true;
        return true;
      },
    };
  });
  if (!/in any format/.test(exhausted)) problems.push(`no format completes: ${exhausted ? `threw "${exhausted}"` : 'no error'}, wanted an error naming every format tried`);
  if (!/lost/.test(lostWhile) || /in any format/.test(lostWhile)) problems.push(`context lost while the main target is made: ${lostWhile ? `threw "${lostWhile}"` : 'no error'}, wanted an error that names the loss`);
  else seen.push(`exhausted fallback "${exhausted}"; lost while made "${lostWhile}"`);
  if (problems.length) return fail(problems.join('; '));
  return pass(`${seen.join('; ')}; no other frame threw, live handles equal those of a clean engine of the same outcome; RGBA16F [4, 2] with depth [2] allocates both at 2 samples`);
}

/**
 * Finding 3: after a restore the chain is made again whole before it is used, and one that cannot be made is not
 * counted. Review 7: the restore itself makes no chain target (the pass makes its chain again, the device does not
 * first make the old one); a chain that fails when it is made again after the restore costs one frame's glow and no
 * object.
 */
async function restoreChain(): Promise<Result> {
  const FLOAT = ['EXT_color_buffer_float', 'WEBGL_lose_context'];
  let failNextChain = false;
  const b = await bloomEngine(FLOAT, {
    status: (log) => {
      if (failNextChain && checkKind(log) === 'chain') {
        failNextChain = false;
        return false;
      }
      return true;
    },
  });
  const first = fills(b.frame());
  const bytes = b.engine.renderer.bloom.stats().bytes;
  const live = liveText(b.state.live!);
  lose(b);
  failNextChain = true;
  const from = b.log.length;
  restore(b);
  // Colour targets only (a depth target's framebuffer has drawBuffers([NONE])).
  const chainOnRestore = b.log.slice(from).filter((l) => l.startsWith('drawBuffers(') && !l.includes(String(constant('NONE')))).length;
  const failed = fills(b.frame());
  const sf = b.engine.renderer.bloom.stats();
  const after = fills(b.frame());
  const s = b.engine.renderer.bloom.stats();
  if (chainOnRestore !== 0) return fail(`the restore made ${chainOnRestore} chain targets that the pass then deletes`);
  if (failNextChain || failed !== 0 || sf.active || sf.levels !== 0) return fail(`a chain target failing after the restore: ${failed} fills, active ${sf.active}, ${sf.levels} levels counted`);
  if (!s.active || after !== first || s.bytes !== bytes || liveText(b.state.live!) !== live) return fail(`the frame after: active ${s.active}, ${after} fills (before the loss ${first}), ${s.bytes} bytes (before ${bytes}), live ${liveText(b.state.live!)} (before ${live})`);
  // A restore without float colour buffers: no chain left, none counted.
  b.state.extensions.delete('EXT_color_buffer_float');
  lose(b);
  restore(b);
  b.frame();
  const t = b.engine.renderer.bloom.stats();
  const mem = b.engine.device.memory().targets;
  b.engine.dispose();
  if (t.active || t.bytes !== 0 || t.levels !== 0) return fail(`restore without half floats: active ${t.active}, ${t.levels} levels, ${t.bytes} bytes counted`);
  return pass(`the restore makes no chain target; one failing when the chain is made again gives a frame without glow and nothing counted; the next frame has ${after} fills as before the loss (${first}), ${s.bytes} bytes, the same live objects; a restore without half floats keeps no chain (0 levels, 0 bytes; ${mem} bytes of targets on the device)`);
}

/** Finding 4: what the first context allowed stays: no glow after a restore into a context the renderer was not made for. */
async function restoreEmissionPolicy(): Promise<Result> {
  const a = await bloomEngine(['WEBGL_lose_context']);
  a.frame();
  a.state.extensions.add('EXT_color_buffer_float');
  lose(a);
  restore(a);
  a.frame();
  const sa = a.engine.renderer.bloom.stats();
  const ia = a.engine.renderer.includes.get('emission');
  a.engine.dispose();
  if (sa.active || sa.format !== 'rgba8' || ia !== EMISSION_OFF_GLSL) return fail(`made without half floats, restored with them: active ${sa.active}, format ${sa.format}, emission ${ia === EMISSION_GLSL ? 'on' : 'off'}`);
  const b = await bloomEngine(['EXT_color_buffer_float', 'WEBGL_lose_context']);
  b.frame();
  b.state.extensions.delete('EXT_color_buffer_float');
  lose(b);
  restore(b);
  b.frame();
  const sb = b.engine.renderer.bloom.stats();
  const ib = b.engine.renderer.includes.get('emission');
  b.engine.dispose();
  if (sb.active || sb.format !== 'rgba8' || ib !== EMISSION_GLSL) return fail(`made with half floats, restored without: active ${sb.active}, format ${sb.format}, emission ${ib === EMISSION_GLSL ? 'on' : 'off'}`);
  return pass('made without half floats: no glow and no emission after a restore with them (rgba8 kept); made with them: after a restore without, no glow, the emission include stays (documented: clamped to white)');
}

/** Finding 5: a NaN or an infinity in the picture does not spread through the chain. */
function nonFinite(): Result {
  const s = resolveBloom({ radius: 0.2 });
  const W = 64;
  const H = 48;
  const levels = bloomLevels(W, H, s);
  const img = flat(W, H, 0.5);
  for (let k = 0; k < 3; k++) img.rgb[(10 * W + 10) * 3 + k] = 4;
  const bad: [number, number, number][] = [[20, 20, NaN], [40, 30, Infinity], [50, 10, -Infinity]];
  for (const [x, y, v] of bad) img.rgb[(y * W + x) * 3 + 1] = v;
  const g = bloomCpu(img, s, levels);
  const nf = g.rgb.filter((v) => !Number.isFinite(v)).length;
  if (nf > 0) return fail(`${nf} of ${g.rgb.length} glow values are not finite`);
  const c = compositeCpu(img, g, s.strength);
  const cnf = [...c.rgb].filter((v, i) => !Number.isFinite(v) && !bad.some(([x, y]) => i === (y * W + x) * 3 + 1)).length;
  if (cnf > 0) return fail(`${cnf} composite values beside the bad texels are not finite`);
  if (!BLOOM_PREFILTER_FS.includes('isnan(')) return fail('the prefilter has no guard against NaN');
  return pass(`one NaN, +∞ and −∞ texel among finite ones: all ${g.rgb.length} glow values finite, the composite finite beside them; the prefilter shader replaces NaN taps before its clamp`);
}

/** Findings 6, 7 and 9: bloom in the other depth modes, with a grade and in the data mode; exactly one resolve of the half-float target before the fills; resources through a resize, a restore and the engine's dispose. */
async function onModes(): Promise<Result> {
  const out: string[] = [];
  const modes: { name: string; run: Partial<TraceRun> }[] = [
    { name: 'standard', run: {} },
    { name: 'logarithmic', run: { depth: 'logarithmic' } },
    { name: 'reversed', run: { depth: 'reversed' } },
    { name: 'graded', run: { grade: true } },
    { name: 'data', run: { data: true } },
    { name: 'restored', run: { restore: true, depth: 'logarithmic' } },
  ];
  const n0 = bloomLevels(320, 180, DEFAULT_BLOOM).length;
  const one = async (m: (typeof modes)[number]): Promise<string | null> => {
    const lives: Record<string, string> = {};
    const stats: Record<string, any> = {};
    const record = (marker: string, state: FakeGlState, engine: any): void => {
      lives[marker] = liveText(state.live!);
      stats[marker] = engine.renderer.bloom?.stats();
    };
    const off = await traceRun(SRC, { name: 'off', readableDepth: true, ...m.run, glState: { live: new Map() }, afterFrame: record });
    const offLive = { ...lives };
    const on = await traceRun(SRC, { name: 'on', ...m.run, renderer: { bloom: true }, glState: { live: new Map() }, afterFrame: record });
    const f2 = frame(on, 'frame 2');
    const added = draws(f2) - draws(frame(off, 'frame 2'));
    if (added !== 2 * n0 - 1) return `${m.name}: bloom adds ${added} draws in frame 2, wanted ${2 * n0 - 1}`;
    // The scene target: half-float colour; exactly one colour resolve in the frame, from it into its resolve target, before the first fill.
    // What was allocated before frame 2 (in frame 1, at the same size).
    const upTo2 = on.slice(0, on.findIndex((l) => l.startsWith('— frame 2')));
    const color = lastSceneColor(upTo2);
    if (color?.format !== RGBA16F) return `${m.name}: the main target's colour is not RGBA16F`;
    const mainFbo = ((on: string[]) => {
      const i = on.findLastIndex((l) => l.startsWith('framebufferRenderbuffer(') && l.includes(String(constant('COLOR_ATTACHMENT0'))));
      const bind = on.slice(0, i).findLast((l) => l.startsWith('bindFramebuffer('))!;
      const j = on.findIndex((l, k) => k > i && l.startsWith('framebufferTexture2D('));
      const bindR = on.slice(0, j).findLast((l) => l.startsWith('bindFramebuffer('))!;
      return { main: argsOf(bind)[1], resolve: argsOf(bindR)[1] };
    })(upTo2);
    const blits = f2.flatMap((l, i) => (l.startsWith('blitFramebuffer(') && argsOf(l)[8] === COLOR_BIT ? [i] : []));
    const firstFill = f2.findIndex((l) => l.startsWith('drawArrays('));
    if (blits.length !== 1 || blits[0]! > firstFill) return `${m.name}: ${blits.length} colour resolves in frame 2, the first at ${blits[0]}, the first fill at ${firstFill}`;
    const rd = f2.slice(0, blits[0]).findLast((l) => l.startsWith('bindFramebuffer(') && argsOf(l)[0] === String(constant('READ_FRAMEBUFFER')))!;
    const dr = f2.slice(0, blits[0]).findLast((l) => l.startsWith('bindFramebuffer(') && argsOf(l)[0] === String(constant('DRAW_FRAMEBUFFER')))!;
    if (argsOf(rd)[1] !== mainFbo.main || argsOf(dr)[1] !== mainFbo.resolve) return `${m.name}: the resolve reads ${argsOf(rd)[1]} into ${argsOf(dr)[1]}, the main target is ${mainFbo.main} → ${mainFbo.resolve}`;
    if (!stats['— frame 2']?.active) return `${m.name}: frame 2 inactive`;
    // A resize keeps the same objects in number; a restore makes the same again.
    if (lives['— frame 3 (resized)'] !== lives['— frame 2']) return `${m.name}: live after the resize ${lives['— frame 3 (resized)']}, before ${lives['— frame 2']}`;
    if (m.run.restore && lives['— frame 4 (restored)'] !== lives['— frame 2']) return `${m.name}: live after the restore ${lives['— frame 4 (restored)']}, before the loss ${lives['— frame 2']}`;
    if (m.run.data) {
      const d = draws(frame(on, 'frame 5')) - draws(frame(off, 'frame 5'));
      if (d !== 0) return `data: bloom adds ${d} draws to the data frame`;
      const d5 = stats['— frame 5 (data)'];
      if (!d5 || d5.active !== false) return `data: after a data frame stats() is ${d5 ? `active ${d5.active}` : 'missing'}, wanted a record with active false`;
    }
    // The engine's dispose deletes the chain: as many live objects as the engine without bloom leaves.
    if (lives['— disposed'] !== offLive['— disposed']) return `${m.name}: after dispose live ${lives['— disposed']}, without bloom ${offLive['— disposed']}`;
    return null;
  };
  const problems: string[] = [];
  for (const m of modes) {
    const p = await one(m);
    if (p) problems.push(p);
    else out.push(m.name);
  }
  const timerProblem = await (async (): Promise<string | null> => {
    // The timer: its queries go with the bloom pass, and a restore takes the extension again and forgets the old reading.
    const t = await bloomEngine(['EXT_color_buffer_float', 'EXT_disjoint_timer_query_webgl2', 'WEBGL_lose_context']);
    t.engine.renderer.bloom.measure = true;
    t.frame();
    t.frame();
    if (![...t.state.live!.values()].includes('query')) return 'timer: no query made';
    // A reading as if a result had come in (the fake never answers one).
    const timer = (t.engine.renderer.bloom as { timer: { ms: number | null } | null }).timer;
    if (!timer) return 'timer: none made';
    timer.ms = 5;
    lose(t);
    const from = t.log.length;
    restore(t);
    t.frame();
    const asked = t.log.slice(from).some((l) => l.startsWith('getExtension("EXT_disjoint_timer_query_webgl2")'));
    const ms = t.engine.renderer.bloom.stats().gpuMs;
    t.engine.dispose();
    const queries = [...t.state.live!.values()].filter((k) => k === 'query').length;
    if (!asked) return 'timer: the extension is not taken again in the restored context';
    if (ms !== null) return `timer: a reading of the old context survives the restore (${ms})`;
    if (queries !== 0) return `timer: ${queries} queries live after dispose`;
    return null;
  })();
  if (timerProblem) problems.push(timerProblem);
  if (problems.length) return fail(problems.join('; '));
  return pass(`${out.join(', ')}: ${2 * n0 - 1} fills, one colour resolve from the half-float main target into its resolve target before them, live objects unchanged by a resize and a restore and equal to bloom off after dispose; the data frame adds nothing and reports inactive; the timer takes its extension again after a restore and deletes its queries on dispose`);
}

// ---- Review 7 ----

/** Handle ids of the bloom pass's own objects now: the chain's framebuffers and textures, the timer's queries. */
function bloomHandles(bloom: any): number[] {
  const ids: number[] = [];
  const c = bloom.chain;
  if (c) for (const t of [...c.down, ...c.up]) for (const h of [t.fbo, ...t.textures]) if (h) ids.push(h.id);
  const tm = bloom.timer;
  if (tm) for (const q of [...tm.free, ...tm.waiting, ...(tm.running ? [tm.running] : [])]) ids.push(q.id);
  return ids;
}
const made = (lines: readonly string[]): number => lines.filter((l) => /^create(Framebuffer|Texture|Renderbuffer|Query)\(/.test(l)).length;

/** A resize into the RGBA8 fallback drops the old chain; stats say what is allocated and what ran. */
async function resizeFallback(): Promise<Result> {
  const FLOAT = ['EXT_color_buffer_float', 'WEBGL_lose_context'];
  let failHalf = false;
  const b = await bloomEngine(FLOAT, { status: (log) => !(failHalf && checkKind(log) === 'main' && lastSceneColor(log)?.format === RGBA16F) });
  b.frame();
  const s1 = b.engine.renderer.bloom.stats();
  if (!s1.active || s1.levels === 0) return fail(`first frame: ${JSON.stringify(s1)}`);
  failHalf = true;
  b.state.width = 160;
  b.state.height = 100;
  b.frame();
  const s2 = b.engine.renderer.bloom.stats();
  const live = liveText(b.state.live!);
  const mem = b.engine.device.memory().targets;
  b.engine.dispose();
  const p = await bloomEngine(['WEBGL_lose_context'], { width: 160, height: 100 });
  p.frame();
  const liveP = liveText(p.state.live!);
  const memP = p.engine.device.memory().targets;
  p.engine.dispose();
  if (s2.format !== 'rgba8' || s2.active || s2.levels !== 0 || s2.bytes !== 0 || s2.first !== '') return fail(`active, resized into the RGBA8 fallback: ${JSON.stringify({ ...s2, settings: undefined })}; wanted rgba8, inactive, no chain`);
  if (live !== liveP || mem !== memP) return fail(`after the resize into RGBA8: live ${live}, ${mem} bytes of targets; an engine made at that size without half floats: ${liveP}, ${memP}`);
  // Strength 0 then a resize: the chain of the old size is not kept either.
  const z = await bloomEngine(FLOAT);
  z.frame();
  z.engine.setBloom({ strength: 0 });
  z.frame();
  const kept = z.engine.renderer.bloom.stats();
  z.state.width = 160;
  z.state.height = 100;
  z.frame();
  const sz = z.engine.renderer.bloom.stats();
  z.engine.dispose();
  if (kept.levels === 0 || kept.active) return fail(`strength 0 at the same size: ${kept.levels} levels allocated, active ${kept.active}; wanted the chain kept, inactive`);
  if (sz.levels !== 0 || sz.bytes !== 0) return fail(`strength 0 and a resize: the old chain stays (${sz.levels} levels, ${sz.bytes} bytes)`);
  return pass(`active → resize → RGBA8: rgba8, inactive, 0 levels and bytes, live objects and target bytes equal to an engine made there without half floats (${live}); strength 0 keeps the chain at the same size (${kept.levels} levels, inactive), a resize then drops it`);
}

/** The GPU timer follows the extension through restores: present → absent → present. */
async function timerRestores(): Promise<Result> {
  const TIMER = 'EXT_disjoint_timer_query_webgl2';
  const t = await bloomEngine(['EXT_color_buffer_float', TIMER, 'WEBGL_lose_context']);
  t.engine.renderer.bloom.measure = true;
  const began = (lines: readonly string[]): number => lines.filter((l) => l.startsWith('beginQuery(')).length;
  const f1 = began(t.frame());
  t.state.extensions.delete(TIMER);
  lose(t);
  restore(t);
  const f2 = began(t.frame());
  t.state.extensions.add(TIMER);
  lose(t);
  restore(t);
  t.frame();
  const f3 = began(t.frame());
  t.engine.dispose();
  const queries = [...t.state.live!.values()].filter((k) => k === 'query').length;
  if (f1 !== 1 || f2 !== 0 || f3 !== 1) return fail(`queries begun per frame: with the extension ${f1}, restored without it ${f2}, restored with it again ${f3}; wanted 1, 0, 1`);
  if (queries !== 0) return fail(`${queries} queries live after dispose`);
  return pass('one query per frame with the extension, none after a restore without it, one again after a restore with it; none live after dispose');
}

/** Disposal: no object of the bloom pass outlives the engine; dispose twice and a restore after it do nothing; a pass disposed directly stays off. */
async function disposeLifecycle(): Promise<Result> {
  const b = await bloomEngine(['EXT_color_buffer_float', 'EXT_disjoint_timer_query_webgl2', 'WEBGL_lose_context']);
  const bloom = b.engine.renderer.bloom;
  bloom.measure = true;
  b.frame();
  b.frame();
  const ids = bloomHandles(bloom);
  if (ids.length === 0) return fail('no object of the bloom pass to follow');
  b.engine.dispose();
  const left = ids.filter((id) => b.state.live!.has(id));
  if (left.length) return fail(`${left.length} of the bloom pass's ${ids.length} objects live after the engine's dispose`);
  const after = liveText(b.state.live!);
  const from = b.log.length;
  try {
    b.engine.dispose();
    bloom.dispose();
    lose(b);
    b.state.lost = false;
    b.canvas.fire('webglcontextrestored');
  } catch (e) {
    return fail(`a second dispose or a restore after dispose threw: ${(e as Error).message}`);
  }
  const again = made(b.log.slice(from));
  if (again !== 0 || liveText(b.state.live!) !== after) return fail(`after dispose: a second dispose and a restore made ${again} objects (live ${liveText(b.state.live!)}, before ${after})`);
  // `BloomPass.dispose()` called directly while the renderer keeps drawing: terminal, the frames are shown without the pass.
  const c = await bloomEngine(['EXT_color_buffer_float', 'WEBGL_lose_context']);
  c.frame();
  c.engine.renderer.bloom.dispose();
  const lines = c.frame();
  const sc = c.engine.renderer.bloom.stats();
  const chainMade = lines.filter((l) => l.startsWith('drawBuffers(') && !l.includes(String(constant('NONE')))).length;
  lose(c);
  restore(c);
  const lines2 = c.frame();
  c.engine.dispose();
  const fills2 = fills(lines2);
  if (chainMade !== 0 || sc.active || sc.levels !== 0 || fills(lines) !== 0 || fills2 !== 0) return fail(`after BloomPass.dispose(): ${chainMade} chain targets made, ${fills(lines)} fills, stats active ${sc.active}, ${sc.levels} levels; after a restore ${fills2} fills`);
  return pass(`the engine's dispose deletes all ${ids.length} objects of the pass (chain and queries); a second dispose and a restore after it make nothing; a pass disposed directly makes no chain again and shows frames without the glow, also after a restore`);
}

/**
 * Every tap of the prefilter is guarded before it is used: for each tap variable the read, then exactly one guard
 * `t = clamp(mix(t, vec3(0.0), isnan(t)), 0.0, 64.0)` on that same variable, and only then any use; every tap reaches
 * a box, and every box reaches the output.
 */
function prefilterGuards(): Result {
  const lines = BLOOM_PREFILTER_FS.split('\n').map((l) => l.trim());
  const problems: string[] = [];
  const reads = lines.filter((l) => l.includes('texture(u_src'));
  if (reads.length !== DOWN_TAPS.length) problems.push(`${reads.length} reads of u_src, wanted ${DOWN_TAPS.length}`);
  for (let i = 0; i < DOWN_TAPS.length; i++) {
    const v = `t${i}`;
    const uses = lines.flatMap((l, k) => (new RegExp(`\\b${v}\\b`).test(l) ? [k] : []));
    const read = uses.find((k) => lines[k]!.startsWith(`vec3 ${v} = texture(u_src,`));
    const guardText = `${v} = clamp(mix(${v}, vec3(0.0), isnan(${v})), 0.0, 64.0);`;
    const guards = uses.filter((k) => lines[k] === guardText);
    if (read === undefined) problems.push(`${v}: no read`);
    else if (guards.length !== 1) problems.push(`${v}: ${guards.length} guards`);
    else {
      const between = uses.filter((k) => k > read && k < guards[0]!);
      const after = uses.filter((k) => k > guards[0]!);
      if (between.length) problems.push(`${v}: used before its guard`);
      if (after.length === 0) problems.push(`${v}: guarded but never used`);
    }
  }
  for (let i = 0; i < DOWN_BOXES.length; i++) if (!lines.includes(`sum += b${i} * w${i};`)) problems.push(`box ${i} does not reach the sum`);
  if (!lines.includes('o_color = vec4(sum / wsum, 1.0);')) problems.push('the output is not the weighted sum');
  if (problems.length) return fail(problems.join('; '));
  return pass(`each of the ${DOWN_TAPS.length} taps: read, one guard clamp(mix(t, 0, isnan(t)), 0, 64) on the same variable, used only after it; all ${DOWN_BOXES.length} boxes reach the output (text check only: NaN delivery and driver fast-math are not tested on a GPU)`);
}

const CASES: [string, () => Result | Promise<Result>][] = [
  ['bloom-weights', weights],
  ['bloom-levels', levelSizes],
  ['bloom-options', options],
  ['bloom-threshold', threshold],
  ['bloom-energy', energy],
  ['bloom-glsl-tables', glslTables],
  ['bloom-off-trace', offTrace],
  ['bloom-on-trace', onTrace],
  ['bloom-fallback-restore', fallbackAndRestore],
  ['bloom-frames', framesAsked],
  ['bloom-target-failures', targetFailures],
  ['bloom-restore-chain', restoreChain],
  ['bloom-restore-emission', restoreEmissionPolicy],
  ['bloom-non-finite', nonFinite],
  ['bloom-on-modes', onModes],
  ['bloom-prefilter-guards', prefilterGuards],
  ['bloom-resize-fallback', resizeFallback],
  ['bloom-timer-restores', timerRestores],
  ['bloom-dispose-lifecycle', disposeLifecycle],
];

const filter = process.argv[2] ?? '';
const chosen = CASES.filter(([n]) => n.includes(filter));
if (chosen.length === 0) {
  console.log(`no case matches "${filter}"`);
  process.exit(1);
}
let failed = 0;
for (const [name, run] of chosen) {
  let r: Result;
  try {
    r = await run();
  } catch (e) {
    r = fail(`threw: ${(e as Error).stack ?? e}`);
  }
  if (!r.ok) failed++;
  console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${name}: ${r.detail}`);
}
console.log(failed ? `${failed} of ${chosen.length} failed` : `post: all ${chosen.length} passed`);
process.exit(failed ? 1 : 0);
