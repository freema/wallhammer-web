// A map in the hand on Wallhammer Web: an orthographic view moved with fingers, a tool that shares the pointer with it,
// surfaces lit at their vertices, thousands of standing copies culled by chunks, labels pinned to places.
//
// URL hash: #seed=7&receive=sharp&lit=pixel&cull=0&shadows=cascades (README.md)

import { definePalette } from 'wallhammer-web/core';
import type { RGB, Vec3 } from 'wallhammer-web/base';
import { SteppedOrthoRig } from 'wallhammer-web/camera';
import { rand } from 'wallhammer-web/gen-core';
import { FloatingTexts, PinnedLabels, bindCameraInput, pageParams } from 'wallhammer-web/platform';
import type { PinnedLabel, PointerPlace } from 'wallhammer-web/platform';
import { InkPass, InstanceSetLayer, MeshLayer, PieceLayer, StandingSetLayer, instanceSet, litMaterial, pushInstance, toonMaterial, vertexLitMaterial, writeInstance } from 'wallhammer-web/render';
import type { FixedLight, InstanceSet, Material, VertexLitMaterialOptions } from 'wallhammer-web/render';
import { createEngine, heightPick } from 'wallhammer-web/runtime';
import { exposeScriptApi } from 'wallhammer-web/tools';
import { LAYOUT, SEA_Y, SIZE_M, boatMesh, groundPieces, land, seaMesh, standingMeshes } from './scene.ts';

const q = pageParams({ seed: 7, receive: 'sharp', lit: 'vertex', cull: true, shadows: 'single' });
const byId = (id: string): HTMLElement => document.getElementById(id)!;
const stage = byId('stage');
const seed = q.values.seed;

// --- Engine and view ---------------------------------------------------------------------------------------------------
const phone = matchMedia('(pointer: coarse)').matches;
const view = new SteppedOrthoRig({ yawDeg: 45, pitchDegByZoom: [48, 42, 36], pxPerMeterByZoom: [1.5, 4, 11] }, { zoomRange: [0.8, 22] });
const engine = createEngine<SteppedOrthoRig>({
  canvas: document.querySelector<HTMLCanvasElement>('#view')!,
  view,
  palette: definePalette({ sea: '#6fa3b8' }),
  background: [0.1, 0.27, 0.36],
  maxPixelRatio: 2,
  renderer: {
    samples: phone ? 0 : 4,
    shadows: q.values.shadows === 'cascades' ? { mode: 'cascades' } : { softnessM: 0.6 },
    present: q.values.lit === 'toon' ? (device) => new InkPass(device, { strength: 0.46, grain: 0.22 }) : undefined,
  },
  environment: { mode: 'day', site: { latitudeDeg: 50, longitudeDeg: 0, dayOfYear: 170, utcOffsetHours: 0 }, hour: 15.5, weather: { cloudCover: 0 } },
});
const { renderer } = engine;
engine.env.day.pause();
const island = land(seed);
const middle = SIZE_M / 2;
view.bounds = { minX: 0, maxX: SIZE_M, minZ: 0, maxZ: SIZE_M };
view.setState({ zoom: 1, center: { x: middle, z: middle } });
renderer.bounds = { min: [-900, -8, -900], max: [SIZE_M + 900, island.maxY + 10, SIZE_M + 900] };

// --- Scene -------------------------------------------------------------------------------------------------------------
const receive = q.values.receive as NonNullable<VertexLitMaterialOptions['receive']>;
/** `lit=fixed`: a drawn look with a sun of its own. It writes display colours, and the meshes' are linear. */
const drawn: FixedLight = { toSun: [-0.4, 0.8, 0.45], sun: [0.5, 0.46, 0.36], sky: [0.6, 0.63, 0.7], ground: [0.45, 0.47, 0.55] };
const surface = ({ pixel, ...o }: { name: string; albedo?: string; instanced?: boolean; castShadows?: boolean; pixel?: string }): Material => {
  if (q.values.lit === 'pixel') return renderer.material(litMaterial({ layout: LAYOUT, ...o }));
  if (q.values.lit === 'toon') {
    // The map stores linear colours. The stepped material works in display space.
    return renderer.material(toonMaterial({
      layout: LAYOUT, ...o, albedo: `pow(${o.albedo ?? 'v_color.rgb'}, vec3(0.45))`, pixel,
      receive: receive === 'vertex' ? 'soft' : receive, shadowTint: '#8497b2', lightTint: '#fff3d4',
    }));
  }
  if (q.values.lit === 'fixed') return renderer.material(vertexLitMaterial({ layout: LAYOUT, ...o, light: drawn, albedo: `pow(${o.albedo ?? 'v_color.rgb'}, vec3(0.45))`, pixel }));
  return renderer.material(vertexLitMaterial({ layout: LAYOUT, receive, ...o }));
};
const groundMaterial = surface({ name: 'ground' });
const ground = new PieceLayer({ material: groundMaterial });
for (const p of groundPieces(seed, island)) ground.add({ mesh: renderer.createMesh(p.data, groundMaterial), min: p.min, max: p.max });
engine.add(ground);
const seaMaterial = surface({ name: 'sea', castShadows: false, pixel: 'col += 0.12 * step(0.985, sin(v_world.z * 0.6 + 2.0 * sin(v_world.x * 0.07 + u_time.x * 0.4)));' });
engine.add(new MeshLayer({ mesh: renderer.createMesh(seaMesh(), seaMaterial), material: seaMaterial }));

