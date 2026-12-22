// Destruction example on Wallhammer Web: generated structures on plain ground. A click sends a destruction event to
// the destruction model (tier A, integers, deterministic); the changed structures are regenerated from
// (recipe, seed, state) and uploaded again, and the rubble of gone parts is drawn from its footprints. The state is
// the only truth and lives in the URL, so a link reproduces the same ruin.
//
// A collapse is presented over a second or two: the state is final at once, the parts it took away come down as
// transient pieces on closed-form tracks (gen-arch `fallPieces`, render `TransientLayer`) in the order of the event's
// timeline, and their rubble grows in where they land. All of it is a function of the engine clock.
//
// URL hash: #r=3&e=900&t=4&d=<state>&yaw=35&pitch=24&dist=95&hour=14
//   s=<scenario,...> scripted events; with at=<seconds> the scenario is presented and the clock frozen that long
//   after its last event (reproducible collapse frames). budget=<n> caps the pieces in flight.
//   skyline=0 leaves out the town behind the plain (src/skyline.ts), sound=0 starts muted (key M), pr caps the canvas
//   pixel ratio (auto: the engine's `PixelBudget` picks it from the frame times, the default on a touch screen).
// Controls: click blasts at the point under the cursor, drag orbits, the wheel zooms, [ ] radius, - = energy,
// Z undo, R reset, H hides the text, D toggles debris, M the sound off and on, space runs the day. N switches the mark mode (dev server only:
// a click then pins a note instead of blasting; marks=1 turns the marks on in a page driven by a script, marks=0 hides
// the pins).

import { PerspectiveOrbitRig, WEATHER_PRESETS, bindKeys, heightFieldMesh } from 'wallhammer-web';
import type { MeshData, StructureDesc, StructureState, WeatherTable } from 'wallhammer-web';
import { hashInts } from 'wallhammer-web/gen-core';
import { MeshLayer, TransientLayer } from 'wallhammer-web/render';
import type { DustPuff } from 'wallhammer-web';
import type { Mesh } from 'wallhammer-web/gpu';
import type { Material } from 'wallhammer-web/render';
import { createEngine, installEngineMarking } from 'wallhammer-web/runtime';
import type { MarkPick } from 'wallhammer-web/runtime';
import { liveText, pageParams } from 'wallhammer-web/platform';
import type { MarkingApi } from 'wallhammer-web/platform';
import { exposeScriptApi } from 'wallhammer-web/tools';
import {
  applyEventToAll,
  compileStructure,
  decodeStates,
  destructionEvent,
  encodeStates,
  raycastParts,
  rubbleFootprints,
  stateHash,
  TIMELINE_TICK_S,
} from 'wallhammer-web/sim/destruction';
import { FALL_LAYOUT, buildBuildingMesh, buildRubbleMesh, buildTowerMesh, fallPieces, fallingMaterial, rubbleColours, structureMaterial, structureUniforms, windowLightSlot, windowShare } from 'wallhammer-web/gen-arch';
import type { FallChange, FallEvent, FallOutput } from 'wallhammer-web/gen-arch';
import { snowSlot } from 'wallhammer-web/gen-ground';
import { Debris } from './debris.ts';
import type { DebrisSource } from './debris.ts';
import { DIMS, GROUND_MATERIAL, GROUND_Y, PALETTE, SCENARIOS, SIZE, groundAt, groundField, structures } from './scene.ts';
import { SKYLINE_M, SKYLINE_MATERIAL, outerLand, skylineSpecs } from './skyline.ts';
import { BlastSounds } from './sounds.ts';
import { PagePixels, onTouch } from '../../shared/src/hand.ts';

// The parameters of the URL hash, read once at the start (`q.text(name)`: the raw text or null, `q.given(name)`).
const q = pageParams({});
const num = (k: string, d: number): number => (q.given(k) && Number.isFinite(Number(q.text(k))) ? Number(q.text(k)) : d);
/** The weathers of w= and of setWeather: the engine's presets. */
const WEATHER: WeatherTable = WEATHER_PRESETS;

