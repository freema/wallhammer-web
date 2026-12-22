// Minimal 3D example on Wallhammer Web: a perspective orbit view of a small island with standing stones, lit by the
// sun of a chosen day and hour, and figures that walk among the stones through the fixed-step simulation; a cart and
// porters drawn as instanced rigs go round the ring on a track (rigs.ts). Everything
// comes from code; the same seed, tick, time and view always give the same image.
//
// URL hash: #seed=7&tick=600&hour=18.5&day=250&yaw=35&pitch=24&dist=105&w=rain   (tick: frozen at that tick)
//   ground=follow: the ground starts dry and bare and follows the weather (`weatherGround` on the animation clock):
//   with w=snow it whitens over a few minutes, with w=rain it is wet within half a minute.
// Controls: drag orbits, the wheel zooms, [ ] move the hour, space runs the day, P pauses the figures, . steps one
// tick, - and = halve and double their speed, C calls the wanderers to the gap in the ring, V glides to the next view
// (eased by the engine's `Tweens`; a drag or the wheel takes the view back). N switches the mark mode
// (dev server only: a click pins a note to the island; marks=1 turns the marks on in a page driven by a script,
// marks=0 hides the pins).

import { PerspectiveOrbitRig, Tweens, WEATHER_PRESETS, bindKeys, definePalette, heightFieldMesh, weatherGround, weatherPreset } from 'wallhammer-web';
import type { InstanceData, MeshData, WeatherState, WeatherTable } from 'wallhammer-web';
import { InstancedLayer, MeshLayer, RigLayer } from 'wallhammer-web/render';
import type { InstanceBatch, Material } from 'wallhammer-web/render';
import type { Uniforms } from 'wallhammer-web/base';
import { createEngine, heightPick, installEngineMarking } from 'wallhammer-web/runtime';
import { pageParams } from 'wallhammer-web/platform';
import { exposeScriptApi } from 'wallhammer-web/tools';
import { towerGroup } from './towers.ts';
import { FigureLayer } from './figures.ts';
import { glowSlot } from './glow.ts';
import { TAG, createLife } from './life.ts';
import { TrackRigs } from './rigs.ts';
import { ISLAND_SIZE_M, RING_YAW, STONE_BOUNDS, TRACK_RADIUS_M, boulderMesh, boulders, islandField, ringMesh, seaMesh, slabMesh, standingStones } from './scene.ts';
import { GROUND_MATERIAL, SOLID_MATERIAL, STONE_MATERIAL } from './shaders.ts';

// The parameters of the URL hash, read once at the start (`q.text(name)`: the raw text or null, `q.given(name)`).
const q = pageParams({});
const num = (k: string, d: number): number => (q.given(k) && Number.isFinite(Number(q.text(k))) ? Number(q.text(k)) : d);
const seed = Math.round(num('seed', 7));
/** The weathers of w= and of setWeather: the engine's presets. */
const WEATHER: WeatherTable = WEATHER_PRESETS;
/** With ground=follow the snow cover and the wetness come from the weather over time, not from the preset. */
const groundFollows = q.text('ground') === 'follow';
const weatherOf = (name: string): Partial<WeatherState> => ({ ...(WEATHER[name] ?? {}), ...(groundFollows ? { snowCover: 0, wetness: 0 } : {}) });

// --- Engine: canvas, renderer, environment, view, simulation and the frame loop in one place -------------------------
const glow = glowSlot();
const life = createLife(seed);
const engine = createEngine<PerspectiveOrbitRig>({
  canvas: document.querySelector<HTMLCanvasElement>('#view')!,
  view: new PerspectiveOrbitRig({ fovYDeg: 40, minDistanceM: 25, maxDistanceM: 260 }, { state: { yawDeg: num('yaw', 35), pitchDeg: num('pitch', 24), distance: num('dist', 105) } }),
  palette: definePalette({ sky: '#8fb2c9' }),
  slots: [glow],
  // The sea reaches far beyond the island, so shadows are limited to what is near.
  renderer: { shadows: { softnessM: 0.35, distanceM: 420 } },
  sim: life.sim,
  // The moon stands low in the south, so the orbit view can see it.
  environment: { mode: 'day', dayLight: { moonAzimuthDeg: 150, moonElevationDeg: 13 }, site: { latitudeDeg: 51, longitudeDeg: 0, dayOfYear: num('day', 250), utcOffsetHours: 0 }, hour: num('hour', 18.5), hoursPerSecond: 0.5, weather: weatherOf(q.text('w') ?? 'clear'), wind: { fromDeg: 230, speedMps: 5 }, clouds: { sizeM: 520 } },
  orbitControls: true,
  precipitation: true,
  sky: { hazeDistanceM: 1500, cloudHeightM: 1000 },
});
const { renderer, env, sim, view } = engine;
let groundTime = env.time.time;
if (groundFollows) {
  renderer.onBeforeFrame(() => {
    const dt = env.time.time - groundTime;
    groundTime = env.time.time;
    if (dt > 0) env.weather = weatherGround(env.weather, Math.min(dt, 1));
  });
}

