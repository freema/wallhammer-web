// Neon city on Wallhammer Web: a whole planet of 25 km radius covered by a procedural megacity by night. Every face of
// the planet's cube carries 256 × 256 blocks of about 150 m (layout.ts), each made by a pure function of (seed, face,
// block) (blocks.ts); the quadtree cells of the sphere gather the blocks they hold and draw what their level shows of
// them, from the light map seen from orbit down to the street (cell.ts), generated in Web Workers. Windows, neon,
// signs, wet streets and the traffic are drawn by the shaders (shaders.ts) with the planet's up; the near street lamps
// are point lights. The camera flies from the street to where the whole planet is in view without a loading screen.
//
// URL hash: #seed=7&view=street | #x=…&y=…&z=…&yaw=…&pitch=…  (x, y, z: metres from the planet's centre)
//   view: orbit, limb, high, skyline, above, between, street, crossing, shops, sign, up (`__wh.presets()`); fly=1
//   plays the scripted descent from orbit to the street (key F); drive=1 starts in a flying car in a traffic lane.
//   w: rain (default), drizzle, fog, clear          glow=<k>: emissive gain (default 1)
//   fog=<per metre>: the city's haze (default 0.00045)
//   bloom=0: no bloom (bs strength, bt threshold, bk knee, br radius)
//   fade=0: no dither fade (fadems, band)            reuse=0: shadow maps drawn anew every frame
//   lights=0: no point lights                        levels=1: tint by quadtree level (key L)
//   sun=<degrees>: the sun's angle from the start's zenith (0 noon over the start, 90 sunset, 112 the default night,
//   270 sunrise)                                      day=<minutes>: one turn of the planet (default 24, 0 holds the sun)
//   packed=1: the bloom's targets in 32 bits a pixel instead of 64 (`packedColor`; the default on a touch screen)
//   touch=1: pads for thumbs, and the page starts in a flying car (the default where the pointer is a finger)
//   pr=<cap>: cap of the canvas pixel ratio, or auto: picked from the frame times (the default on a touch screen)
//   sound=0: start muted (key B; silent until the first press in any case)
//   src=main: cells made on the main thread          cells, px: cell budget and tolerance in pixels; gpu: MB ceiling
// Controls: W A S D fly along the view, E / Q up and down, Shift fast, drag looks, wheel speed; the speed follows the
// height. F the descent, 1 orbit, 2 street, L levels, G glow, P pause (the sun too), T the sun a quarter turn on,
// I features, H panel. Enter takes a flying car
// (W / S thrust, A / D turn, arrows or E / Q climb, Shift boost, V another car; a drag turns the camera round the craft,
// the wheel moves it nearer or farther, C puts it back) and gives it back. U turns the debug tools (panel, features,
// levels) off and on together, M hides the menu of keys at the bottom, B turns the sound off and on.

import { DEFAULT_WEATHER, definePalette } from 'wallhammer-web';
import type { WeatherState } from 'wallhammer-web';
import type { WorldPos } from 'wallhammer-web/gen-core';
import { FreeRig } from 'wallhammer-web/camera';
import { atmosphereFor } from 'wallhammer-web/env';
import { bindFreeInput, bindKeys, liveText, pageParams, workersAvailable } from 'wallhammer-web/platform';
import { DEFAULT_STREAMING, GeneratorCellProvider, streamingProjectionScale } from 'wallhammer-web/world';
import type { CellProvider, StreamingConfig } from 'wallhammer-web/world';
import { MeshLayer, PointLightSet } from 'wallhammer-web/render';
import type { PointLight } from 'wallhammer-web/render';
import { StreamedWorld, WorkerCellProvider, createEngine, viewerTickets } from 'wallhammer-web/runtime';
import { exposeScriptApi } from 'wallhammer-web/tools';
import type { ScriptView } from 'wallhammer-web/tools';
import { BLOCK_M, CAR_PERIOD_S, planBlock, strongestCentre } from './blocks.ts';
import type { BlockPlan } from './blocks.ts';
import { LEAF_LEVEL, ROOT_LEVEL, blockAt, generateCell } from './cell.ts';
import { descentPose, wholeSphereHeight } from './flight.ts';
import type { DescentPlan } from './flight.ts';
import { BLOCKS_PER_FACE, RADIUS_M, SHAPE, blockDirection, planeToWorld } from './layout.ts';
import { CRAFT_VARIANTS, SolidCache, advanceCraft, craftAxes, craftHeadingDeg, craftMesh, craftMeshBasis, craftPlane, craftPlumeMesh } from './craft.ts';
import type { CraftInput, CraftState } from './craft.ts';
import { craftControls } from './craft-input.ts';
import { CitySounds } from './sounds.ts';
import { PagePixels, onTouch } from '../../shared/src/hand.ts';
import { insideAny } from './solids.ts';
import { WALKER_MATERIAL, CAR_MATERIAL, CITY_MATERIAL, CLOUD_MATERIAL, CRAFT_MATERIAL, DECK_M, GLOW_MATERIAL, GROUND_MATERIAL, PLUME_MATERIAL, SHIP_MATERIAL, SIGN_MATERIAL, SKY_MATERIAL } from './shaders.ts';
import { carMeshFar, carMeshNear, lightningAt, shellMesh, shipsMesh, skyBoxMesh, walkerMeshFar, walkerMeshNear } from './traffic.ts';
import { WALKER_FAR_M, WALKER_NEAR_M } from './crowds.ts';
import { DAY_MINUTES, SUN_NIGHT_DEG, dayShare, lampOn, lampThresholdByte, sunCircle, sunDegAt, sunDirection, sunElevationDeg } from './sun.ts';
import type { SunAnchor } from './sun.ts';

type V3 = [number, number, number];
const startHash = location.hash.slice(1);
// The parameters of the URL hash, read once at the start (`q.text(name)`: the raw text or null, `q.given(name)`).
const q = pageParams({});
/** A number of the hash: finite and inside [lo, hi], else the default (a hash cannot ask for 1e30 or NaN). */
const num = (k: string, d: number, lo = -1e9, hi = 1e9): number => {
  const v = Number(q.text(k));
  return q.given(k) && Number.isFinite(v) && v >= lo && v <= hi ? v : d;
};
const seed = Math.round(num('seed', 7, -2147483648, 2147483647));
const WEATHER: Record<string, Partial<WeatherState>> = {
  rain: { cloudCover: 0.95, precipitation: 0.7, precipitationKind: 'rain', wetness: 0.95, fog: 0.35 },
  drizzle: { cloudCover: 0.9, precipitation: 0.25, precipitationKind: 'rain', wetness: 0.8, fog: 0.2 },
  fog: { cloudCover: 0.8, precipitation: 0, wetness: 0.6, fog: 0.8 },
  clear: { cloudCover: 0.2, wetness: 0.15 },
};
/** Only the table's own names (not `constructor` or other inherited properties). */
const weatherKnown = (name: string | null): name is string => name !== null && Object.prototype.hasOwnProperty.call(WEATHER, name);
let weatherName = weatherKnown(q.text('w')) ? q.text('w')! : 'rain';
const fadeOn = q.text('fade') !== '0';
const reuseOn = q.text('reuse') !== '0';
const lightsOn = q.text('lights') !== '0';
let showLevels = q.text('levels') === '1';
let glowGain = num('glow', 1, 0, 100);
const fogDensity = num('fog', 0.00045, 0, 1);
const FOV_DEG = 55;
/** Held in a hand: pads, less bandwidth for the colours, pixels by the clock. */
const touch = onTouch(q);
const pixels = new PagePixels(q, touch, 0);
const MB = 1024 * 1024;

// --- Bloom ------------------------------------------------------------------------------------------------------------
// BLOOM: the one place that switches the renderer's bloom on (`RendererOptions.bloom`). Every material keeps its
// emissive part apart and adds it unclamped after the fog (shaders.ts, `cityOut`), with values meant to exceed 1.
const BLOOM = { asked: q.text('bloom') !== '0', wired: true };
const bloomAsked = Object.fromEntries(
  ([['bs', 'strength', 0, 10], ['bt', 'threshold', 0, 100], ['bk', 'knee', 0, 10], ['br', 'radius', 0, 1]] as const).flatMap(([k, n, lo, hi]) => {
    const v = num(k, NaN, lo, hi);
    return Number.isNaN(v) ? [] : [[n, v]];
  }),
);
const CITY_BLOOM = { strength: 0.7, threshold: 0.9, knee: 0.6, radius: 0.035 };
/** Half the bytes a pixel for the main target and the glow, at the price of faint steps in smooth bright gradients. */
const packedColor = q.given('packed') ? q.text('packed') === '1' : touch;
const bloomRendererOptions = BLOOM.asked ? { bloom: { ...CITY_BLOOM, ...bloomAsked }, packedColor } : {};
/** The bloom pass as it really runs: on, or off with the reason (a main target without half floats cannot carry it). */
function bloomState(): string {
  const b = renderer.bloom?.stats();
  if (!b) return BLOOM.asked ? 'off (not available)' : 'off';
  if (b.format === 'rgba8') return `off (${b.format})`;
  if (!b.active) return `off (strength ${b.settings.strength})`;
  return `on (${b.format}, ${b.levels} levels from ${b.first}, ${(b.bytes / 1048576).toFixed(1)} MB${b.gpuMs !== null ? `, ${b.gpuMs.toFixed(2)} ms` : ''})`;
}

