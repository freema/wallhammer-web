// Planet example of Wallhammer Web: a flight from the surface of a small planet up to where the whole sphere is in
// view, and back. It puts the engine's large-scale options together, with content of its own:
//   - the world shape `SphereWorld`: a sphere of 100 km radius made of six quadtrees, streamed around the camera,
//   - terrain from noise in space with its own seed, blended between levels, biomes from latitude, height and moisture,
//     with four kinds of plants and rocks that hand over to a cover baked into the surface, drawn from afar as a
//     canopy (world.ts, shaders.ts, shapes.ts),
//   - the atmosphere: one shell of air from the ground up to orbit, and the sun where the hour puts it,
//   - the clouds: a cover by place of the page's own (weather.ts) for the engine's slot, volumetric clouds near the
//     ground handing over to the cloud shell between 15 and 30 km up, their shadows from a texture, and rain or snow
//     under a closed deck,
//   - the free camera `FreeRig`, a render origin that follows it on all three axes and a depth mode that holds a
//     metre and the whole sphere in one view,
//   - a scripted flight (flight.ts) whose pose is a pure function of time.
//
// URL hash: #seed=2611&lat=..&lon=..&alt=3&yaw=..&pitch=3&hour=..
//   lat, lon: degrees on the sphere (the poles are on the y axis); alt: metres above the surface; pitch: positive
//   looks down. Without lat and lon the page starts at a place found from the seed (`findStart`).
//   fly=1 starts the flight as soon as the start view has loaded; flyS: seconds of the way up (default 50);
//   top: height of the top in metres (default: a quarter above the height that shows the whole sphere with its air).
//   atm=0 switches the atmosphere off, atm=ref starts it in the reference quality (every pixel integrates its own
//   view ray; R switches); air: thickness of the shell in metres (default 30000).
//   depth: reversed (default) or logarithmic. src: workers (default) or main. horizon=0 switches the horizon culling
//   off. px and cells set the tolerance in pixels and the budget of cells; gpu the ceiling of GPU memory in MB
//   (default 560, 0 = none). levels=1 tints the cells by level.
//   split=shorter cuts every quad of the surface along its diagonal whose ends differ less in height (default: one
//   fixed diagonal; the view `split-crest` shows the difference best); extra=slope carries the slope in the surface's
//   extra channel and tints steep ground by it, extra=lift also raises the cliffs by the ground's vertex hook
//   (world.ts, `PlanetCellOptions`; shaders.ts). canopy=cover lifts the canopy of a wood by the cover the ground's
//   lift hook reads (a sparse wood lower, a dense one higher, in the colour and the shadow pass; shaders.ts). grid=1 declares the surface's and the water's indices as grids, so the
//   cells travel in format 3 of the cell file (the same meshes); normals=oct16 stores the surface's normals as
//   octahedral codes, 4 bytes a vertex fewer, read by the ground's oct16 shaders. The numbers of both are printed by
//   the example's verify script. patches=1 adds the stone fields (world.ts `PATCH_RULES`): flat stones close together
//   in patches of a patch mask, asked once per cell by the mask's bound before any anchor costs a ground height.
//   groups=1 shows the groups round the eye (groups.ts, group-layer.ts): markers of members standing, walking a loop
//   or in a file, placed from the time on the drawn ground within 450 m.
//   strip=0 switches the strips off (strips.ts): the page is then the one without them, its generator, worker and
//   materials. With the strips and without lat and lon the page starts 3 m above the main line, 300 m from its start.
//   view=<name> starts in one of the views of `__wh.presets()` (the strip, cloud and sea views, `walk`, `split-crest`).
//   clouds=0 builds the page without clouds, rain and their shadows; vol=0 keeps only the cloud shell (no volumetric
//   clouds); cover=0..1 puts one cloud cover over the whole planet in place of the profile and its patches.
//   deck=1 adds a low deck over the coast of the sea views (weather.ts `planetDeck`): a region of the cover by place
//   with its own cover, deck share and cloud layer (300–1300 m, under the heaped clouds), drawn by the volume, the
//   shell and the cloud shadows alike; key K and `__wh.setDeck(on)` take it away and bring it back; the views
//   `deck-above`, `deck-edge`, `deck-below` and `deck-far` show it. deck=fog lays a sea fog from the water up to 500 m
//   there instead (weather.ts `planetSeaFog`; view `deck-fog`, from 110 m inside it).
//   seaorder=after draws the near sea after the clouds (`engine.add(engine.cloudVolume, { before: seaNear })`), the order once advised
//   for water: the water then covers a cloud sheet below the eye (see `deck=fog`). Kept to show the difference.
//   movie=1 plays the movie (movie.ts) once the page has loaded; bars=0 leaves out its letterbox bars.
//   time: the animation time in seconds, held there (it places the clouds).
//   marks=0 hides the pins of the marks (dev server only, marks.ts); marks=1 turns the marks on in a page driven by a
//   script, which otherwise has none.
//   walk=1 starts walking on the ground under the place (walk.ts); pitch is then the following view's, dist its boom.
//   Without lat and lon it starts at a place found from the seed for walking (`walkStart`: trees, rocks and relief,
//   the sun high behind or beside), also the view `walk`. profile=default|heavy|light: how the walker carries its
//   weight (examples/shared profiles.ts: its run-up, braking, running turn, stride and lean; key P cycles them).
// Controls: F starts and stops the flight. W A S D fly along the view, E / Q up and down, Shift faster, drag looks
// around, the wheel changes the speed, 1 jumps to the top, 2 down to the surface, [ ] move the hour, L shows cell
// levels, B measures a frame with the graphics work finished, R switches the air between its tables and the reference
// quality, C hides and shows the clouds, H hides the panel, M plays and stops the movie, N switches the mark mode (dev
// server only), G drops to the ground below the camera and walks there (W A S D, Shift runs, Space jumps, drag turns,
// the wheel moves the view in and out; E greets the figure near the start and passes it the box, T waves, J reads, X
// sits, P switches the movement profile), G again flies on from the view.

import { definePalette } from 'wallhammer-web';
import type { DepthMode, Vec3, View } from 'wallhammer-web/base';
import { FreeRig } from 'wallhammer-web/camera';
import { atmosphereFor, cloudFieldSlot, cloudRegionWeight, sphereSunDirection } from 'wallhammer-web/env';
import type { Material, ShadowState } from 'wallhammer-web/render';
import { bindFreeInput, bindKeys, pageParams, workersAvailable } from 'wallhammer-web/platform';
import type { MarkingApi } from 'wallhammer-web/platform';
import { GeneratorCellProvider, SolidIndex, streamingProjectionScale } from 'wallhammer-web/world';
import type { CellProvider, StreamingConfig } from 'wallhammer-web/world';
import { CloudShellLayer, StreamedWorld, WorkerCellProvider, createEngine, streamSolids, viewerTickets } from 'wallhammer-web/runtime';
import { exposeScriptApi } from 'wallhammer-web/tools';
import type { ScriptView } from 'wallhammer-web/tools';
import { DEFAULT_FLIGHT, flightDuration, flightPose, wholeSphereHeight } from './flight.ts';
import type { FlightPlan } from './flight.ts';
import { flightStreaming } from './flight-check.ts';
import { MoviePlayer, planMovie } from './movie.ts';
import { SeaBackdrop, SeaLensLayer, SeaShaftsLayer, SeaSurfaceLayer, seaState, seaSurfaceHeight, seaUniforms } from './sea.ts';
import { OBJECT_MATERIAL, STRIP_MATERIAL, TREE_MATERIAL, WATER_MATERIAL, terrainMaterial } from './shaders.ts';
import { broadleafMesh, flatCrownMesh, rockMesh, shrubMesh, treeMesh } from './shapes.ts';
import { STRIP_HALF_WIDTHS, planetStripCellGenerator, planetStrips, stripGroundHeight } from './strips.ts';
import { moveProfile, nextMoveProfile } from '../../shared/src/figures/profiles.ts';
import { GroupLayer } from './group-layer.ts';
import { PlanetWalk, drawnGroundRadius } from './walk.ts';
import { NO_CLOUD_FIELD, PLANET_WIND, planetCloudField, planetDeck, planetSeaFog, planetWeatherAt } from './weather.ts';
import { AIR_HEIGHT_M, DEFAULT_SEED, HORIZON_RADIUS_M, MIN_SPLIT_EDGES, OBJECT_LEVEL, OBJECT_SOLIDS, RADIUS_M, SELECTION, SHAPE, directionAt, findSeaPlaces, findSplitCrest, findStart, findWalkStart, groundHeight, latLonOf, planetCellGenerator, planetCellOptions, planetCellQuery, surfaceHeight } from './world.ts';

// The parameters of the URL hash, read once at the start (`q.text(name)`: the raw text or null, `q.given(name)`).
const q = pageParams({});
const num = (k: string, d: number): number => (q.given(k) && Number.isFinite(Number(q.text(k))) ? Number(q.text(k)) : d);
const seed = Math.round(num('seed', DEFAULT_SEED));
const DEG = Math.PI / 180;
const FOV_DEG = 50;
/** Day of the year the sun is computed for. */
const DAY_OF_YEAR = 172;
/** The budget the example is built for: milliseconds of a frame and megabytes of GPU memory. */
const BUDGET = { frameMs: 8, gpuMb: 600 } as const;
const MB = 1048576;

const atmOn = q.text('atm') !== '0';
const airHeightM = Math.max(1000, num('air', AIR_HEIGHT_M));
const depth: DepthMode = q.text('depth') === 'logarithmic' ? 'logarithmic' : 'reversed';
const horizonOn = q.text('horizon') !== '0';
const gpuCeilingMb = Math.max(0, num('gpu', 560));
/** The flight: the top lies a quarter above the least height that shows the whole sphere with its air. */
const topM = Math.max(1000, num('top', 1.25 * wholeSphereHeight(RADIUS_M, atmOn ? airHeightM : 0, FOV_DEG)));
const climbS = Math.max(5, num('flyS', DEFAULT_FLIGHT.climbS));
/** The strips (strips.ts): on unless `strip=0`. */
const stripOn = q.text('strip') !== '0';
/** `split=` and `extra=`: options of the cells (world.ts); a worker gets them in its URL. */
const cellOptions = planetCellOptions({ get: q.text, has: q.given });
const cellQuery = planetCellQuery(cellOptions);
const withCellQuery = (u: URL): URL => {
  if (cellQuery) u.search = cellQuery;
  return u;
};
const strips = stripOn ? planetStrips(seed) : null;
/** The clouds (weather.ts): on unless `clouds=0`; `vol=0` keeps the cloud shell alone, without the volumetric clouds. */
const cloudsOn = q.text('clouds') !== '0';
const volumeOn = cloudsOn && q.text('vol') !== '0';
/** `cover=`: one cloud cover for the whole planet in place of the profile and its patches, null without it. */
const forcedCover = q.given('cover') ? Math.min(1, Math.max(0, num('cover', 0))) : null;
/** `deck=1`: the cover by place carries regions (made so when the slot is made), here one low deck over the coast. */
const deckOn = cloudsOn && (q.text('deck') === '1' || q.text('deck') === 'fog');
const deckPlace = deckOn ? findSeaPlaces(seed).shallow : null;
const deck = deckPlace ? (q.text('deck') === 'fog' ? planetSeaFog : planetDeck)(directionAt(deckPlace.latDeg, deckPlace.lonDeg)) : null;
/** Whether the deck is shown (key K, `__wh.setDeck`). */
let showDeck = deck !== null;