// --- Engine -------------------------------------------------------------------------------------------------------
const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
const hud = document.querySelector<HTMLDivElement>('#hud')!;
/** Writes the panel's text (only when it changed, into one text node). */
const showText = liveText(hud);
/** The town behind the plain, and the land out to it. */
const skylineOn = q.text('skyline') !== '0';
const pixels = new PagePixels(q, onTouch(q), 0);
const engine = createEngine<PerspectiveOrbitRig>({
  canvas,
  view: new PerspectiveOrbitRig({ fovYDeg: 40, minDistanceM: 12, maxDistanceM: 220 }, { state: { yawDeg: num('yaw', 35), pitchDeg: num('pitch', 13), distance: num('dist', 95) } }),
  palette: PALETTE,
  // With the town the scene reaches to it (the planes of the view follow); shadows stay with what is near.
  bounds: skylineOn ? { min: [SIZE / 2 - SKYLINE_M, GROUND_Y - 2, SIZE / 2 - SKYLINE_M], max: [SIZE / 2 + SKYLINE_M, GROUND_Y + 220, SIZE / 2 + SKYLINE_M] } : { min: [0, GROUND_Y - 2, 0], max: [SIZE, GROUND_Y + 30, SIZE] },
  slots: [snowSlot(), windowLightSlot()],
  renderer: { shadows: { softnessM: 0.3, ...(skylineOn ? { distanceM: 300 } : {}) } },
  ...(pixels.cap !== undefined ? { maxPixelRatio: pixels.cap } : {}),
  environment: { mode: 'day', site: { latitudeDeg: 50.7, longitudeDeg: 14, dayOfYear: num('day', 250), utcOffsetHours: 2 }, hour: num('hour', 14), hoursPerSecond: 0.5, weather: WEATHER[q.text('w') ?? 'clear'] ?? {}, wind: { fromDeg: 230, speedMps: 4 } },
  orbitControls: true,
  precipitation: true,
});
const { renderer, env, view } = engine;
view.target = [num('tx', SIZE / 2), num('ty', 4), num('tz', SIZE / 2)];

// --- Scene: ground, one layer per structure, rubble, debris ------------------------------------------------------
const groundMat = renderer.material(GROUND_MATERIAL);
/** The air toward the town: the background's colour of this frame (it darkens at night), and the eye. */
const air = { u_haze: { vec4: [0, 0, 0, 0] as [number, number, number, number] }, u_eye: { vec3: [0, 0, 0] as [number, number, number] } };
const groundUniforms = { u_albedo: { vec3: PALETTE.color('ground') }, ...air };
engine.add(new MeshLayer({ material: groundMat, mesh: renderer.createMesh(heightFieldMesh(groundField(), GROUND_Y - 3), groundMat), uniforms: groundUniforms }));
if (skylineOn) {
  engine.add(new MeshLayer({ name: 'land', material: groundMat, mesh: renderer.createMesh(heightFieldMesh(outerLand(), GROUND_Y - 3), groundMat), uniforms: groundUniforms }));
  const townMat = renderer.material(SKYLINE_MATERIAL);
  const lit = { float: 0 };
  engine.add(new MeshLayer({ name: 'skyline', material: townMat, mesh: renderer.createMesh(buildTowerMesh(skylineSpecs()).mesh, townMat), uniforms: { ...air, u_lit: lit } }));
  renderer.onBeforeFrame(() => {
    const [r, g, b] = renderer.background;
    air.u_haze.vec4 = [r, g, b, 1];
    air.u_eye.vec3 = view.eye();
    lit.float = windowShare(env.day.time);
  });
}

