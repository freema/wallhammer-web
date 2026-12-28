// Cases of the camera controls told apart by fingers (`bindCameraInput`) and of the motion the stepped rig owns: zoom
// around a point, gliding turns, flights, following, the cover at the edges, the key.

import { ballInVolume, boxInVolume } from '../../packages/wallhammer-web/src/base/index.ts';
import { PerspectiveOrbitRig, SteppedOrthoRig } from '../../packages/wallhammer-web/src/camera/index.ts';
import { bindCameraInput } from '../../packages/wallhammer-web/src/platform/index.ts';
import type { CameraInputOptions, PointerTool, ToolGesture, ViewControl } from '../../packages/wallhammer-web/src/platform/index.ts';
import type { Vec3 } from '../../packages/wallhammer-web/src/base/index.ts';
import { Stand, onPage } from './page-stand.ts';
import type { Result } from './page-stand.ts';

const rig = (dpr = 2): SteppedOrthoRig => {
  const v = new SteppedOrthoRig({ yawDeg: 22.5, pitchDegByZoom: [30, 35, 45], pxPerMeterByZoom: [4, 8, 16] }, { zoomRange: [3, 40] });
  v.width = 800;
  v.height = 1200;
  v.dpr = dpr;
  v.bounds = { minX: -500, maxX: 500, minZ: -500, maxZ: 500 };
  v.setState({ zoom: 1, center: { x: 10, z: -20 } });
  return v;
};
const far = (a: readonly number[], b: readonly number[]): number => Math.hypot(...a.map((x, i) => x - b[i]!));

/** Binds the controls to a stand-in canvas and gives a hand to touch it with. */
function hand(page: Stand, view: ViewControl, options: Partial<CameraInputOptions>) {
  const canvas = new Stand();
  const changes: string[] = [];
  const stop = bindCameraInput(canvas as unknown as HTMLCanvasElement, view, { onChange: (k) => changes.push(k), keyTarget: page as unknown as Window, ...options });
  let t = 0;
  const send = (type: string) => (id: number, x: number, y: number, ms = 16, more: Record<string, unknown> = {}): void => {
    t += ms;
    canvas.fire(type, { pointerId: id, clientX: x, clientY: y, timeStamp: t, ...more });
  };
  return { canvas, changes, stop, down: send('pointerdown'), move: send('pointermove'), up: send('pointerup'), cancel: send('pointercancel'), wheel: (e: Record<string, unknown>) => canvas.fire('wheel', { deltaMode: 0, ctrlKey: false, ...e }) };
}

