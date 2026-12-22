// A row of big pads for thumbs. On an upright screen it is a panel of its own at the bottom and the picture ends above
// it, so nothing is drawn that a hand covers; on a sideways one the pads lie in the lower corners over the picture.
// The look is set with CSS variables, what a pad does is the app's.

import { liveText } from './live-text.ts';
import { bindPresses } from './press-input.ts';
import type { Presses } from './press-input.ts';
import type { Haptics } from './handheld.ts';

export interface DeckPadOptions<A extends string> {
  /** What the pad presses. One pad per action. */
  action: A;
  label: string;
  /** Share of the panel's width on an upright screen (default 1). */
  span?: number;
  /** Corner on a sideways screen (default: the first pad left, the others right). */
  side?: 'left' | 'right';
  /** A key named small under the label where the device has a mouse. */
  key?: string;
}

export interface TouchDeckOptions<A extends string> {
  /** The positioned element that holds the picture; the deck is appended to it. */
  stage: HTMLElement;
  /** Given a height that ends where the panel begins on an upright screen, and the full height otherwise. */
  picture?: HTMLElement;
  pads: readonly DeckPadOptions<A>[];
  /** Keys that press the same actions, by `KeyboardEvent.code`. */
  keys?: Readonly<Record<string, A>>;
  /** Further elements that press an action (the picture itself, for a tap anywhere). */
  zones?: readonly { element: HTMLElement; action: A }[];
  onPress: (action: A) => void;
  onRelease?: (action: A) => void;
  /** Height over width from which the stage counts as upright (default 1). */
  uprightFrom?: number;
  /** Ticks under the finger with every press of a pad. */
  haptics?: Haptics;
}

/** Where the pads are: on a panel under the picture, or in the corners over it. */
export type DeckLayout = 'panel' | 'corners';

/** One pad of a `TouchDeck`. */
export interface DeckPad {
  readonly element: HTMLButtonElement;
  label: string;
  /** Lit up: now is the moment to press. */
  cue: boolean;
  /** Greyed out; a press does nothing. */
  disabled: boolean;
}

const CSS = `
.wh-deck{position:absolute;left:0;right:0;bottom:0;box-sizing:border-box;display:flex;gap:var(--wh-pad-gap,10px);z-index:1;pointer-events:none;
  touch-action:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;
  padding:var(--wh-pad-gap,10px) calc(var(--wh-pad-gap,10px) + env(safe-area-inset-right)) calc(var(--wh-pad-gap,10px) + env(safe-area-inset-bottom)) calc(var(--wh-pad-gap,10px) + env(safe-area-inset-left))}
.wh-deck[hidden]{display:none}
.wh-deck[data-layout=panel]{background:var(--wh-deck-panel,#0b0d18);border-top:1px solid var(--wh-deck-line,rgba(255,255,255,.14));pointer-events:auto}
.wh-deck[data-layout=corners]{align-items:flex-end}
.wh-pad{appearance:none;margin:0;box-sizing:border-box;min-width:56px;min-height:56px;pointer-events:auto;cursor:pointer;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;
  touch-action:none;-webkit-tap-highlight-color:transparent;color:var(--wh-pad-ink,#f2f4fa);font:var(--wh-pad-font,600 22px/1 system-ui,sans-serif);
  background:var(--wh-pad-fill,#1b2036);border:2px solid var(--wh-pad-line,rgba(255,255,255,.18));border-radius:var(--wh-pad-radius,16px)}
.wh-deck[data-layout=panel] .wh-pad{height:var(--wh-pad-height,116px)}
.wh-deck[data-layout=corners] .wh-pad{width:var(--wh-pad-width,22%);max-width:220px;height:var(--wh-pad-height-corner,104px)}
.wh-deck[data-layout=corners] .wh-pad[data-side=right]{margin-left:auto}
.wh-deck[data-layout=corners] .wh-pad[data-side=right]~.wh-pad[data-side=right]{margin-left:0}
.wh-pad.held{background:var(--wh-pad-held,#33406e)}
.wh-pad.cue{background:var(--wh-pad-cue,#4cf08a);color:var(--wh-pad-cue-ink,#04160c);border-color:transparent}
.wh-pad[aria-disabled=true]{opacity:.35;cursor:default}
.wh-pad:focus-visible{outline:2px solid currentColor;outline-offset:2px}
.wh-pad kbd{font:600 12px/1 system-ui,sans-serif;opacity:.7}
@media (hover:none){.wh-pad kbd{display:none}}
`;

/**
 * Big pads for thumbs with keys beside them. Set `--wh-deck-panel`, `--wh-deck-line`, `--wh-pad-fill`, `--wh-pad-ink`,
 * `--wh-pad-line`, `--wh-pad-held`, `--wh-pad-cue`, `--wh-pad-cue-ink`, `--wh-pad-font`, `--wh-pad-radius`,
 * `--wh-pad-gap`, `--wh-pad-height` (upright), `--wh-pad-height-corner` and `--wh-pad-width` (sideways) on the stage to
 * dress it. The deck in turn sets `--wh-deck` on the stage: the height in px it takes from the picture (0 in the
 * corners and while hidden), for instruments that sit on its edge.
 */
