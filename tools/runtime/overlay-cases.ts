// Cases of the elements pinned to places in the world (`PinnedLabels`, `FloatingTexts`), over a page made of stand-ins.

import { PerspectiveOrbitRig, SteppedOrthoRig } from '../../packages/wallhammer-web/src/camera/index.ts';
import { FloatingTexts, PinnedLabels } from '../../packages/wallhammer-web/src/platform/index.ts';
import type { Vec3 } from '../../packages/wallhammer-web/src/base/index.ts';
import type { PinnedLabel, PinnedLabelOptions } from '../../packages/wallhammer-web/src/platform/index.ts';
import { Stand, el } from './page-stand.ts';
import type { Result } from './page-stand.ts';

/** 10 CSS px per metre at 2 physical pixels each, looking straight down: a place is easy to reckon. */
const flat = (): SteppedOrthoRig => {
  const v = new SteppedOrthoRig({ yawDeg: 0, pitchDegByZoom: [90], pxPerMeterByZoom: [10] });
  v.width = 800;
  v.height = 1200;
  v.dpr = 2;
  v.bounds = { minX: -99, maxX: 99, minZ: -99, maxZ: 99 };
  return v;
};
const size = (e: HTMLElement, w: number, h: number): void => void Object.assign(e as unknown as Stand, { offsetWidth: w, offsetHeight: h });

