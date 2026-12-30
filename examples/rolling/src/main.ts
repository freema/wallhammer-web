// A sphere on a table on Wallhammer Web: `RollingBody` over a `CollisionWorld` with a height function, rails, posts and
// a box that slides; stepped light (`toonMaterial`) and outlines (`InkPass`) under an orthographic view that fits the
// whole table. Press anywhere, pull back and let go; a second finger takes the pull back.
//
// URL hash: #fingerprint=0&launch=2,-6&steps=90 (README.md)

import type { Vec3 } from 'wallhammer-web/base';
import { mat34Identity } from 'wallhammer-web/base';
import { SteppedOrthoRig } from 'wallhammer-web/camera';
import { definePalette } from 'wallhammer-web/core';
import { bindCameraInput, liveText, pageParams } from 'wallhammer-web/platform';
import type { PointerPlace } from 'wallhammer-web/platform';
import { BlobShadowLayer, InkPass, InstanceSetLayer, MeshLayer, instanceSet, toonMaterial, writeInstance } from 'wallhammer-web/render';
import type { BlobShadow } from 'wallhammer-web/render';
import { createEngine } from 'wallhammer-web/runtime';
import { exposeScriptApi } from 'wallhammer-web/tools';
import { CollisionWorld, RollingBody } from 'wallhammer-web/world';
import { fixedRun } from './fixed-run.ts';
import { HALF_X, HALF_Z, LAYOUT, POSTS, POST_Y, RADIUS_M, RAILS, SLIDER, START, TAG_NAMES, baseTagAt, dotMesh, heightAt, resistanceAt, slideAt, sliderMesh, sphereMesh, tableMesh } from './table.ts';

const q = pageParams({ fingerprint: true, launch: '', steps: 0 });
const canvas = document.querySelector<HTMLCanvasElement>('#view')!;

// --- Engine and view ---------------------------------------------------------------------------------------------------
const PITCH_DEG = 58;
const view = new SteppedOrthoRig({ yawDeg: 0, pitchDegByZoom: [PITCH_DEG], pxPerMeterByZoom: [30] }, { zoomRange: [4, 400] });
const pixelRatio = Math.min(devicePixelRatio || 1, 2);
const engine = createEngine<SteppedOrthoRig>({
  canvas,
  view,
  palette: definePalette({ room: '#2f4858' }),
  background: 'room',
  maxPixelRatio: 2,
  renderer: {
    samples: 4,
    shadows: { softnessM: 0.03 },
    present: (device) => new InkPass(device, { strength: 0.8, thickness: 1.5 * pixelRatio, color: '#2a2030', grain: 0.15 }),
  },
  // The light turns with the view, so it falls the same way across a table shown upright or lying.
  environment: { mode: 'studio', studio: { sunElevationDeg: 38, sunAzimuthFromViewDeg: 66 }, weather: { cloudCover: 0 } },
});
const { renderer } = engine;
// Tight bounds: the thresholds of the outlines are shares of the depth range.
renderer.bounds = { min: [-HALF_X - 0.3, -0.6, -HALF_Z - 0.3], max: [HALF_X + 0.3, 1, HALF_Z + 0.3] };

const corners: Vec3[] = [];
for (const x of [-HALF_X - 0.3, HALF_X + 0.3]) for (const z of [-HALF_Z - 0.3, HALF_Z + 0.3]) for (const y of [-0.6, 0.4]) corners.push([x, y, z]);
view.cover = { left: 0, top: 64, right: 0, bottom: 0 };
let fitted = '';
/** The whole table in the canvas, turned a quarter where it is larger so. */
function fit(): void {
  const size = `${view.width}x${view.height}@${view.dpr}`;
  if (size === fitted) return;
  fitted = size;
  const [upright, lying] = [0, 1].map((r) => (view.setRotation(r), view.fitPoints(corners, { marginPx: 10 }))) as [ReturnType<typeof view.fitPoints>, ReturnType<typeof view.fitPoints>];
  const best = lying.pxPerMeter > upright.pxPerMeter ? lying : upright;
  view.setRotation(best === lying ? 1 : 0);
  // One level at the fitted scale and one place for the centre: neither a pinch nor a drag moves the table.
  view.setSetup({ yawDeg: 0, pitchDegByZoom: [PITCH_DEG], pxPerMeterByZoom: [best.pxPerMeter] });
  view.bounds = { minX: -99, maxX: 99, minZ: -99, maxZ: 99 };
  view.lookAt(best.at, best);
  view.bounds = { minX: view.centerX, maxX: view.centerX, minZ: view.centerZ, maxZ: view.centerZ };
}

