// A 3D scene drawn as pixel art on Wallhammer Web: few drawn pixels, each over a whole number of the screen's, shown in
// a short list of colours with an ordered dither. A hull runs down a winding river under a chase camera.
//
// URL hash: #k=4&palette=0&dither=0.4&pitch=52&fov=38&speed=16&turn=0&snap=1&yawstep=2&samples=0&bloom=1&auto=1 (README.md)

import { PixelBudget, definePalette, pixelSizeAt, pixelSizeSteps } from 'wallhammer-web/core';
import { FollowRig } from 'wallhammer-web/camera';
import { bindPixelSize, pageParams } from 'wallhammer-web/platform';
import { InstanceSetLayer, PalettePass, PieceLayer, StandingSetLayer, instanceSet, pushInstance, vertexLitMaterial, writeInstance } from 'wallhammer-web/render';
import type { FixedLight, InstanceSet, Material } from 'wallhammer-web/render';
import { createEngine } from 'wallhammer-web/runtime';
import { exposeScriptApi } from 'wallhammer-web/tools';
import { LOOP_M, middleSlope, middleX } from './course.ts';
import { LAYOUT, bankPieces, hullMesh, standing, standingMeshes, waterPieces } from './scene.ts';
import { PixelSnap } from './snap.ts';
import { Wake, waterMaterial } from './water.ts';

const q = pageParams({ k: 4, palette: true, dither: 0.4, pitch: 52, fov: 38, speed: 16, turn: true, snap: false, yawstep: 0, samples: 0, bloom: false, auto: false, seed: 7 });
const { seed, speed } = q.values;
const canvas = document.querySelector<HTMLCanvasElement>('#view')!;

/** The colours of the picture: water, foam, sand, grass, wood, stone and the hull's. */
const COLORS = [
  '#16283c', '#1f4a78', '#29699a', '#4498b0', '#6fc0cc', '#eaf6ee',
  '#e6c880', '#c29a58', '#93c048', '#6c9a38', '#47762f', '#2c5530', '#1b3a2a',
  '#8a6038', '#59402c', '#33291f', '#a7b0b4', '#737f88', '#4d5a66',
  '#e2513a', '#a32f2c', '#e6ddc4', '#f0b838',
];

// --- Engine and view ---------------------------------------------------------------------------------------------------
const rig = new FollowRig(
  { fovYDeg: q.values.fov, nearM: 1, farM: 400, minDistanceM: 10, maxDistanceM: 120, maxPitchDeg: 85, pivotHeightM: 0, followLagS: 0, headingLagS: 1.6, headingPauseS: 0 },
  { state: { pitchDeg: q.values.pitch, distance: 32 / Math.tan((q.values.fov * Math.PI) / 360) } },
);
const engine = createEngine<FollowRig>({
  canvas,
  view: rig,
  palette: definePalette({ sky: '#6fc0cc' }),
  renderer: {
    samples: (q.values.samples === 4 ? 4 : q.values.samples === 2 ? 2 : 0),
    shadows: { kind: 'off' },
    bloom: q.values.bloom ? { strength: 0.8, threshold: 0.85, knee: 0.1 } : false,
    ...(q.values.palette ? { present: (device) => new PalettePass(device, { colors: COLORS, dither: q.values.dither }) } : {}),
  },
  environment: { mode: 'day', site: { latitudeDeg: 50, longitudeDeg: 0, dayOfYear: 170, utcOffsetHours: 0 }, hour: 13, animate: false },
  contextRecovery: true,
});
const { renderer } = engine;
renderer.bounds = { min: [-140, -2, -LOOP_M - 200], max: [140, 24, 200] };

// --- Pixels ------------------------------------------------------------------------------------------------------------
const pixels = bindPixelSize(canvas, { pixelSize: Math.max(1, Math.round(q.values.k)), onRatio: (ratio) => engine.setMaxPixelRatio(ratio) });
/** `auto=1`: larger pixels while frames come late, never an uneven size. */
const ladder = (): PixelBudget => new PixelBudget({ steps: pixelSizeSteps(devicePixelRatio, [pixels.pixelSize, pixels.pixelSize + 1, pixels.pixelSize + 2]) });
const budget = q.values.auto ? ladder() : null;

// --- Scene -------------------------------------------------------------------------------------------------------------
const light: FixedLight = { toSun: [-0.55, 0.75, 0.3], sun: [0.52, 0.5, 0.42], sky: [0.62, 0.64, 0.68], ground: [0.4, 0.44, 0.56] };
const ground = renderer.material(vertexLitMaterial({ name: 'banks', layout: LAYOUT, light, castShadows: false }));
const banks = new PieceLayer({ name: 'banks', material: ground });
for (const p of bankPieces(seed)) banks.add({ mesh: renderer.createMesh(p.data, ground), min: p.min, max: p.max });
engine.add(banks);

const copies: Material = renderer.material(vertexLitMaterial({ name: 'copies', layout: LAYOUT, light, instanced: true, castShadows: false, albedo: '(v_color.g > 0.99 ? v_extra.rgb : v_color.rgb)' }));
const meshes = standingMeshes();
const sets: Record<'fir' | 'round' | 'stone', InstanceSet> = { fir: instanceSet(meshes.fir, 600), round: instanceSet(meshes.round, 600), stone: instanceSet(meshes.stone, 200) };
const TINTS = { fir: [0.2, 0.38, 0.24], round: [0.4, 0.58, 0.22], stone: [0.62, 0.66, 0.68] } as const;
for (const t of standing(seed)) {
  const [c, n] = [Math.cos(t.turn) * t.scale, Math.sin(t.turn) * t.scale];
  const [r, g, b] = TINTS[t.kind];
  const k = 0.82 + t.shade * 0.36;
  pushInstance(sets[t.kind], [c, 0, -n, 0, t.scale, 0, n, 0, c, t.at[0], t.at[1], t.at[2]], r * k, g * k, b * k, 0);
}
const stand = new StandingSetLayer(renderer, { name: 'standing', material: copies, chunkM: 32 });
for (const set of Object.values(sets)) stand.add(set);
engine.add(stand);

