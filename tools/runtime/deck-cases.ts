// Cases of the platform's parts for a device in the hand, over a page made of stand-ins: the touch deck, live text,
// haptics and the wake lock.

import { Haptics, TouchDeck, keepAwake, liveText } from '../../packages/wallhammer-web/src/platform/index.ts';

interface Result {
  ok: boolean;
  detail: string;
}
type Handler = (e: Record<string, unknown>) => void;

/** As much of an element as the deck uses; `height` and `width` are what layout would give. */
class Stand {
  children: Stand[] = [];
  style: Record<string, unknown> & { setProperty(k: string, v: string): void; removeProperty(k: string): void } = {
    setProperty(k, v) {
      this[k] = v;
    },
    removeProperty(k) {
      delete this[k];
    },
  };
  dataset: Record<string, string> = {};
  attributes: Record<string, string> = {};
  className = '';
  hidden = false;
  textContent = '';
  data = '';
  clientWidth = 0;
  clientHeight = 0;
  offsetHeight = 0;
  private handlers = new Map<string, Handler[]>();
  readonly classList = {
    toggle: (c: string, on?: boolean): void => {
      const set = new Set(this.className.split(' ').filter(Boolean));
      if (on ?? !set.has(c)) set.add(c);
      else set.delete(c);
      this.className = [...set].join(' ');
    },
    add: (c: string): void => this.classList.toggle(c, true),
    remove: (c: string): void => this.classList.toggle(c, false),
  };
  readonly ownerDocument = { createElement: (): Stand => new Stand(), createTextNode: (data: string): Stand => Object.assign(new Stand(), { data }) };
  append(...e: Stand[]): void {
    this.children.push(...e);
  }
  replaceChildren(...e: Stand[]): void {
    this.children = e;
  }
  remove(): void {
    this.attributes.removed = 'yes';
  }
  setAttribute(k: string, v: string): void {
    this.attributes[k] = v;
  }
  addEventListener(type: string, fn: Handler): void {
    this.handlers.set(type, [...(this.handlers.get(type) ?? []), fn]);
  }
  fire(type: string, e: Record<string, unknown> = {}): void {
    for (const fn of this.handlers.get(type) ?? []) fn({ preventDefault() {}, button: 0, pointerType: 'touch', ...e });
  }
}

/** Runs `body` with a window that can be fired at and puts the page's globals back. */
function onPage<T>(extra: Record<string, unknown>, body: (page: Stand) => T): T {
  const page = new Stand();
  const g = globalThis as Record<string, unknown>;
  const names = ['window', 'document', 'HTMLElement', ...Object.keys(extra)];
  const before = names.map((n) => Object.getOwnPropertyDescriptor(g, n));
  const set = (n: string, value: unknown): void => void Object.defineProperty(g, n, { value, configurable: true, writable: true });
  set('window', page);
  set('document', Object.assign(page, { visibilityState: 'visible', removeEventListener() {} }));
  set('HTMLElement', class {});
  for (const [n, v] of Object.entries(extra)) set(n, v);
  try {
    return body(page);
  } finally {
    names.forEach((n, i) => (before[i] ? Object.defineProperty(g, n, before[i]!) : delete g[n]));
  }
}
const el = (s: Stand): HTMLElement => s as unknown as HTMLElement;