// --- World and sphere --------------------------------------------------------------------------------------------------
const world = new CollisionWorld({ heightAt, baseTagAt });
for (const r of RAILS) world.addBox({ ...r, tag: 2 });
for (const p of POSTS) world.addCylinder(p.x, p.z, p.radius, -0.6, POST_Y, { tag: 2 });
const slider = { ...SLIDER, x: slideAt(0) };
const sliderId = world.addBox({ ...slider, tag: 2 });
const body = new RollingBody(world, { radiusM: RADIUS_M, resistanceAt });
body.setDown(START.x, START.z);

const hooks = {
  // The box is where the step count says, so the same launches give the same run whatever the frame rate.
  beforeStep(): void {
    const x = slideAt(body.steps + 1);
    world.setSolidVelocity(sliderId, (x - slider.x) / body.stepSeconds, 0, 0);
    slider.x = x;
    world.setBox(sliderId, slider);
  },
};
/** Exactly `n` steps, whatever the clock. */
function stepBy(n: number): void {
  for (let i = 0; i < n; i++) {
    hooks.beforeStep();
    body.step();
  }
}

// --- Drawing -----------------------------------------------------------------------------------------------------------
const look = { layout: LAYOUT, steps: 3, receive: 'soft', shadowTint: '#7f8fc0', lightTint: '#fff6e0' } as const;
const table = renderer.material(toonMaterial({ name: 'table', ...look }));
engine.add(new MeshLayer({ mesh: renderer.createMesh(tableMesh(), table), material: table }));
const blobs = new BlobShadowLayer(renderer, { capacity: 1, show: 'always' });
engine.add(blobs);
const movers = new InstanceSetLayer(renderer, { material: renderer.material(toonMaterial({ name: 'movers', ...look, instanced: true })) });
const DOTS = 9;
const sets = {
  slider: instanceSet(sliderMesh(), 1, { name: 'slider' }),
  sphere: instanceSet(sphereMesh(RADIUS_M), 1, { name: 'sphere' }),
  dots: instanceSet(dotMesh(), DOTS, { name: 'dots', castShadow: false }),
};
for (const set of Object.values(sets)) movers.add(set);
engine.add(movers);
sets.slider.count = sets.sphere.count = 1;
const pose = mat34Identity();
const place = mat34Identity();
const blob: BlobShadow = { position: [0, 0, 0], normal: [0, 1, 0], radiusM: RADIUS_M * 1.25, strength: 0.4, moving: true };

function draw(): void {
  const alpha = held ? 1 : body.alpha;
  body.renderMatrix(pose, alpha);
  writeInstance(sets.sphere, 0, pose);
  sets.sphere.dirty = true;
  place[9] = slideAt(Math.max(0, body.steps - 1 + alpha));
  place[10] = 0;
  place[11] = SLIDER.z;
  writeInstance(sets.slider, 0, place);
  sets.slider.dirty = true;
  const [x, y, z] = [pose[9]!, pose[10]!, pose[11]!];
  const ground = heightAt(x, z);
  blob.position = [x, ground, z];
  blob.normal = [heightAt(x - 0.05, z) - heightAt(x + 0.05, z), 0.1, heightAt(x, z - 0.05) - heightAt(x, z + 0.05)];
  blob.heightM = Math.max(0, y - ground - RADIUS_M);
  blobs.set([blob]);
  // The aiming line: more dots, further out, the harder the launch.
  const speed = Math.sqrt(aim[0] * aim[0] + aim[1] * aim[1]);
  const n = Math.ceil((speed / MAX_SPEED) * DOTS);
  for (let i = 0; i < n; i++) {
    const d = (0.5 + i * 0.45) / speed;
    [place[9], place[11]] = [x + aim[0] * d, z + aim[1] * d];
    place[10] = heightAt(place[9]!, place[11]!) + 0.12;
    writeInstance(sets.dots, i, place);
  }
  sets.dots.count = n;
  sets.dots.dirty = true;
}

