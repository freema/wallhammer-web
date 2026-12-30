import { definePalette } from 'wallhammer-web/core';
import { normalize, smoothstep } from 'wallhammer-web/base';
import { PerspectiveOrbitRig, blendOrbitState } from 'wallhammer-web/camera';
import type { OrbitState } from 'wallhammer-web/camera';
import { InkPass } from 'wallhammer-web/render';
import { createEngine } from 'wallhammer-web/runtime';
import { exposeScriptApi } from 'wallhammer-web/tools';
import { ground } from './island.ts';
import { clock, defaults, eye, inkPass, layers, lens, look } from './render.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('view');
const narrow = () => Math.min(2.1, Math.max(1, (1.24 * canvas.clientHeight) / canvas.clientWidth));
const shots: (OrbitState & { name: string })[] = [
  { name: 'Harbour', target: [0, 12, 4], yawDeg: 14, pitchDeg: 10, distance: 108 },
  { name: 'Market steps', target: [0, 6.6, 17], yawDeg: -6, pitchDeg: -4, distance: 27 },
  { name: 'Windmill', target: [-29, 16, -4], yawDeg: -16, pitchDeg: 13, distance: 46 },
  { name: 'Bell tower', target: [0, 23, -12], yawDeg: 142, pitchDeg: 13, distance: 64 },
  { name: 'Lighthouse', target: [30, 13, 14], yawDeg: 68, pitchDeg: 14, distance: 55 },
  { name: 'Island', target: [0, 6, 0], yawDeg: -25, pitchDeg: 46, distance: 136 },
];
const hash = new URLSearchParams(location.hash.slice(1));
let current = Math.max(
  0,
  shots.findIndex((s) => s.name.toLowerCase() === hash.get('view')),
);
const preset = (i: number) => ({ ...shots[i]!, distance: shots[i]!.distance * (i === 0 || i === 5 ? narrow() : Math.sqrt(narrow())) });
const fov = 40;
const rig = new PerspectiveOrbitRig(
  {
    fovYDeg: fov,
    minPitchDeg: -6,
    maxPitchDeg: 81,
    minDistanceM: 5,
    maxDistanceM: 290,
    groundAt: (x, z) => {
      // Lift an orbit over the roof rows, leaving the central flight of steps open.
      const lane = Math.abs(x) < 2 || Math.abs(x) > 26 || z > 20.7 || z < -16.7;
      const roof = lane ? 0 : 13 + 4 * Math.floor((20.7 - z) / 10);
      const tower = Math.hypot(x, z + 13) < 3.9 ? 39 : 0;
      const mill = Math.hypot(x + 34, z + 6.5) < 3.6 ? 24 : 0;
      const beacon = Math.hypot(x - 35, z - 14) < 3 ? 25 : 0;
      return Math.max(ground(x, z), roof, tower, mill, beacon);
    },
    minEyeHeightM: 1.7,
  },
  { state: preset(current) },
);

const requestedDepth = hash.get('depth');
const depth = requestedDepth === 'reversed' || requestedDepth === 'logarithmic' ? requestedDepth : 'standard';
const engine = createEngine({
  canvas,
  view: rig,
  palette: definePalette({ sky: '#8ac8ec' }),
  renderer: { depth, samples: 4, present: inkPass, shadows: { mapSizePx: 2048, distanceM: 220, softnessM: 0.12 } },
  maxPixelRatio: 1.6,
  environment: { mode: 'fixed', weather: { cloudCover: 0 } },
  bounds: { min: [-320, -40, -320], max: [320, 54, 320] },
  contextRecovery: true,
});
for (const layer of layers(engine.renderer)) engine.add(layer);

const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
let playing = !reduceMotion;
let flight: { from: OrbitState; to: OrbitState; time: number } | null = null;
let adjusted = false;
function caption(): void {
  $('caption').textContent = shots[current]!.name;
  $('ticks').replaceChildren(
    ...shots.map((_, i) => {
      const dot = document.createElement('i');
      if (i === current) dot.className = 'chosen';
      return dot;
    }),
  );
}
function visit(i: number): void {
  current = (i + shots.length) % shots.length;
  const to = preset(current);
  adjusted = false;
  if (reduceMotion) rig.setState(to);
  else flight = { from: rig.state(), to, time: 0 };
  caption();
  engine.invalidate();
}
caption();
$('prev').onclick = () => visit(current - 1);
$('next').onclick = () => visit(current + 1);
$('home').onclick = () => visit(0);
$('caption').onclick = () => visit(current);
window.addEventListener('resize', () => {
  if (!adjusted && !flight) rig.setState(preset(current));
});