/** Height of the top of land or water at a point of the base sphere: with the strips the ground is cut and filled. */
const groundAt = (x: number, y: number, z: number): number => (stripOn ? Math.max(0, stripGroundHeight(seed, x, y, z)) : surfaceHeight(seed, x, y, z));
/** Height of the ground itself, the sea floor included (negative under the sea). */
const floorAt = (x: number, y: number, z: number): number => (stripOn ? stripGroundHeight(seed, x, y, z) : groundHeight(seed, x, y, z));

/**
 * The camera's clearance (`FreeRig` keeps it at 2 m at least and scales its speed by it): on land the height above the
 * ground; over the sea the distance to the top of the water plus 2 m, so the camera may go under, but never more than
 * the height above the floor, which holds it 2 m over the floor.
 */
const heightAbove = (p: readonly [number, number, number]): number => {
  const b = SHAPE.noiseDomain(p);
  const a = SHAPE.altitude(p);
  const floor = floorAt(b[0], b[1], b[2]);
  return floor >= 0 ? a - floor : Math.min(a - floor, Math.abs(a) + 2);
};

/** Height of a world position above the top of land or water under it; negative under the water. */
const aboveSurface = (p: readonly [number, number, number]): number => {
  const b = SHAPE.noiseDomain(p);
  return SHAPE.altitude(p) - groundAt(b[0], b[1], b[2]);
};

/** World position `alt` metres above the surface in a direction from the centre. */
function above(d: readonly [number, number, number], alt: number): Vec3 {
  const r = RADIUS_M + groundAt(d[0] * RADIUS_M, d[1] * RADIUS_M, d[2] * RADIUS_M) + alt;
  return [d[0] * r, d[1] * r, d[2] * r];
}

/** Direction from the centre to the centre line of strip line `line`, `m` metres along it (clamped to its ends). */
function stripPoint(line: number, m: number): [number, number, number] {
  const l = strips!.lines[line]!;
  const s = l.stations;
  const F = 12;
  let k = 0;
  while (k + 2 < l.count && s[(k + 1) * F + 11]! < m) k++;
  const a = s[k * F + 11]!;
  const b = s[(k + 1) * F + 11]!;
  const t = Math.min(1, Math.max(0, b > a ? (m - a) / (b - a) : 0));
  return SHAPE.directionOf([s[k * F]! + (s[(k + 1) * F]! - s[k * F]!) * t, s[k * F + 1]! + (s[(k + 1) * F + 1]! - s[k * F + 1]!) * t, s[k * F + 2]! + (s[(k + 1) * F + 2]! - s[k * F + 2]!) * t]);
}
/** Length of strip line `line` in metres. */
const stripEnd = (line: number): number => {
  const l = strips!.lines[line]!;
  return l.stations[(l.count - 1) * 12 + 11]!;
};

// --- Start view ------------------------------------------------------------------------------------------------------
// Without a place in the URL: low land with something to look at, found from the seed; with the strips a point of the
// main line 300 m from its start, looking along it.
const placed = q.given('lat') && q.given('lon');
/**
 * The start of a bare `walk=1` (and of the `walk` view): land with trees, rocks and relief round it, away from the
 * strips, facing the ground that rises most (world.ts, `findWalkStart`), at the first hour of the page's day when the
 * sun stands 35–55° high behind or beside the walker. Found once, on first use.
 */
let walkStartOf: { lat: number; lon: number; hour: number; toward: [number, number, number] } | null = null;
function walkStart(): { lat: number; lon: number; hour: number; toward: [number, number, number] } {
  if (walkStartOf) return walkStartOf;
  const boxes = strips ? strips.lines.map((l) => l.box) : [];
  const keep = (d: readonly [number, number, number]): boolean =>
    boxes.every((b) => {
      const m = 500;
      const x = d[0] * RADIUS_M, y = d[1] * RADIUS_M, z = d[2] * RADIUS_M;
      return x < b[0]! - m || y < b[1]! - m || z < b[2]! - m || x > b[3]! + m || y > b[4]! + m || z > b[5]! + m;
    });
  const w = findWalkStart(seed, keep);
  const d = directionAt(w.latDeg, w.lonDeg);
  // The way the walker faces, in the horizon.
  const k = w.toward[0] * d[0] + w.toward[1] * d[1] + w.toward[2] * d[2];
  const f = [w.toward[0] - d[0] * k, w.toward[1] - d[1] * k, w.toward[2] - d[2] * k];
  const fl = Math.hypot(f[0]!, f[1]!, f[2]!) || 1;
  let hour = (((10 - w.lonDeg / 15) % 24) + 24) % 24;
  let best = Infinity;
  for (let i = 0; i < 96; i++) {
    const h = i / 4;
    const s = sphereSunDirection(DAY_OF_YEAR, h);
    const up = s[0] * d[0] + s[1] * d[1] + s[2] * d[2];
    const elevation = (Math.asin(Math.max(-1, Math.min(1, up))) * 180) / Math.PI;
    if (elevation < 35 || elevation > 55) continue;
    // Ahead of the walker counts against the hour, behind it for; the elevation nearest 45° breaks the ties.
    const ahead = (s[0] * f[0]! + s[1] * f[1]! + s[2] * f[2]!) / fl / Math.max(1e-6, Math.sqrt(1 - up * up));
    const score = (ahead > 0.35 ? 10 : 0) + ahead + Math.abs(elevation - 45) / 100;
    if (score < best) (best = score), (hour = h);
  }
  walkStartOf = { lat: w.latDeg, lon: w.lonDeg, hour, toward: w.toward };
  return walkStartOf;
}
/** The view behind the walker at its start: pitch and boom. */
const WALK_START_VIEW = { pitchDeg: 8, distance: 6.5 };
const walkBare = q.text('walk') === '1' && !placed;
const walkAt = walkBare ? walkStart() : null;
const found = placed || strips || walkAt ? null : findStart(seed);
const onStrip = !placed && strips && !walkAt ? latLonOf(stripPoint(0, 300)) : null;
const startLat = walkAt ? walkAt.lat : found ? found.latDeg : onStrip ? onStrip[0] : num('lat', 0);
const startLon = walkAt ? walkAt.lon : found ? found.lonDeg : onStrip ? onStrip[1] : num('lon', 0);
// The hour is universal time; the default puts the start place into the morning (the sun stands over the longitude
// 180° − 15° × hour).
// On the strips, which may lie in a winter half of the sphere, the default is the local noon; a bare `walk=1` takes the
// hour of `walkStart`.
const startHour = num('hour', walkAt ? walkAt.hour : ((((onStrip ? 12 : 8.5) - startLon / 15) % 24) + 24) % 24);

// --- Engine ----------------------------------------------------------------------------------------------------------
// The camera takes up from the shape and keeps itself above the surface; its speed follows its height.
const rig = new FreeRig(
  { fovYDeg: FOV_DEG, maxPitchDeg: 90, minClearanceM: 2, minSpeedMps: 5, maxSpeedMps: 40_000 },
  { shape: SHAPE, heightAbove, state: { position: above(directionAt(startLat, startLon), num('alt', DEFAULT_FLIGHT.lowM)), yawDeg: num('yaw', 0), pitchDeg: num('pitch', DEFAULT_FLIGHT.lowPitchDeg) } },
);
if (found && !q.given('yaw')) {
  rig.lookAt(above(found.toward, 0));
  rig.setState({ pitchDeg: num('pitch', DEFAULT_FLIGHT.lowPitchDeg) });
}
if (walkAt) {
  rig.setState({ position: above(directionAt(walkAt.lat, walkAt.lon), 2) });
  if (!q.given('yaw')) rig.lookAt(above(walkAt.toward, 0));
}
if (onStrip) {
  rig.setState({ position: above(stripPoint(0, 300), num('alt', 3)) });
  // Along the line, at its centre 60 m ahead.
  if (!q.given('yaw')) rig.lookAt(above(stripPoint(0, 360), 0));
  if (q.given('pitch')) rig.setState({ pitchDeg: num('pitch', 0) });
}

/** Times of a frame, smoothed: the main thread's part (streaming step and draw calls) and the time between frames. */
const meter = {
  cpuMs: 0,
  intervalMs: 0,
  /** Unsmoothed values of the last frame; the interval is 0 after a rest. */
  lastCpuMs: 0,
  lastIntervalMs: 0,
  /** Time since the frame before, whatever its length; 0 when there was none to count from. */
  lastGapMs: 0,
  startedAt: 0,
  previousAt: 0,
  open: false,
  begin(now: number): void {
    const gap = this.previousAt > 0 ? now - this.previousAt : 0;
    this.lastGapMs = gap;
    // A long gap is a rest of the loop, not a frame.
    this.lastIntervalMs = gap > 0 && gap < 250 ? gap : 0;
    if (this.lastIntervalMs > 0) this.intervalMs = this.intervalMs > 0 ? this.intervalMs + (this.lastIntervalMs - this.intervalMs) * 0.1 : this.lastIntervalMs;
    this.previousAt = now;
    this.startedAt = now;
    this.open = true;
  },
  end(now: number): void {
    if (!this.open) return;
    this.open = false;
    this.lastCpuMs = now - this.startedAt;
    this.cpuMs = this.cpuMs > 0 ? this.cpuMs + (this.lastCpuMs - this.cpuMs) * 0.1 : this.lastCpuMs;
  },
};

/**
 * The cover by place. The materials read its light share (`u_cloudFieldLight`), so the slot is there with `clouds=0`
 * too, holding no cloud anywhere.
 */
