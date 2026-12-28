// Elements of the page that belong to places in the world: labels pinned to points (`PinnedLabels`) and short texts that
// rise and fade (`FloatingTexts`). The page's text stays sharp, readable by a screen reader and styled with CSS; the
// scene knows nothing of it. Both are moved with `transform` only, once per drawn frame, and read a label's size only
// after its text changed. What they say and look like is the app's.

import type { Vec3 } from '../base/math.ts';
import type { View } from '../base/view.ts';
import { liveText } from './live-text.ts';

/** The view the elements are placed by: any rig with `project`. */
export interface OverlayView extends Pick<View, 'width' | 'height' | 'dpr' | 'pixelGrowth' | 'axes' | 'cornerRays'> {
  /** World point → physical pixels from the canvas's top-left corner. */
  project(p: Vec3): [number, number];
  /** CSS pixels at the edges that something else covers (`SteppedOrthoRig.cover`). */
  readonly cover?: { left: number; top: number; right: number; bottom: number };
}

const LABEL_CSS = `
.wh-labels{position:absolute;inset:0;overflow:hidden;pointer-events:none;contain:strict}
.wh-label{appearance:none;position:absolute;left:0;top:0;margin:0;box-sizing:border-box;white-space:nowrap;will-change:transform;
  padding:var(--wh-label-padding,4px 8px);border:var(--wh-label-border,0);border-radius:var(--wh-label-radius,6px);
  color:var(--wh-label-ink,#f4f6fb);background:var(--wh-label-fill,rgba(16,20,32,.82));font:var(--wh-label-font,600 13px/1.2 system-ui,sans-serif)}
.wh-labels .wh-label.wh-out{visibility:hidden;pointer-events:none}
.wh-labels:not(.wh-measuring) .wh-label.wh-out{display:none}
.wh-label.wh-compact .wh-label-text{display:none}
.wh-labels[data-pointer=own] button.wh-label{cursor:pointer;touch-action:manipulation;-webkit-tap-highlight-color:transparent}
.wh-labels[data-pointer=own] button.wh-label:not(.wh-out){pointer-events:auto}
.wh-labels[data-pointer=own] button.wh-label::before{content:"";position:absolute;left:50%;top:50%;width:max(100%,var(--wh-label-touch));height:max(100%,var(--wh-label-touch));transform:translate(-50%,-50%)}
button.wh-label:focus-visible{outline:2px solid currentColor;outline-offset:2px}
`;

const FLOAT_CSS = `
.wh-floats{position:absolute;inset:0;overflow:hidden;pointer-events:none;contain:strict}
.wh-float{position:absolute;left:0;top:0;white-space:nowrap;will-change:transform,opacity;
  color:var(--wh-float-ink,#fff);font:var(--wh-float-font,700 16px/1 system-ui,sans-serif);text-shadow:var(--wh-float-shadow,0 1px 2px rgba(0,0,0,.7))}
.wh-float[hidden]{display:none}
`;

/** Is the point in front of the eye? An orthographic view has no eye. */
function inFront(view: OverlayView, p: Vec3): boolean {
  if (!(view.pixelGrowth > 0)) return true;
  const eye = view.cornerRays()[0]!.origin;
  const f = view.axes().forward;
  return (p[0] - eye[0]) * f[0] + (p[1] - eye[1]) * f[1] + (p[2] - eye[2]) * f[2] > 0;
}