/** What is white in a mesh takes the record's tint, the rest keeps its colour. */
const copies = surface({ name: 'copies', instanced: true, albedo: '(v_color.g > 0.99 ? v_extra.rgb : v_color.rgb)' });
const meshes = standingMeshes();
const sets = { fir: instanceSet(meshes.fir, 6000, { name: 'fir' }), round: instanceSet(meshes.round, 6000, { name: 'round' }), stone: instanceSet(meshes.stone, 2000, { name: 'stone' }) };
function put(set: InstanceSet, x: number, z: number, key: number, tint: RGB): void {
  const s = 0.75 + rand(seed, key, 4) * 0.6;
  const a = rand(seed, key, 5) * 2 * Math.PI;
  const [c, n] = [Math.cos(a) * s, Math.sin(a) * s];
  const k = 0.85 + rand(seed, key, 6) * 0.3;
  pushInstance(set, [c, 0, -n, 0, s, 0, n, 0, c, x, island.heightAt(x, z), z], tint[0] * k, tint[1] * k, tint[2] * k, key);
}
for (let i = 0; i < 16000; i++) {
  const x = rand(seed, i, 1) * SIZE_M;
  const z = rand(seed, i, 2) * SIZE_M;
  const h = island.heightAt(x, z);
  const wood = Math.sin(x * 0.03 + seed) + Math.cos(z * 0.027);
  if (h < 2 || (h < 24 && wood < -0.5 && i % 8 !== 0)) continue;
  if (h > 22 || i % 17 === 0) put(sets.stone, x, z, i, [0.4, 0.39, 0.37]);
  else if (h > 13 || i % 5 === 0) put(sets.fir, x, z, i, [0.09, 0.22, 0.12]);
  else put(sets.round, x, z, i, [0.2, 0.34, 0.09]);
}
const standing = q.values.cull ? new StandingSetLayer(renderer, { material: copies, chunkM: 40 }) : new InstanceSetLayer(renderer, { material: copies, shadowCasters: 'static' });
for (const set of Object.values(sets)) standing.add(set);
engine.add(standing);

/** The boat goes round the island; it moves, so it has a dynamic layer of its own. */
const boats = new InstanceSetLayer(renderer, { material: copies });
const boat = instanceSet(boatMesh(), 1, { name: 'boat' });
boats.add(boat);
engine.add(boats);
boat.count = 1;
const boatAt: Vec3 = [0, 4, 0];
let boatTime = 0;
function sail(seconds: number): void {
  boatTime += seconds;
  const a = boatTime * 0.02;
  const r = middle * 1.02;
  boatAt[0] = middle + Math.cos(a) * r;
  boatAt[2] = middle + Math.sin(a) * r;
  writeInstance(boat, 0, [-Math.sin(a), 0, Math.cos(a), 0, 1, 0, -Math.cos(a), 0, -Math.sin(a), boatAt[0], SEA_Y, boatAt[2]]);
  boat.dirty = true;
}
sail(0);

// --- Page: labels, floating texts, the sheet ---------------------------------------------------------------------------
const labels = new PinnedLabels({ stage, view, pointer: 'pass', max: 14 });
const floats = new FloatingTexts({ stage, view });
const sheet = byId('sheet');
const NAMES = ['Alder', 'Bracken', 'Cairn', 'Dune', 'Elder', 'Fern', 'Gorse', 'Heath', 'Ivy', 'Juniper', 'Knoll', 'Linden', 'Moss', 'Nettle', 'Oak', 'Pine'];
function open(name: string, at: Vec3): void {
  byId('name').textContent = name;
  byId('about').textContent = `${Math.round(at[1])} m above the sea.`;
  sheet.hidden = false;
  view.cover = { left: 0, top: 72, right: 0, bottom: sheet.offsetHeight };
  view.flyTo(at, { pxPerMeter: Math.max(view.pxPerMeter, 6) });
  engine.invalidate();
}
function close(): void {
  sheet.hidden = true;
  view.cover = { left: 0, top: 72, right: 0, bottom: 0 };
  engine.invalidate();
}
close();
NAMES.forEach((name, i) => {
  // The highest of a few places near a ring: on land, apart from one another.
  let best: Vec3 = [middle, -9, middle];
  for (let k = 0; k < 6; k++) {
    const a = ((i + rand(seed, i, k, 1) * 0.5) / NAMES.length) * 2 * Math.PI * 3;
    const r = middle * (0.15 + 0.55 * rand(seed, i, k, 2));
    const x = middle + Math.cos(a) * r;
    const z = middle + Math.sin(a) * r;
    if (island.heightAt(x, z) > best[1]) best = [x, island.heightAt(x, z), z];
  }
  const at: Vec3 = [best[0], best[1] + 8, best[2]];
  labels.add({ at, text: name, priority: NAMES.length - i, onPress: () => open(name, best) });
});
const boatLabel: PinnedLabel = labels.add({ at: boatAt, text: 'Boat', priority: 99, className: 'moving', offset: [0, -30], onPress: () => follow(true) });