const cloudSlot = cloudFieldSlot({ ...NO_CLOUD_FIELD, ...(deckOn ? { regions: [] } : {}) });
const engine = createEngine({
  slots: [cloudSlot],
  // With the clouds: their shadows from a texture, rain or snow under a closed deck and (unless `vol=0`) the
  // volumetric clouds, which hand over to the cloud shell between 15 and 30 km up.
  ...(cloudsOn ? { cloudShadows: true, precipitation: true, ...(volumeOn ? { cloudVolume: true } : {}) } : {}),
  canvas: document.querySelector<HTMLCanvasElement>('#view')!,
  // A `View`: the walk mode (key G) draws through its following view instead.
  view: rig as View,
  palette: definePalette({ sky: '#05070c' }),
  background: [0.02, 0.027, 0.047],
  // `radialUp`: up points away from the sphere's centre in every shader that asks for it.
  renderer: { shadows: { softnessM: 1.2, distanceM: 4000, mapSizePx: 4096 }, depth, radialUp: SHAPE.radial },
  environment: { mode: 'day', site: { latitudeDeg: startLat, longitudeDeg: startLon, dayOfYear: DAY_OF_YEAR, utcOffsetHours: 0 }, hour: startHour, hoursPerSecond: 0.5, weather: {}, wind: { ...PLANET_WIND }, clouds: { sizeM: 2400 } },
  // The default air of the engine fitted to this small sphere; the ground sphere is the `radialUp` one.
  ...(atmOn ? { atmosphere: { ...atmosphereFor(RADIUS_M, airHeightM), reference: q.text('atm') === 'ref' } } : {}),
  onFrame: () => meter.end(performance.now()),
});
const { renderer, env } = engine;
// `time=`: the animation time held at a value (a mark's view puts the clouds back where they were).
if (q.given('time')) engine.setTime(Math.max(0, num('time', 0)));
// With radial up the fog layer is given as heights above the base sphere.
env.fogLayer = { bottomY: 0, topY: 1500 };

// --- Streaming -------------------------------------------------------------------------------------------------------
const src = q.text('src') ?? (workersAvailable() ? 'workers' : 'main');
const onMain = src === 'main' || !workersAvailable();
const provider: CellProvider = stripOn
  ? onMain
    ? new GeneratorCellProvider(seed, planetStripCellGenerator(cellOptions))
    : new WorkerCellProvider(withCellQuery(new URL('./strip-cell-worker.ts', import.meta.url)), seed)
  : onMain
    ? new GeneratorCellProvider(seed, planetCellGenerator(cellOptions))
    : new WorkerCellProvider(withCellQuery(new URL('./cell-worker.ts', import.meta.url)), seed);
// No `face`: cells of all six faces are streamed. Every root is always wanted, so the far side stays covered. The
// headless check of the flight (flight-check.ts) runs on the same configuration.
const streaming = flightStreaming(Math.max(64, Math.round(num('cells', SELECTION.maxCells))));
/** `membudget=` the cells' memory budget in MB; `release=1` gives up a cell's meshes on the CPU once they are on the GPU. */
const memBudgetMb = Math.max(0, num('membudget', 0));
const releaseOn = q.text('release') === '1';
const config: StreamingConfig = { ...streaming, ...(memBudgetMb > 0 ? { memoryBudgetBytes: memBudgetMb * MB } : {}), ...(releaseOn ? { releaseUploaded: true } : {}), screenError: { ...streaming.screenError!, maxErrorPx: Math.max(0.25, num('px', SELECTION.maxErrorPx)) } };
const [terrain, object, tree, water] = [terrainMaterial(cellOptions.extra, cellOptions.normals, q.text('canopy') === 'cover'), OBJECT_MATERIAL, TREE_MATERIAL, WATER_MATERIAL].map((m) => renderer.material(m)) as [Material, Material, Material, Material];
/** Where a tree changes to its coarse mesh: at 700 m a crown is 10 to 15 pixels wide on a screen 900 pixels high. */
const TREE_FINE_M = 700;
/** The thinned trees of level 7 reach about 5 km from the eye (world.ts, `THIN_RANK`). */
const TREE_FAR_M = 5000;
const world = new StreamedWorld({
  renderer,
  config,
  provider,
  // The render origin follows the camera on all three axes: numbers on the GPU stay small anywhere round the sphere.
  originAxes: 'all',
  morph: true,
  ...(horizonOn ? { horizon: { center: SHAPE.centerM, radiusM: HORIZON_RADIUS_M } } : {}),
  // Everything the page holds on the GPU stays under the budget: over the ceiling the least needed cells leave.
  ...(gpuCeilingMb > 0 ? { gpuCeilingBytes: gpuCeilingMb * MB } : {}),
  materials: stripOn ? { terrain, object, tree, water, strip: renderer.material(STRIP_MATERIAL) } : { terrain, object, tree, water },
  archetypes: {
    tree: { material: 'tree', lods: [{ mesh: treeMesh(true), maxDistanceM: TREE_FINE_M }, { mesh: treeMesh(false), maxDistanceM: TREE_FAR_M }] },
    broadleaf: { material: 'tree', lods: [{ mesh: broadleafMesh(true), maxDistanceM: TREE_FINE_M }, { mesh: broadleafMesh(false), maxDistanceM: TREE_FAR_M }] },
    'flat-crown': { material: 'tree', lods: [{ mesh: flatCrownMesh(true), maxDistanceM: TREE_FINE_M }, { mesh: flatCrownMesh(false), maxDistanceM: TREE_FAR_M }] },
    shrub: { material: 'object', lods: [{ mesh: shrubMesh(true), maxDistanceM: 120 }, { mesh: shrubMesh(false), maxDistanceM: 900 }] },
    rock: { material: 'object', lods: [{ mesh: rockMesh(true), maxDistanceM: 140 }, { mesh: rockMesh(false), maxDistanceM: 2600 }] },
  },
  uploadMsPerFrame: 3,
  blockingMsPerFrame: 6,
  onActivity: () => engine.invalidate(),
});
engine.add(world);
/** The near surface of the sea round the eye, moved by the waves; drawn after the cells and below the clouds (sea.ts). */
const seaNear = new SeaSurfaceLayer(renderer);
engine.add(seaNear);
/** The light shafts while the eye is under the water, over the cells and the near surface (sea.ts). */
const seaShafts = new SeaShaftsLayer(renderer);
engine.add(seaShafts);
/** Under the water: the backdrop at the distance where the water hides everything, drawn before the cells (sea.ts). */
const seaBackdrop = new SeaBackdrop(renderer);
engine.add(seaBackdrop, { before: world });
/** The waterline across the lens while the eye is at the surface; added last, after the clouds (sea.ts). */
const seaLens = new SeaLensLayer(renderer);
/**
 * The sea's uniforms for the frame: the eye's height above the moving surface, the plane of the waves and their
 * trains (sea.ts). With the eye under the water no rain falls.
 */
function syncSea(eye: Vec3): void {
  const o = world.origin;
  const c = SHAPE.centerM;
  const { common, water: w } = seaUniforms(seed, [eye[0] - c[0], eye[1] - c[1], eye[2] - c[2]], [o[0] - c[0], o[1] - c[1], o[2] - c[2]], env.time.time);
  seaBackdrop.uniforms = common;
  seaNear.uniforms = w;
  seaShafts.uniforms = common;
  seaLens.uniforms = w;
  if (world.materialUniforms.water !== w) world.materialUniforms = { terrain: common, object: common, tree: common, water: w, strip: common };
  if (seaState.aboveSurfaceM < 0 && env.weather.precipitation) env.weather = { ...env.weather, precipitation: 0 };
}
/** A view riding the moving sea (`ViewSpec.onWater`): the eye's height above the waves and where it was put last. */
let seaRide: { aboveM: number; at: Vec3 } | null = null;
/** Keeps a riding eye on the waves; once the camera has been moved by anything else the ride ends. */
function rideSea(): void {
  if (!seaRide) return;
  const p = rig.position;
  const a = seaRide.at;
  if (Math.hypot(p[0] - a[0], p[1] - a[1], p[2] - a[2]) > 1e-6 || flight || moviePlayer.active) {
    seaRide = null;
    return;
  }
  const c = SHAPE.centerM;
  const r = Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]);
  const d: Vec3 = [(p[0] - c[0]) / r, (p[1] - c[1]) / r, (p[2] - c[2]) / r];
  const h = RADIUS_M + seaSurfaceHeight(seed, [d[0] * RADIUS_M, d[1] * RADIUS_M, d[2] * RADIUS_M], env.time.time) + seaRide.aboveM;
  const q: Vec3 = [c[0] + d[0] * h, c[1] + d[1] * h, c[2] + d[2] * h];
  rig.setState({ position: q });
  const n = rig.position;
  seaRide.at = [n[0], n[1], n[2]];
}
/**
 * The far clouds: a shell over the sphere from the same cover by place. With the volumetric clouds it is their far
 * layer (`CloudVolumeLayer.shell`): it draws their clouds beyond 20–40 km and all of them from 15–30 km up. Added
 * after the world, before the volume and the rain (the stage `'clouds'` and the precipitation come after the world).
 */
const cloudShell = cloudsOn ? new CloudShellLayer(renderer, engine.link) : null;
if (cloudShell) {
  cloudShell.baseRadiusM = RADIUS_M;
  engine.add(cloudShell);
  if (engine.cloudVolume) engine.cloudVolume.shell = cloudShell;
}
if (q.text('seaorder') === 'after' && engine.cloudVolume) engine.add(engine.cloudVolume, { before: seaNear });
engine.add(seaLens, { stage: 'overlay' });
let showClouds = cloudsOn;
let showLevels = num('levels', 0) === 1;
const applyUniforms = (): void => void (world.uniforms = { u_showLevels: { float: showLevels ? 1 : 0 }, u_coverLevel: { float: OBJECT_LEVEL } });
applyUniforms();