export interface PinnedLabelsOptions {
  /** The positioned element that holds the canvas and is as large as it; the labels are appended to it. */
  stage: HTMLElement;
  view: OverlayView;
  /**
   * Who gets a press on a label. `'own'` (default): the label, which is a button. `'pass'`: the canvas under it, so a
   * drag or a pinch may begin on a label; ask `press` in `onTap` of `bindCameraInput`. The keyboard reaches the
   * buttons either way.
   */
  pointer?: 'own' | 'pass';
  /** Smallest side of the area that takes a press, CSS pixels. Default 44. */
  minTouchPx?: number;
  /**
   * What two buttons keep clear of each other. `'touch'` (default): the areas that take a press, so every one of them is
   * pressed for certain. `'box'`: only what is drawn, so more of them fit; where two areas then meet, a press goes to
   * the nearer label.
   */
  keepApart?: 'touch' | 'box';
  /**
   * What happens at the edge of the picture. `'cut'` (default): a label is hidden when its point leaves the picture and
   * may be cut off before. `'slide'`: it moves in and stays whole, also for a point up to 20 px outside; the variable
   * `--wh-label-tip` on it says how far its point then lies beside its middle (px), for a pointer drawn with CSS.
   */
  edge?: 'cut' | 'slide';
  /** Under the view's `cover`: `'hide'` (default) hides labels there, `'show'` leaves them to lie under the panels. */
  underCover?: 'hide' | 'show';
  /** Free space kept between two labels, CSS pixels. Default 4. */
  gapPx?: number;
  /** Most labels shown at once, by priority. Default no limit. */
  max?: number;
}

/** When a label takes its short form (`PinnedLabelOptions.compact`). */
export type LabelForm = 'never' | 'auto' | 'always';

export interface PinnedLabelOptions {
  /** World point. Read on every `update`: hand over an array of your own and change it to move the label. */
  at: Vec3;
  text: string;
  /** Where two labels meet the higher one stays. Default 0. */
  priority?: number;
  /** Which part of the label is on the point: the middle of its lower edge (default) or its middle. */
  anchor?: 'bottom' | 'center';
  /** Shift from the point, CSS pixels right and down. Default [0, 0]. */
  offset?: readonly [number, number];
  /** Further shifts, tried in this order where another label is in the way. Default none. */
  dodge?: readonly (readonly [number, number])[];
  /**
   * The short form: the element gets the class `wh-compact`, which hides the text and leaves what the app put before it
   * (`element.prepend(icon)`). `'never'` (default); `'auto'`: where the whole label finds no room; `'always'`.
   */
  compact?: LabelForm;
  /** Further class names. */
  className?: string;
  /** Makes the label a button. */
  onPress?: () => void;
}

/** One label of `PinnedLabels`. */
export interface PinnedLabel {
  /** Holds the text in a `span.wh-label-text`; put marks of your own beside it and call `measure`. */
  readonly element: HTMLElement;
  at: Vec3;
  text: string;
  priority: number;
  compact: LabelForm;
  dodge: readonly (readonly [number, number])[];
  /** False hides it whatever its place. */
  enabled: boolean;
  /** Whether the last `update` showed it. */
  readonly shown: boolean;
  /** Reads its size again, after a change of its style or of its element's content. */
  measure(): void;
  remove(): void;
}

interface Pinned {
  handle: PinnedLabel;
  at: Vec3;
  text: string;
  priority: number;
  enabled: boolean;
  shown: boolean;
  order: number;
  element: HTMLElement;
  offset: readonly [number, number];
  dodge: readonly (readonly [number, number])[];
  centred: boolean;
  compact: LabelForm;
  onPress: (() => void) | null;
  /** Sizes in CSS pixels of the whole form and the short one, −1 when they have to be read (0: the stage is not laid out, it is tried again). */
  sizes: [Size, Size];
  /** Where its point is on the canvas, CSS pixels. */
  px: number;
  py: number;
  /** The form it stands in (1 the short one) and the size of that. */
  form: 0 | 1;
  w: number;
  h: number;
  /** Middle of the label at the last update, CSS pixels. */
  x: number;
  y: number;
  /** What the element's style says. */
  placed: string;
  tip: number;
}
type Size = [w: number, h: number];

/** How far outside the picture a point may be while its label slides in, CSS pixels. */
const SLIDE_PX = 20;
const WHOLE: readonly (0 | 1)[] = [0];
const SHORT: readonly (0 | 1)[] = [1];
const BOTH: readonly (0 | 1)[] = [0, 1];
const NO_COVER = { left: 0, top: 0, right: 0, bottom: 0 };