const waterLook = waterMaterial(renderer);
const water = new PieceLayer({ name: 'water', material: waterLook, uniforms: { u_clock: { float: 0 } } });
for (const p of waterPieces()) water.add({ mesh: renderer.createMesh(p.data, waterLook), min: p.min, max: p.max });
engine.add(water);
const wake = new Wake(renderer, 1.6);
engine.add(wake.layer);

const hulls = new InstanceSetLayer(renderer, { name: 'hull', material: copies });
const hull = instanceSet(hullMesh(), 1, { name: 'hull' });
hulls.add(hull);
hull.count = 1;
engine.add(hulls);

// --- Motion ------------------------------------------------------------------------------------------------------------
/** Metres along the river, the hull's place and heading (0: along −z, positive to the left), seconds run. */
const at = { s: 0, x: 0, z: 0, heading: 0, bank: 0, clock: 0 };
/** The hull does not follow the middle: it swings from side to side as one that is steered. */
const lineX = (s: number): number => middleX(s) + 4.5 * Math.sin((s / LOOP_M) * 2 * Math.PI * 8);
const lineSlope = (s: number): number => middleSlope(s) + 4.5 * ((2 * Math.PI * 8) / LOOP_M) * Math.cos((s / LOOP_M) * 2 * Math.PI * 8);

const snap = q.values.snap ? new PixelSnap(rig, q.values.yawstep) : null;

function place(seconds: number): void {
  snap?.release();
  const slope = lineSlope(at.s);
  at.s += (speed * seconds) / Math.hypot(1, slope);
  let shift = 0;
  if (at.s >= LOOP_M) {
    // Once round: everything that remembers a place goes back by a loop with the hull.
    at.s -= LOOP_M;
    shift = LOOP_M;
    rig.pivot[2] += LOOP_M;
    snap?.moved(LOOP_M);
  }
  at.x = lineX(at.s);
  at.z = -at.s;
  const heading = -Math.atan(lineSlope(at.s));
  const turning = seconds > 0 ? (heading - at.heading) / seconds : 0;
  at.bank += (Math.max(-0.35, Math.min(0.35, turning * 0.45)) - at.bank) * Math.min(1, seconds * 5);
  at.heading = heading;
  at.clock += seconds;
  const [c, n] = [Math.cos(heading), Math.sin(heading)];
  rig.follow(at.x - n * 7, 0, at.z - c * 7);
  if (q.values.turn) rig.followHeading((heading * 180) / Math.PI);
  rig.update(seconds);
  wake.clock = at.clock;
  wake.push(at.x + n * 2.2, at.z + c * 2.2, c, -n, shift);
  (water.uniforms.u_clock as { float: number }).float = at.clock;
}

/** Writes the hull's record: banked into the turn, bow a little up, shifted with a camera held on the pixel grid. */
function drawHull(): void {
  const [c, n] = [Math.cos(at.heading), Math.sin(at.heading)];
  const [cb, sb] = [Math.cos(at.bank), Math.sin(at.bank)];
  const lift = 0.07;
  const d = snap ? snap.shift : [0, 0, 0];
  const bob = 0.05 * Math.sin(at.clock * 5);
  // Columns: the hull's right, up and stern in the world.
  writeInstance(hull, 0, [c * cb, sb, -n * cb, -c * sb, cb, n * sb, n, -lift, c, at.x + d[0]!, 0.15 + bob + d[1]!, at.z + d[2]!], 1, 1, 1, 0);
  hull.dirty = true;
}

let running = true;
place(0);
rig.yawDeg = q.values.turn ? (at.heading * 180) / Math.PI : 0;
rig.snap();
engine.animateWhile(() => running);
engine.onInput(() => {
  if (running) place(Math.min(engine.frameSeconds, 0.1));
  if (budget?.frame(engine.frameSeconds)) pixels.set(pixelSizeAt(devicePixelRatio, budget.ratio));
});
engine.onExtract(() => {
  snap?.hold();
  drawHull();
});

exposeScriptApi(engine, {
  stats: () => ({
    canvas: [canvas.width, canvas.height],
    pixelSize: pixels.pixelSize,
    evenPixels: canvas.width * pixels.pixelSize === Math.round(canvas.getBoundingClientRect().width * devicePixelRatio) && canvas.height * pixels.pixelSize === Math.round(canvas.getBoundingClientRect().height * devicePixelRatio),
    colors: renderer.presentPass instanceof PalettePass ? renderer.presentPass.count : 0,
    copies: stand.drawnInstances,
    at: at.s,
  }),
  commands: {
    run: { run: (on: boolean) => ((running = on), engine.invalidate()), description: 'Lets the hull run or holds it.', args: 'on' },
    advance: {
      run: (seconds: number, step = 1 / 60) => {
        running = false;
        for (let left = seconds; left > 1e-9; left -= step) place(Math.min(step, left));
        engine.renderNow();
      },
      description: 'Holds the hull, moves it on by a time in even steps and draws.',
      args: 'seconds, step?',
    },
    pixelSize: { run: (k: number) => pixels.set(k), description: 'Device pixels a drawn pixel covers.', args: 'k' },
  },
});
engine.start();