const SPECS = structures(q.text('roofs') === 'shed');
const DESCS: StructureDesc[] = buildBuildingMesh(SPECS, [], groundAt, DIMS, { describe: true }).structures;
const COMPILED = DESCS.map((d) => compileStructure(d));
const structMat: Material = renderer.material(structureMaterial(DIMS, { damage: true }));
const structUniforms = structureUniforms({ glass: PALETTE.index('glass'), glassLit: PALETTE.index('glassLit'), plinth: PALETTE.index('plinth') });
const layers = new Map<number, MeshLayer>();
for (const b of SPECS) {
  const layer = new MeshLayer({ material: structMat, uniforms: structUniforms });
  layers.set(b.id, layer);
  engine.add(layer);
}
const rubbleLayer = new MeshLayer({ material: structMat, uniforms: structUniforms });
engine.add(rubbleLayer);
const debris = new Debris(renderer);
engine.add(debris.layer);
const transient = new TransientLayer(renderer, { maxPieces: Math.max(0, Math.round(num('budget', 320))), clock: () => env.time.time });
const fallMat: Material = renderer.material(fallingMaterial(DIMS));
engine.add(transient);

const replace = (layer: MeshLayer, data: MeshData): void => {
  const old: Mesh | null = layer.mesh;
  layer.mesh = data.count > 0 ? renderer.createMesh(data, structMat) : null;
  if (old) engine.device.deleteMesh(old);
};

// --- State ---------------------------------------------------------------------------------------------------------
let states = new Map<number, StructureState>();
let tick = Math.max(0, Math.round(num('t', 0)));
let radius = Math.min(8, Math.max(0.5, num('r', 3)));
let energy = Math.min(5000, Math.max(50, num('e', 900)));
let showHud = q.text('hud') !== '0';
let debrisOn = true;
/** Present events (falling pieces, staged rubble)? Off while scripted scenarios load without `at`. */
let presentOn = true;
let lastEventAt = 0;
/** Clock time and duration of the rubble growth of each gone part, by `structure:part` (part 0: the whole ruin). */
const arrivals = new Map<string, { start: number; seconds: number }>();
const history: { states: Map<number, StructureState>; tick: number }[] = [];
let lastRegenMs = 0;
let lastPresentMs = 0;
/** Events at one clock time are presented together: the state before them, their gone parts, their batches. */
interface Instant {
  at: number;
  states: Map<number, StructureState>;
  changes: Map<number, FallChange[]>;
  before: Map<number, MeshData>;
  batches: number[];
  puffs: DustPuff[];
}
let instant: Instant = { at: NaN, states, changes: new Map(), before: new Map(), batches: [], puffs: [] };
function newInstant(at: number): void {
  instant = { at, states, changes: new Map(), before: new Map(), batches: [], puffs: [] };
}
let lastEventMs = 0;
let lastChanges = 0;
if (q.given('d')) {
  const r = decodeStates(q.text('d') ?? '');
  states = r.states;
  if (r.errors.length) console.warn('destruction: ignored parts of the state', r.errors);
}

/** Regenerates the mesh of the given structures from their state and re-uploads it; then the rubble. */
function rebuild(ids: Iterable<number>): void {
  const t0 = performance.now();
  for (const id of ids) {
    const spec = SPECS.find((b) => b.id === id);
    const layer = layers.get(id);
    if (!spec || !layer) continue;
    const r = buildBuildingMesh([spec], [], groundAt, DIMS, { states });
    replace(layer, r.mesh);
  }
  const footprints = COMPILED.flatMap((s) => {
    const st = states.get(s.desc.id);
    return st ? rubbleFootprints(s, st) : [];
  });
  replace(rubbleLayer, buildRubbleMesh(footprints, rubbleColours(SPECS), groundAt, (fp) => arrivals.get(`${fp.structure}:${fp.part}`)));
  lastRegenMs = performance.now() - t0;
  writeHash();
  engine.invalidate();
}

function writeHash(): void {
  const p = new URLSearchParams(location.hash.slice(1));
  p.set('r', String(radius));
  p.set('e', String(energy));
  p.set('t', String(tick));
  const d = encodeStates(states.values());
  if (d) p.set('d', d);
  else p.delete('d');
  const v = view.state();
  p.set('yaw', v.yawDeg.toFixed(1));
  p.set('pitch', v.pitchDeg.toFixed(1));
  p.set('dist', v.distance.toFixed(1));
  history.length > 200 && history.shift();
  window.history.replaceState(null, '', `#${p.toString()}`);
  drawHud();
}