// --- Flight ----------------------------------------------------------------------------------------------------------
/** A flight in progress: the plan, where it started and how the view stood there. */
interface Flight {
  plan: FlightPlan;
  /** Seconds since the start. */
  t: number;
  /** Direction of the start from the centre, and the height of the surface there. */
  dir: Vec3;
  groundM: number;
  yawDeg: number;
  pitchDeg: number;
  /** Time of the previous frame of the flight in ms, 0 before the first. */
  lastMs: number;
  /** True while a script sets the time (`__wh.setFlight`); the clock does not move it then. */
  held: boolean;
}
/** What a flight measured, frame by frame. */
interface FlightReport {
  finished: boolean;
  seconds: number;
  frames: number;
  cpuMsMean: number;
  cpuMsWorst: number;
  /** Time between frames. A stalled frame counts with its full length: the loop does not rest during a flight. */
  intervalMsMean: number;
  intervalMsWorst: number;
  /** Times between frames that went into the mean. */
  intervals: number;
  /**
   * The display's refresh interval as the flight saw it (the tenth percentile of the times between frames), and the
   * frames that took longer than one and a half of it: refreshes the page missed. The time between frames cannot fall
   * under the refresh interval, so it is compared with that and not with the budget.
   */
  refreshMs: number;
  framesMissed: number;
  /** Frames whose main-thread part alone was above the budget of a frame. */
  cpuOverBudget: number;
  gpuMbPeak: number;
  patchesPeak: number;
  cellsPeak: number;
  holesPeak: number;
  /** A frame at the landing with the graphics work finished, in ms (0 until measured). */
  landingFrameMs: number;
}
let flight: Flight | null = null;
let report: FlightReport | null = null;
/** Times between the frames of the flight, counted in steps of a quarter of a millisecond; the last holds all longer ones. */
const GAP_STEP_MS = 0.25;
const gapCounts = new Uint32Array(400);
let pendingFlight = q.text('fly') === '1';
/** Result of the last measurement with key B, in ms. */
let benchMs = 0;

function startFlight(held = false): Flight {
  setWalk(false);
  const dir = SHAPE.directionOf(rig.position);
  const v = rig.state();
  // From where the camera is: a flight started in the air comes back to that height.
  const lowM = Math.min(Math.max(rig.clearance, 2.5), topM / 4);
  flight = {
    plan: { ...DEFAULT_FLIGHT, lowM, highM: topM, climbS },
    t: 0,
    dir,
    groundM: groundAt(dir[0] * RADIUS_M, dir[1] * RADIUS_M, dir[2] * RADIUS_M),
    yawDeg: v.yawDeg,
    pitchDeg: v.pitchDeg,
    lastMs: 0,
    held,
  };
  report = { finished: false, seconds: 0, frames: 0, cpuMsMean: 0, cpuMsWorst: 0, intervalMsMean: 0, intervalMsWorst: 0, intervals: 0, refreshMs: 0, framesMissed: 0, cpuOverBudget: 0, gpuMbPeak: 0, patchesPeak: 0, cellsPeak: 0, holesPeak: 0, landingFrameMs: 0 };
  gapCounts.fill(0);
  engine.invalidate();
  return flight;
}

/** Puts the camera where the flight is at its time `t`. */
function applyFlight(f: Flight, t: number): void {
  const pose = flightPose(f.plan, RADIUS_M, t);
  const r = RADIUS_M + f.groundM + pose.heightM;
  // The view leaves the pitch it had at the start over the first fifth of the way and returns to it at the end.
  const s = Math.min(1, pose.progress / 0.2);
  const k = s * s * (3 - 2 * s);
  rig.setState({ position: [f.dir[0] * r, f.dir[1] * r, f.dir[2] * r], yawDeg: f.yawDeg + pose.turnDeg, pitchDeg: f.pitchDeg + (pose.pitchDeg - f.pitchDeg) * k });
  // For the speed shown. The ticket ahead that `viewerTickets` makes of it changes nothing on a way straight up or
  // down: it stands over the same point at the same height as the camera's own, one level behind it.
  rig.velocity =[f.dir[0] * pose.climbMs, f.dir[1] * pose.climbMs, f.dir[2] * pose.climbMs];
}

function stopFlight(landed: boolean): void {
  if (!flight) return;
  flight = null;
  rig.velocity = [0, 0, 0];
  if (report) report.finished = landed;
  engine.invalidate();
}

/** Adds the frame that has just been timed to the flight's report. */
function recordFrame(r: FlightReport, f: Flight): void {
  const s = world.stats();
  r.seconds = f.t;
  r.frames++;
  r.cpuMsMean += (meter.lastCpuMs - r.cpuMsMean) / r.frames;
  r.cpuMsWorst = Math.max(r.cpuMsWorst, meter.lastCpuMs);
  if (meter.lastCpuMs > BUDGET.frameMs) r.cpuOverBudget++;
  // A pose held by a script is rendered when the script asks, not by the clock: its gaps are no frame times.
  const gap = f.held ? 0 : meter.lastGapMs;
  if (gap > 0) {
    r.intervals++;
    r.intervalMsMean += (gap - r.intervalMsMean) / r.intervals;
    r.intervalMsWorst = Math.max(r.intervalMsWorst, gap);
    gapCounts[Math.min(gapCounts.length - 1, Math.floor(gap / GAP_STEP_MS))]!++;
    // The refresh interval: the tenth percentile of the gaps. Missed: every gap above one and a half of it.
    let seen = 0;
    let i = 0;
    while (i < gapCounts.length - 1 && (seen += gapCounts[i]!) * 10 < r.intervals) i++;
    r.refreshMs = (i + 0.5) * GAP_STEP_MS;
    r.framesMissed = 0;
    for (let k = Math.ceil((1.5 * r.refreshMs) / GAP_STEP_MS); k < gapCounts.length; k++) r.framesMissed += gapCounts[k]!;
  }
  r.gpuMbPeak = Math.max(r.gpuMbPeak, engine.device.memory().total / MB);
  r.patchesPeak = Math.max(r.patchesPeak, s.cellsVisible);
  r.cellsPeak = Math.max(r.cellsPeak, s.drawn);
  r.holesPeak = Math.max(r.holesPeak, s.holes);
}

// --- Weather ---------------------------------------------------------------------------------------------------------
/** The weather under the eye before the fades with height, for the panel. */
let weatherHere: { cover: number; rain: number; snow: number } | null = null;
/** The place under the eye last probed for the height of its ground, kept while the eye's direction does not change. */
let groundCache: { dir: Vec3; groundM: number } | null = null;

/**
 * The cover by place at the animation time, the weather at the place under the eye faded with height, and the cloud
 * shell placed on the sphere (render space). Called every frame after the render origin has moved.
 */
function syncWeather(eye: Vec3, sunDir: Vec3): void {
  const volume = engine.cloudVolume;
  if (!cloudShell || !showClouds) {
    cloudSlot.params = { ...NO_CLOUD_FIELD, ...(deckOn ? { regions: [] } : {}) };
    if (cloudShell) cloudShell.opacity = 0;
    if (volume) {
      volume.enabled = false;
      volume.shell = null;
    }
    env.setWeather('clear');
    weatherHere = null;
    return;
  }
  const timeS = env.time.time;
  cloudSlot.params = { ...planetCloudField(seed, timeS, forcedCover), ...(deckOn ? { regions: deck && showDeck ? [deck] : [] } : {}) };
  const dir = SHAPE.directionOf(eye);
  const gc = groundCache;
  if (!gc || gc.dir[0] !== dir[0] || gc.dir[1] !== dir[1] || gc.dir[2] !== dir[2]) groundCache = { dir, groundM: groundAt(dir[0] * RADIUS_M, dir[1] * RADIUS_M, dir[2] * RADIUS_M) };
  const w0 = planetWeatherAt(seed, dir, groundCache!.groundM, timeS, forcedCover);
  // Over the deck's place the frame's weather is the deck's (`deck=1`): its cover under its top, fading out over the
  // kilometre above it (it is all below then), and no rain or snow from it.
  const rw = deck && showDeck ? cloudRegionWeight(deck, dir, RADIUS_M) : 0;
  const underDeck = deck ? 1 - Math.min(1, Math.max(0, (SHAPE.altitude(eye) - (deck.topM ?? 0)) / 1000)) : 0;
  const w = rw > 0 ? { ...w0, cloudCover: w0.cloudCover + ((deck?.cover ?? 0) * underDeck - w0.cloudCover) * rw, precipitation: w0.precipitation * (1 - rw) } : w0;
  weatherHere = { cover: w.cloudCover, rain: w.precipitationKind === 'rain' ? w.precipitation : 0, snow: w.precipitationKind === 'snow' ? w.precipitation : 0 };
  // Cover and fog fade out between the clouds' top (4 km) and twice that, the falling rain or snow between 1.5 and
  // 2 km, fresh snow and wet ground from 20 to 30 km: from high up the frame's light is that of a clear sky.
  const altitude = SHAPE.altitude(eye);
  const fade = (from: number, to: number): number => {
    const t = Math.min(1, Math.max(0, (altitude - from) / (to - from)));
    return 1 - t * t * (3 - 2 * t);
  };
  const clouds = fade(4000, 8000);
  const fall = fade(1500, 2000);
  const ground = fade(20_000, 30_000);
  env.weather = { cloudCover: w.cloudCover * clouds, fog: w.fog * clouds, precipitation: w.precipitation * fall, precipitationKind: w.precipitationKind, snowCover: w.snowCover * ground, wetness: w.wetness * ground };
  const o = world.origin;
  cloudShell.center = [SHAPE.centerM[0] - o[0], SHAPE.centerM[1] - o[1], SHAPE.centerM[2] - o[2]];
  cloudShell.light = [sunDir[0], sunDir[1], sunDir[2]];
  cloudShell.opacity = 1;
  // Below 30 km the volumetric clouds take over from the shell: they set its opacity in every frame.
  if (volume) {
    volume.enabled = true;
    volume.shell = cloudShell;
  }
}

// --- Camera → streaming ----------------------------------------------------------------------------------------------
const input = bindFreeInput(engine.canvas, rig, { onChange: () => engine.invalidate() });
/**
 * The trees and rocks of the resident cells of `OBJECT_LEVEL`, as solids in world space: the coarsest level that holds
 * every object, resident wherever it or a finer level is drawn, so near the walker always (world.ts, `OBJECT_SOLIDS`).
 */
const solids = new SolidIndex({ solids: OBJECT_SOLIDS, shape: SHAPE, center: SHAPE.centerM });
streamSolids(world, solids, { level: OBJECT_LEVEL });
/** The walk mode (walk.ts, key G): a body on the ground the cells draw, seen from behind; trees and rocks stop it. */
// The second figure of the walk stands near the walk's start of the seed (walk-scene.ts `meetPlace`).
const meetStart = walkStart();
const meetDir = directionAt(meetStart.lat, meetStart.lon);
const c0 = SHAPE.centerM;
const meet = { feet: [c0[0] + meetDir[0] * RADIUS_M, c0[1] + meetDir[1] * RADIUS_M, c0[2] + meetDir[2] * RADIUS_M], toward: meetStart.toward };
const walk = new PlanetWalk({ renderer, canvas: engine.canvas, heightAt: floorAt, split: cellOptions.split, fovYDeg: FOV_DEG, onChange: () => engine.invalidate(), solids, meet, profile: moveProfile(q.text('profile')) });
/** `groups=1`: the groups round the eye (group-layer.ts), on the triangles the cells draw at the finest level. */
const groupGround = q.text('groups') === '1' ? drawnGroundRadius(floorAt, cellOptions.split).radiusAt : null;
const groups = groupGround ? new GroupLayer(renderer, seed, (x, y, z) => groupGround(x / RADIUS_M, y / RADIUS_M, z / RADIUS_M) - RADIUS_M) : null;
/** The free camera's heading as a direction in the horizon (its view with the pitch left out). */
function freeHeading(): Vec3 {
  const pitchDeg = rig.state().pitchDeg;
  rig.setState({ pitchDeg: 0 });
  const f = rig.axes().forward;
  rig.setState({ pitchDeg });
  return [f[0], f[1], f[2]];
}
/**
 * Starts walking on the ground under the camera (facing its heading; `pitchDeg` and `distance` set the view behind
 * the body) or ends it, the free camera then standing where the following view was.
 */