// One pointer orbits, two zoom. Capture keeps a gesture on the canvas when it crosses a button.
const pointers = new Map<number, [number, number]>();
function interrupt(): void {
  flight = null;
  adjusted = true;
  engine.invalidate();
}
canvas.onpointerdown = (e) => {
  interrupt();
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, [e.clientX, e.clientY]);
};
canvas.onpointermove = (e) => {
  const old = pointers.get(e.pointerId);
  if (!old) return;
  const other = [...pointers].find(([id]) => id !== e.pointerId)?.[1];
  if (!other) rig.orbitPixels((e.clientX - old[0]) * rig.dpr, (e.clientY - old[1]) * rig.dpr);
  else {
    const span = (x: number, y: number) => Math.max(4, Math.hypot(x - other[0], y - other[1]));
    rig.zoomBy(span(...old) / span(e.clientX, e.clientY));
  }
  pointers.set(e.pointerId, [e.clientX, e.clientY]);
  engine.invalidate();
};
canvas.onlostpointercapture = (e) => pointers.delete(e.pointerId);
canvas.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault();
    interrupt();
    rig.zoomBy(Math.exp(Math.max(-0.4, Math.min(0.4, e.deltaY * 0.0016))));
  },
  { passive: false },
);

function light(): void {
  const d = look.dusk;
  engine.env.setFixedLight(normalize([-0.68 - d * 0.58, 0.93 - d * 0.66, 0.49 - d * 0.32]));
  $('sun').setAttribute('aria-pressed', String(d > 0.5));
  engine.invalidate();
}
function motion(): void {
  $('motion').setAttribute('aria-pressed', String(!playing));
  $('motion').title = playing ? 'Pause animation' : 'Play animation';
  $('motion').setAttribute('aria-label', $('motion').title);
  engine.invalidate();
}
function updateInk(): void {
  const pass = engine.renderer.presentPass;
  if (pass instanceof InkPass) pass.set({ strength: look.ink, grain: look.grain });
}
function controls(): void {
  updateInk();
  for (const k of Object.keys(defaults) as (keyof typeof defaults)[]) {
    const slider = $<HTMLInputElement>(k);
    slider.value = String(look[k] * 100);
    slider.oninput = () => {
      look[k] = slider.valueAsNumber / 100;
      if (k === 'dusk') light();
      if (k === 'ink' || k === 'grain') updateInk();
      engine.invalidate();
    };
  }
  light();
  motion();
}
if (hash.get('dusk') === '1') look.dusk = 1;
controls();
$('sun').onclick = () => {
  look.dusk = look.dusk > 0.5 ? 0 : 1;
  controls();
};
$('reset').onclick = () => {
  Object.assign(look, defaults);
  controls();
};
$('motion').onclick = () => {
  playing = !playing;
  motion();
};
function panel(open: boolean): void {
  $('panel').hidden = !open;
  $('tune').setAttribute('aria-expanded', String(open));
}
$('tune').onclick = () => panel(!!$('panel').hidden);
$('close').onclick = () => panel(false);
canvas.addEventListener('pointerdown', () => panel(false));
function hide(): void {
  $('ui').hidden = !$('ui').hidden;
}
if (hash.get('ui') === '0') hide();
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    panel(false);
    $('ui').hidden = false;
  }
  if (e.target instanceof HTMLInputElement || e.altKey || e.ctrlKey || e.metaKey) return;
  if (e.key === 'ArrowRight') visit(current + 1);
  if (e.key === 'ArrowLeft') visit(current - 1);
  if (e.key === 'h') hide();
  if (e.key === 'r') visit(current);
  if (e.key === ' ' && !(e.target instanceof HTMLButtonElement)) {
    e.preventDefault();
    $('motion').click();
  }
});

engine.animateWhile(() => playing || !!flight);
const pose = rig.state();
engine.onInput(() => {
  const dt = Math.min(engine.frameSeconds, 0.08);
  if (playing) clock.float += dt;
  if (flight) {
    flight.time += dt;
    const t = smoothstep(0, 1.48, flight.time);
    blendOrbitState(flight.from, flight.to, t, pose);
    pose.pitchDeg += 19 * Math.sin(Math.PI * t);
    rig.setState(pose);
    if (t === 1) flight = null;
  }
});
engine.onExtract(() => {
  rig.eye(eye);
  lens[1] = Math.tan((fov * Math.PI) / 360);
  lens[0] = (lens[1] * rig.width) / rig.height;
});
exposeScriptApi(engine, {
  presets: () => shots.map((_, i) => preset(i)),
  applyView(v) {
    flight = null;
    const index = shots.findIndex((shot) => shot.name === v.name);
    if (index >= 0) {
      current = index;
      caption();
    }
  },
  stats: () => ({ ...look, seconds: clock.float, depthMode: engine.renderer.depthMode }),
  commands: {
    setTime: {
      run: (s: number) => {
        playing = false;
        clock.float = s;
        motion();
        engine.renderNow();
      },
      description: 'Hold the scene at a time in seconds.',
      args: 's',
    },
  },
});
engine.start();