function drawHud(): void {
  hud.classList.toggle('hidden', !showHud);
  let damaged = 0;
  let ruins = 0;
  for (const s of states.values()) {
    damaged += s.parts.size;
    if (s.ruin) ruins++;
  }
  showText(
    `radius ${radius.toFixed(1)} m  [ ]    energy ${energy}  - =\n` +
      `events ${tick}   damaged parts ${damaged}${ruins ? `   ruins ${ruins}` : ''}   state ${stateHash([...states.values()])}\n` +
      `last event ${lastEventMs.toFixed(2)} ms, ${lastChanges} changes, regenerate ${lastRegenMs.toFixed(1)} ms\n` +
      (fallen ? `falling ${fallen} pieces${fallenDust ? `, ${fallenDust} over budget (dust only)` : ''}\n` : '') +
      `click blast · drag orbit · Z undo · R reset · D debris · M sound · H hide`,
  );
}

/** Sends one event at a point (metres). Returns the number of changed parts. */
function blast(x: number, y: number, z: number, r = radius, e = energy): number {
  const ev = destructionEvent({ position: [x, y, z], radius: r, energy: e, seed: hashInts(0xd357, tick), tick });
  const t0 = performance.now();
  const res = applyEventToAll(COMPILED, states, ev);
  lastEventMs = performance.now() - t0;
  lastChanges = res.changes.length;
  history.push({ states, tick });
  tick++;
  const eye = view.eye();
  sounds.blast(e, Math.hypot(x - eye[0], y - eye[1], z - eye[2]));
  if (res.changes.length === 0) {
    writeHash();
    return 0;
  }
  const at = env.time.time;
  if (at !== instant.at) newInstant(at);
  states = res.states;
  const changed = new Set(res.changes.map((c) => c.structure));
  if (presentOn) present(res.changes, res.timeline, { x, y, z, radius: r, energy: e, seed: ev.seed }, at);
  // Debris from the parts that broke away (cosmetic only).
  if (debrisOn) {
    const sources: DebrisSource[] = [];
    for (const c of res.changes) {
      if (c.to !== 3 || sources.length > 60) continue;
      const s = COMPILED.find((k) => k.desc.id === c.structure)!;
      const i = s.index.get(c.part);
      if (i === undefined) continue;
      const cx = s.centre[i * 3]! / 100;
      const cy = s.centre[i * 3 + 1]! / 100;
      const cz = s.centre[i * 3 + 2]! / 100;
      const dx = cx - x;
      const dz = cz - z;
      const l = Math.hypot(dx, dz) || 1;
      sources.push({ x: cx, y: cy, z: cz, dx: dx / l, dz: dz / l, size: Math.min(3, (s.box[i * 6 + 1]! - s.box[i * 6]! + s.box[i * 6 + 5]! - s.box[i * 6 + 4]!) / 200) });
    }
    if (sources.length) debris.burst(ev.seed, sources, GROUND_Y, at);
  }
  rebuild(changed);
  return res.changes.length;
}

let fallen = 0;
let fallenDust = 0;
const sounds = new BlastSounds(q.text('sound') === '0');

/**
 * Presentation of one event: the parts it took away become falling pieces, in the order of the event's timeline, and
 * their rubble grows in when they land. The state is already final; this only schedules what the clock will show.
 * Events at the same clock time (a scripted scenario) are presented as one: the pieces are cut out of the structures
 * as they stood at that time, and the budget goes to the best pieces of all of them.
 */