// --- Scene -----------------------------------------------------------------------------------------------------------
const field = islandField(seed);
/** How far the sea reaches beyond the island: far enough that its edge lies under the horizon haze. */
const SEA_REACH_M = 4000;
/** The level of the sea, metres. */
const SEA_Y = -0.8;
const c = ISLAND_SIZE_M / 2;
view.target = [c, 6, c];
env.fogLayer = { bottomY: field.minY, topY: field.maxY + 10 };
renderer.bounds = { min: [-SEA_REACH_M, field.minY - 6, -SEA_REACH_M], max: [ISLAND_SIZE_M + SEA_REACH_M, field.maxY + 24, ISLAND_SIZE_M + SEA_REACH_M] };
const [ground, solid, stoneMat] = [GROUND_MATERIAL, SOLID_MATERIAL, STONE_MATERIAL].map((m) => renderer.material(m)) as [Material, Material, Material];
if (q.text('hlod') === '1') towerGroup(engine, solid, field, seed);
const meshLayer = (material: Material, data: MeshData, albedo: [number, number, number], extra: Uniforms = {}): MeshLayer =>
  new MeshLayer({ material, mesh: renderer.createMesh(data, material), uniforms: { u_albedo: { vec3: albedo }, ...extra } });
const stones = (shape: MeshData, data: InstanceData, albedo: [number, number, number], glowBand: number): InstanceBatch => {
  const instances = renderer.createInstances(data);
  return { lods: [renderer.createMesh(shape, stoneMat, instances)], instances, all: data.data, uniforms: { u_albedo: { vec3: albedo }, u_glowBand: { float: glowBand } } };
};
engine.add(meshLayer(ground, heightFieldMesh(field, field.minY - 6), [1, 1, 1]));
engine.add(meshLayer(solid, seaMesh(SEA_Y, SEA_REACH_M), [0.12, 0.2, 0.23], { u_water: { float: 1 }, u_glowShare: { float: 0 } }));
engine.add(meshLayer(solid, ringMesh([c, field.heightAt(c, c), c], 7.5, 0.9, RING_YAW), [0.62, 0.6, 0.58], { u_water: { float: 0 }, u_glowShare: { float: 0.35 } }));
const stoneLayer = new InstancedLayer(engine.device, { material: stoneMat, bounds: STONE_BOUNDS });
stoneLayer.batches = [stones(slabMesh(), standingStones(field, seed), [0.6, 0.58, 0.55], 1), stones(boulderMesh(seed), boulders(field, seed), [0.47, 0.45, 0.43], 0)];
engine.add(stoneLayer);

// --- Figures: the simulation moves them, extraction places them ------------------------------------------------------
const figures = new FigureLayer(renderer);
const t = life.figures.table;
const robeOf = (row: number): number => (t.col.tag[row]! % 8 === TAG.procession ? 0 : 1 + (t.idAt(row) % 5));
engine.onExtract((alpha) => figures.update(life.figures, alpha, field, robeOf));
engine.add(figures);

// --- Rig demo: the cart and porters on the track, posed in the vertex shader from `extractPose` ------------------------
const rigLayer = new RigLayer(renderer);
const gapAngle = (9 / 13) * Math.PI * 2;
const trackStop: [number, number, number] = [c + Math.cos(gapAngle) * TRACK_RADIUS_M, 0, c + Math.sin(gapAngle) * TRACK_RADIUS_M];
trackStop[1] = field.heightAt(trackStop[0], trackStop[2]) + 1;
const trackRigs = new TrackRigs(rigLayer);
engine.onExtract((alpha) => {
  trackRigs.update(life.track, alpha, field);
  // Lamps come on as the sun goes down.
  rigLayer.lamps = Math.min(1, Math.max(0, (4 - env.sun().elevationDeg) / 8));
});
engine.add(rigLayer);
if (q.given('tick')) (sim.seek(num('tick', 0)), sim.pause());