// --- Fingers -----------------------------------------------------------------------------------------------------------
const pick = heightPick((x, z) => Math.max(island.heightAt(x, z), SEA_Y), { topM: island.maxY });
/** The ground under a pointer. The ray starts far enough back to be above every hill. */
function groundUnder(at: PointerPlace): Vec3 | null {
  const back = (view.height / 2 / view.scale + island.maxY) / Math.sin(view.pitchRad);
  return pick(view.screenRay(at.px, at.py, back), view.pixelGrowth)?.world ?? null;
}
let planting = false;
/** Records of the stroke under way: taken back when a second finger makes it a pinch. */
let strokeFrom = 0;
let lastX = 0;
let lastZ = 0;
let planted = 0;
function plant(at: PointerPlace, first: boolean): void {
  const p = groundUnder(at);
  if (!p || p[1] < 1 || sets.round.count >= sets.round.capacity) return;
  if (!first && Math.hypot(p[0] - lastX, p[2] - lastZ) < 5) return;
  [lastX, lastZ] = [p[0], p[2]];
  put(sets.round, p[0], p[2], 100000 + planted++, [0.42, 0.5, 0.1]);
  floats.show([p[0], p[1] + 6, p[2]], `+${sets.round.count - strokeFrom}`, { key: 'planted' });
  engine.invalidate();
}
const stop = bindCameraInput(document.querySelector<HTMLCanvasElement>('#view')!, view, {
  twoFingers: true,
  zoom: 'smooth',
  fling: true,
  turn: 'glide',
  onChange: () => engine.invalidate(),
  onTap: (at) => {
    if (!labels.press(at.x, at.y)) close();
  },
  tool: {
    start(at) {
      if (!planting) return false;
      strokeFrom = sets.round.count;
      plant(at, true);
      return true;
    },
    move: (at) => plant(at, false),
    cancel() {
      sets.round.count = strokeFrom;
      sets.round.dirty = true;
      engine.invalidate();
    },
  },
});
addEventListener('pagehide', stop);

function follow(on: boolean): void {
  if (on) view.follow(() => boatAt);
  else view.hold();
  engine.invalidate();
}
byId('plant').addEventListener('click', (e) => (e.currentTarget as HTMLElement).setAttribute('aria-pressed', String((planting = !planting))));
byId('turn').addEventListener('click', () => {
  view.turnBy(1);
  engine.invalidate();
});
byId('follow').addEventListener('click', () => follow(!view.following));
byId('close').addEventListener('click', close);

// --- Frame -------------------------------------------------------------------------------------------------------------
// The boat always sails; a map where nothing moves would rest: `() => view.moving || floats.moving`.
let sailing = true;
engine.animateWhile(() => sailing || view.moving || floats.moving);
engine.onInput(() => {
  if (sailing) sail(Math.min(engine.frameSeconds, 0.1));
  view.advance(Math.min(engine.frameSeconds, 0.1));
});
engine.onExtract(() => {
  labels.update();
  floats.update(engine.frameSeconds);
  const pressed = String(view.following);
  if (byId('follow').getAttribute('aria-pressed') !== pressed) byId('follow').setAttribute('aria-pressed', pressed);
});

exposeScriptApi(engine, {
  stats: () => ({
    copies: Object.values(sets).reduce((n, s) => n + s.count, 0),
    drawn: standing instanceof StandingSetLayer ? standing.drawnInstances : null,
    chunks: standing instanceof StandingSetLayer ? standing.chunks : null,
    uploads: standing instanceof StandingSetLayer ? standing.uploads : null,
    planted: sets.round.count,
    labels: labels.labels.filter((l) => l.shown).map((l) => l.text),
    boat: boatLabel.shown,
  }),
  commands: {
    sail: { run: (on: boolean) => ((sailing = on), engine.invalidate()), description: 'Lets the boat sail or lie still.', args: 'on' },
    look: { run: () => ({ ...view.state(), pxPerMeter: view.pxPerMeter, yawRad: view.yawRad, moving: view.moving, following: view.following }), description: 'Where the view stands.' },
    screenOf: { run: (x: number, y: number, z: number) => view.project([x, y, z]).map((v) => v / view.dpr), description: 'Where a world point lies on the canvas, CSS pixels.', args: 'x, y, z' },
    groundAt: { run: (x: number, y: number) => view.groundAt(x * view.dpr, y * view.dpr), description: 'The ground at sea level under a point of the canvas, CSS pixels.', args: 'x, y' },
  },
});
engine.start();