function present(
  changes: readonly { structure: number; part: number; to: number; cause: string }[],
  timeline: Uint16Array,
  ev: FallEvent,
  at: number,
): void {
  lastEventAt = at;
  changes.forEach((c, k) => {
    if (c.to !== 3) return;
    const l = instant.changes.get(c.structure) ?? [];
    l.push({ part: c.part, hit: c.cause === 'damage', delay: (timeline[k] ?? 0) * TIMELINE_TICK_S, event: ev });
    instant.changes.set(c.structure, l);
  });
  const t0 = performance.now();
  for (const id of instant.batches) transient.remove(id);
  instant.batches = [];
  instant.puffs.push({ x: ev.x, y: ev.y, z: ev.z, start: at, size: Math.min(6, 1 + ev.radius) });
  let room = transient.room(at);
  fallen = 0;
  fallenDust = 0;
  const outs: { id: number; state: StructureState; out: FallOutput }[] = [];
  for (const [id, list] of instant.changes) {
    const s = COMPILED.find((k) => k.desc.id === id);
    const spec = SPECS.find((b) => b.id === id);
    const state = states.get(id);
    if (!s || !spec || !state) continue;
    // The structure as it stood, drawn part by part: the pieces are cut out of it.
    let before = instant.before.get(id);
    if (!before) {
      before = buildBuildingMesh([spec], [], groundAt, DIMS, { states: instant.states, byParts: true }).mesh;
      instant.before.set(id, before);
    }
    const out = fallPieces({ desc: s.desc, state, before, changes: list, event: ev, at, groundAt, budget: room });
    room = Math.max(0, room - out.pieces);
    outs.push({ id, state, out });
  }
  const eye = view.eye();
  sounds.landings(
    outs.flatMap(({ out }) => [...out.arrivals.values()].map((a) => a.start - at)),
    Math.hypot(ev.x - eye[0], ev.y - eye[1], ev.z - eye[2]),
  );
  outs.forEach(({ id, state, out }, k) => {
    fallen += out.pieces;
    fallenDust += out.dust;
    const puffs = k === 0 ? [...instant.puffs, ...out.puffs] : out.puffs;
    instant.batches.push(transient.addBatch({ data: out.mesh, material: fallMat, uniforms: structUniforms, start: out.start, end: out.end, pieces: out.pieces, dust: out.dust, puffs }));
    let last = { start: at, seconds: 0.7 };
    for (const [part, a] of out.arrivals) {
      arrivals.set(`${id}:${part}`, a);
      if (a.start > last.start) last = a;
    }
    // A ruin leaves one heap (part 0): it grows in with the last piece.
    if (state.ruin) arrivals.set(`${id}:0`, last);
  });
  if (outs.length === 0) instant.batches.push(transient.addBatch({ data: { layout: FALL_LAYOUT, vertices: new Float32Array(0), indices: null, count: 0 }, material: fallMat, start: at, end: at, pieces: 0, dust: 0, puffs: instant.puffs }));
  lastPresentMs = performance.now() - t0;
}

/** Blast under a canvas point (CSS pixels). The ray hits a part; without a hit it hits the ground plane. */
function blastAtScreen(cssX: number, cssY: number): number {
  const k = canvas.width / Math.max(1, canvas.clientWidth);
  const ray = view.screenRay(cssX * k, cssY * k);
  const hit = raycastParts(DESCS, ray.origin, ray.dir, (s, p) => {
    const st = states.get(s);
    return !!st && (st.ruin || (st.parts.get(p) ?? 0) % 4 === 3);
  });
  if (hit) return blast(hit.point[0], hit.point[1], hit.point[2]);
  if (ray.dir[1] >= -1e-4) return 0;
  const t = (GROUND_Y - ray.origin[1]) / ray.dir[1];
  return blast(ray.origin[0] + ray.dir[0] * t, GROUND_Y + 0.5, ray.origin[2] + ray.dir[2] * t);
}

function reset(): void {
  history.push({ states, tick });
  states = new Map();
  debris.clear();
  transient.clear();
  newInstant(NaN);
  arrivals.clear();
  fallen = 0;
  rebuild(SPECS.map((b) => b.id));
}