/** The shadow map's fit while walking, and the page's own while it is away. */
const WALK_SHADOWS = { softnessM: 0.12, distanceM: 60 };
let shadowsBeforeWalk: ShadowState | null = null;
function setWalk(on: boolean, pitchDeg?: number, distance?: number): void {
  if (on === walk.active) return;
  if (on) {
    if (flight) stopFlight(false);
    if (moviePlayer.active) moviePlayer.stop();
    if (distance !== undefined) walk.rig.distance = Math.min(walk.rig.setup.maxDistanceM, Math.max(0, distance));
    walk.enter(rig.position, freeHeading(), pitchDeg ?? walk.rig.pitchDeg);
    engine.setView(walk.view);
    // Shadows sized for a figure: the page's shadow map spreads over 4 km with a 1.2 m penumbra, which leaves a body
    // of 1.75 m only a smudge. While walking it covers the near 60 m with a sharp edge; leaving puts it back.
    shadowsBeforeWalk = renderer.shadows;
    renderer.setShadows(WALK_SHADOWS);
  } else {
    walk.exit();
    if (shadowsBeforeWalk) renderer.setShadows(shadowsBeforeWalk);
    shadowsBeforeWalk = null;
    mirrorWalk();
    engine.setView(rig);
  }
  engine.invalidate();
}
/** Puts the free camera at the following view's eye, looking the same way (the panel, the URL and streaming read it). */
function mirrorWalk(): void {
  const v = walk.view;
  const eye = v.worldEye();
  const f = v.axes().forward;
  const up = SHAPE.directionOf(eye);
  const down = -(f[0] * up[0] + f[1] * up[1] + f[2] * up[2]);
  rig.setState({ position: eye, yawDeg: v.heading / DEG, pitchDeg: Math.asin(Math.max(-1, Math.min(1, down))) / DEG });
}
let scripted = false;
/** True while `measureFrame` renders: its frames stay out of the frame times. */
let measuring = false;
/** Pixels one radian covers, never less than what splits a cell at `MIN_SPLIT_EDGES` edges (the blend needs the room). */
function ticketPixels(): number {
  const se = config.screenError!;
  return streamingProjectionScale({ viewportHeightPx: engine.canvas.clientHeight || engine.canvas.height, fovYRad: FOV_DEG * DEG, minSplitEdges: MIN_SPLIT_EDGES, maxErrorPx: se.maxErrorPx, errorPerEdge: se.errorPerEdge });
}
// Before the streaming step: move, then hand the camera to the world. The rig's position is in world metres and its
// `origin` follows the render origin.
renderer.onBeforeFrame(() => {
  const now = performance.now();
  // The frame before this one is complete now: its times belong to the flight's report.
  if (!measuring) {
    meter.begin(now);
    if (flight && report && flight.lastMs > 0) recordFrame(report, flight);
  }
  if (pendingFlight && world.settled && !world.busy) {
    pendingFlight = false;
    startFlight();
  }
  // The movie (movie.ts, key M) drives the camera, the hour and the animation time while it plays.
  if (moviePlayer.drive(now)) engine.invalidate();
  else if (flight) {
    const f = flight;
    // Real time, but never more than a tenth of a second per frame: a stalled frame does not make the camera jump.
    if (!f.held && f.lastMs > 0) f.t += Math.min(0.1, (now - f.lastMs) / 1000);
    f.lastMs = now;
    applyFlight(f, f.t);
    if (!f.held && f.t >= flightDuration(f.plan)) stopFlight(true);
    else engine.invalidate();
  } else if (walk.active) {
    if (!scripted && walk.frame(Math.min(0.1, engine.frameSeconds))) engine.invalidate();
    mirrorWalk();
  } else if (!scripted) input.step();
  rideSea();
  const p = rig.position;
  const eye: [number, number, number] = [p[0], p[1], p[2]];
  // The sun stands where the hour puts it over the turning sphere, and what follows its height (light colours,
  // exposure, the direction shadows are cast in) is computed for the place under the camera.
  const sunDir = sphereSunDirection(DAY_OF_YEAR, env.day.time);
  env.observer = { up: SHAPE.directionOf(eye), sunDir };
  world.setFocus(eye);
  rig.origin = [world.origin[0], world.origin[1], world.origin[2]];
  if (walk.active) walk.draw(world.origin);
  if (groups) {
    groups.draw(eye, env.time.time, world.origin);
    // The members walk on: the page draws on while one of them is in reach.
    if (groups.moving > 0) engine.invalidate();
  }
  syncWeather(eye, sunDir);
  syncSea(eye);
  world.setEye(eye);
  world.setTickets(viewerTickets({ eye, altitude: rig.clearance, forward: rig.axes().forward, velocity: rig.velocity, pixelsPerRadian: ticketPixels() }));
}, { early: true });

/** Jumps to `alt` metres above the surface under the camera, looking `pitchDeg` below the horizon. */
function jump(alt: number, pitchDeg: number): void {
  stopFlight(false);
  setWalk(false);
  rig.setState({ position: above(SHAPE.directionOf(rig.position), alt), pitchDeg });
}

/** Average time of a frame of the current view in ms, with the graphics work finished (blocks for the measurement). */
function measureFrame(frames = 30): number {
  measuring = true;
  const ms = renderer.benchmark(rig, frames);
  measuring = false;
  // The frames of the measurement are not frames of the loop.
  meter.previousAt = 0;
  return ms;
}

/** The air's params, or null without the atmosphere. */
const air = engine.atmosphere ? engine.atmosphere.slot.params : null;
/** The air from its tables (false) or with every pixel integrating its own view ray (true), for comparing the two. */
function setAirReference(on: boolean): void {
  if (air) air.reference = on;
}

// --- Keys, panel, URL ------------------------------------------------------------------------------------------------
const hud = document.querySelector<HTMLDivElement>('#hud')!;
const panel = document.querySelector<HTMLPreElement>('#panel')!;
const KEYS: Record<string, () => void> = {
  KeyF: () => (flight ? stopFlight(false) : startFlight()),
  Escape: () => stopFlight(false),
  Digit1: () => jump(topM, 90),
  Digit2: () => jump(DEFAULT_FLIGHT.lowM, DEFAULT_FLIGHT.lowPitchDeg),
  BracketLeft: () => env.day.set((env.day.time + 23.5) % 24),
  BracketRight: () => env.day.set((env.day.time + 0.5) % 24),
  KeyL: () => ((showLevels = !showLevels), applyUniforms()),
  KeyB: () => void (benchMs = measureFrame()),
  KeyR: () => setAirReference(!air?.reference),
  KeyC: () => void (showClouds = cloudsOn && !showClouds),
  KeyK: () => void (showDeck = deck !== null && !showDeck),
  KeyH: () => panel.classList.toggle('hidden'),
  KeyM: () => (setWalk(false), moviePlayer.toggle()),
  KeyG: () => setWalk(!walk.active),
  // While walking (walk-scene.ts): E greets the figure near the start and passes the box, T waves, J reads, X sits.
  KeyE: () => void (walk.active && walk.act('meet')),
  KeyT: () => void (walk.active && walk.act('wave')),
  KeyJ: () => void (walk.active && walk.act('read')),
  KeyX: () => void (walk.active && walk.act('sit')),
  KeyP: () => void (walk.active && walk.setProfile(nextMoveProfile(walk.profile.name))),
};
bindKeys(window, KEYS, { afterKey: () => engine.invalidate() });
// The movie (movie.ts): its places and shots are planned from the seed at the first start. `movie=1` starts it.
const moviePlayer = new MoviePlayer({
  plan: () =>
    planMovie({
      seed,
      radiusM: RADIUS_M,
      topM,
      dayOfYear: DAY_OF_YEAR,
      groundAt: (d) => groundAt(d[0] * RADIUS_M, d[1] * RADIUS_M, d[2] * RADIUS_M),
      floorAt: (d) => floorAt(d[0] * RADIUS_M, d[1] * RADIUS_M, d[2] * RADIUS_M),
      weatherAt: (d, g, t) => (cloudsOn ? planetWeatherAt(seed, d, g, t, forcedCover) : null),
    }),
  apply: (f, velocity) => {
    rig.setState({ position: f.eye });
    rig.lookAt([f.eye[0] + f.look[0] * 1000, f.eye[1] + f.look[1] * 1000, f.eye[2] + f.look[2] * 1000]);
    rig.velocity = velocity;
    engine.setTimeOfDay(((f.hour % 24) + 24) % 24);
    engine.setTime(f.timeS);
  },
  settled: () => world.settled && !world.busy,
  onStart: () => (setWalk(false), stopFlight(false)),
  panels: [hud, panel],
  bars: q.text('bars') !== '0',
});
if (q.text('movie') === '1') moviePlayer.start();
// A hidden page gets no frames: the time it was hidden is not the time of a frame.
document.addEventListener('visibilitychange', () => (meter.previousAt = 0));

const fmt = (v: number, d = 0): string => v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const metres = (m: number): string => (Math.abs(m) < 1000 ? `${fmt(m, 1)} m` : `${fmt(m / 1000, Math.abs(m) < 100_000 ? 2 : 1)} km`);
const mb = (b: number): string => `${fmt(b / MB)} MB`;