// --- The start: the tallest tower of the strongest centre near the middle of face 4 ----------------------------------
const FACE0 = 4;
const plans = new Map<string, BlockPlan>();
const clampB = (b: number): number => Math.max(0, Math.min(BLOCKS_PER_FACE - 1, b));
function plan(face: number, bi: number, bj: number): BlockPlan {
  const k = `${face},${bi},${bj}`;
  let p = plans.get(k);
  if (!p) {
    p = planBlock(seed, face, clampB(bi), clampB(bj));
    if (plans.size > 4096) plans.clear();
    plans.set(k, p);
  }
  return p;
}
function tallestNear(bi0: number, bj0: number, r: number): { x: number; z: number; top: number } {
  let best = { x: 0, z: 0, top: -1 };
  for (let j = bj0 - r; j <= bj0 + r; j++) {
    for (let i = bi0 - r; i <= bi0 + r; i++) {
      for (const b of plan(FACE0, i, j).buildings) {
        if (b.top <= best.top) continue;
        best = { x: i * BLOCK_M + (b.x0 + b.x1) / 2, z: j * BLOCK_M + (b.z0 + b.z1) / 2, top: b.top };
      }
    }
  }
  return best;
}
const centre = strongestCentre(seed, FACE0);
const tallest = tallestNear(centre.bi, centre.bj, 10);
/** The avenue line nearest to the tallest tower (plane metres along the face's v), for the street view. */
const avenueX = Math.round(tallest.x / (BLOCK_M * 4)) * BLOCK_M * 4;
const crossZ = Math.round(tallest.z / (BLOCK_M * 4)) * BLOCK_M * 4 + BLOCK_M * 4;
/** A point of face 4 in plane metres at a height above the sphere. */
const at = (X: number, h: number, Z: number): V3 => planeToWorld(FACE0, X, Math.max(h, 0.01), Z);
const startDir = SHAPE.directionOf(at(tallest.x, 0.01, tallest.z));

// --- The sun ---------------------------------------------------------------------------------------------------------
// One sun for the whole planet that goes round it (sun.ts): it moves on a great circle through the start's zenith, its
// angle from that zenith turning once in `day` minutes of the animation clock (P stops it with the rest; `day=0` holds
// it). At load it stands 112° from the start's zenith, as the release's fixed sun did: the start and the night presets
// near it lie in the night, 22° or more under the sun's horizon, and the day terms of every material are then exactly
// zero (orbit and high, which see much of the planet, take a sun of their own that keeps their discs night). Each
// material takes the sun of the place it shades (`u_sun`): the lit side of the planet is an overcast day,
// a soft band of dusk between them. The engine's own light (`env.observer`) follows the sun of the place under the
// camera, in steps of a quarter degree so a kept shadow map is drawn again about once a second, not every frame.
const dayMinutes = num('day', DAY_MINUTES, 0, 24 * 60);
const startSunDeg = num('sun', SUN_NIGHT_DEG, -3600, 3600);
let sunAnchor: SunAnchor = { deg: startSunDeg, clockS: 0 };
const sunDegNow = (): number => sunDegAt(sunAnchor, env.time.time, dayMinutes);
/** Puts the sun at an angle from the start's zenith, from the clock's present moment on. */
const setSun = (deg: number): void => void (sunAnchor = { deg, clockS: env.time.time });

// --- Engine ----------------------------------------------------------------------------------------------------------
/** Thickness of the air shell: thin, so the limb shows a lit rim and not a haze over half the disc. */
const AIR_M = 4000;
const ORBIT_M = Math.round(wholeSphereHeight(RADIUS_M, AIR_M, FOV_DEG) * 1.12);
const rig = new FreeRig(
  { fovYDeg: FOV_DEG, maxPitchDeg: 90, minClearanceM: 1.2, minSpeedMps: 4, maxSpeedMps: 30_000, nearPerHeight: 0.25, minNearM: 0.2 },
  { shape: SHAPE, heightAbove: (p) => SHAPE.altitude(p) },
);
const fogRgb: V3 = [0.105, 0.06, 0.105];
const engine = createEngine({
  canvas: document.querySelector<HTMLCanvasElement>('#view')!,
  view: rig,
  palette: definePalette({ sky: '#05040a' }),
  background: [0.01, 0.008, 0.02],
  renderer: {
    shadows: { softnessM: 1, distanceM: 800, mapSizePx: 1024, mode: 'single', ...(reuseOn ? { reuse: true } : {}) },
    depth: 'reversed',
    radialUp: SHAPE.radial,
    ...bloomRendererOptions,
  },
  ...(pixels.cap !== undefined ? { maxPixelRatio: pixels.cap } : {}),
  environment: { mode: 'day', site: { latitudeDeg: 0, longitudeDeg: 0, dayOfYear: 300, utcOffsetHours: 0 }, hour: 0, hoursPerSecond: 0, weather: WEATHER[weatherName] ?? {}, wind: { fromDeg: 200, speedMps: 7 } },
  atmosphere: atmosphereFor(RADIUS_M, AIR_M),
  orbitControls: false,
  precipitation: true,
});
const { renderer, env } = engine;
// With radial up the fog layer is given in heights above the sphere: the rain haze sits on the street.
env.fogLayer = { bottomY: 0, topY: 160 };

// Point lights first: the materials that include `<point-lights>` are compiled after the set registers it.
const lights = new PointLightSet(renderer, { max: 32 });
const materials = {
  ground: renderer.material(GROUND_MATERIAL),
  city: renderer.material(CITY_MATERIAL),
  sign: renderer.material(SIGN_MATERIAL),
  glow: renderer.material(GLOW_MATERIAL),
  car: renderer.material(CAR_MATERIAL),
  walker: renderer.material(WALKER_MATERIAL),
};
// The sky box goes in before the world: drawn first, without depth, over the engine's air (which fades it out above
// the deck). The deck from above is a shell drawn after the world.
const skyMat = renderer.material(SKY_MATERIAL);
const sky = new MeshLayer({ name: 'neon-sky', material: skyMat, mesh: renderer.createMesh(skyBoxMesh(), skyMat) });
engine.add(sky);

// --- Streaming -------------------------------------------------------------------------------------------------------
const src = q.text('src') === 'main' || !workersAvailable() ? 'main' : 'workers';
const provider: CellProvider = src === 'main' ? new GeneratorCellProvider(seed, generateCell) : new WorkerCellProvider(new URL('./cell-worker.ts', import.meta.url), seed);
/**
 * A cell is split while it is nearer than about three of its edges (errorPerEdge · pixelsPerRadian / maxErrorPx):
 * the leaf (307 m) within 900 m, the massing of level 5 within 3.7 km, level 3 within 15 km.
 */