// --- Pull back and let go ----------------------------------------------------------------------------------------------
const MAX_SPEED = 9;
const SPEED_PER_M = 2;
/** The launch the pull stands for, m/s along x and z. */
const aim: [number, number] = [0, 0];
let from: Vec3 = [0, 0, 0];
const stop = bindCameraInput(canvas, view, {
  twoFingers: true,
  keyTarget: null,
  tool: {
    start(at) {
      if (!body.resting) return false;
      from = view.groundAt(at.px, at.py);
      return true;
    },
    move: pull,
    end(at, tap) {
      pull(at);
      if (!tap && body.resting && (aim[0] !== 0 || aim[1] !== 0)) body.launch(aim[0], 0, aim[1]);
      aim.fill(0);
    },
    cancel: () => void aim.fill(0),
  },
});
addEventListener('pagehide', stop);
function pull(at: PointerPlace): void {
  const to = view.groundAt(at.px, at.py);
  const [dx, dz] = [(from[0] - to[0]) * SPEED_PER_M, (from[2] - to[2]) * SPEED_PER_M];
  const l = Math.sqrt(dx * dx + dz * dz);
  const k = l > MAX_SPEED ? MAX_SPEED / l : 1;
  [aim[0], aim[1]] = [dx * k, dz * k];
}

// --- Readout and frame -------------------------------------------------------------------------------------------------
let print = 'off';
if (q.values.fingerprint) {
  print = fixedRun().fingerprint;
  console.log(`rolling fingerprint: ${print}`);
}
const hudText = (): string =>
  `${body.speed.toFixed(2)} m/s, ${body.resting ? 'resting: pull back, let go' : 'rolling'}\nground ${body.groundTag} (${TAG_NAMES[body.groundTag] ?? '?'})\nfingerprint ${print}`;
const showHud = liveText(document.querySelector<HTMLElement>('#hud')!);

/** The steps stand still (a picture at a fixed step). */
let held = q.given('steps');
const [vx, vz] = q.values.launch.split(',').map(Number);
if (Number.isFinite(vx) && Number.isFinite(vz)) body.launch(vx!, 0, vz!);
if (held) stepBy(q.values.steps);

engine.animateWhile(() => !held);
engine.onInput(() => {
  if (held) return;
  body.advance(engine.frameSeconds, hooks);
  const p = body.position;
  // Over a rail: back to the start.
  if (Math.abs(p[0]!) > HALF_X + 1 || Math.abs(p[2]!) > HALF_Z + 1) body.setDown(START.x, START.z);
});
engine.onExtract(() => {
  fit();
  draw();
  showHud(hudText());
});

const state = () => ({ position: [...body.position], velocity: [...body.velocity], speed: body.speed, resting: body.resting, grounded: body.grounded, groundTag: body.groundTag, steps: body.steps, slider: slider.x });
exposeScriptApi(engine, {
  stats: () => ({ fingerprint: print, ...state() }),
  commands: {
    hud: { run: hudText, description: 'The text of the readout.' },
    state: { run: state, description: 'The sphere and the sliding box after the last step.' },
    hold: { run: (on: boolean) => ((held = on), engine.renderNow()), description: 'Holds the steps, or lets them run again.', args: 'on' },
    launch: { run: (x: number, z: number, steps = 0) => (body.launch(x, 0, z), stepBy(steps), engine.renderNow()), description: 'Launches the sphere, m/s, and takes a number of steps at once.', args: 'vx, vz, steps?' },
    putDown: { run: (x: number, z: number) => (body.setDown(x, z), engine.renderNow()), description: 'Puts the sphere down at (x, z).', args: 'x, z' },
    step: { run: (n: number) => (stepBy(n), engine.renderNow()), description: 'Takes a number of steps at once.', args: 'n' },
    screenOf: { run: (x: number, y: number, z: number) => view.project([x, y, z]).map((v) => v / view.dpr), description: 'Where a world point lies on the canvas, CSS pixels.', args: 'x, y, z' },
  },
});
engine.start();