/** The one line that is always shown: height, speed, patches, time of a frame, GPU memory. */
function hudText(): string {
  const s = world.stats();
  const speed = Math.hypot(rig.velocity[0], rig.velocity[1], rig.velocity[2]);
  const frame = meter.intervalMs > 0 ? `${meter.intervalMs.toFixed(1)} ms (cpu ${meter.cpuMs.toFixed(1)})` : `cpu ${meter.cpuMs.toFixed(1)} ms`;
  if (walk.active) {
    return [walk.hudText(), `patches ${s.cellsVisible} of ${s.drawn}`, `frame ${frame}`, `GPU ${mb(engine.device.memory().total)}`].join('  ·  ');
  }
  return [
    `height ${metres(aboveSurface(rig.position))}`,
    `speed ${metres(speed)}/s`,
    `patches ${s.cellsVisible} of ${s.drawn}`,
    `frame ${frame}${benchMs > 0 ? `, measured ${benchMs.toFixed(1)} ms` : ''}`,
    `GPU ${mb(engine.device.memory().total)}`,
  ].join('  ·  ');
}

function reportText(r: FlightReport): string {
  const ok = (good: boolean): string => (good ? 'ok' : 'OVER');
  return [
    `flight ${r.finished ? 'finished' : flight ? 'running' : 'stopped'}  ${fmt(r.seconds, 1)} s  ${r.frames} frames`,
    `  frame  ${r.intervalMsMean.toFixed(1)} ms mean, ${r.intervalMsWorst.toFixed(1)} worst between frames; display ${r.refreshMs.toFixed(1)} ms, ${r.framesMissed} frames missed a refresh   cpu ${r.cpuMsMean.toFixed(1)} mean, ${r.cpuMsWorst.toFixed(1)} worst (${r.cpuOverBudget} over ${BUDGET.frameMs} ms)`,
    `  GPU    peak ${fmt(r.gpuMbPeak)} MB of ${BUDGET.gpuMb} MB ${ok(r.gpuMbPeak < BUDGET.gpuMb)}   patches peak ${r.patchesPeak} in view, ${r.cellsPeak} in the cover   holes ${r.holesPeak}`,
    ...(r.landingFrameMs > 0 ? [`  frame at the landing, graphics work finished: ${r.landingFrameMs.toFixed(1)} ms ${ok(r.landingFrameMs < BUDGET.frameMs)}`] : []),
  ].join('\n');
}

/** The clouds and the weather under the eye, for the panel. */
function cloudsText(): string {
  if (!cloudsOn) return 'off (clouds=0)';
  if (!showClouds || !weatherHere) return 'hidden (C shows them)';
  const w = weatherHere;
  const fall = w.rain > 0.005 ? `rain ${fmt(w.rain, 2)}` : w.snow > 0.005 ? `snow ${fmt(w.snow, 2)}` : 'dry';
  const shown = engine.cloudVolume ? `volume ${fmt(engine.cloudVolume.weight * 100)} %, shell beyond` : 'shell only (vol=0)';
  const deckLine = deck ? `\n         deck ${showDeck ? 'shown' : 'away'} (K): cover ${fmt(deck.cover, 2)} in ${fmt(deck.radiusM / 1000, 0)}+${fmt(deck.edgeM / 1000, 0)} km, ${deck.baseM !== undefined && deck.topM !== undefined ? `${fmt(deck.baseM, 0)}–${fmt(deck.topM, 0)} m` : 'in the layer'}` : '';
  return `cover here ${fmt(w.cover, 2)}  ${fall}${forcedCover !== null ? `  (cover=${forcedCover})` : ''}   ${shown}${deckLine}`;
}

function panelText(): string {
  const s = world.stats();
  const r = renderer.lastStats;
  const m = engine.device.memory();
  const [lat, lon] = latLonOf(SHAPE.directionOf(rig.position));
  const st = s.states;
  return [
    `planet  radius ${fmt(RADIUS_M / 1000)} km  seed ${seed}  air ${atmOn ? `${fmt(airHeightM / 1000)} km${air?.reference ? ' (reference)' : ''}` : 'off'}  depth ${renderer.depthMode}  hour ${env.day.time.toFixed(2)} UT`,
    `place   lat ${fmt(lat, 3)}°  lon ${fmt(lon, 3)}°  origin ${fmt(world.origin[0])}, ${fmt(world.origin[1])}, ${fmt(world.origin[2])}`,
    `cells   MESHED ${st.MESHED}  RESIDENT ${st.RESIDENT}  drawn ${s.drawn}/${s.wanted} wanted  holes ${s.holes}  visible ${s.cellsVisible}  behind the horizon ${horizonOn ? s.horizonCulled : 'off'}`,
    `work    in flight ${s.inFlight}  queued ${s.queued}  done ${s.completed}  failed ${s.failed}  evicted ${s.evicted}   ${provider.name}`,
    `memory  budget ${mb(config.memoryBudgetBytes)}${releaseOn ? ' (CPU copies released)' : ''}  cpu ${mb(s.cpuBytes)}  gpu cells ${mb(s.gpuBytes)}  buffers ${mb(m.buffers)}  textures ${mb(m.textures)}  targets ${mb(m.targets)}   detail ${fmt(s.detail * 100)} %   ${s.settled ? 'settled' : 'streaming…'}`,
    `draw    ${r.drawCalls} draws  ${fmt(r.triangles)} tris  shadow ${r.shadowDrawCalls} draws  ${engine.loop.fps ? `${engine.loop.fps.toFixed(0)} fps` : 'idle'}`,
    `clouds  ${cloudsText()}`,
    ...(seaState.nearM > 0 ? [`sea     eye ${seaState.aboveSurfaceM.toFixed(2)} m above the waves, ${seaState.aboveLevelM.toFixed(2)} m above the level`] : []),
    ...(strips ? [`strips  main ${metres(stripEnd(0))} across a cube edge, at the node it branches into ${metres(stripEnd(1))} and ${metres(stripEnd(2))}, width ${STRIP_HALF_WIDTHS.map((w) => fmt(2 * w)).join(' / ')} m   (strip=0 turns them off)`] : []),
    ...(report ? [reportText(report)] : []),
    walk.active
      ? `WASD walk · Shift run · Space jump · drag turn · wheel boom · E greet / pass the box (near the other) · T wave · J read · X sit · H hide · G free camera`
      : `F flight · WASD fly · E/Q up/down · Shift fast · drag look · wheel speed · 1 top · 2 surface · [ ] hour · L levels · B measure · R reference air${cloudsOn ? ' · C clouds' : ''} · H hide · G walk`,
  ].join('\n');
}

/**
 * The URL hash of the current view. `exact` writes the place and the angles to the millimetre and adds the animation
 * time (`time=`), so the hash puts back the very picture (the marks' views).
 */
function viewHash(exact = false): string {
  // Walking: the place of the feet and the following view's heading, pitch and boom.
  const feet = walk.active ? walk.walker.position([0, 0, 0] as Vec3) : null;
  const [lat, lon] = latLonOf(SHAPE.directionOf(feet ?? rig.position));
  const v = walk.active ? { yawDeg: walk.view.heading / DEG, pitchDeg: walk.rig.pitchDeg } : rig.state();
  const walking = walk.active ? `&walk=1&dist=${walk.rig.distance.toFixed(exact ? 3 : 1)}${walk.profile.name !== 'default' ? `&profile=${walk.profile.name}` : ''}` : '';
  const keep = ['flyS', 'top', 'air', 'px', 'cells', 'gpu', 'clouds', 'vol', 'cover', 'deck', 'seaorder', 'split', 'extra', ...(exact ? [] : ['marks'])].filter((k) => q.given(k)).map((k) => `&${k}=${q.text(k)}`).join('');
  const [dp, da, dv, dh] = exact ? [6, 2, 3, 4] : [4, 1, 1, 2];
  return `seed=${seed}&lat=${lat.toFixed(dp)}&lon=${lon.toFixed(dp)}&alt=${aboveSurface(feet ?? rig.position).toFixed(da)}&yaw=${v.yawDeg.toFixed(dv)}&pitch=${v.pitchDeg.toFixed(dv)}&hour=${env.day.time.toFixed(dh)}${exact ? `&time=${env.time.time.toFixed(2)}` : ''}${src !== 'workers' ? `&src=${src}` : ''}${showLevels ? '&levels=1' : ''}${q.given('depth') ? `&depth=${depth}` : ''}${horizonOn ? '' : '&horizon=0'}${atmOn ? (air?.reference ? '&atm=ref' : '') : '&atm=0'}${stripOn ? '' : '&strip=0'}${walking}${keep}`;
}

let lastHash = '';
setInterval(() => {
  hud.textContent = hudText();
  if (!panel.classList.contains('hidden')) panel.textContent = panelText();
  // Once after a finished flight, when the view has loaded again: a frame with the graphics work finished.
  if (report && report.finished && report.landingFrameMs === 0 && !flight && !scripted && world.settled && !world.busy) report.landingFrameMs = measureFrame();
  if (flight || scripted || moviePlayer.active) return;
  const h = viewHash();
  if (h !== lastHash) {
    lastHash = h;
    history.replaceState(null, '', `#${h}`);
  }
}, 250);

// --- Script interface (tools/shot/shot.mjs) --------------------------------------------------------------------------
/** A view of the page's own as `__wh.setView` takes it: a place on the planet, the free rig's angles and more. */
interface ViewSpec extends ScriptView {
  name?: string;
  lat?: number;
  lon?: number;
  /** Metres above the surface. */
  height?: number;
  yawDeg?: number;
  pitchDeg?: number;
  hour?: number;
  /** Animation time in seconds (it moves the clouds); the clock stops there. */
  time?: number;
  levels?: boolean;
  overlay?: boolean;
  /** Direction from the centre of a point to look at (lifted onto the surface); `pitchDeg` then overrides its pitch. */
  toward?: readonly [number, number, number];
  /** The eye rides the moving sea this many metres above its waves, until the camera is moved. */
  onWater?: number;
  /** Walks there: on the ground under the place, facing `toward` (or the view's heading), the view behind at this pitch and boom. */
  walk?: { pitchDeg: number; distance: number };
}
/** A named view of `__wh.presets()`. */
type Preset = ViewSpec & { name: string };
/** The views along the strips: from orbit, over the edge of the cube, along the main line, at its node. */
function stripPresets(): Preset[] {
  if (!strips) return [];
  // The local noon of each place: the line may lie in a winter half of the sphere.
  const at = (line: number, m: number): { lat: number; lon: number; hour: number } => {
    const [lat, lon] = latLonOf(stripPoint(line, m));
    return { lat, lon, hour: (((12 - lon / 15) % 24) + 24) % 24 };
  };
  // The main line crosses the edge of the cube in its middle (strips.ts).
  const edge = stripEnd(0) / 2;
  const end = stripEnd(0);
  return [
    { name: 'strip-orbit', ...at(0, 0.6 * end), height: topM, pitchDeg: 90 },
    { name: 'strip-edge-20km', ...at(0, edge), height: 20_000, toward: stripPoint(0, edge + 2000), pitchDeg: 90 },
    { name: 'strip-edge-levels', ...at(0, edge - 3500), height: 3000, toward: stripPoint(0, edge + 600), levels: true },
    { name: 'strip-900m', ...at(0, 9000), height: 900, toward: stripPoint(0, 10_300) },
    // Looking back along the line, with the sun of the local noon behind the camera.
    { name: 'strip-surface', ...at(0, 30_000), height: 3, toward: stripPoint(0, 29_900), pitchDeg: 8 },
    { name: 'strip-node', ...at(0, end - 40), height: 150, toward: stripPoint(0, end + 1), pitchDeg: 80 },
  ];
}
/**
 * The views of the weather at the animation time `CLOUD_VIEW_TIME_S`, each in the local morning: broken cloud over
 * low land from 8 km and from below, and rain (or snow) under a deck. Found on a fixed lattice of directions.
 */