const SELECTION = { errorPerEdge: 1 / 192, minErrorPerEdge: 1 / 768, maxErrorPx: 2, maxCells: Math.round(num('cells', 700, 64, 4000)), pixelsPerRadian: 1158 };
/** The blend between levels needs a cell split at more than about two edges. */
const MIN_SPLIT_EDGES = 2.05;
const config: StreamingConfig = {
  ...DEFAULT_STREAMING,
  shape: SHAPE,
  rootLevel: ROOT_LEVEL,
  leafLevel: LEAF_LEVEL,
  rootRange: Infinity,
  prefetch: 0.2,
  hysteresis: 0.3,
  maxInFlight: 12,
  memoryBudgetBytes: 384 * MB,
  screenError: { ...SELECTION, maxErrorPx: num('px', SELECTION.maxErrorPx, 0.25, 32) },
};
let heldTime: number | null = null;
const fadeOptions = { durationMs: num('fadems', 450, 0, 10_000), bandShare: num('band', 0.12, 0, 1) };
const gpuCeilingMb = num('gpu', 640, 0, 16_384);
const world = new StreamedWorld({
  renderer,
  config,
  provider,
  // The render origin follows the camera on all three axes; the ground blends into its parent's shape.
  originAxes: 'all',
  morph: true,
  // Cells behind the planet's limb are not drawn (towers stand at most 1 km over the sphere; the test takes the bounds).
  horizon: { center: SHAPE.centerM, radiusM: RADIUS_M - 5 },
  ...(gpuCeilingMb > 0 ? { gpuCeilingBytes: gpuCeilingMb * MB } : {}),
  ...(fadeOn ? { fade: fadeOptions, fadeNow: () => heldTime ?? performance.now() } : {}),
  materials,
  // The additive glow goes after everything opaque (lamps, flames, puffs, searchlights test depth but write none).
  materialOrder: { glow: 10 },
  archetypes: {
    car: { material: 'car', lods: [{ mesh: carMeshNear(), maxDistanceM: 650 }, { mesh: carMeshFar(), maxDistanceM: 7000 }] },
    // People: the faceted figure near, a stood-up quad farther, none past WALKER_FAR_M.
    walker: { material: 'walker', lods: [{ mesh: walkerMeshNear(), maxDistanceM: WALKER_NEAR_M }, { mesh: walkerMeshFar(), maxDistanceM: WALKER_FAR_M }] },
  },
  uploadMsPerFrame: 4,
  blockingMsPerFrame: 8,
  onActivity: () => engine.invalidate(),
});
engine.add(world);
const deckMat = renderer.material(CLOUD_MATERIAL);
const deck = new MeshLayer({ name: 'neon-deck', material: deckMat, mesh: renderer.createMesh(shellMesh(40), deckMat) });
// `deck=0` leaves the cloud deck out (the city seen bare from above, as the light measurements take it).
if (q.text('deck') !== '0') engine.add(deck);
// Ships of light on their own orbits a few kilometres over the deck (seen from above it).
const shipMat = renderer.material(SHIP_MATERIAL);
const ships = new MeshLayer({ name: 'neon-ships', material: shipMat, mesh: renderer.createMesh(shipsMesh(seed, 160), shipMat) });
engine.add(ships);
// --- The player's craft ------------------------------------------------------------------------------------------------
// Enter takes the controls of a flying car (and gives them back): W / S thrust and brake, A / D turn, arrows up and
// down (or E / Q) climb and sink, Shift boost, V another car. The chase camera follows with a little lag and banks.
const craftMat = renderer.material(CRAFT_MATERIAL);
let craftVariant = Math.abs(seed) % CRAFT_VARIANTS;
const craftMeshes = Array.from({ length: CRAFT_VARIANTS }, (_, k) => renderer.createMesh(craftMesh(seed, k), craftMat));
const craftLayer = new MeshLayer({ name: 'neon-craft', material: craftMat, mesh: null });
engine.add(craftLayer);
// The thruster plumes (additive, drawn after the opaque craft) and the landing light on the street under it.
const plumeMat = renderer.material(PLUME_MATERIAL);
const plumeMeshes = Array.from({ length: CRAFT_VARIANTS }, (_, k) => renderer.createMesh(craftPlumeMesh(seed, k), plumeMat));
const plumeLayer = new MeshLayer({ name: 'neon-plume', material: plumeMat, mesh: null });
engine.add(plumeLayer);
const landingLight: PointLight = { position: [0, 0, 0], color: [1, 0.92, 0.8], radius: 22, intensity: 1.4, flicker: 0 };
/** The thrust as the thrusters show it: follows the input with a short lag, up to 1 (and 1.6 with the boost). */
let thrustShown = 0;
let scriptedInput: CraftInput | null = null;
const solids = new SolidCache(seed, plan);
let craft: CraftState | null = null;
let driving = false;
let chase: V3 | null = null;
let lastDriveMs = 0;
/** The chase camera's turn round the craft (radians: to the side, up) and its boom's length factor: a drag and the
 * wheel set them while driving, C puts the camera back behind the craft. */