/**
 * Labels pinned to world points. Call `update()` in every drawn frame (`engine.onExtract`). A label is hidden when its
 * point is off the screen or behind the eye, when it would reach under the view's `cover`, and when it would lie on one with a higher
 * priority; between equals the one already shown stays, so labels do not flicker while the view moves. The look:
 * `--wh-label-ink`, `--wh-label-fill`, `--wh-label-font`, `--wh-label-padding`, `--wh-label-border` and
 * `--wh-label-radius` on the stage, or class names of your own.
 */
export class PinnedLabels {
  readonly element: HTMLElement;
  private readonly o: PinnedLabelsOptions;
  private readonly touch: number;
  private readonly gap: number;
  private readonly apart: boolean;
  private readonly slide: boolean;
  private list: Pinned[] = [];
  private next = 0;

  constructor(o: PinnedLabelsOptions) {
    this.o = o;
    this.touch = o.minTouchPx ?? 44;
    this.gap = o.gapPx ?? 4;
    this.apart = o.keepApart !== 'box';
    this.slide = o.edge === 'slide';
    const doc = o.stage.ownerDocument;
    this.element = doc.createElement('div');
    this.element.className = 'wh-labels';
    this.element.dataset.pointer = o.pointer ?? 'own';
    this.element.style.setProperty('--wh-label-touch', `${this.touch}px`);
    const style = doc.createElement('style');
    style.textContent = LABEL_CSS;
    this.element.append(style);
    o.stage.append(this.element);
    // A font that arrives later changes every size.
    void doc.fonts?.ready.then(() => this.list.forEach((l) => l.handle.measure()));
  }

  get labels(): readonly PinnedLabel[] {
    return this.list.map((l) => l.handle);
  }

  add(o: PinnedLabelOptions): PinnedLabel {
    const element = this.element.ownerDocument.createElement(o.onPress ? 'button' : 'div');
    if (o.onPress) {
      element.setAttribute('type', 'button');
      // With `'pass'` no pointer reaches it: what comes is the keyboard or a screen reader.
      element.addEventListener('click', () => l.onPress?.());
    }
    // Out by a class of its own: a page's reset may take what is `hidden` out of the layout, and then it has no size.
    element.className = `wh-label wh-out${o.className ? ` ${o.className}` : ''}`;
    const span = this.element.ownerDocument.createElement('span');
    span.className = 'wh-label-text';
    element.append(span);
    const write = liveText(span);
    write(o.text);
    const l: Pinned = {
      handle: null as unknown as PinnedLabel, at: o.at, text: o.text, priority: o.priority ?? 0, enabled: true, shown: false, order: this.next++, element,
      offset: o.offset ?? [0, 0], dodge: o.dodge ?? [], centred: o.anchor === 'center', compact: o.compact ?? 'never', onPress: o.onPress ?? null,
      sizes: [[-1, -1], [-1, -1]], px: 0, py: 0, form: 0, w: 0, h: 0, x: 0, y: 0, placed: '', tip: 0,
    };
    const measure = (): void => void (l.sizes[0][0] = l.sizes[1][0] = -1);
    l.handle = {
      element,
      get at() {
        return l.at;
      },
      set at(p) {
        l.at = p;
      },
      get text() {
        return l.text;
      },
      set text(t) {
        if (t === l.text) return;
        l.text = t;
        write(t);
        l.sizes[0][0] = -1;
      },
      get priority() {
        return l.priority;
      },
      set priority(p) {
        l.priority = p;
      },
      get compact() {
        return l.compact;
      },
      set compact(c) {
        l.compact = c;
      },
      get dodge() {
        return l.dodge;
      },
      set dodge(d) {
        l.dodge = d;
      },
      get enabled() {
        return l.enabled;
      },
      set enabled(on) {
        l.enabled = on;
      },
      get shown() {
        return l.shown;
      },
      measure,
      remove: () => {
        this.list = this.list.filter((x) => x !== l);
        element.remove();
      },
    };
    this.list.push(l);
    this.element.append(element);
    return l.handle;
  }