const CLOUD_VIEW_TIME_S = 600;
function cloudPresets(): Preset[] {
  if (!cloudsOn) return [];
  const N = 1500;
  const golden = Math.PI * (3 - Math.sqrt(5));
  const at = (d: Vec3): { lat: number; lon: number; hour: number; time: number } => {
    const [lat, lon] = latLonOf(d);
    return { lat, lon, hour: (((10 - lon / 15) % 24) + 24) % 24, time: CLOUD_VIEW_TIME_S };
  };
  let broken: Vec3 | null = null;
  let rain: Vec3 | null = null;
  for (let i = 0; i < N && !(broken && rain); i++) {
    const y = 1 - (2 * (i + 0.5)) / N;
    const r = Math.sqrt(1 - y * y);
    const d: Vec3 = [Math.cos(golden * i) * r, y, Math.sin(golden * i) * r];
    // Away from the poles, where the morning sun stands low the whole day.
    if (Math.abs(y) > 0.7) continue;
    const g = groundAt(d[0] * RADIUS_M, d[1] * RADIUS_M, d[2] * RADIUS_M);
    // Low land: the clouds lie 1.5–4 km above the sea, which the mountains reach into.
    if (g < 20 || g > 600) continue;
    const w = planetWeatherAt(seed, d, g, CLOUD_VIEW_TIME_S, forcedCover);
    if (!broken && Math.abs(w.cloudCover - 0.5) < 0.04) broken = d;
    if (!rain && w.precipitation > 0.4) rain = d;
  }
  return [
    ...(broken ? [{ name: 'clouds-8km', ...at(broken), height: 8000, pitchDeg: 30 }, { name: 'clouds-below', ...at(broken), height: 3, pitchDeg: -30 }] : []),
    ...(rain ? [{ name: 'clouds-rain', ...at(rain), height: 3, pitchDeg: 2 }, { name: 'clouds-rain-8km', ...at(rain), height: 8000, pitchDeg: 40 }] : []),
  ];
}
/**
 * The views of the sea (world.ts, `findSeaPlaces`), each at the local late morning: from above over a shallow place,
 * at the moving surface there, 3 m down over its floor 5–10 m deep looking toward the rising floor, 4 m down looking
 * up toward the sun at the surface and its window, and 8 m over a floor 70–120 m deep. `height` is metres above the water.
 */
function seaPresets(): Preset[] {
  const { shallow, deep } = findSeaPlaces(seed);
  const at = (p: { latDeg: number; lonDeg: number }): { lat: number; lon: number; hour: number } => ({ lat: p.latDeg, lon: p.lonDeg, hour: (((11 - p.lonDeg / 15) % 24) + 24) % 24 });
  // A point a little toward the sun from a place, at the hour `at` gives it.
  const towardSun = (p: { latDeg: number; lonDeg: number }): Vec3 => {
    const d = directionAt(p.latDeg, p.lonDeg);
    const s = sphereSunDirection(DAY_OF_YEAR, at(p).hour);
    const k = s[0] * d[0] + s[1] * d[1] + s[2] * d[2];
    const t: Vec3 = [s[0] - d[0] * k, s[1] - d[1] * k, s[2] - d[2] * k];
    const n = Math.hypot(t[0], t[1], t[2]) || 1;
    return [d[0] + (t[0] / n) * 1e-3, d[1] + (t[1] / n) * 1e-3, d[2] + (t[2] / n) * 1e-3];
  };
  return [
    ...(shallow
      ? [
          { name: 'sea-above', ...at(shallow), height: 40, toward: shallow.toward, pitchDeg: 25 },
          { name: 'sea-crossing', ...at(shallow), height: 0, onWater: 0.04, toward: shallow.toward, pitchDeg: 3 },
          { name: 'underwater', ...at(shallow), height: -3, toward: shallow.toward, pitchDeg: 12 },
          { name: 'underwater-up', ...at(shallow), height: -4, toward: towardSun(shallow), pitchDeg: -50 },
        ]
      : []),
    ...(deep ? [{ name: 'underwater-deep', ...at(deep), height: deep.groundM + 8, toward: deep.toward, pitchDeg: 15 }] : []),
  ];
}
/**
 * The views of the low deck of `deck=1` (none without it), at the local late morning: from 4 km above its middle, from
 * 2.5 km over its edge looking across it, from 150 m under it looking up at its base, from 20 km at a slant, and from
 * 110 m over the middle (inside the sea fog of `deck=fog`).
 */
function deckPresets(): Preset[] {
  if (!deckPlace) return [];
  const d = directionAt(deckPlace.latDeg, deckPlace.lonDeg);
  const hour = (((11 - deckPlace.lonDeg / 15) % 24) + 24) % 24;
  // The point `m` metres from the deck's middle toward the north.
  const north = directionAt(deckPlace.latDeg + 90, deckPlace.lonDeg);
  const off = (m: number): Vec3 => {
    const a = m / RADIUS_M;
    return [d[0] * Math.cos(a) + north[0] * Math.sin(a), d[1] * Math.cos(a) + north[1] * Math.sin(a), d[2] * Math.cos(a) + north[2] * Math.sin(a)];
  };
  const place = (m: number): { lat: number; lon: number } => {
    const [lat, lon] = latLonOf(off(m));
    return { lat, lon };
  };
  return [
    { name: 'deck-above', ...place(-6000), hour, height: 4000, toward: d, pitchDeg: 40 },
    { name: 'deck-edge', ...place(24000), hour, height: 2500, toward: d, pitchDeg: 8 },
    { name: 'deck-below', ...place(-2000), hour, height: 150, toward: d, pitchDeg: -25 },
    { name: 'deck-far', ...place(-40000), hour, height: 20000, toward: d, pitchDeg: 35 },
    { name: 'deck-fog', ...place(-150), hour, height: 110, toward: d, pitchDeg: 35 },
  ];
}
/** Puts the camera where a view says. */
function applyView(v: ViewSpec): void {
  setWalk(false);
  const [lat, lon] = latLonOf(SHAPE.directionOf(rig.position));
  rig.setState({ position: above(directionAt(v.lat ?? lat, v.lon ?? lon), v.height ?? aboveSurface(rig.position)), ...(v.yawDeg !== undefined ? { yawDeg: v.yawDeg } : {}), ...(v.pitchDeg !== undefined && !v.toward ? { pitchDeg: v.pitchDeg } : {}) });
  if (v.toward) {
    rig.lookAt(above(v.toward, 0));
    if (v.pitchDeg !== undefined) rig.setState({ pitchDeg: v.pitchDeg });
  }
  if (v.hour !== undefined) engine.setTimeOfDay(v.hour);
  if (v.time !== undefined) engine.setTime(v.time);
  showLevels = v.levels ?? false;
  applyUniforms();
  const p = rig.position;
  seaRide = v.onWater !== undefined ? { aboveM: v.onWater, at: [p[0], p[1], p[2]] } : null;
  if (v.walk) setWalk(true, v.walk.pitchDeg, v.walk.distance);
}
/** The walk's view: the start of a bare `walk=1`, walking. */
function walkPreset(): Preset {
  const w = walkStart();
  return { name: 'walk', lat: w.lat, lon: w.lon, height: 2, hour: w.hour, toward: w.toward, pitchDeg: 0, walk: WALK_START_VIEW };
}
/**
 * The view that shows what `split=shorter` changes (world.ts, `findSplitCrest`): 1.6 m above the lower flank of the
 * crest where the two splits differ most, looking up at it, so the crest is the line against the sky; at the first
 * hour of the page's day when the sun stands 35–55° high behind or beside the eye, so the flank is lit. Open it once
 * with and once without `split=shorter`. Found once, on first use (about a second); none on a world without land.
 */
let splitCrestOf: Preset | null | undefined;
function splitCrestPresets(): Preset[] {
  if (splitCrestOf === undefined) {
    const c = findSplitCrest(seed);
    if (!c) splitCrestOf = null;
    else {
      const d = c.eye;
      const k = c.target[0] * d[0] + c.target[1] * d[1] + c.target[2] * d[2];
      const f = [c.target[0] - d[0] * k, c.target[1] - d[1] * k, c.target[2] - d[2] * k];
      const fl = Math.hypot(f[0]!, f[1]!, f[2]!) || 1;
      const [lat, lon] = latLonOf(d);
      let hour = (((12 - lon / 15) % 24) + 24) % 24;
      let best = Infinity;
      for (let i = 0; i < 96; i++) {
        const h = i / 4;
        const s = sphereSunDirection(DAY_OF_YEAR, h);
        const up = s[0] * d[0] + s[1] * d[1] + s[2] * d[2];
        const elevation = (Math.asin(Math.max(-1, Math.min(1, up))) * 180) / Math.PI;
        if (elevation < 35 || elevation > 55) continue;
        // Toward the crest counts against the hour (the flank would be in its own shade), behind the eye for.
        const ahead = (s[0] * f[0]! + s[1] * f[1]! + s[2] * f[2]!) / fl / Math.max(1e-6, Math.sqrt(1 - up * up));
        const score = (ahead > 0.35 ? 10 : 0) + ahead + Math.abs(elevation - 45) / 100;
        if (score < best) (best = score), (hour = h);
      }
      splitCrestOf = { name: 'split-crest', lat, lon, height: 1.6, toward: c.target, hour };
    }
  }
  return splitCrestOf ? [splitCrestOf] : [];
}
/**
 * Renders frames until the streaming has settled (every wanted cell drawn, nothing in flight), as the engine's `settle`: no program still compiling, one more frame after that (it draws
 * the last uploads and makes the programs they need), and no longer than `timeoutMs` (false then).
 */