export const OVERLAY_CASES: [string, () => Result][] = [
  [
    'pinned-labels',
    () => {
      const view = flat();
      const stage = new Stand();
      const labels = new PinnedLabels({ stage: el(stage), view, pointer: 'pass' });
      const pressed: string[] = [];
      const add = (text: string, at: Vec3, priority = 0) => {
        const l = labels.add({ at, text, priority, onPress: () => pressed.push(text) });
        size(l.element, 30, 20);
        return l;
      };
      const shown = (): string => labels.labels.filter((l) => l.shown).map((l) => l.text).join('');
      const a = add('a', [0, 0, 0]);
      // 40 px beside it: the boxes (30 px) are clear of one another, the areas a finger needs (44 px) are not.
      const b = add('b', [4, 0, 0]);
      add('c', [10, 0, 0]);
      const seen: string[] = [];
      const step = (): void => (labels.update(), void seen.push(shown()));
      step();
      const at = String(a.element.style.transform);
      b.priority = 1;
      step();
      // Equal again: the one that is there stays.
      b.priority = 0;
      step();
      b.enabled = false;
      step();
      // Off the screen, and under a panel at the lower edge.
      a.at = [0, 0, 70];
      step();
      a.at = [0, 0, 25];
      step();
      view.cover = { left: 0, top: 0, right: 0, bottom: 100 };
      step();
      a.at = [0, 0, 0];
      labels.update();
      // The area reaches beyond the box: 21 px beside the middle (which is half a height above the point).
      const hits = [labels.press(221, 290), labels.press(223, 290), labels.press(200, 311), labels.press(200, 313)];
      const hidden = b.element.className.includes('wh-out') && !a.element.className.includes('wh-out');
      labels.dispose();
      const want = 'ac bc bc ac c ac c';
      const ok = seen.join(' ') === want && at === 'translate(185px,280px)' && hits.join() === 'true,false,true,false' && pressed.join('') === 'aa' && hidden && stage.children[0]!.attributes.removed === 'yes';
      return { ok, detail: `shown ${seen.join(' ')}; ${at}; presses at the edge of the 44 px ${hits.join()}` };
    },
  ],
  [
    'pinned-labels-room',
    () => {
      // Closer together, at the edge and in a short form: 60 px wide with the text, 20 px without.
      const view = flat();
      const labels = new PinnedLabels({ stage: el(new Stand()), view, pointer: 'pass', keepApart: 'box', edge: 'slide', underCover: 'show' });
      const pressed: string[] = [];
      let reads = 0;
      const add = (text: string, at: Vec3, o: Partial<PinnedLabelOptions> = {}) => {
        const l = labels.add({ at, text, onPress: () => pressed.push(text), ...o });
        const e = l.element as unknown as Stand;
        const laidOut = (): boolean => (reads++, (labels.element as unknown as Stand).className.includes('wh-measuring'));
        Object.defineProperty(e, 'offsetWidth', { get: () => (!laidOut() ? 0 : e.className.includes('wh-compact') ? 20 : 60) });
        Object.defineProperty(e, 'offsetHeight', { value: 20 });
        return l;
      };
      const x = (l: PinnedLabel): number => Number(/\(([-\d.]+)px/.exec(l.element.style.transform)![1]);
      const y = (l: PinnedLabel): number => Number(/,([-\d.]+)px/.exec(l.element.style.transform)![1]);
      const short = (l: PinnedLabel): boolean => l.element.className.includes('wh-compact');
      const problems: string[] = [];
      const check = (what: string, ok: boolean): void => void (ok || problems.push(what));
      const a = add('a', [0, 0, 0], { priority: 9 });
      const b = add('b', [4.5, 0, 0], { compact: 'auto', priority: 8 });
      labels.update();
      check('the short form where the whole one has no room', b.shown && short(b) && x(b) === 200 + 45 - 10);
      // 14 px right of the middle of `a` its area ends at 230; `b` begins there. A press goes to the nearer box.
      check('the nearer of two areas', labels.hit(229, 290) === a && labels.hit(234, 290) === b && labels.hit(244, 290) === b);
      b.compact = 'never';
      labels.update();
      check('hidden without a short form', !b.shown);
      b.dodge = [[0, -10], [0, -26], [0, 26]];
      labels.update();
      check('the first shift with room', b.shown && !short(b) && y(b) === 280 - 26);
      const before = reads;
      labels.update();
      check('sizes read once', reads === before);
      // 5 px right of the picture: whole at the edge, and its tip says where the point is.
      a.at = [20.5, 0, 0];
      labels.update();
      const tip = String((a.element as unknown as Stand).style['--wh-label-tip']);
      check(`slides in (${x(a)}, ${tip})`, x(a) === 400 - 4 - 60 && tip === '30px');
      a.at = [22.1, 0, 0];
      labels.update();
      check('hidden further out', !a.shown);
      view.cover = { left: 0, top: 0, right: 0, bottom: 590 };
      labels.update();
      check('shown under the cover', b.shown);
      labels.dispose();
      return { ok: problems.length === 0, detail: problems.length ? problems.join('; ') : 'short form, shifts, edge with a tip, the nearer box gets the press, sizes read once' };
    },
  ],
  [
    'pinned-labels-perspective',
    () => {
      const view = new PerspectiveOrbitRig({ fovYDeg: 50 }, { state: { yawDeg: 0, pitchDeg: 20, distance: 20 } });
      Object.assign(view, { width: 800, height: 600, dpr: 1 });
      const labels = new PinnedLabels({ stage: el(new Stand()), view, max: 1 });
      const front = labels.add({ at: [0, 0, 0], text: 'front' });
      const eye = view.cornerRays()[0]!.origin;
      const behind = labels.add({ at: [eye[0] * 2, eye[1] * 2, eye[2] * 2], text: 'behind', priority: 5 });
      labels.update();
      const second = labels.add({ at: [3, 0, 0], text: 'second', priority: 1 });
      labels.update();
      return { ok: !behind.shown && !front.shown && second.shown, detail: 'a point behind the eye shows no label though it projects onto the screen; `max` keeps the first by priority' };
    },
  ],
  [
    'floating-texts',
    () => {
      const view = flat();
      const floats = new FloatingTexts({ stage: el(new Stand()), view, seconds: 1, risePx: 40, max: 2 });
      const els = (): Stand[] => (floats.element as unknown as Stand).children.slice(1);
      const y = (e: Stand): number => Number(/,([-\d.]+)px/.exec(String(e.style.transform))![1]);
      const text = (e: Stand): string => e.children[0]!.data;
      floats.show([0, 0, 0], '+1', { key: 'a' });
      floats.update(0);
      const y0 = y(els()[0]!);
      floats.update(0.1);
      floats.show([0, 0, 0], '+2', { key: 'a' });
      const merged = els().length === 1 && text(els()[0]!) === '+2';
      floats.update(0.4);
      const rose = y0 - y(els()[0]!);
      floats.show([1, 0, 0], '+3', { key: 'a' });
      floats.show([2, 0, 0], '+4');
      const reused = els().length === 2 && els().map(text).join() === '+4,+3';
      floats.update(0.9);
      const faded = Number(els()[0]!.style.opacity);
      floats.update(0.2);
      const ok = merged && Math.abs(rose - 30) < 0.11 && reused && faded < 0.35 && !floats.moving && els().every((e) => e.hidden);
      // What comes under one key soon after is one sum; whether the place is in the picture.
      const sum = (n: number): string => `+${n}`;
      const here = floats.show([0, 0, 0], sum, { key: 'pay', amount: 30 });
      floats.show([0, 0, 0], sum, { key: 'pay', amount: 12 });
      const added = els().some((e) => text(e) === '+42');
      floats.update(0.5);
      floats.show([0, 0, 0], sum, { key: 'pay', amount: 5 });
      const anew = els().some((e) => text(e) === '+5');
      const there = floats.show([99, 0, 0], sum, { amount: 1 });
      if (!here || there || !added || !anew) return { ok: false, detail: `in the picture ${here}, beside it ${there}; summed ${added}, a new sum later ${anew}` };
      return { ok, detail: `same key soon after: one text; ${rose.toFixed(1)} of 40 px at half time; the oldest of 2 elements used again; gone at the end` };
    },
  ],
];