// --- Input ---------------------------------------------------------------------------------------------------------
let down: [number, number] | null = null;
canvas.addEventListener('pointerdown', (e) => (down = [e.clientX, e.clientY]));
canvas.addEventListener('pointerup', (e) => {
  if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 5 && e.button === 0) {
    const rect = canvas.getBoundingClientRect();
    blastAtScreen(e.clientX - rect.left, e.clientY - rect.top);
  }
  down = null;
  writeHash();
});
const KEYS: Record<string, () => void> = {
  '[': () => (radius = Math.max(0.5, radius - 0.5)),
  ']': () => (radius = Math.min(8, radius + 0.5)),
  '-': () => (energy = Math.max(50, Math.round(energy / 1.25 / 10) * 10)),
  '=': () => (energy = Math.min(5000, Math.round((energy * 1.25) / 10) * 10)),
  z: () => {
    const h = history.pop();
    if (!h) return;
    const ids = new Set([...states.keys(), ...h.states.keys()]);
    states = h.states;
    newInstant(NaN);
    tick = h.tick;
    rebuild(ids);
  },
  r: reset,
  h: () => (showHud = !showHud),
  d: () => ((debrisOn = !debrisOn), debrisOn || debris.clear()),
  m: () => {
    sounds.desk.muted = !sounds.desk.muted;
  },
  ' ': () => env.day.toggle(),
};
bindKeys(window, KEYS, {
  by: 'key',
  repeat: true,
  afterKey: () => {
    writeHash();
    engine.invalidate();
  },
});

engine.onExtract(() => pixels.frame(engine, true));

// Debris and falling pieces follow the engine clock; frames are requested while anything is in flight.
let debrisFrozen: number | null = null;
let wasBusy = false;
const tickPresent = (): void => {
  const t = env.time.time;
  if (debris.active && debrisFrozen === null) {
    debris.update(t);
    engine.invalidate();
  }
  const busy = transient.busy(t);
  if (busy) engine.invalidate();
  else if (wasBusy) {
    transient.drop(t);
    drawHud();
  }
  wasBusy = busy;
  requestAnimationFrame(tickPresent);
};
requestAnimationFrame(tickPresent);

rebuild(SPECS.map((b) => b.id));
// Scripted events from the URL (only when no state is given): `#s=corner,collapse`.
// With `at=<seconds>` the events are presented (pieces, staged rubble) and the clock stops that long after the last one.
if (!q.given('d') && q.given('s')) {
  debrisOn = false;
  presentOn = q.given('at');
  for (const name of (q.text('s') ?? '').split(',')) for (const ev of SCENARIOS[name] ?? []) blast(ev.at[0], ev.at[1], ev.at[2], ev.r, ev.e);
  debrisOn = true;
  presentOn = true;
  if (q.given('at')) engine.setTime(lastEventAt + num('at', 0));
}

// Marks (key N): notes pinned to points of the structures or the ground. The pick is the blast's: the standing parts
// (`raycastParts`, gone ones left out), else the ground plane; rubble, debris and falling pieces are not in it. The
// page's hash holds the state of every structure, so a mark's view shows the same ruin. Only in the dev server (the
// live demos have none); `__wh.marks` is the script interface.
function installMarks(): MarkingApi | null {
  const r2 = (v: number): number => Math.round(v * 100) / 100;
  const pick: MarkPick = (ray, pixelGrowth) => {
    const hit = raycastParts(DESCS, ray.origin, ray.dir, (st, part) => {
      const state = states.get(st);
      return !!state && (state.ruin || (state.parts.get(part) ?? 0) % 4 === 3);
    });
    const t = hit ? hit.t : ray.dir[1] < -1e-4 ? (GROUND_Y - ray.origin[1]) / ray.dir[1] : -1;
    if (t < 0 || t > 2000) return null;
    const world: [number, number, number] = hit ? hit.point : [ray.origin[0] + ray.dir[0] * t, GROUND_Y, ray.origin[2] + ray.dir[2] * t];
    return {
      world,
      distanceM: r2(t),
      surface: hit ? `structure ${hit.structure} part ${hit.part}` : 'ground',
      place: { x: r2(world[0]), z: r2(world[2]), heightM: r2(world[1]), structure: hit ? hit.structure : null, part: hit ? hit.part : null },
      accuracy: {
        method: hit ? 'raycastParts against the standing parts (exact prisms)' : 'the ground plane',
        metresPerPixel: Number((pixelGrowth * t).toPrecision(3)),
        misses: 'rubble, debris, falling pieces and gone parts',
      },
    };
  };
  return installEngineMarking(engine, { pick });
}
const marks = import.meta.env.DEV ? installMarks() : null;