  /** Half a side of the area a press reaches. */
  private reach(l: Pinned, side: number): number {
    return Math.max(side, l.onPress ? this.touch : 0) / 2;
  }

  /** Half a side of what a label keeps clear of others. */
  private half(l: Pinned, side: number): number {
    return this.apart ? this.reach(l, side) : side / 2;
  }

  /** Reads the sizes that are missing: all of one form after another, so the browser lays the page out twice at most. */
  private read(list: readonly Pinned[]): void {
    const { classList } = this.element;
    for (const form of [0, 1] as const) {
      const due = list.filter((l) => l.enabled && l.sizes[form][0] <= 0 && l.compact !== (form ? 'never' : 'always'));
      if (due.length === 0) continue;
      // What is out is not laid out, or a phone would keep a layer for each; for the reading it is.
      classList.add('wh-measuring');
      for (const l of due) this.stand(l, form);
      for (const l of due) l.sizes[form] = [l.element.offsetWidth, l.element.offsetHeight];
      classList.remove('wh-measuring');
    }
  }

  private stand(l: Pinned, form: 0 | 1): void {
    if (l.form === form) return;
    l.form = form;
    l.element.classList.toggle('wh-compact', form === 1);
  }

  /** Finds a place for a label among those that are kept; false when there is none. */
  private find(l: Pinned, kept: readonly Pinned[], W: number, H: number, c: typeof NO_COVER): boolean {
    const { gap } = this;
    for (const form of l.compact === 'always' ? SHORT : l.compact === 'auto' ? BOTH : WHOLE) {
      const [w, h] = l.sizes[form];
      const hw = this.half(l, w);
      const hh = this.half(l, h);
      for (let i = -1; i < l.dodge.length; i++) {
        const shift = i < 0 ? null : l.dodge[i]!;
        let x = l.px + l.offset[0] + (shift ? shift[0] : 0);
        let y = l.py + l.offset[1] + (shift ? shift[1] : 0) - (l.centred ? 0 : h / 2);
        if (this.slide) {
          x = Math.max(c.left + gap + w / 2, Math.min(W - c.right - gap - w / 2, x));
          y = Math.max(c.top + gap + h / 2, Math.min(H - c.bottom - gap - h / 2, y));
        } else if ((c.left > 0 && x - w / 2 < c.left) || (c.right > 0 && x + w / 2 > W - c.right) || (c.top > 0 && y - h / 2 < c.top) || (c.bottom > 0 && y + h / 2 > H - c.bottom)) {
          // Its point is free, but part of it would lie under a panel; at a bare edge of the screen it may be cut off.
          continue;
        }
        let free = true;
        for (const k of kept) {
          if (Math.abs(k.x - x) < hw + this.half(k, k.w) + gap && Math.abs(k.y - y) < hh + this.half(k, k.h) + gap) {
            free = false;
            break;
          }
        }
        if (!free) continue;
        l.x = x;
        l.y = y;
        l.w = w;
        l.h = h;
        this.stand(l, form);
        return true;
      }
    }
    return false;
  }