const orbit = { yaw: 0, pitch: 0, zoom: 1 };
const resetOrbit = (): void => void ((orbit.yaw = 0), (orbit.pitch = 0), (orbit.zoom = 1));
const stage = document.querySelector<HTMLElement>('#stage')!;
if (touch) stage.dataset.touch = '';
const craftInput = craftControls(stage, engine.canvas, touch, () => engine.invalidate()).read;
/** A car slot of a lane over the avenue by the tallest tower: where `#drive=1` starts, in the traffic. */
function laneStart(): CraftState {
  const bi = Math.round(avenueX / BLOCK_M);
  for (let bj = Math.floor(tallest.z / BLOCK_M) + 2; bj < Math.floor(tallest.z / BLOCK_M) + 20; bj++) {
    const c = plan(FACE0, bi, bj).cars.find((x) => x.dir === 2);
    if (!c) continue;
    // The slot's own endpoints: from its start along its direction (2: +z), so the craft flies with the lane.
    const ux = c.dir === 0 ? 1 : c.dir === 1 ? -1 : 0;
    const uz = c.dir === 2 ? 1 : c.dir === 3 ? -1 : 0;
    const pos = at(bi * BLOCK_M + c.x, c.y, bj * BLOCK_M + c.z);
    const ahead = at(bi * BLOCK_M + c.x + ux * c.length, c.y, bj * BLOCK_M + c.z + uz * c.length);
    return newCraft(pos, ahead, c.speed);
  }
  return newCraft(at(avenueX + 6, 60, tallest.z + 400), at(avenueX + 6, 60, tallest.z), 40);
}
function newCraft(pos: V3, toward: V3, speed: number): CraftState {
  const up = SHAPE.directionOf(pos);
  const d: V3 = [toward[0] - pos[0], toward[1] - pos[1], toward[2] - pos[2]];
  const k = d[0] * up[0] + d[1] * up[1] + d[2] * up[2];
  const h: V3 = [d[0] - up[0] * k, d[1] - up[1] * k, d[2] - up[2] * k];
  let l = Math.hypot(...h);
  if (l < 1e-6 * Math.max(1, Math.hypot(...d))) {
    // No horizontal direction (the same point, or straight up or down): the local east (north at the poles).
    const ref: V3 = Math.abs(up[1]) < 0.99 ? [0, 1, 0] : [0, 0, 1];
    h[0] = ref[1] * up[2] - ref[2] * up[1];
    h[1] = ref[2] * up[0] - ref[0] * up[2];
    h[2] = ref[0] * up[1] - ref[1] * up[0];
    l = Math.hypot(...h);
  }
  return { pos, fwd: [h[0] / l, h[1] / l, h[2] / l], speed, vUp: 0, bank: 0, pitch: 0, carry: 0 };
}
/** Takes the controls: from the free camera's place and heading (or a lane start), or gives them back. */
function setDriving(on: boolean, fromLane = false): void {
  flight = null;
  driving = on;
  hud.classList.toggle('hidden', !on);
  craftLayer.mesh = on ? craftMeshes[craftVariant]! : null;
  plumeLayer.mesh = on ? plumeMeshes[craftVariant]! : null;
  if (!on) {
    rig.rollRad = 0;
    return;
  }
  if (fromLane || !craft) craft = fromLane ? laneStart() : null;
  if (!craft) {
    const p = rig.position;
    const f = rig.axes().forward;
    const pos: V3 = [p[0] + f[0] * 12, p[1] + f[1] * 12, p[2] + f[2] * 12];
    craft = newCraft(pos, [pos[0] + f[0] * 100, pos[1] + f[1] * 100, pos[2] + f[2] * 100], 0);
  }
  chase = null;
  lastDriveMs = 0;
  resetOrbit();
}
/** One frame of the craft and of the chase camera. */
function drive(now: number): void {
  const c = craft!;
  const dt = lastDriveMs > 0 ? (now - lastDriveMs) / 1000 : 0;
  lastDriveMs = now;
  if (!scripted) advanceCraft(c, craftInput(), dt, solids);
  const up = SHAPE.directionOf(c.pos);
  const back = 13 + Math.abs(c.speed) * 0.03;
  const lift = 4 + Math.abs(c.speed) * 0.012;
  // The boom: behind and above the craft, turned round the craft's up by the orbit's yaw and raised by its pitch.
  const boom = Math.hypot(back, lift) * orbit.zoom;
  const rise = Math.max(-0.35, Math.min(1.45, Math.atan2(lift, back) + orbit.pitch));
  const cy = Math.cos(orbit.yaw);
  const sy = Math.sin(orbit.yaw);
  // up × (−fwd): the horizontal direction a quarter turn from "behind".
  const side: V3 = [-(up[1] * c.fwd[2] - up[2] * c.fwd[1]), -(up[2] * c.fwd[0] - up[0] * c.fwd[2]), -(up[0] * c.fwd[1] - up[1] * c.fwd[0])];
  const hz = Math.cos(rise) * boom;
  const vt = Math.sin(rise) * boom;
  const target: V3 = [
    c.pos[0] + (-c.fwd[0] * cy + side[0] * sy) * hz + up[0] * vt,
    c.pos[1] + (-c.fwd[1] * cy + side[1] * sy) * hz + up[1] * vt,
    c.pos[2] + (-c.fwd[2] * cy + side[2] * sy) * hz + up[2] * vt,
  ];
  // The boom sweeps outward from the craft and stops before the first sample inside a building (or under the
  // street): no wall stands between the camera and the craft. The smoothed camera keeps to that clear segment: when
  // its own place, or the way from the craft to it, is not clear, it jumps to the clear end.
  const clearAt = (p: V3): boolean => {
    const pl = craftPlane(p);
    return pl.y > 1.2 && !insideAny(solids.at(pl.face, pl.X, pl.Z), pl.X, pl.y, pl.Z, 1);
  };
  const along = (a: V3, b: V3, t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const clearWay = (to: V3): boolean => {
    for (let k = 1; k <= 16; k++) if (!clearAt(along(c.pos, to, k / 16))) return false;
    return true;
  };
  let cam: V3 = along(c.pos, target, 1 / 16);
  for (let k = 1; k <= 16; k++) {
    const p = along(c.pos, target, k / 16);
    if (!clearAt(p)) break;
    cam = p;
  }
  const lag = chase && dt > 0 ? 1 - Math.exp(-dt * 6) : 1;
  chase = chase ? along(chase, cam, lag) : cam;
  if (!clearWay(chase)) chase = cam;
  rig.setState({ position: chase });
  rig.velocity[0] = c.fwd[0] * c.speed;
  rig.velocity[1] = c.fwd[1] * c.speed;
  rig.velocity[2] = c.fwd[2] * c.speed;
  // From behind the camera looks ahead of the craft; turned to the side or the front it looks at the craft.
  const ahead = 25 * Math.max(0, cy) * Math.max(0, Math.cos(orbit.pitch));
  rig.lookAt([c.pos[0] + c.fwd[0] * ahead + up[0] * 1.5, c.pos[1] + c.fwd[1] * ahead + up[1] * 1.5, c.pos[2] + c.fwd[2] * ahead + up[2] * 1.5]);
  rig.rollRad = c.bank * 0.5;
}
const hud = document.querySelector<HTMLDivElement>('#hud') ?? document.createElement('div');
const showHud = liveText(hud);

// Signs flicker, screens play and cars fly: the loop keeps drawing while the animation clock runs.
engine.animateWhile(() => env.time.playing || flight !== null || driving);

// --- Near lights -----------------------------------------------------------------------------------------------------
// Street lamps, shop lights and flames of the blocks round the eye, from the same pure block plans the cells are made
// of, while the eye is low. The set is filled again when the eye enters another block or the render origin moves
// (lights live in render space). The loop covers at most (2·2 + 1)² blocks round the eye, across a seam too.
let lightsKey = '';
/** The near lights that follow the sun: street lamps by their own threshold (as their glow points), shop lights dimmer
 * by day; with their intensity at night and the direction of their place. */
let sunLamps: { light: PointLight; night: number; dir: V3; threshold: number | null }[] = [];
const LIGHT_BLOCKS = 2;
const LIGHTS_BELOW_M = 600;
function refreshLights(eye: WorldPos): void {
  const h = SHAPE.altitude(eye);
  const { face, bv, bu } = blockAt(SHAPE.directionOf(eye));
  const bi = clampB(Math.floor(bv));
  const bj = clampB(Math.floor(bu));
  const o = world.origin;
  const key = h > LIGHTS_BELOW_M ? 'high' : `${face},${bi},${bj},${o[0]},${o[1]},${o[2]}`;
  if (key === lightsKey) return;
  lightsKey = key;
  lights.clear();
  sunLamps = [];
  if (!lightsOn || key === 'high') return;
  const out: PointLight[] = [];
  const p: V3 = [0, 0, 0];
  // The blocks round the eye's block, across a seam of the cube too: a block past the face's edge is found by its
  // middle's direction on the eye face's chart (continued past the edge) and read on the face that holds it.
  const seen = new Set<string>();
  for (let dj = -LIGHT_BLOCKS; dj <= LIGHT_BLOCKS; dj++) {
    for (let di = -LIGHT_BLOCKS; di <= LIGHT_BLOCKS; di++) {
      let f = face;
      let i = bi + di;
      let j = bj + dj;
      if (i < 0 || j < 0 || i >= BLOCKS_PER_FACE || j >= BLOCKS_PER_FACE) {
        const across = blockAt(blockDirection(face, i + 0.5, j + 0.5));
        f = across.face;
        i = clampB(Math.floor(across.bv));
        j = clampB(Math.floor(across.bu));
      }
      const k = `${f},${i},${j}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const put = (X: number, y: number, Z: number): V3 => {
        planeToWorld(f, X, Math.max(y, 0.01), Z, p);
        return [p[0] - o[0], p[1] - o[1], p[2] - o[2]];
      };
      const pl = plan(f, i, j);
      const ox = i * BLOCK_M;
      const oz = j * BLOCK_M;
      pl.lamps.forEach((l, index) => {
        const light: PointLight = { position: put(ox + l.x, l.y, oz + l.z), color: [l.r, l.g, l.b], radius: l.radius, intensity: l.kind === 0 ? 1.6 : 1.1, flicker: l.kind === 1 ? 0.15 : 0 };
        out.push(light);
        sunLamps.push({ light, night: light.intensity, dir: blockDirection(f, i + l.x / BLOCK_M, j + l.z / BLOCK_M), threshold: l.kind === 0 ? lampThresholdByte(seed, f, i, j, index) : null });
      });
      for (const b of pl.buildings) for (const fl of b.flames) out.push({ position: put(ox + fl[0], fl[1] + fl[3], oz + fl[2]), color: [1, 0.5, 0.18], radius: 60, intensity: 2, flicker: 0.6 });
    }
  }
  lights.addAll(out);
}

/** The near lamps' intensities by the sun of their place (the same rule their glow points follow in the shader). */
function lampsBySun(sunDir: V3): void {
  for (const s of sunLamps) {
    const e = sunElevationDeg(s.dir, sunDir);
    s.light.intensity = s.night * (s.threshold !== null ? lampOn(s.threshold, e) : 1 - 0.6 * dayShare(e));
  }
}

// --- The descent -----------------------------------------------------------------------------------------------------
interface Flight {
  plan: DescentPlan;
  t: number;
  lastMs: number;
  held: boolean;
  /** Where the end of the descent looks. */
  target: V3;
}
let flight: Flight | null = null;
let pendingFlight = q.text('fly') === '1';
/** The street the descent ends in: the avenue south of the tallest tower, looking at it. */
const streetEnd = { pos: at(avenueX + 3, 60, tallest.z + 420), target: at(avenueX + 3, 120, tallest.z) };
function newFlight(held = false): Flight {
  const topDir = SHAPE.directionOf(at(tallest.x - 9000, 0.01, tallest.z + 14000));
  return { plan: { topDir, streetDir: SHAPE.directionOf(streetEnd.pos), topM: ORBIT_M, endM: 60, seconds: num('flyS', 45, 5, 600) }, t: 0, lastMs: 0, held, target: streetEnd.target };
}
function applyFlight(f: Flight): void {
  const pose = descentPose(f.plan, f.t);
  const r = RADIUS_M + pose.heightM;
  const pos: V3 = [pose.dir[0] * r, pose.dir[1] * r, pose.dir[2] * r];
  rig.setState({ position: pos });
  rig.velocity[0] = rig.velocity[1] = rig.velocity[2] = 0;
  // From straight down to the street's target.
  const down: V3 = [-pose.dir[0], -pose.dir[1], -pose.dir[2]];
  const tl = Math.hypot(f.target[0] - pos[0], f.target[1] - pos[1], f.target[2] - pos[2]) || 1;
  const to: V3 = [(f.target[0] - pos[0]) / tl, (f.target[1] - pos[1]) / tl, (f.target[2] - pos[2]) / tl];
  const k = Math.max(0.02, pose.look);
  const fw: V3 = [down[0] * (1 - k) + to[0] * k, down[1] * (1 - k) + to[1] * k, down[2] * (1 - k) + to[2] * k];
  rig.lookAt([pos[0] + fw[0] * 1000, pos[1] + fw[1] * 1000, pos[2] + fw[2] * 1000]);
}

// --- Frame -----------------------------------------------------------------------------------------------------------
let raining = true;
const sounds = new CitySounds(q.text('sound') === '0');
/** The lightning window whose thunder is under way. */
let thundered = -1;
function applyWeather(): void {
  env.setWeather({ ...DEFAULT_WEATHER, ...(WEATHER[weatherName] ?? {}), ...(raining ? {} : { precipitation: 0 }) });
}
const input = bindFreeInput(engine.canvas, rig, { onChange: () => engine.invalidate() });
// While driving, a drag turns the chase camera round the craft and the wheel moves it nearer or farther (the free
// camera's own drag is overruled by the chase camera every frame).
let orbitDrag = false;
engine.canvas.addEventListener('pointerdown', () => void (orbitDrag = true));
window.addEventListener('pointerup', () => void (orbitDrag = false));
window.addEventListener('pointermove', (e) => {
  if (!driving || !orbitDrag || scripted) return;
  orbit.yaw = (orbit.yaw - e.movementX * 0.006) % (Math.PI * 2);
  orbit.pitch = Math.max(-0.6, Math.min(1.2, orbit.pitch + e.movementY * 0.005));
  engine.invalidate();
});
engine.canvas.addEventListener('wheel', (e) => {
  if (!driving || scripted) return;
  orbit.zoom = Math.max(0.5, Math.min(4, orbit.zoom * Math.exp(e.deltaY * 0.001)));
  engine.invalidate();
}, { passive: true });
let scripted = false;
function ticketPixels(): number {
  const se = config.screenError!;
  return streamingProjectionScale({ viewportHeightPx: engine.canvas.clientHeight || engine.canvas.height, fovYRad: (FOV_DEG * Math.PI) / 180, minSplitEdges: MIN_SPLIT_EDGES, maxErrorPx: se.maxErrorPx, errorPerEdge: se.errorPerEdge });
}
renderer.onBeforeFrame(() => {
  const now = performance.now();
  if (scripted) help?.classList.add('hidden');
  if (pendingFlight && world.settled && !world.busy) {
    pendingFlight = false;
    flight = newFlight();
  }
  if (driving && craft) drive(now);
  else if (flight) {
    const f = flight;
    if (!f.held && f.lastMs > 0) f.t += Math.min(0.1, (now - f.lastMs) / 1000);
    f.lastMs = now;
    applyFlight(f);
    if (!f.held && f.t >= f.plan.seconds) flight = null;
    engine.invalidate();
  } else if (!scripted) input.step();
  const p = rig.position;
  const eyeW: V3 = [p[0], p[1], p[2]];
  const sunDeg = sunDegNow();
  const sunDir = sunDirection(startDir, sunDeg);
  const eyeUp = SHAPE.directionOf(eyeW);
  env.observer = { up: eyeUp, sunDir: sunDirection(startDir, Math.round(sunDeg * 4) / 4) };
  const eyeDay = dayShare(sunElevationDeg(eyeUp, sunDir));
  world.setFocus(eyeW);
  rig.origin = [world.origin[0], world.origin[1], world.origin[2]];
  world.setEye(eyeW);
  world.setTickets(viewerTickets({ eye: eyeW, altitude: rig.clearance, forward: rig.axes().forward, velocity: rig.velocity, pixelsPerRadian: ticketPixels() }));
  // Rain falls under the deck only: above it the streaks would cross the stars.
  const rainNow = SHAPE.altitude(eyeW) < DECK_M + 300;
  if (rainNow !== raining) {
    raining = rainNow;
    applyWeather();
  }
  const o = world.origin;
  const eye: V3 = [p[0] - o[0], p[1] - o[1], p[2] - o[2]];
  refreshLights(eyeW);
  lampsBySun(sunDir);
  // The craft's landing light: re-placed every frame under its nose (the set is cleared when the block changes).
  lights.remove(landingLight);
  if (driving && craft && lightsOn) {
    const a = craftAxes(craft);
    const at = (k: 0 | 1 | 2): number => craft!.pos[k] - o[k] + a.fwd[k] * 2.5 - a.up[k] * 0.6;
    landingLight.position = [at(0), at(1), at(2)];
    lights.add(landingLight);
  }
  lights.update(eye[0], eye[1], eye[2]);
  // The traffic's clock in whole periods and the rest (taken in double here: no precision lost after long runs).
  const t = env.time.time;
  const epoch = Math.floor(t / CAR_PERIOD_S);
  // Lightning in rain and storm (the weather's rain, also seen from above the deck where nothing falls on the eye).
  const bolt = lightningAt(seed, t, Math.min(0.6, (WEATHER[weatherName]?.precipitation ?? 0) * 0.7));
  const heightM = SHAPE.altitude(eyeW);
  sounds.frame({ heightM, rain: raining ? (WEATHER[weatherName]?.precipitation ?? 0) : 0, craft: driving && craft ? { speed: craft.speed, thrust: thrustShown } : null });
  const uniforms = {
    u_eye: { vec3: eye },
    u_glow: { vec4: [glowGain, 1, 0, 0] as [number, number, number, number] },
    u_cityFog: { vec4: [fogRgb[0], fogRgb[1], fogRgb[2], fogDensity] as [number, number, number, number] },
    u_showLevels: { float: showLevels ? 1 : 0 },
    // The whole periods modulo 2,048 (every lane's ring of slots divides it): the car identities stay exact.
    u_carClock: { vec2: [t - epoch * CAR_PERIOD_S, ((epoch % 2048) + 2048) % 2048] as [number, number] },
    // Every other animation takes the clock in whole hours and the rest (split in double here, so phases stay exact).
    u_anim: { vec4: [t - Math.floor(t / 3600) * 3600, Math.floor(t / 3600), 0, 0] as [number, number, number, number] },
    u_flash: { vec4: flashUniform(bolt, eyeW) },
    // The true sun (also under the horizon) and the day at the eye: every material lights its own place by it.
    u_sun: { vec4: [sunDir[0], sunDir[1], sunDir[2], eyeDay] as [number, number, number, number] },
  };
  ships.uniforms = uniforms;
  world.uniforms = uniforms;
  sky.uniforms = uniforms;
  deck.uniforms = uniforms;
  if (driving && craft) {
    const inp = scriptedInput ?? craftInput();
    const want = Math.max(0, inp.thrust) * (inp.boost ? 1.6 : 1);
    thrustShown = scriptedInput ? want : thrustShown + (want - thrustShown) * 0.15;
    // The mesh's basis (determinant +1, craftMeshBasis): u_craftRight carries the mesh's x axis.
    const mb = craftMeshBasis(craft);
    craftLayer.uniforms = { ...uniforms, u_craftPos: { vec3: [craft.pos[0] - o[0], craft.pos[1] - o[1], craft.pos[2] - o[2]] }, u_craftRight: { vec3: mb.x }, u_craftUp: { vec3: mb.y }, u_craftFwd: { vec3: mb.z }, u_craftThrust: { float: thrustShown } };
    plumeLayer.uniforms = craftLayer.uniforms;
  }
}, { early: true });

/** The lightning uniform: the flash as the eye's air feels it, and the strike's direction times its flash. */
/** The strike of the current lightning window: its world direction, fixed when the window's first flash is seen. */
let strike: { window: number; d: V3 } | null = null;
function flashUniform(bolt: { flash: number; window: number; offset?: [number, number] }, eyeW: V3): [number, number, number, number] {
  if (bolt.flash <= 0 || !bolt.offset) return [0, 0, 0, 0];
  if (!strike || strike.window !== bolt.window) strike = { window: bolt.window, d: strikeDirection(bolt.offset, eyeW) };
  const d = strike.d;
  const at: V3 = [d[0] * (RADIUS_M + DECK_M), d[1] * (RADIUS_M + DECK_M), d[2] * (RADIUS_M + DECK_M)];
  const away = Math.hypot(at[0] - eyeW[0], at[1] - eyeW[1], at[2] - eyeW[2]);
  if (thundered !== bolt.window) {
    thundered = bolt.window;
    sounds.thunder(away);
  }
  const f = bolt.flash;
  return [f * Math.exp(-away / 6000), d[0] * f, d[1] * f, d[2] * f];
}
/** A strike's direction from the planet's centre: its offset (metres) in the horizon of the eye at the window's start. */
function strikeDirection(offset: [number, number], eyeW: V3): V3 {
  const up = SHAPE.directionOf(eyeW);
  const a: V3 = Math.abs(up[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const e1 = normalize([up[1] * a[2] - up[2] * a[1], up[2] * a[0] - up[0] * a[2], up[0] * a[1] - up[1] * a[0]]);
  const e2: V3 = [up[1] * e1[2] - up[2] * e1[1], up[2] * e1[0] - up[0] * e1[2], up[0] * e1[1] - up[1] * e1[0]];
  const [x, z] = offset;
  return normalize([up[0] * RADIUS_M + e1[0] * x + e2[0] * z, up[1] * RADIUS_M + e1[1] * x + e2[1] * z, up[2] * RADIUS_M + e1[2] * x + e2[2] * z]);
}
function normalize(v: V3): V3 {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

// --- Views -----------------------------------------------------------------------------------------------------------
/** A view of the page's own as `__wh.setView` takes it: a place, a point to look at, the sun and the clocks. */
interface ViewSpec extends ScriptView {
  name?: string;
  /** World position (metres from the planet's centre) and a point to look at. */
  position?: V3;
  target?: V3;
  /** Pitch below the horizon after looking at the target (positive looks down), when given. */
  pitchDeg?: number;
  yawDeg?: number;
  hour?: number;
  levels?: boolean;
  overlay?: boolean;
  /** Seconds of the animation clock (signs, screens, cars): pictures meant to be identical give the same value. */
  time?: number;
  /** The sun's angle from the start's zenith (degrees); without it `setView` puts the sun where the page started it. */
  sun?: number;
}
/** A named view of `__wh.presets()`. */
type Preset = ViewSpec & { name: string };
/** A street of low houses with shops: the first block of low houses east of the tallest tower. */
function lowStreet(): { x: number; z: number } {
  const bj = Math.floor(tallest.z / BLOCK_M);
  for (let i = Math.floor(tallest.x / BLOCK_M); i < Math.floor(tallest.x / BLOCK_M) + 40; i++) {
    const p = plan(FACE0, i, bj);
    if (p.kind === 2 && p.signs.length > 6) return { x: i * BLOCK_M + p.lot[2] + 3, z: bj * BLOCK_M + p.lot[1] + 6 };
  }
  return { x: tallest.x, z: tallest.z };
}
const low = lowStreet();
function signClose(): Preset {
  const bi = Math.floor(low.x / BLOCK_M);
  const bj = Math.floor(low.z / BLOCK_M);
  const p = plan(FACE0, bi, bj);
  const sg = p.signs.find((x) => x.detail === 2 && !x.vertical && x.glyphs.length >= 4) ?? p.signs[0];
  if (!sg) return { name: 'sign', position: at(low.x, 3, low.z), target: at(low.x, 3, low.z - 20), time: 12 };
  const n = [[1, 0], [-1, 0], [0, 1], [0, -1]][sg.facing]!;
  const sx = bi * BLOCK_M + sg.x;
  const sz = bj * BLOCK_M + sg.z;
  return { name: 'sign', position: at(sx + n[0]! * 9, sg.y, sz + n[1]! * 9), target: at(sx, sg.y, sz), time: 12 };
}
const corner = { x: (Math.floor(tallest.x / BLOCK_M) + 1) * BLOCK_M + 4, z: (Math.floor(tallest.z / BLOCK_M) + 1) * BLOCK_M + 4 };
/** A point on the ground `angleRad` round the sphere from the start toward plane +Z, raised by `h`. */
function roundFrom(angleRad: number, h: number): V3 {
  const toward = SHAPE.directionOf(at(tallest.x, 0.01, tallest.z + 4000));
  const d = startDir;
  const dt = toward[0] * d[0] + toward[1] * d[1] + toward[2] * d[2];
  const t: V3 = [toward[0] - d[0] * dt, toward[1] - d[1] * dt, toward[2] - d[2] * dt];
  const l = Math.hypot(...t);
  const r = RADIUS_M + h;
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  return [(d[0] * c + (t[0] / l) * s) * r, (d[1] * c + (t[1] / l) * s) * r, (d[2] * c + (t[2] / l) * s) * r];
}
const limbH = 9000;
/** A point `m` metres from the start along the ground away from the sun (on the sun's circle), raised by `h`: the
 * views that look toward the low sun stand there. */
function awayFromSun(m: number, h: number): V3 {
  const { up, side } = sunCircle(startDir);
  const a = -m / RADIUS_M;
  const r = RADIUS_M + h;
  return [(up[0] * Math.cos(a) + side[0] * Math.sin(a)) * r, (up[1] * Math.cos(a) + side[1] * Math.sin(a)) * r, (up[2] * Math.cos(a) + side[2] * Math.sin(a)) * r];
}
/** The sun of the day views (high in an overcast sky), of dusk (5° over the start's horizon: on a planet of 25 km the
 * sun's height changes by 2.3° a kilometre, so the dusk view's eye 3 km back has it 2° under) and of the terminator. */
const SUN_DAY_DEG = 25;
const SUN_DUSK_DEG = 85;
const SUN_EDGE_DEG = 84;
/** The suns of the two views from space that the release drew as a night planet: from orbit the start's night in the
 * middle and the sun just past the upper limb (at 112° the lit cloud tops crept over that limb); from 50 km, whose eye
 * stands 34° from the start toward the sun's side, the sun behind the planet, so the whole disc it sees is night. */
const SUN_ORBIT_DEG = 131;
const SUN_HIGH_DEG = 180;
const PRESETS: Preset[] = [
  // The whole disc, the start's night side in the middle, the dawn on one rim.
  { name: 'orbit', position: roundFrom(0.35, ORBIT_M), target: [0, 0, 0], time: 12, sun: SUN_ORBIT_DEG },
  // Low over the night side, looking along the limb toward the sun's side.
  { name: 'limb', position: roundFrom(-0.2, limbH), target: roundFrom(-0.2 + Math.acos(RADIUS_M / (RADIUS_M + limbH)) + 0.15, 0), time: 12 },
  { name: 'high', position: roundFrom(-0.6, 50_000), target: roundFrom(0, 0), time: 12, sun: SUN_HIGH_DEG },
  { name: 'skyline', position: at(tallest.x + 4000, 5000, tallest.z + 4000), target: at(tallest.x, 200, tallest.z), time: 12 },
  { name: 'above', position: at(tallest.x + 900, 1500, tallest.z + 900), target: at(tallest.x, 300, tallest.z), time: 12 },
  { name: 'between', position: at(avenueX - 2, 200, tallest.z + 420), target: at(avenueX - 2, 260, tallest.z - 400), time: 12 },
  { name: 'street', position: at(avenueX + 3, 1.7, tallest.z + 260), target: at(avenueX + 3, 1.7, tallest.z - 200), pitchDeg: -4, time: 12 },
  // A crossing of two avenues from 50 m over the avenue: the street traffic and the flying lanes over it.
  { name: 'crossing', position: at(avenueX + 3, 50, crossZ + 75), target: at(avenueX, 0, crossZ - 10), time: 12 },
  { name: 'shops', position: at(low.x, 1.7, low.z), target: at(low.x, 1.7, low.z - 100), pitchDeg: -3, time: 12 },
  signClose(),
  { name: 'up', position: at(corner.x, 1.7, corner.z), target: at(tallest.x, tallest.top * 0.75, tallest.z), time: 12 },
  // The day: the same street and the same towers from 1.5 km under an overcast sky.
  { name: 'day-street', position: at(avenueX + 3, 1.7, tallest.z + 260), target: at(avenueX + 3, 1.7, tallest.z - 200), pitchDeg: -4, time: 12, sun: SUN_DAY_DEG },
  { name: 'day-above', position: at(tallest.x + 900, 1500, tallest.z + 900), target: at(tallest.x, 300, tallest.z), time: 12, sun: SUN_DAY_DEG },
  // Dusk: the skyline from 3 km on the side away from the sun, looking toward it as it sets under the deck's edge.
  { name: 'dusk-skyline', position: awayFromSun(3000, 800), target: at(tallest.x, 260, tallest.z), time: 12, sun: SUN_DUSK_DEG },
  // From orbit straight over the start with the sun 6° over its horizon: the terminator across the disc.
  { name: 'terminator', position: awayFromSun(0, ORBIT_M), target: [0, 0, 0], time: 12, sun: SUN_EDGE_DEG },
];
function applyView(v: ViewSpec): void {
  if (v.position) rig.setState({ position: v.position });
  if (v.target) rig.lookAt(v.target);
  if (v.yawDeg !== undefined || v.pitchDeg !== undefined) rig.setState({ ...(v.yawDeg !== undefined ? { yawDeg: v.yawDeg } : {}), ...(v.pitchDeg !== undefined ? { pitchDeg: v.pitchDeg } : {}) });
  rig.velocity[0] = rig.velocity[1] = rig.velocity[2] = 0;
}
// The start: a view of the hash, a position of the hash, or the street.
{
  const named = PRESETS.find((p) => p.name === q.text('view'));
  const hx = num('x', NaN);
  const hy = num('y', NaN);
  const hz = num('z', NaN);
  const r = Math.hypot(hx, hy, hz);
  if (named) applyView(named);
  // A view of the hash with its own sun (the day and dusk views) starts there, unless the hash names the sun.
  if (named?.sun !== undefined && !q.given('sun')) sunAnchor = { deg: named.sun, clockS: 0 };
  else if (Number.isFinite(r) && r >= RADIUS_M + 1 && r <= RADIUS_M + 300_000) rig.setState({ position: [hx, hy, hz], yawDeg: num('yaw', 0, -720, 720), pitchDeg: num('pitch', 0, -90, 90) });
  else applyView(PRESETS.find((p) => p.name === 'street')!);
}
// There are pads for the craft but none for the free flight: a touch screen starts in one, unless the hash asks for a view.
const driveAtStart = q.text('drive') === '1' || (touch && !['view', 'x', 'fly'].some((k) => q.given(k)));
const driveFromPlace = driveAtStart && Number.isFinite(num('x', NaN)) && !q.text('view');
// Driving wins over a pending descent.
if (driveAtStart) pendingFlight = false;

// --- Keys, panel, URL ------------------------------------------------------------------------------------------------
/** The engine features this page uses (README.md lists the same, with the 0.9.0 ones marked). Key I hides it. */
const FEATURES = [
  'Engine features used (* new in 0.9.0)',
  '  SphereWorld + StreamedWorld   six quadtrees, originAxes all, morph, horizon, gpuCeilingBytes',
  '  WorkerCellProvider            cells made in workers (serveCellGenerator)',
  '  spherePatchMesh               the ground of every cell, skirts, parent shape for the morph',
  '* declared grid topology        the ground patches travel in format 3 of the cell file',
  '* fade                          dither fade between a cell\'s forms and the car LODs',
  '* materialOrder                 the additive glow after everything opaque',
  '* RendererOptions.bloom         half-float target, glow of what passes the threshold',
  '  packedColor, PixelBudget      half the bytes a pixel and as many pixels as there is time for (phones)',
  '  TouchDeck, bindPresses        pads for thumbs beside the keys of the craft',
  '  SoundDesk                     the hum, the rain, the thrusters and the thunder, made by code',
  '* kept shadow maps              shadows: { reuse }',
  '  radialUp, depth reversed      the planet\'s up in every material; a metre and the whole planet in one view',
  '  atmosphere (atmosphereFor)    stars, the lit limb, env.observer: a sun that goes round the planet (T)',
  '  instance archetypes + LODs    flying cars, people (near and far mesh)',
  '  PointLightSet                 street lamps and flames near the eye',
  '  FreeRig + bindFreeInput       free flight, speed by height; viewerTickets for the streaming',
  '  precipitation, fogLayer       rain and street haze',
  '  MeshLayer + uniforms          sky, cloud deck, orbiting ships, the player\'s craft',
  '  Clock (env.time)              signs, screens, traffic, drones, lightning; P pauses it',
  'Not used: octahedral normals, patch masks, groups, level sheets, keyed share, CachedCellProvider, gen-arch',
].join('\n');
const overlay = document.querySelector<HTMLPreElement>('#overlay')!;
const info = document.querySelector<HTMLPreElement>('#info');
if (info) info.textContent = FEATURES;
const help = document.querySelector<HTMLPreElement>('#help');
/** The debug tools: the panel (H), the features list (I), the levels tint (L). U turns all of them off, or back on. */
function debugToolsOn(): boolean {
  return !overlay.classList.contains('hidden') || !(info?.classList.contains('hidden') ?? true) || showLevels;
}
function setDebugTools(on: boolean): void {
  overlay.classList.toggle('hidden', !on);
  info?.classList.toggle('hidden', !on);
  if (!on) showLevels = false;
}
const mark = (on: boolean): string => (on ? 'on ' : 'off');
function helpText(): string {
  return [
    driving
      ? 'CRAFT   W/S thrust · A/D turn · E/Q or ↑/↓ climb · Shift boost · drag: camera round the craft · wheel: nearer/farther · C camera back · V another craft · Enter leave'
      : 'FLIGHT  WASD fly · E/Q up/down · Shift fast · drag look · wheel speed · Enter take a craft · F descent from orbit · 1 orbit · 2 street',
    `SUN     T quarter turn · now ${fmt(sunDegNow(), 0)}° from the start's zenith (0 noon, 90 sunset, 270 sunrise) · ${dayMinutes > 0 ? `a turn in ${fmt(dayMinutes, 0)} min${env.time.playing ? '' : ', held by P'}` : 'held (#day=0)'}`,
    `DEBUG   U all tools ${mark(debugToolsOn())} · H panel ${mark(!overlay.classList.contains('hidden'))} · I engine features ${mark(!(info?.classList.contains('hidden') ?? true))} · L cell levels ${mark(showLevels)} · G glow ${mark(glowGain > 0)} · P pause ${mark(!env.time.playing)} · B sound ${mark(!sounds.desk.muted)} · M this menu`,
  ].join('\n');
}
const KEYS: Record<string, () => void> = {
  KeyU: () => setDebugTools(!debugToolsOn()),
  KeyM: () => void help?.classList.toggle('hidden'),
  KeyC: () => resetOrbit(),
  KeyL: () => void (showLevels = !showLevels),
  KeyH: () => void overlay.classList.toggle('hidden'),
  KeyI: () => void info?.classList.toggle('hidden'),
  KeyG: () => void (glowGain = glowGain > 0 ? 0 : 1),
  // Pause stops the animation clock (signs, screens, cars, rain); the loop then rests until something moves.
  KeyP: () => {
    env.time.toggle();
    sounds.desk.paused = !env.time.playing;
  },
  KeyB: () => void (sounds.desk.muted = !sounds.desk.muted),
  // The sun a quarter turn on (its run goes on from there).
  KeyT: () => setSun(sunDegNow() + 90),
  KeyF: () => void (driving ? undefined : (flight = flight ? null : newFlight())),
  Enter: () => ((scriptedInput = null), setDriving(!driving)),
  KeyV: () => {
    craftVariant = (craftVariant + 1) % CRAFT_VARIANTS;
    if (driving) {
      craftLayer.mesh = craftMeshes[craftVariant]!;
      plumeLayer.mesh = plumeMeshes[craftVariant]!;
    }
  },
  Digit1: () => (setDriving(false), applyView(PRESETS[0]!)),
  Digit2: () => (setDriving(false), applyView(PRESETS.find((p) => p.name === 'street')!)),
};
bindKeys(window, KEYS, { afterKey: () => engine.invalidate() });
const fmt = (v: number, d = 0): string => v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const mb = (b: number): string => `${(b / MB).toFixed(1)} MB`;
const height = (): number => SHAPE.altitude(rig.position);
function overlayText(): string {
  const s = world.stats();
  const r = renderer.lastStats;
  const st = s.states;
  const f = s.fade;
  const h = height();
  const { face, bv, bu } = blockAt(SHAPE.directionOf(rig.position));
  const gm = engine.device.memory();
  return [
    `neon city  seed ${seed}   height ${h >= 10_000 ? `${fmt(h / 1000, 1)} km` : `${fmt(h, 1)} m`}   face ${face} block ${Math.floor(bv)},${Math.floor(bu)}${flight ? `   descent ${fmt(flight.t, 1)} s` : ''}`,
    `cells  drawn ${s.drawn}/${s.wanted} wanted  MESHED ${st.MESHED}  RESIDENT ${st.RESIDENT}  holes ${s.holes}  visible ${s.cellsVisible}`,
    `work   in flight ${s.inFlight}  queued ${s.queued}  done ${s.completed}  failed ${s.failed}  evicted ${s.evicted}   gen ${s.generateMsAvg.toFixed(1)} ms/cell (${provider.name})`,
    `memory gpu ${mb(gm.total)} (cells ${mb(s.gpuBytes)})  cpu ${mb(s.cpuBytes)}   upload ${s.uploadMsAvg.toFixed(2)} ms/cell   ${s.settled ? 'settled' : 'streaming…'}`,
    `frame  ${r.cpuMs.toFixed(1)} ms cpu  ${engine.loop.fps ? `${engine.loop.fps.toFixed(0)} fps` : 'idle'}   ${r.drawCalls} draws  ${fmt(r.triangles)} tris  (cells ${s.drawCalls} draws, ${fmt(s.instances)} cars)`,
    `lights ${lights.count} of ${lights.lights.length} near   glow ×${fmt(glowGain, 2)}   bloom ${bloomState()}   w ${weatherName}${env.time.playing ? '' : '   paused'}`,
    `sun    ${fmt(sunDegNow(), 1)}° from the start's zenith   ${fmt(sunElevationDeg(SHAPE.directionOf(rig.position), sunDirection(startDir, sunDegNow())), 1)}° over the horizon here   ${dayMinutes > 0 ? `day ${fmt(dayMinutes)} min` : 'held'}`,
    ...(f ? [`fade   ${fmt(fadeOptions.durationMs)} ms, band ${fmt(fadeOptions.bandShare * 100)} %   in ${f.incoming}  out ${f.outgoing}${world.fading ? '  fading' : ''}`] : []),
    driving
      ? 'craft: W/S thrust · A/D turn · ↑/↓ or E/Q climb · Shift boost · drag/wheel camera · C camera back · V another car · Enter leave'
      : 'WASD fly · E/Q up/down · Shift fast · drag look · wheel speed · Enter take a car · F descent · 1 orbit · 2 street · T sun · L levels · G glow · P pause · I features · H hide · U all debug tools · M menu',
  ].join('\n');
}
/** The hash of the view: the page's own keys, with every other key of the hash kept as it came. */
function viewHash(): string {
  const s = rig.state();
  const h = new URLSearchParams(startHash);
  for (const k of ['view', 'fly']) h.delete(k);
  // A driving URL is written only while driving: it keeps the camera's place and heading, and a reload starts the
  // craft there (a URL without a place starts in the lane by the tallest tower).
  if (driving) h.set('drive', '1');
  else h.delete('drive');
  h.set('seed', String(seed));
  h.set('x', s.position[0].toFixed(1));
  h.set('y', s.position[1].toFixed(1));
  h.set('z', s.position[2].toFixed(1));
  h.set('yaw', s.yawDeg.toFixed(1));
  h.set('pitch', s.pitchDeg.toFixed(1));
  h.set('w', weatherName);
  if (glowGain !== 1) h.set('glow', String(glowGain));
  else h.delete('glow');
  if (showLevels) h.set('levels', '1');
  else h.delete('levels');
  // The sun as it stands now (a reload starts it there); left out while it is where the page starts by default.
  const sd = Math.round(sunDegNow() * 10) / 10;
  if (sd !== SUN_NIGHT_DEG || q.given('sun')) h.set('sun', String(sd));
  else h.delete('sun');
  return h.toString();
}
let lastHash = '';
setInterval(() => {
  if (!overlay.classList.contains('hidden')) overlay.textContent = overlayText();
  if (help) {
    if (scripted) help.classList.add('hidden');
    else if (!help.classList.contains('hidden')) help.textContent = helpText();
  }
  if (driving && craft) {
    const h = SHAPE.altitude(craft.pos);
    showHud(`${fmt(Math.abs(craft.speed) * 3.6)} km/h   height ${fmt(h)} m   heading ${fmt(craftHeadingDeg(craft))}°   climb ${fmt(craft.vUp, 1)} m/s${craftInput().boost ? '   BOOST' : ''}`);
  }
  const h = viewHash();
  if (h !== lastHash && !scripted && !flight) {
    lastHash = h;
    history.replaceState(null, '', `#${h}`);
  }
}, 250);

// --- Script interface (tools/shot) -----------------------------------------------------------------------------------
const pictureReady = (): boolean => world.settled && !world.busy && (heldTime !== null || !world.fading);
/**
 * Renders frames until the picture is complete (`pictureReady`), as the engine's `settle`: no program still compiling, one more frame after that (it draws
 * the last uploads and makes the programs they need), and no longer than `timeoutMs` (false then).
 */
const settle = (timeoutMs = 180_000): Promise<boolean> => engine.settle({ until: pictureReady, timeoutMs });
// `window.__wh` (the engine's `exposeScriptApi`), made last so its members follow the finished setup. A view is the
// page's own (`ViewSpec`: a place, a point to look at, the sun, the clocks); `settled` is the page's, so the overlay
// shows its numbers. The page puts the sun where its own clock says, so the environment's hour sets nothing (no
// `setTimeOfDay`).
exposeScriptApi(engine, {
  timeOfDay: false,
  presets: () => PRESETS.map((p) => ({ ...p })),
  applyView: (view) => {
    const v = view as ViewSpec;
    scripted = true;
    setDriving(false);
    const named = v.name ? PRESETS.find((p) => p.name === v.name) : undefined;
    applyView(named ? { ...named, ...v } : v);
    if (v.hour !== undefined) env.day.set(v.hour);
    if (v.time !== undefined) engine.setTime(v.time);
    // The sun of the view, or where the page started it (the night presets near the start: the release's night).
    setSun((named ? { ...named, ...v } : v).sun ?? startSunDeg);
    showLevels = v.levels ?? false;
    overlay.classList.toggle('hidden', !v.overlay);
    info?.classList.toggle('hidden', true);
    return true;
  },
  viewFields: () => ({ heightM: height() }),
  settled: pictureReady,
  hash: viewHash,
  stats: () => ({ seed, heightM: height(), streaming: world.stats(), lights: { selected: lights.count, near: lights.lights.length }, bloom: { asked: BLOOM.asked, pass: renderer.bloom?.stats() ?? null }, deckM: DECK_M, radiusM: RADIUS_M, orbitM: ORBIT_M }),
  commands: {
    settled: {
      run: async (timeoutMs?: number): Promise<boolean> => {
        const ok = await settle(timeoutMs);
        overlay.textContent = overlayText();
        return ok;
      },
      description: 'Renders until every wanted cell of the view is drawn, nothing is in flight, no fade runs (one held by holdTime counts as done) and no program is compiling; resolves true when settled, false after timeoutMs.',
      args: 'timeoutMs = 180000',
    },
    setWeather: {
      run: (name: string) => ((weatherName = weatherKnown(name) ? name : weatherName), applyWeather(), engine.renderNow()),
      description: `Sets a named weather (${Object.keys(WEATHER).join(', ')}; the w= of the hash; an unknown name keeps the current one) and draws.`,
      args: 'name',
    },
    setDescent: {
      run: (t: number): void => {
        scripted = true;
        flight = newFlight(true);
        flight.t = Math.max(0, Math.min(flight.plan.seconds, t));
        applyFlight(flight);
        overlay.classList.toggle('hidden', true);
        info?.classList.toggle('hidden', true);
        engine.renderNow();
      },
      description: 'The descent from orbit held at t seconds (the camera stays there until the next call or setView); draws.',
      args: 't',
    },
    descentSeconds: { run: (): number => newFlight().plan.seconds, description: 'Seconds of the scripted descent.' },
    drive: {
      run: (o: { lane?: boolean; position?: V3; toward?: V3; speed?: number; bank?: number; variant?: number; input?: CraftInput; seconds?: number } = {}): { position: V3; heightM: number; speed: number; hit: boolean } => {
        // Every number is checked at the boundary: positions within 100 km of the centre (and not inside the planet),
        // speed within ±1,000 m/s, bank ±1.5, inputs −1…1, at most 120 s simulated in whole steps of 0.05 s.
        const finite = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
        const vec = (v: unknown): v is V3 => Array.isArray(v) && v.length === 3 && v.every((x) => finite(x, -1e5, 1e5)) && Math.hypot(...(v as V3)) > RADIUS_M - 50;
        if (o.position !== undefined && !vec(o.position)) throw new RangeError('drive: position must be three finite metres outside the planet');
        if (o.toward !== undefined && !vec(o.toward)) throw new RangeError('drive: toward must be three finite metres outside the planet');
        if (o.speed !== undefined && !finite(o.speed, -1000, 1000)) throw new RangeError('drive: speed must be within ±1000 m/s');
        if (o.bank !== undefined && !finite(o.bank, -1.5, 1.5)) throw new RangeError('drive: bank must be within ±1.5');
        if (o.seconds !== undefined && !finite(o.seconds, 0, 120)) throw new RangeError('drive: seconds must be within 0–120');
        if (o.input !== undefined && !(['thrust', 'turn', 'climb'] as const).every((k) => finite(o.input![k], -1, 1))) throw new RangeError('drive: input thrust, turn and climb must be within −1…1');
        scripted = true;
        if (o.variant !== undefined) craftVariant = ((Math.round(o.variant) % CRAFT_VARIANTS) + CRAFT_VARIANTS) % CRAFT_VARIANTS;
        craft = o.position && o.toward ? newCraft(o.position, o.toward, o.speed ?? 0) : laneStart();
        if (o.bank !== undefined) craft.bank = o.bank;
        scriptedInput = o.input ? { ...o.input, boost: o.input.boost === true } : null;
        setDriving(true);
        let hit = false;
        const steps = o.input && o.seconds ? Math.round(o.seconds / 0.05) : 0;
        for (let k = 0; k < steps; k++) if (advanceCraft(craft, scriptedInput!, 0.05, solids).hit) hit = true;
        chase = null;
        lastDriveMs = 0;
        drive(performance.now());
        overlay.classList.toggle('hidden', true);
        info?.classList.toggle('hidden', true);
        engine.renderNow();
        return { position: [...craft.pos], heightM: SHAPE.altitude(craft.pos), speed: craft.speed, hit };
      },
      description: 'Puts the craft somewhere (a lane start without arguments) and holds it there for a picture, or flies it with an input for seconds of simulated time in fixed steps of 0.05 s. Every number is checked. Returns the position, the height, the speed and whether it hit something.',
      args: '{ lane?, position?, toward?, speed?, bank?, variant?, input?, seconds? }',
    },
    setSun: {
      run: (deg: number): void => {
        if (typeof deg !== 'number' || !Number.isFinite(deg)) throw new RangeError('setSun: degrees must be a finite number');
        setSun(deg);
        engine.renderNow();
      },
      description: "The sun at an angle from the start's zenith (0 noon over the start, 90 sunset, 112 the default night, 270 sunrise); it turns on from there while the clock runs. Draws.",
      args: 'degrees',
    },
    sun: {
      run: () => {
        const deg = sunDegNow();
        const dir = sunDirection(startDir, deg);
        return { deg, dir, elevationHereDeg: sunElevationDeg(SHAPE.directionOf(rig.position), dir), dayMinutes, startDeg: startSunDeg };
      },
      description: "The sun now: its angle from the start's zenith, its direction, its height over the horizon here, the length of a day and the angle the page started it at.",
    },
    tallest: { run: () => ({ ...tallest, face: FACE0 }), description: 'The tallest tower near the start: its place and its face of the cube.' },
    overlay: { run: overlayText, description: 'The text of the overlay (its numbers change from run to run).' },
    holdTime: { run: (ms: number | null): void => ((heldTime = ms), engine.renderNow()), description: "Holds the clock of the world's fades at ms, or lets it run with null; draws.", args: 'ms | null' },
    finishFades: { run: (): void => (world.finishFades(), engine.renderNow()), description: 'Ends every fade at once and draws.' },
  },
});
if (touch) {
  setDebugTools(false);
  help?.classList.add('hidden');
}
engine.onExtract(() => pixels.frame(engine, driving || flight !== null));
if (driveAtStart) setDriving(true, !driveFromPlace);
engine.start();