export const DECK_CASES: [string, () => Result | Promise<Result>][] = [
  [
    'touch-deck-presses',
    () =>
      onPage({}, (page) => {
        const log: string[] = [];
        const stage = Object.assign(new Stand(), { clientWidth: 400, clientHeight: 800 });
        const zone = new Stand();
        const deck = new TouchDeck<'go' | 'boost'>({
          stage: el(stage),
          pads: [{ action: 'boost', label: 'Boost' }, { action: 'go', label: 'Go', key: 'Space' }],
          keys: { Space: 'go', KeyB: 'boost' },
          zones: [{ element: el(zone), action: 'go' }],
          onPress: (a) => log.push(`+${a}`),
          onRelease: (a) => log.push(`-${a}`),
        });
        const pad = (a: 'go' | 'boost'): Stand => deck.pad(a).element as unknown as Stand;
        // A finger on the pad and a key hold one press together.
        pad('go').fire('pointerdown', { pointerId: 1 });
        page.fire('keydown', { code: 'Space' });
        page.fire('pointerup', { pointerId: 1 });
        const held = pad('go').className.includes('held');
        page.fire('keyup', { code: 'Space' });
        const loose = !pad('go').className.includes('held');
        zone.fire('pointerdown', { pointerId: 2 });
        page.fire('pointercancel', { pointerId: 2 });
        // Greyed out: neither the pad nor its key does anything, and nothing is let go of.
        deck.pad('boost').disabled = true;
        pad('boost').fire('pointerdown', { pointerId: 3 });
        page.fire('pointerup', { pointerId: 3 });
        page.fire('keydown', { code: 'KeyB' });
        page.fire('keyup', { code: 'KeyB' });
        // Hiding the deck lets go of what is held.
        page.fire('keydown', { code: 'Space' });
        deck.visible = false;
        page.fire('keydown', { code: 'Space' });
        let twice = false;
        try {
          new TouchDeck({ stage: el(stage), pads: [{ action: 'a', label: '' }, { action: 'a', label: '' }], onPress() {} });
        } catch {
          twice = true;
        }
        const want = '+go -go +go -go +go -go';
        return { ok: log.join(' ') === want && held && loose && twice, detail: `${log.join(' ')}; held by a finger and a key until both let go; greyed out pad silent; one action on two pads refused` };
      }),
  ],
  [
    'touch-deck-layout',
    () =>
      onPage({}, () => {
        const stage = Object.assign(new Stand(), { clientWidth: 400, clientHeight: 800 });
        const picture = new Stand();
        const deck = new TouchDeck<'go'>({ stage: el(stage), picture: el(picture), pads: [{ action: 'go', label: 'Go' }], onPress() {} });
        const seen: string[] = [];
        deck.onLayout = (layout, height) => void seen.push(`${layout} ${height}`);
        const element = deck.element as unknown as Stand;
        element.offsetHeight = 140;
        deck.measure();
        const upright = `${picture.style.height} ${stage.style['--wh-deck']}`;
        deck.visible = false;
        const hidden = String(picture.style.height);
        deck.visible = true;
        Object.assign(stage, { clientWidth: 800, clientHeight: 400 });
        deck.measure();
        const sideways = `${picture.style.height} ${stage.style['--wh-deck']} ${element.dataset.layout}`;
        deck.dispose();
        const gone = element.attributes.removed === 'yes' && !('--wh-deck' in stage.style) && picture.style.height === '';
        const ok = upright === 'calc(100% - 140px) 140px' && hidden === '100%' && sideways === '100% 0px corners' && seen.join(', ') === 'panel 140, panel 0, panel 140, corners 0' && gone;
        return { ok, detail: `upright: picture ${upright}; hidden ${hidden}; sideways ${sideways}; reported ${seen.join(', ')}; disposed clean ${gone}` };
      }),
  ],
  [
    'live-text',
    () => {
      const e = new Stand();
      const set = liveText(el(e));
      const node = e.children[0]!;
      let writes = 0;
      let data = '';
      Object.defineProperty(node, 'data', { get: () => data, set: (v: string) => ((data = v), writes++) });
      for (const t of ['1', '1', '2', '2', '1']) set(t);
      return { ok: e.children.length === 1 && e.children[0] === node && data === '1' && writes === 3, detail: `five calls, three new texts: ${writes} writes into one node` };
    },
  ],
  [
    'haptics-and-wake-lock',
    async () => {
      const buzzed: unknown[] = [];
      const none = onPage({ navigator: {} }, () => new Haptics().tick());
      const activation = { hasBeenActive: false };
      const motor = { vibrate: (p: unknown) => (buzzed.push(p), true), userActivation: activation };
      const [early, tick, off] = onPage({ navigator: motor }, () => {
        const h = new Haptics();
        const a = h.tick();
        activation.hasBeenActive = true;
        const b = h.buzz([10, 20, 10]);
        h.enabled = false;
        return [a, b, h.thud()];
      });
      let asked = 0;
      let released = 0;
      const lock = { released: false, release: async () => void released++ };
      const wakeLock = { request: async () => (asked++, lock) };
      // The lock is dropped with the tab in the background and asked for again on the way back.
      const g = globalThis as Record<string, unknown>;
      const before = [Object.getOwnPropertyDescriptor(g, 'navigator'), Object.getOwnPropertyDescriptor(g, 'document')];
      const page = Object.assign(new Stand(), { visibilityState: 'visible', removeEventListener() {} });
      Object.defineProperty(g, 'navigator', { value: { wakeLock }, configurable: true, writable: true });
      Object.defineProperty(g, 'document', { value: page, configurable: true, writable: true });
      const stop = keepAwake();
      await Promise.resolve();
      page.fire('visibilitychange');
      const kept = asked;
      lock.released = true;
      page.fire('visibilitychange');
      await Promise.resolve();
      stop();
      page.fire('visibilitychange');
      ['navigator', 'document'].forEach((n, i) => (before[i] ? Object.defineProperty(g, n, before[i]!) : delete g[n]));
      const ok = !none && !early && tick === true && !off && buzzed.length === 1 && kept === 1 && asked === 2 && released === 1;
      return { ok, detail: `no motor ${none}, before a press ${early}, pattern ${JSON.stringify(buzzed)}, switched off ${off}; wake lock asked ${asked}×, released ${released}×` };
    },
  ],
];