  /** Places the labels for the view as it stands. */
  update(): void {
    const { view } = this.o;
    const W = view.width / view.dpr;
    const H = view.height / view.dpr;
    const c = (this.o.underCover !== 'show' && view.cover) || NO_COVER;
    const over = this.slide ? SLIDE_PX : 0;
    const candidates: Pinned[] = [];
    for (const l of this.list) {
      if (!l.enabled || !inFront(view, l.at)) continue;
      const [px, py] = view.project(l.at);
      l.px = px / view.dpr;
      l.py = py / view.dpr;
      if (l.px >= c.left - over && l.px <= W - c.right + over && l.py >= c.top - over && l.py <= H - c.bottom + over) candidates.push(l);
    }
    // All sizes are read before anything is moved, those off the screen too: a pan then never waits for the layout.
    this.read(this.list);
    candidates.sort((a, b) => b.priority - a.priority || Number(b.shown) - Number(a.shown) || a.order - b.order);
    const kept: Pinned[] = [];
    const max = this.o.max ?? Infinity;
    for (const l of candidates) {
      if (kept.length >= max) break;
      if (this.find(l, kept, W, H, c)) kept.push(l);
    }
    // Whole pixels of the screen keep the text sharp; whole CSS pixels would make it hop beside a picture that glides.
    const fine = this.element.ownerDocument.defaultView?.devicePixelRatio || 1;
    const snap = (v: number): number => Math.round(Math.round(v * fine) * (1000 / fine)) / 1000;
    const on = new Set(kept);
    for (const l of this.list) {
      const show = on.has(l);
      if (show) {
        const to = `translate(${snap(l.x - l.w / 2)}px,${snap(l.y - l.h / 2)}px)`;
        if (to !== l.placed) l.element.style.transform = l.placed = to;
        const tip = this.slide ? Math.round(Math.max(-l.w / 2, Math.min(l.w / 2, l.px + l.offset[0] - l.x))) : 0;
        if (tip !== l.tip) l.element.style.setProperty('--wh-label-tip', `${(l.tip = tip)}px`);
      }
      if (show !== l.shown) {
        l.shown = show;
        l.element.classList.toggle('wh-out', !show);
      }
    }
  }

  /** The button under a point of the canvas (CSS pixels), the nearest where two areas meet; null for none. */
  hit(x: number, y: number): PinnedLabel | null {
    let best: Pinned | null = null;
    let least = Infinity;
    for (const l of this.list) {
      if (!l.shown || !l.onPress) continue;
      const dx = Math.abs(x - l.x);
      const dy = Math.abs(y - l.y);
      if (dx > this.reach(l, l.w) || dy > this.reach(l, l.h)) continue;
      // By the way to the box, not to its middle: the end of a long label is nearer than the short one beside it.
      const away = Math.hypot(Math.max(0, dx - l.w / 2), Math.max(0, dy - l.h / 2)) + Math.hypot(dx, dy) / 1e4;
      if (away >= least) continue;
      least = away;
      best = l;
    }
    return best && best.handle;
  }

  /** Presses the button under a point of the canvas (CSS pixels). Returns whether there was one. */
  press(x: number, y: number): boolean {
    const hit = this.hit(x, y);
    if (!hit) return false;
    this.list.find((l) => l.handle === hit)!.onPress!();
    return true;
  }

  dispose(): void {
    this.list = [];
    this.element.remove();
  }
}

export interface FloatingTextsOptions {
  /** As for `PinnedLabels`. */
  stage: HTMLElement;
  view: OverlayView;
  /** How long a text lives. Default 1.5 seconds. */
  seconds?: number;
  /** How far it rises, CSS pixels. Default 48. */
  risePx?: number;
  /** Most at once; one more replaces the oldest. Default 12. */
  max?: number;
}

export interface FloatingTextOptions {
  /** Further class names, for a colour. */
  className?: string;
  /** A text with the key of one that began less than `mergeS` ago takes its place instead of lying on it. */
  key?: string;
  /** For a text given as a function: what it is about. Texts that take each other's place are added up. */
  amount?: number;
  /** Default 0.25 seconds. */
  mergeS?: number;
}

interface Floating {
  element: HTMLElement;
  write: (text: string) => void;
  at: Vec3;
  age: number;
  live: boolean;
  key: string | null;
  sum: number;
  placed: string;
  faded: string;
}