// --- Script interface (screenshots, tests) ----------------------------------------------------------------------------
// `window.__wh` (the engine's `exposeScriptApi`), made last so its members follow the finished setup: the orbit's views,
// the clocks, the weathers, the numbers and the frame's cost, and the page's own commands below.
const now = <T>(f: () => T): T => {
  const r = f();
  engine.renderNow();
  return r;
};
exposeScriptApi(engine, {
  presets: [
    { name: 'overview', yawDeg: 35, pitchDeg: 26, distance: 95 },
    { name: 'corner', yawDeg: 140, pitchDeg: 14, distance: 42 },
    { name: 'low', yawDeg: 320, pitchDeg: 9, distance: 55 },
  ],
  weathers: true,
  stats: () => ({
    tick,
    radius,
    energy,
    state: stateHash([...states.values()]),
    encoded: encodeStates(states.values()),
    damaged: [...states.values()].reduce((n, s) => n + s.parts.size, 0),
    regenMs: lastRegenMs,
    eventMs: lastEventMs,
  }),
  marks,
  commands: {
    blast: { run: (x: number, y: number, z: number, r?: number, e?: number) => now(() => blast(x, y, z, r, e)), description: 'Sends one destruction event at a point (metres) and draws; returns the number of changed parts.', args: 'x, y, z, radius?, energy?' },
    blastAtScreen: { run: (x: number, y: number) => now(() => blastAtScreen(x, y)), description: 'A blast at the point under a pixel of the canvas (CSS pixels), as a click.', args: 'x, y' },
    reset: { run: () => now(reset), description: 'Puts every structure back and draws.' },
    setState: {
      run: (text: string) =>
        now(() => {
          const ids = new Set([...states.keys()]);
          states = decodeStates(text).states;
          newInstant(NaN);
          for (const k of states.keys()) ids.add(k);
          rebuild(ids);
        }),
      description: 'Sets the state of every structure from its text (the d= of the hash, stats().encoded) and draws.',
      args: 'text',
    },
    debrisAt: { run: (age: number | null) => now(() => ((debrisFrozen = age), age !== null && debris.update(0, age))), description: 'Holds the debris at a fixed age in seconds (null lets it run again) and draws.', args: 'age | null' },
    collapseAt: {
      run: (t: number | null) => now(() => (t === null ? env.time.play() : engine.setTime(lastEventAt + t))),
      description: 'Freezes the clock t seconds after the last presented event (null plays it again) and draws.',
      args: 't | null',
    },
    falling: {
      run: () => ({ ...transient.stats(env.time.time), fallen, fallenDust, presentMs: lastPresentMs, lastEventAt, now: env.time.time, busy: transient.busy(env.time.time) }),
      description: 'Pieces in flight, over-budget pieces and dust puffs, the presentation time and the clock time of the last event.',
    },
    hud: { run: (): string => hud.textContent ?? '', description: 'The text of the panel.' },
    showHud: { run: (on: boolean) => now(() => ((showHud = on), drawHud())), description: 'Shows (true) or hides (false) the panel, as the key H.', args: 'on' },
    structures: { run: () => DESCS.map((d) => ({ id: d.id, parts: d.parts.length, bonds: d.bonds.length, cx: d.cx / 100, cz: d.cz / 100 })), description: 'Every structure: id, parts, bonds and its centre in metres.' },
    regenCost: {
      run: (id: number, n = 20): number => {
        const t0 = performance.now();
        for (let k = 0; k < n; k++) rebuild([id]);
        return (performance.now() - t0) / n;
      },
      description: 'Regenerates one structure n times; the mean ms (the cost of one damaged re-upload).',
      args: 'id, n = 20',
    },
    measureStepped: {
      run: (n = 30, dt = 1 / 60): number => {
        const t = env.time.time;
        const ms = renderer.benchmark(view, n, () => env.time.set(env.time.time + dt));
        env.time.set(t);
        return ms;
      },
      description: 'Milliseconds of one frame with the clock stepping dt seconds per frame (falling pieces move), restored after. Blocks.',
      args: 'frames = 30, dt = 1/60',
    },
  },
});
engine.start();