const settle = (timeoutMs = 120_000): Promise<boolean> => engine.settle({ until: () => world.settled && !world.busy, timeoutMs });
// `view=<name>`: start in a view of the presets.
const startView = q.given('view') ? (q.text('view') === 'walk' ? walkPreset() : [...stripPresets(), ...cloudPresets(), ...seaPresets(), ...deckPresets(), ...(q.text('view') === 'split-crest' ? splitCrestPresets() : [])].find((v) => v.name === q.text('view'))) : undefined;
if (startView) applyView(startView);
// `walk=1`: walking on the ground under the start place.
// A bare `walk=1` (no lat and lon) starts at `walkStart` with its view unless pitch and dist are given.
if (q.text('walk') === '1') setWalk(true, q.given('pitch') ? num('pitch', 12) : walkBare ? WALK_START_VIEW.pitchDeg : undefined, q.given('dist') ? num('dist', 6) : walkBare ? WALK_START_VIEW.distance : undefined);
// Marks (marks.ts, key N): notes pinned to points of the planet, kept by the dev server's store. Only in the dev server:
// the static build drops this branch and the module with it. The script interface waits for them (`__wh.marks`).
const marksLoaded: Promise<MarkingApi | null> = import.meta.env.DEV
  ? import('./marks.ts').then(({ installMarks }) =>
      installMarks({
        canvas: engine.canvas,
        rig,
        walkView: () => (walk.active ? walk.view : null),
        seed,
        params: { get: q.text, has: q.given },
        endpoint: `${import.meta.env.BASE_URL}__marks`,
        groundAt,
        floorAt,
        free: () => !flight && !moviePlayer.active,
        exactHash: () => viewHash(true),
        hour: () => env.day.time,
        timeS: () => env.time.time,
        gotoHash: (hash) => {
          const h = new URLSearchParams(hash);
          const n = (k: string): number | undefined => (h.has(k) && Number.isFinite(Number(h.get(k))) ? Number(h.get(k)) : undefined);
          stopFlight(false);
          if (moviePlayer.active) moviePlayer.stop();
          applyView({ lat: n('lat'), lon: n('lon'), height: n('alt'), yawDeg: n('yaw'), pitchDeg: n('pitch'), hour: n('hour'), time: n('time') });
          if (h.get('walk') === '1') setWalk(true, n('pitch'), n('dist'));
        },
        renderNow: () => engine.renderNow(),
        invalidate: () => engine.invalidate(),
        onFrame: (f) => renderer.onBeforeFrame(f),
      }),
    )
  : Promise.resolve(null);

/** The script interface (`window.__wh`, the engine's `exposeScriptApi`), made last, once the marks are there. */
function exposeScript(marks: MarkingApi | null): void {
  exposeScriptApi(engine, {
    presets: (): Preset[] =>
      [
        { name: 'planet-surface', lat: startLat, lon: startLon, height: DEFAULT_FLIGHT.lowM, pitchDeg: DEFAULT_FLIGHT.lowPitchDeg },
        { name: 'planet-low', lat: startLat, lon: startLon, height: 900, pitchDeg: 12 },
        { name: 'planet-limb', lat: startLat, lon: startLon, height: 20_000, pitchDeg: 28 },
        { name: 'planet-whole', lat: startLat, lon: startLon, height: topM, pitchDeg: 90 },
        ...stripPresets(),
        ...cloudPresets(),
        ...seaPresets(),
        ...deckPresets(),
        walkPreset(),
        ...splitCrestPresets(),
      ],
    applyView: (v) => {
      scripted = true;
      stopFlight(false);
      applyView(v as ViewSpec);
      panel.classList.toggle('hidden', !(v as ViewSpec).overlay);
      return true;
    },
    viewFields: () => ({ height: aboveSurface(rig.position) }),
    settled: () => world.settled && !world.busy,
    hash: viewHash,
    stats: () => ({ seed, streaming: world.stats(), provider: provider.name, frame: { cpuMs: meter.cpuMs, intervalMs: meter.intervalMs } }),
    marks,
    commands: {
      settled: {
        run: async (timeoutMs?: number): Promise<boolean> => {
          const ok = await settle(timeoutMs);
          hud.textContent = hudText();
          panel.textContent = panelText();
          return ok;
        },
        description: 'Renders until every wanted cell of the view is drawn, nothing is in flight and no program is compiling (the line and the panel then show its numbers); resolves true when settled, false after timeoutMs.',
        args: 'timeoutMs = 120000',
      },
      // The frames of a measurement stay out of the flight's frame times: the page's own measurement.
      measureFrame: { run: measureFrame, description: 'Milliseconds of one frame of the current view with the graphics work finished, averaged over the frames (kept out of the flight report). Blocks.', args: 'frames = 30' },
      benchmark: { run: measureFrame, description: 'The same as measureFrame.', args: 'frames = 30' },
      setWalk: {
        run: (on: boolean, pitchDeg?: number, distance?: number): void => (setWalk(on, pitchDeg, distance), engine.renderNow()),
        description: 'The walk mode (key G): on drops to the ground under the camera, pitchDeg and distance set the view; off back to the free camera.',
        args: 'on, pitchDeg?, distance?',
      },
      walkFor: {
        run: (seconds: number, forward = 1, right = 0, run = false, dt = 1 / 60): void => {
          scripted = true;
          if (!walk.active) setWalk(true);
          walk.drive(seconds, forward, right, run, dt);
          engine.renderNow();
        },
        description: "Walks for seconds in fixed frames of dt with the given controls (forward and right −1 to 1 in the view's frame), as the keys would, then draws. The clock does not walk the body while a script drives it.",
        args: 'seconds, forward = 1, right = 0, run = false, dt = 1/60',
      },
      walkAct: {
        run: (name: 'wave' | 'greet' | 'give' | 'read' | 'sit'): string => {
          scripted = true;
          if (!walk.active) setWalk(true);
          const r = name === 'greet' ? walk.act('meet') : walk.act(name);
          engine.renderNow();
          return r;
        },
        description: "An act of the walker as its key would ask for it (starts walking if needed): 'wave' (T), 'greet' (E the first time), 'give' (E later), 'read' (J), 'sit' (X). Returns what came of it; walkFor plays it.",
        args: 'name',
      },
      walkState: { run: () => walk.report(), description: "The walker and its view: feet, height above the drawn ground, recharts, the boom, the cost of the ground; acts: the acts' state." },
      walkProfile: {
        run: (name?: string): string => {
          if (name !== undefined) walk.setProfile(moveProfile(name));
          engine.renderNow();
          return walk.profile.name;
        },
        description: "The walker's movement profile ('default', 'heavy', 'light'); with a name, switches to it first. Returns the name.",
        args: 'name?',
      },
      solidsNear: {
        run: (radius = 10) => ({
          ...walk.solidsNear(radius, walk.active ? undefined : [rig.position[0], rig.position[1], rig.position[2]]),
          indexed: solids.solidCount,
          cells: solids.cellCount,
          inChart: walk.feed?.count ?? 0,
        }),
        description: "The plants and rocks within radius metres of the walker's feet (of the camera when not walking), nearest first, with the index's totals and the solids in the walker's current chart.",
        args: 'radius = 10',
      },
      overlay: { run: panelText, description: 'The text of the panel.' },
      hud: { run: hudText, description: 'The text of the line at the top.' },
      flightSeconds: { run: (): number => flightDuration({ ...DEFAULT_FLIGHT, highM: topM, climbS }), description: 'Seconds of the flight from start to landing.' },
      startFlight: { run: (): void => void startFlight(), description: 'Starts the flight by the clock (key F).' },
      stopFlight: { run: (): void => stopFlight(false), description: 'Stops the flight.' },
      setFlight: {
        run: (t: number): void => {
          scripted = true;
          // A flight in progress keeps its plan and its start (the clock stops); without one the flight starts where the
          // camera stands.
          const f = flight ?? startFlight(true);
          f.held = true;
          f.t = Math.max(0, t);
          engine.renderNow();
        },
        description: 'Holds the flight at t seconds and draws (a flight in progress keeps its plan; without one it starts where the camera stands).',
        args: 't',
      },
      flightReport: { run: (): FlightReport | null => (report ? { ...report } : null), description: 'The report of the last flight: frame times, the refresh interval, the frame at the landing; null before one.' },
      setAirReference: { run: (on: boolean): void => (setAirReference(on), engine.renderNow()), description: 'The air in the reference quality (true) or from its tables (false); draws.', args: 'on' },
      setClouds: { run: (on: boolean): void => ((showClouds = cloudsOn && on), engine.renderNow()), description: 'Shows (true) or hides (false) the clouds, as key C; nothing without them (clouds=0).', args: 'on' },
      deck: { run: () => (deck ? { ...deck, shown: showDeck, lat: deckPlace!.latDeg, lon: deckPlace!.lonDeg } : null), description: 'The low deck of deck=1 and whether it is shown; null without it.' },
      setDeck: { run: (on: boolean): void => ((showDeck = deck !== null && on), engine.renderNow()), description: 'Shows (true) or takes away (false) the deck, as key K; nothing without deck=1.', args: 'on' },
      weather: { run: () => ({ frame: { ...env.weather }, here: weatherHere ? { ...weatherHere } : null }), description: "The frame's weather (faded with height) and the weather under the eye before the fades." },
      movieLength: { run: (): number => moviePlayer.seconds, description: 'Seconds of one pass of the movie (movie.ts).' },
      movieShots: { run: () => moviePlayer.plan.shots.map((s) => ({ key: s.key, seconds: s.seconds, lat: s.place[0], lon: s.place[1] })), description: 'The shots of the movie: key, seconds and place.' },
      startMovie: { run: (t = 0): void => moviePlayer.start(t), description: 'Plays the movie by the clock from t seconds (key M).', args: 't = 0' },
      stopMovie: { run: (): void => moviePlayer.stop(), description: 'Stops the movie.' },
      movieFrame: {
        run: async (t: number, warm = 32): Promise<{ shot: string; u: number; dark: number; settled: boolean }> => {
          scripted = true;
          const f = moviePlayer.hold(t);
          const ok = await settle();
          for (let i = 0; i < warm; i++) engine.renderNow();
          return { shot: moviePlayer.plan.shots[f.shot]!.key, u: f.u, dark: f.dark, settled: ok };
        },
        description: 'The frame of the movie at t for a capture: camera, hour and animation time set and held, rendered until the streaming settled and warm more frames (the clouds average over frames). Resolves with the shot, the time into it, the share of black of the fades and whether it settled.',
        args: 't, warm = 32',
      },
    },
  });
}
void marksLoaded
  .catch((e: unknown) => {
    console.error(e);
    return null;
  })
  .then(exposeScript);
engine.start();