export class TouchDeck<A extends string> {
  readonly element: HTMLElement;
  /** What is held; `enabled` switches the keys and pads off without hiding them. */
  readonly presses: Presses<A>;
  /** Called when the layout or the height taken from the picture changed. */
  onLayout: ((layout: DeckLayout, height: number) => void) | null = null;
  private readonly pads = new Map<A, DeckPad>();
  private readonly taken = new Set<A>();
  private readonly o: TouchDeckOptions<A>;
  private readonly observer: ResizeObserver;
  private _layout: DeckLayout = 'corners';
  private _height = -1;

  constructor(o: TouchDeckOptions<A>) {
    this.o = o;
    const doc = o.stage.ownerDocument;
    this.element = doc.createElement('div');
    this.element.className = 'wh-deck';
    const style = doc.createElement('style');
    style.textContent = CSS;
    this.element.append(style);
    o.pads.forEach((p, i) => {
      if (this.pads.has(p.action)) throw new Error(`TouchDeck: two pads press "${p.action}"`);
      const pad = makePad(doc, p, p.side ?? (i === 0 ? 'left' : 'right'));
      this.pads.set(p.action, pad);
      this.element.append(pad.element);
    });
    this.presses = bindPresses<A>({
      keys: o.keys,
      zones: [...[...this.pads].map(([action, pad]) => ({ element: pad.element, action, when: () => !pad.disabled })), ...(o.zones ?? [])],
      onPress: (action) => {
        const pad = this.pads.get(action);
        if (pad?.disabled) return;
        this.taken.add(action);
        pad?.element.classList.add('held');
        o.haptics?.tick();
        o.onPress(action);
      },
      onRelease: (action) => {
        // A press that a greyed out pad refused (by its key) has no release either.
        if (!this.taken.delete(action)) return;
        this.pads.get(action)?.element.classList.remove('held');
        o.onRelease?.(action);
      },
    });
    o.stage.append(this.element);
    this.observer = new ResizeObserver(() => this.measure());
    this.observer.observe(o.stage);
    this.observer.observe(this.element);
    this.measure();
  }

  /** The pad of an action; throws for one without a pad. */
  pad(action: A): DeckPad {
    const pad = this.pads.get(action);
    if (!pad) throw new Error(`TouchDeck: no pad presses "${action}"`);
    return pad;
  }

  get layout(): DeckLayout {
    return this._layout;
  }

  /** Height in px the deck takes from the picture. */
  get height(): number {
    return Math.max(0, this._height);
  }

  /** Hidden: nothing can be pressed, by keys neither, and the picture has the whole stage. */
  get visible(): boolean {
    return !this.element.hidden;
  }
  set visible(on: boolean) {
    this.element.hidden = !on;
    this.presses.enabled = on;
    this.measure();
  }

  /** Lays the deck out for the stage's present size (it also does so by itself when the size changes). */
  measure(): void {
    const { stage, picture } = this.o;
    const layout: DeckLayout = stage.clientHeight > stage.clientWidth * (this.o.uprightFrom ?? 1) ? 'panel' : 'corners';
    this.element.dataset.layout = layout;
    for (const [i, p] of this.o.pads.entries()) {
      const { style } = [...this.pads.values()][i]!.element;
      style.flex = layout === 'panel' ? `${p.span ?? 1} 1 0` : '';
    }
    const height = layout === 'panel' && !this.element.hidden ? this.element.offsetHeight : 0;
    if (layout === this._layout && height === this._height) return;
    this._layout = layout;
    this._height = height;
    stage.style.setProperty('--wh-deck', `${height}px`);
    if (picture) picture.style.height = height > 0 ? `calc(100% - ${height}px)` : '100%';
    this.onLayout?.(layout, height);
  }

  dispose(): void {
    this.presses.dispose();
    this.observer.disconnect();
    this.element.remove();
    this.o.stage.style.removeProperty('--wh-deck');
    if (this.o.picture) this.o.picture.style.height = '';
  }
}

function makePad(doc: Document, p: DeckPadOptions<string>, side: 'left' | 'right'): DeckPad {
  const element = doc.createElement('button');
  element.type = 'button';
  element.className = 'wh-pad';
  element.dataset.side = side;
  element.dataset.action = p.action;
  const text = doc.createElement('span');
  const write = liveText(text);
  write(p.label);
  element.append(text);
  if (p.key) {
    const key = doc.createElement('kbd');
    key.textContent = p.key;
    element.append(key);
  }
  let label = p.label;
  let cue = false;
  let disabled = false;
  // Set only on a change: a game writes these every frame.
  return {
    element,
    get label() {
      return label;
    },
    set label(v) {
      label = v;
      write(v);
    },
    get cue() {
      return cue;
    },
    set cue(v) {
      if (v === cue) return;
      cue = v;
      element.classList.toggle('cue', v);
    },
    get disabled() {
      return disabled;
    },
    set disabled(v) {
      if (v === disabled) return;
      disabled = v;
      element.setAttribute('aria-disabled', String(v));
    },
  };
}