export const MAP_INPUT_CASES: [string, () => Result][] = [
  [
    'camera-input-default',
    () =>
      onPage({}, (page) => {
        // Without the new options: a drag pans from its first pixel, the wheel steps around the centre.
        const calls: string[] = [];
        const view: ViewControl = { dpr: 2, zoom: 1, rotation: 0, panPixels: (x, y) => calls.push(`pan ${x} ${y}`), setZoom: (...a) => calls.push(`zoom ${a.join(' ')}`), setRotation: (r) => calls.push(`turn ${r}`) };
        const h = hand(page, view, {});
        h.down(1, 100, 100);
        h.move(1, 101, 100);
        h.up(1, 101, 100);
        h.move(1, 140, 100);
        h.wheel({ deltaY: 50, clientX: 0, clientY: 0 });
        h.wheel({ deltaY: 50, clientX: 0, clientY: 0 });
        h.stop();
        h.down(1, 100, 100);
        h.move(1, 150, 100);
        const got = calls.join(', ');
        // An app with keys of its own, that draws all the time.
        const quiet = hand(page, view, { keyTarget: null, onChange: undefined });
        page.fire('keydown', { key: 'q' });
        quiet.wheel({ deltaY: -80, clientX: 0, clientY: 0 });
        if (calls.slice(2).join() !== 'zoom 2') return { ok: false, detail: `without keys: ${calls.slice(2).join()}` };
        return { ok: got === 'pan 2 0, zoom 0' && h.changes.join() === 'pan,step', detail: `${got}; nothing after it was detached` };
      }),
  ],
  [
    'camera-input-pinch',
    () =>
      onPage({}, (page) => {
        const v = rig();
        const h = hand(page, v, { twoFingers: true, zoom: 'smooth' });
        const under = (x: number, y: number): Vec3 => v.groundAt(x * v.dpr, y * v.dpr);
        h.down(1, 100, 200);
        h.down(2, 200, 200);
        const a = under(100, 200);
        const b = under(200, 200);
        // Apart along the line between them and across the canvas: both fingers keep their ground (the pitch, which
        // follows the zoom, is the same for points on one line of the screen).
        for (let i = 1; i <= 20; i++) {
          h.move(1, 100 - i * 2, 200 + i * 3);
          h.move(2, 200 + i * 3, 200 + i * 3);
        }
        const off = Math.max(far(under(60, 260), a), far(under(260, 260), b)) * v.scale;
        const zoomed = v.pxPerMeter / 8;
        const touch = h.canvas.style.touchAction;
        // One finger lifts: the other goes on panning, without a leap.
        h.up(2, 260, 260);
        const c = under(60, 260);
        h.move(1, 90, 300);
        const on = far(under(90, 300), c) * v.scale;
        h.up(1, 90, 300);
        h.stop();
        return {
          ok: off < 0.01 && on < 0.01 && Math.abs(zoomed - 2) < 0.01 && touch === 'none' && h.canvas.style.touchAction === undefined,
          detail: `the ground stays under both fingers (off by ${off.toFixed(4)} px at ×${zoomed.toFixed(2)}) and under the one that stays down`,
        };
      }),
  ],
  [
    'camera-input-wheel',
    () =>
      onPage({}, (page) => {
        const v = rig();
        const h = hand(page, v, { zoom: 'smooth' });
        const before = v.groundAt(600, 300);
        for (let i = 0; i < 3; i++) h.wheel({ deltaY: -100, clientX: 300, clientY: 150 });
        const wheel = v.pxPerMeter / 8;
        for (let i = 0; i < 10; i++) h.wheel({ deltaY: -4, ctrlKey: true, clientX: 300, clientY: 150 });
        const pinch = v.pxPerMeter / 8 / wheel;
        const off = far(v.groundAt(600, 300), before) * v.scale;
        for (let i = 0; i < 100; i++) h.wheel({ deltaY: -3, deltaMode: 1, clientX: 300, clientY: 150 });
        const max = v.pxPerMeter;
        // Stepping around the pointer.
        const s = rig();
        const hs = hand(page, s, { zoom: 'step-at-pointer' });
        const p = s.groundAt(600, 300);
        hs.wheel({ deltaY: -100, clientX: 300, clientY: 150 });
        const stepped = far(s.groundAt(600, 300), p) * s.scale;
        return {
          ok: Math.abs(wheel - 1.2 ** 3) < 1e-9 && Math.abs(pinch - Math.exp(0.4)) < 1e-9 && off < 0.01 && max === 40 && s.zoom === 2 && s.pxPerMeter === 16 && stepped < 0.01,
          detail: `wheel ×${wheel.toFixed(3)}, trackpad pinch ×${pinch.toFixed(3)}, the pointer's ground off by ${off.toFixed(4)} px, held at ${max} px/m; a step around the pointer off by ${stepped.toFixed(4)} px`,
        };
      }),
  ],
  [
    'camera-input-tap',
    () =>
      onPage({}, (page) => {
        const v = rig();
        const taps: string[] = [];
        const h = hand(page, v, { twoFingers: true, onTap: (p) => taps.push(`${p.x},${p.y}/${p.px},${p.py}`) });
        const c0 = v.centerX;
        // A shaky finger is a tap and does not move the view.
        h.down(1, 50, 60);
        h.move(1, 55, 63);
        h.up(1, 55, 63, 100);
        const quiet = v.centerX === c0;
        // Too long; too far (starts to pan, by what lies beyond the slop only); two fingers; a mouse's other button.
        h.down(1, 50, 60);
        h.up(1, 50, 60, 400);
        h.down(1, 50, 60);
        h.move(1, 59, 60);
        const waited = v.centerX === c0;
        h.move(1, 62, 60);
        h.move(1, 82, 60);
        const moved = v.centerX !== c0;
        h.up(1, 82, 60);
        h.down(1, 50, 60);
        h.down(2, 90, 60);
        h.up(2, 90, 60);
        h.up(1, 50, 60);
        h.down(1, 50, 60, 16, { pointerType: 'mouse', button: 2 });
        h.up(1, 50, 60, 16, { pointerType: 'mouse', button: 2 });
        // A mouse is steadier: five pixels are a drag.
        h.down(1, 50, 60, 16, { pointerType: 'mouse' });
        h.move(1, 55, 60, 16, { pointerType: 'mouse' });
        h.up(1, 55, 60, 16, { pointerType: 'mouse' });
        return { ok: quiet && waited && moved && taps.join(' ') === '55,63/110,126', detail: `one tap of seven presses: ${taps.join(' ')}` };
      }),
  ],
  [
    'camera-input-tool',
    () =>
      onPage({}, (page) => {
        const v = rig();
        const log: string[] = [];
        let take = true;
        let now: ToolGesture | null = null;
        const tool: PointerTool = {
          start: (p, g) => (log.push(`start ${p.x}`), (now = g), take),
          move: (p) => void log.push(`move ${p.x}`),
          end: (p, tap) => void log.push(`end ${p.x}${tap ? ' tap' : ''}`),
          cancel: () => void log.push('cancel'),
        };
        const taps: number[] = [];
        const h = hand(page, v, { twoFingers: true, zoom: 'smooth', tool, onTap: (p) => void taps.push(p.x) });
        const c = (): string => `${v.centerX.toFixed(3)} ${v.centerZ.toFixed(3)}`;
        const c0 = c();
        // One finger draws, the camera stays.
        h.down(1, 10, 10);
        h.move(1, 40, 10);
        h.up(1, 40, 10);
        h.down(1, 10, 10);
        h.up(1, 10, 10);
        const drew = c() === c0;
        // The second finger takes the drawing back and moves the camera.
        h.down(1, 10, 10);
        h.down(2, 90, 10);
        h.move(1, 30, 30);
        h.up(1, 30, 30);
        h.up(2, 90, 10);
        const pinched = c() !== c0;
        // The secondary button is the camera's.
        const c1 = c();
        h.down(1, 10, 10, 16, { pointerType: 'mouse', button: 2 });
        h.move(1, 40, 10, 16, { pointerType: 'mouse', button: 2 });
        h.up(1, 40, 10);
        const right = c() !== c1;
        // A press the tool leaves is the camera's (a tap too), until the tool claims it; a released one pans on.
        take = false;
        h.down(1, 11, 10);
        h.up(1, 11, 10);
        h.down(1, 12, 10);
        now!.claim();
        h.move(1, 60, 10);
        const c2 = c();
        const holder = now!.holder;
        now!.release();
        h.move(1, 90, 10);
        const released = c() !== c2 && holder === 'tool';
        h.up(1, 90, 10);
        const want = 'start 10, move 40, end 40, start 10, end 10 tap, start 10, cancel, start 11, start 12, move 60';
        return { ok: log.join(', ') === want && drew && pinched && right && released && taps.join() === '11' && now!.holder === 'none', detail: log.join(', ') };
      }),
  ],
  [
    'camera-input-fling',
    () =>
      onPage({}, (page) => {
        const v = rig();
        const h = hand(page, v, { fling: true, twoFingers: true });
        h.down(1, 100, 100);
        for (let i = 1; i <= 6; i++) h.move(1, 100 + i * 10, 100);
        h.up(1, 160, 100, 8);
        const start = v.groundAt(0, 0);
        let frames = 0;
        while (v.moving && frames++ < 1000) v.advance(1 / 60);
        const ran = (far(v.groundAt(0, 0), start) * v.scale) / v.dpr;
        // 625 px/s dying at 6 per second runs 104 px; it stops at 20 px/s, 3 px short.
        h.down(1, 100, 100);
        for (let i = 1; i <= 6; i++) h.move(1, 100 + i * 10, 100);
        h.up(1, 160, 100, 200);
        return { ok: Math.abs(ran - 101) < 2 && !v.moving, detail: `runs out over ${ran.toFixed(1)} CSS px in ${frames} frames; a finger that rested first does not flick` };
      }),
  ],
  [
    'ortho-rig-turn',
    () => {
      const v = rig();
      v.cover = { left: 0, top: 0, right: 0, bottom: 240 };
      const [mx, my] = v.freeCenter();
      const middle = v.groundAt(mx, my);
      const yaw0 = v.yawRad;
      const keys = new Set([v.key()]);
      v.turnBy(1);
      let worst = 0;
      let frames = 0;
      while (v.moving && frames++ < 200) {
        v.advance(1 / 60);
        worst = Math.max(worst, far(v.groundAt(mx, my), middle) * v.scale);
        keys.add(v.key());
      }
      const turned = v.yawRad - yaw0;
      // A place above the ground, off the middle.
      const roof: Vec3 = [20, 12, -30];
      const at = v.project(roof);
      v.turnBy(-2, { about: roof });
      for (let i = 0; i < 40; i++) {
        v.advance(1 / 60);
        worst = Math.max(worst, far(v.project(roof), at) - 1);
      }
      const ok = Math.abs(turned - Math.PI / 2) < 1e-12 && worst < 0.01 && keys.size === frames + 1 && v.rotation === 3 && !v.moving;
      return { ok, detail: `a quarter turn in ${frames} frames, ${keys.size} keys; the middle of the free part off by ${worst.toFixed(4)} px at worst` };
    },
  ],
  [
    'ortho-rig-flight',
    () => {
      const goal: Vec3 = [120, 5, 60];
      const run = (hz: number): { v: SteppedOrthoRig; half: number } => {
        const v = rig();
        v.cover = { left: 100, top: 0, right: 0, bottom: 200 };
        v.flyTo(goal, { pxPerMeter: 20 });
        for (let i = 0; i < hz / 4; i++) v.advance(1 / hz);
        const half = v.centerX;
        for (let i = 0; i < hz * 4 && v.moving; i++) v.advance(1 / hz);
        return { v, half };
      };
      const a = run(120);
      const b = run(60);
      // It keeps its place through a turn although it stands above `refHeight`.
      a.v.turnBy(1);
      for (let i = 0; i < 60; i++) a.v.advance(1 / 60);
      const [px, py] = a.v.project(goal);
      const [mx, my] = a.v.freeCenter();
      const off = Math.hypot(px - mx, py - my);
      const same = Math.abs(a.half - b.half);
      // Following trails by speed / rate and ends with a pan; a flight at the bounds ends too.
      const v = rig();
      const p: Vec3 = [0, 0, 0];
      v.follow(() => p, { rate: 5 });
      for (let i = 0; i < 600; i++) {
        p[0] += 10 / 60;
        v.advance(1 / 60);
      }
      const trail = p[0] - v.groundAt(400, 600)[0];
      v.zoomAt(1.5, 0, 0);
      const kept = v.following;
      v.panPixels(1, 0);
      const ended = !v.moving;
      v.flyTo([9999, 0, 0]);
      let frames = 0;
      while (v.moving && frames++ < 2000) v.advance(1 / 60);
      const ok = !a.v.moving && off <= 1 && a.v.pxPerMeter === 20 && same < 0.6 && Math.abs(trail - 2) < 0.1 && kept && ended && v.centerX === 500 && frames < 400;
      return { ok, detail: `arrives ${off.toFixed(2)} px from the middle of the free part at 20 px/m; 60 and 120 Hz differ by ${same.toFixed(3)} m a quarter second in; following trails ${trail.toFixed(2)} m` };
    },
  ],
  [
    'ortho-rig-fit',
    () => {
      const v = rig();
      v.cover = { left: 0, top: 50, right: 120, bottom: 200 };
      v.setRotation(1);
      const points: Vec3[] = [[-20, 0, 10], [30, 6, -15], [5, 25, 40]];
      const outside = (px: number, at: Vec3): number => {
        v.lookAt(at, { pxPerMeter: px });
        // How far the furthest lies beyond the free part less 10 px, CSS pixels.
        return Math.max(...points.map((p) => {
          const [x, y] = v.project(p).map((n) => n / v.dpr) as [number, number];
          return Math.max(10 - x, x - (400 - 120 - 10), 60 - y, y - (600 - 200 - 10));
        }));
      };
      const to = v.fitPoints(points, { marginPx: 10 });
      const tight = outside(to.pxPerMeter, to.at);
      const over = outside(to.pxPerMeter * 1.02, to.at);
      // The scale stays in `zoomRange`; metres around count like pixels.
      const [one, wide, metres] = [v.fitPoints([points[0]!]), v.fitPoints([[-400, 0, 0], [400, 0, 0]]), v.fitPoints(points, { marginPx: 10, marginM: 5 })];
      const ok = Math.abs(tight) < 1 && over > 0.5 && one.pxPerMeter === 40 && far(one.at, points[0]!) < 1e-9 && wide.pxPerMeter === 3 && metres.pxPerMeter < to.pxPerMeter;
      return { ok, detail: `the furthest point ${tight.toFixed(2)} px from the edge of the free part at ${to.pxPerMeter.toFixed(2)} px/m, ${over.toFixed(2)} px beyond it 2 % closer` };
    },
  ],
  [
    'ortho-rig-looked-at',
    () => {
      const v = rig();
      const seen: string[] = [];
      const note = (): void => void seen.push(v.lookedAt ? v.lookedAt.join(',') : '-');
      note();
      v.flyTo([5, 1, 5]);
      note();
      v.zoomAt(1.1);
      note();
      v.zoomAt(1.1, 10, 10);
      note();
      const p: Vec3 = [0, 2, 0];
      v.follow(() => p, { pxPerMeter: 20 });
      p[0] = 3;
      for (let i = 0; i < 300; i++) v.advance(1 / 60);
      note();
      const arrived = v.pxPerMeter === 20 && v.following;
      v.panPixels(1, 0);
      note();
      return { ok: arrived && seen.join(' ') === '- 5,1,5 5,1,5 - 3,2,0 -', detail: `${seen.join(' ')}; following to 20 px/m ${arrived}` };
    },
  ],
  [
    'ball-in-volume',
    () => {
      // Against the box round the ball and points on its surface: seen whenever a point of it is, not seen far off.
      const p = new PerspectiveOrbitRig({ fovYDeg: 50 }, { state: { yawDeg: 30, pitchDeg: 40, distance: 60 } });
      Object.assign(p, { width: 800, height: 600, dpr: 1 });
      let wrong = 0;
      let some = 0;
      const r = 4;
      for (const volume of [rig().cullVolume(), p.cullVolume()])
        for (let i = 0; i < 4000; i++) {
          const c: Vec3 = [((i * 37) % 200) - 100, ((i * 13) % 40) - 10, ((i * 71) % 200) - 100];
          const got = ballInVolume(c[0], c[1], c[2], r, volume);
          const point = (q: Vec3): boolean => boxInVolume({ min: q, max: q }, volume);
          const touches = [c, ...[0, 1, 2].flatMap((k) => [-r, r].map((d): Vec3 => [c[0] + (k === 0 ? d : 0), c[1] + (k === 1 ? d : 0), c[2] + (k === 2 ? d : 0)]))].some(point);
          if ((touches && !got) || (got && !boxInVolume({ min: [c[0] - r, c[1] - r, c[2] - r], max: [c[0] + r, c[1] + r, c[2] + r] }, volume))) wrong++;
          if (got) some++;
        }
      return { ok: wrong === 0 && some > 100 && some < 7000, detail: `${some} of 8000 balls seen by an orthographic and a perspective view, ${wrong} against the box or a point of the ball` };
    },
  ],
  [
    'ortho-rig-key',
    () => {
      const v = rig(1);
      const plain = v.key();
      const seen = new Set([plain]);
      v.zoomAt(1.01);
      seen.add(v.key());
      const smooth = v.state();
      v.refHeight = 3;
      seen.add(v.key());
      v.refHeight = 0;
      v.setZoom(1);
      v.setState({ center: { x: 10, z: -20 } });
      const back = v.key() === plain;
      v.setSetup({ yawDeg: 40, pitchDegByZoom: [30, 35, 45], pxPerMeterByZoom: [4, 8, 16] });
      seen.add(v.key());
      v.setState(smooth);
      const restored = Math.abs(v.pxPerMeter - 8.08) < 1e-9 && v.zoom === 1;
      // Between levels the elevation lies between theirs, by the ratio of the scales.
      v.setState({ pxPerMeter: Math.sqrt(8 * 16) });
      const pitch = (v.pitchRad * 180) / Math.PI;
      const fits = v.fitZoom(30, 30, 0) === 2 && v.pxPerMeter > 11;
      return { ok: plain === '0|1|10.000|-20.000|800x1200' && seen.size === 4 && back && restored && Math.abs(pitch - 40) < 1e-9 && fits, detail: `plain ${plain}; scale, height and replaced tables each change it; half way between 35° and 45°: ${pitch.toFixed(2)}°` };
    },
  ],
  [
    'ortho-rig-ray-back',
    () => {
      const v = rig();
      const a = v.screenRay(400, 1100);
      const b = v.screenRay(400, 1100, 100);
      const moved = far([b.origin[0] + b.dir[0] * 100, b.origin[1] + b.dir[1] * 100, b.origin[2] + b.dir[2] * 100], a.origin);
      return { ok: a.origin[1] < 0 && b.origin[1] > 0 && moved < 1e-9, detail: `low in the picture the ray starts at height ${a.origin[1].toFixed(1)} m, 100 m further back at ${b.origin[1].toFixed(1)} m` };
    },
  ],
];