/**
 * Short texts that rise from a world point and fade (what was gained, what went wrong). `update(seconds)` in every drawn
 * frame moves them on; keep the loop running while `moving`. The elements are used again, so a burst makes no garbage
 * for the page. They are hidden from screen readers: say what matters somewhere else too. The look: `--wh-float-ink`,
 * `--wh-float-font` and `--wh-float-shadow` on the stage, or class names of your own.
 */
export class FloatingTexts {
  readonly element: HTMLElement;
  private readonly o: FloatingTextsOptions;
  private readonly seconds: number;
  private readonly rise: number;
  private readonly max: number;
  private readonly pool: Floating[] = [];

  constructor(o: FloatingTextsOptions) {
    this.o = o;
    this.seconds = o.seconds ?? 1.5;
    this.rise = o.risePx ?? 48;
    this.max = Math.max(1, Math.floor(o.max ?? 12));
    const doc = o.stage.ownerDocument;
    this.element = doc.createElement('div');
    this.element.className = 'wh-floats';
    this.element.setAttribute('aria-hidden', 'true');
    const style = doc.createElement('style');
    style.textContent = FLOAT_CSS;
    this.element.append(style);
    o.stage.append(this.element);
  }

  /** Whether a text is on its way. */
  get moving(): boolean {
    return this.pool.some((f) => f.live);
  }

  /**
   * Lets a text rise from a world point. A function gets the sum of the `amount`s that came under one `key` (the pay for
   * each wagon of a train, one number). Returns whether the point is in the picture, for a sound that goes with it.
   */
  show(at: Vec3, text: string | ((sum: number) => string), o: FloatingTextOptions = {}): boolean {
    const key = o.key ?? null;
    let f = key === null ? undefined : this.pool.find((x) => x.live && x.key === key && x.age < (o.mergeS ?? 0.25));
    if (!f) {
      f = this.pool.find((x) => !x.live);
      if (!f && this.pool.length < this.max) {
        const element = this.element.ownerDocument.createElement('div');
        element.hidden = true;
        this.element.append(element);
        f = { element, write: liveText(element), at: [0, 0, 0], age: 0, live: false, key: null, sum: 0, placed: '', faded: '' };
        this.pool.push(f);
      }
      f ??= this.pool.reduce((a, b) => (b.age > a.age ? b : a));
      f.age = 0;
      f.sum = 0;
    }
    f.sum += o.amount ?? 0;
    f.at = [at[0], at[1], at[2]];
    f.key = key;
    f.live = true;
    f.element.className = `wh-float${o.className ? ` ${o.className}` : ''}`;
    f.write(typeof text === 'string' ? text : text(f.sum));
    const { view } = this.o;
    const [x, y] = view.project(f.at);
    return inFront(view, f.at) && x >= 0 && y >= 0 && x <= view.width && y <= view.height;
  }

  /** Moves the texts on by `seconds` and places them for the view as it stands. */
  update(seconds: number): void {
    const { view } = this.o;
    for (const f of this.pool) {
      if (!f.live) continue;
      f.age += Math.max(0, seconds);
      const t = f.age / this.seconds;
      if (t >= 1) {
        f.live = false;
        f.element.hidden = true;
        continue;
      }
      const seen = inFront(view, f.at);
      if (f.element.hidden === seen) f.element.hidden = !seen;
      if (!seen) continue;
      const [px, py] = view.project(f.at);
      // Quick at first, then slower; it is there at once and fades over the last third.
      const up = this.rise * (1 - (1 - t) * (1 - t));
      const to = `translate(${(px / view.dpr).toFixed(1)}px,${(py / view.dpr - up).toFixed(1)}px) translate(-50%,-100%)`;
      const faded = Math.min(1, (1 - t) * 3, 0.4 + t * 12).toFixed(2);
      if (to !== f.placed) f.element.style.transform = f.placed = to;
      if (faded !== f.faded) f.element.style.opacity = f.faded = faded;
    }
  }

  dispose(): void {
    this.pool.length = 0;
    this.element.remove();
  }
}