// --- Gliding between views -----------------------------------------------------------------------------------------------
interface IslandView {
  name: string;
  yawDeg: number;
  pitchDeg: number;
  distance: number;
  target?: [number, number, number];
}
const VIEWS: IslandView[] = [
  { name: 'orbit-a', yawDeg: 35, pitchDeg: 24, distance: 105 },
  { name: 'orbit-b', yawDeg: 200, pitchDeg: 14, distance: 70 },
  { name: 'close', yawDeg: 300, pitchDeg: 26, distance: 42 },
  // Close on the track where the cart halts, at the gap in the ring.
  { name: 'track', target: trackStop, yawDeg: 250, pitchDeg: 20, distance: 15 },
  { name: 'track-b', target: trackStop, yawDeg: 160, pitchDeg: 32, distance: 20 },
];
// The tweens run on the frame's seconds, so the glide goes on while the figures are paused.
const tweens = new Tweens();
engine.onInput(() => tweens.advance(engine.frameSeconds));
engine.animateWhile(() => tweens.busy);
let viewAt = 0;
/** Glides to a view: one tween from 0 to 1 drives the turn, the target and the distance together. */
function glideTo(v: IslandView, seconds = 2.2): void {
  const from = view.state();
  const to = v.target ?? [c, 6, c];
  // The short way round, and the distance by its ratio, so near and far change at one pace.
  const turn = ((((v.yawDeg - from.yawDeg) % 360) + 540) % 360) - 180;
  const ratio = v.distance / from.distance;
  tweens.clear();
  tweens.add({
    seconds,
    ease: 'inOutCubic',
    update: (k) => {
      view.target = [0, 1, 2].map((i) => from.target[i]! + (to[i]! - from.target[i]!) * k) as [number, number, number];
      view.setState({ yawDeg: from.yawDeg + turn * k, pitchDeg: from.pitchDeg + (v.pitchDeg - from.pitchDeg) * k, distance: from.distance * ratio ** k });
    },
  });
  engine.invalidate();
}
// A hand on the view ends the glide where it is.
for (const type of ['pointerdown', 'wheel'] as const) engine.canvas.addEventListener(type, () => tweens.clear(), { passive: true });

// --- Keys and the script interface -------------------------------------------------------------------------------------
const KEYS: Record<string, () => void> = {
  '[': () => env.day.set((env.day.time + 23.5) % 24),
  ']': () => env.day.set((env.day.time + 0.5) % 24),
  ' ': () => env.day.toggle(),
  p: () => (sim.paused ? sim.play() : sim.pause()),
  '.': () => sim.stepOnce(),
  '-': () => sim.setSpeed(sim.speed / 2),
  '=': () => sim.setSpeed(Math.min(16, sim.speed * 2)),
  c: () => engine.command('call'),
  v: () => glideTo(VIEWS[(viewAt = (viewAt + 1) % VIEWS.length)]!),
};
bindKeys(window, KEYS, { by: 'key', repeat: true, afterKey: () => engine.invalidate() });

// Marks (key N): notes pinned to points of the island, picked against its height field with the sea over it (stones,
// figures and the cart are not in the pick). A mark's hash is the page's own with the tick of the figures (`tick=`, so
// the figures stand where they stood) and the exact view. Only in the dev server (the live demos have none);
// `__wh.marks` is the script interface.
const marks = import.meta.env.DEV
  ? installEngineMarking(engine, {
      pick: heightPick((x, z) => Math.max(field.heightAt(x, z), SEA_Y), { maxDistanceM: SEA_REACH_M, topM: field.maxY + 20, surface: 'island ground or sea' }),
      hash: () => {
        const p = new URLSearchParams(location.hash.slice(1));
        p.set('tick', String(sim.tick));
        return p.toString();
      },
    })
  : null;

// The script interface (`window.__wh`; the engine's `exposeScriptApi`), made last so its members follow the finished
// setup: the orbit's views, the clocks, the figures' tick (`setTick`), the numbers, the frame's cost, the shader check.
exposeScriptApi(engine, {
  presets: VIEWS.map((v) => ({ ...v })),
  stats: () => ({ seed, figures: t.count, glow: engine.link.value(glow)?.strength ?? 0 }),
  marks,
  commands: {
    setWeather: {
      // With ground=follow the ground keeps what it has and goes on from there.
      run: (name: string) => {
        const ground = groundFollows ? { snowCover: env.weather.snowCover, wetness: env.weather.wetness } : {};
        env.setWeather({ ...weatherPreset(name), ...ground });
        engine.renderNow();
      },
      description: `Sets a named weather (${Object.keys(WEATHER).join(', ')}) and draws the frame; with ground=follow the ground keeps its snow and wetness.`,
      args: 'name',
    },
    glide: {
      run: (name: string, seconds?: number): boolean => {
        const v = VIEWS.find((x) => x.name === name);
        if (v) glideTo(v, seconds);
        return v !== undefined;
      },
      description: 'Glides to a named view as the key V does, over seconds of real time; false for a name it does not know.',
      args: 'name, seconds = 2.2',
    },
    rigs: { run: () => ({ ...rigLayer.counts, track: life.track.table.count }), description: 'The instanced rigs drawn (the cart and the porters) and the rows of the track.' },
  },
});
engine.start();
