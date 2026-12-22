// The course in the hand. On a touch screen the engine's `TouchDeck` puts five pads under the picture (in the lower
// corners when the screen lies sideways) and two buttons over it press through `bindPresses`: what E does now (get
// on, in, off or out) and the running gait (on the glider in the air: descend). The space key goes through
// `bindPresses` too, so whatever holds an action, `space` is one answer. What the actions mean is main.ts's; here is
// only what presses them, what they are called and the tick under the finger.

import { Haptics, TouchDeck, bindPresses, keepAwake } from 'wallhammer-web/platform';
import type { Presses, WalkInputState } from 'wallhammer-web/platform';

/** What the pads drive now. */
export type Driven = 'foot' | 'steed' | 'car' | 'glider' | 'flight';

type Pad = 'left' | 'right' | 'back' | 'forward' | 'space';
type Button = 'space' | 'use' | 'run';

/** Labels of the pads that change with what is driven, and of the running button (null: not shown). */
const LABELS: Record<Driven, { back: string; forward: string; space: string; run: string | null }> = {
  foot: { back: '↓', forward: '↑', space: 'Jump', run: 'Run' },
  steed: { back: '↓', forward: '↑', space: 'Jump', run: 'Gallop' },
  car: { back: 'Back', forward: 'Gas', space: 'Handbrake', run: null },
  glider: { back: '↓', forward: '↑', space: 'Take off', run: null },
  flight: { back: 'Slow', forward: 'Fast', space: 'Climb', run: 'Descend' },
};

export interface HandsOptions {
  /** The positioned element that holds the picture. */
  stage: HTMLElement;
  picture: HTMLElement;
  /** Shows the pads and the buttons. */
  touch: boolean;
  /** What E does. */
  use: () => void;
  /** Something was pressed or let go: draw a frame. */
  changed: () => void;
}

export class Hands {
  readonly haptics = new Haptics();
  /** The pads, null without a touch screen. */
  readonly deck: TouchDeck<Pad> | null;
  private readonly presses: Presses<Button>;
  private readonly useButton: HTMLButtonElement;
  private readonly runButton: HTMLButtonElement;
  private driven: Driven = 'foot';
  private running = false;
  private jump = false;
  private letSleep: (() => void) | null = null;

  constructor(o: HandsOptions) {
    const { stage } = o;
    this.useButton = overlayButton(stage, 'use');
    this.runButton = overlayButton(stage, 'run');
    this.presses = bindPresses<Button>({
      keys: { Space: 'space' },
      zones: [
        { element: this.useButton, action: 'use' },
        { element: this.runButton, action: 'run' },
      ],
      onPress: (action) => {
        if (action === 'space') return;
        this.haptics.tick();
        if (action === 'use') o.use();
        // Held to descend, switched on and off on the ground: the thumb goes back to the pads.
        else if (this.driven !== 'flight') this.setRunning(!this.running);
        o.changed();
      },
    });
    this.deck = o.touch
      ? new TouchDeck<Pad>({
          stage,
          picture: o.picture,
          haptics: this.haptics,
          pads: [
            { action: 'left', label: '←', side: 'left' },
            { action: 'right', label: '→', side: 'left' },
            { action: 'back', label: '↓', side: 'right' },
            { action: 'forward', label: '↑', side: 'right' },
            { action: 'space', label: 'Jump', span: 1.5, side: 'right' },
          ],
          onPress: (action) => {
            if (action === 'space') this.jump = true;
            o.changed();
          },
          onRelease: o.changed,
        })
      : null;
    if (this.deck) {
      stage.dataset.touch = '';
      stage.dataset.pads = this.deck.layout;
      this.deck.onLayout = (layout) => (stage.dataset.pads = layout);
    }
  }

  /** The space key or its pad is held: the handbrake, the climb. */
  get space(): boolean {
    return this.presses.has('space') || (this.deck?.presses.has('space') ?? false);
  }

  /** Adds what the pads hold to what the keys and the gamepad ask for. */
  read(state: WalkInputState): void {
    const { deck } = this;
    if (!deck) return;
    const held = (action: Pad): number => (deck.presses.has(action) ? 1 : 0);
    state.forward = clamp1(state.forward + held('forward') - held('back'));
    state.right = clamp1(state.right + held('right') - held('left'));
    state.run ||= this.driven === 'flight' ? this.presses.has('run') : this.running;
    state.jump ||= this.jump;
    this.jump = false;
  }

  /**
   * Names the pads for what is driven and the use button for what E does now (null: nothing in reach). Cheap to call
   * every frame: only a change touches the page. Off foot the screen stays lit, though no finger may be on it.
   */
  show(driven: Driven, use: string | null): void {
    const { deck } = this;
    const labels = LABELS[driven];
    if (deck) {
      if (driven !== this.driven) {
        deck.pad('back').label = labels.back;
        deck.pad('forward').label = labels.forward;
        deck.pad('space').label = labels.space;
        deck.pad('space').disabled = driven === 'steed';
        this.setRunning(false);
      }
      write(this.useButton, use);
      write(this.runButton, labels.run);
    }
    this.driven = driven;
    if (driven !== 'foot') this.letSleep ??= keepAwake();
    else if (this.letSleep) {
      this.letSleep();
      this.letSleep = null;
    }
  }

  private setRunning(on: boolean): void {
    if (on === this.running) return;
    this.running = on;
    this.runButton.setAttribute('aria-pressed', String(on));
  }
}

const clamp1 = (x: number): number => Math.max(-1, Math.min(1, x));

function overlayButton(stage: HTMLElement, name: string): HTMLButtonElement {
  const b = stage.ownerDocument.createElement('button');
  b.type = 'button';
  b.className = `over ${name}`;
  b.hidden = true;
  stage.append(b);
  return b;
}

/** Shows a button with this text, or hides it. */
function write(b: HTMLButtonElement, text: string | null): void {
  if (b.hidden !== (text === null)) b.hidden = text === null;
  if (text !== null && b.textContent !== text) b.textContent = text;
}
