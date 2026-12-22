// What the player asks of the craft, from keys and, on a touch screen, from pads. Several keys may press one action
// and a key and a pad may hold the same one: the engine's `bindPresses` keeps count of who holds what, and
// `TouchDeck` lays the pads out for thumbs (under the picture upright, in the lower corners sideways).

import { Haptics, TouchDeck, bindPresses } from 'wallhammer-web/platform';
import type { Presses } from 'wallhammer-web/platform';
import type { CraftInput } from './craft.ts';

type Action = 'thrust' | 'brake' | 'left' | 'right' | 'up' | 'down' | 'boost';

const KEYS: Readonly<Record<string, Action>> = {
  KeyW: 'thrust',
  KeyS: 'brake',
  KeyA: 'left',
  ArrowLeft: 'left',
  KeyD: 'right',
  ArrowRight: 'right',
  ArrowUp: 'up',
  KeyE: 'up',
  Space: 'up',
  ArrowDown: 'down',
  KeyQ: 'down',
  ShiftLeft: 'boost',
  ShiftRight: 'boost',
};

export interface CraftControls {
  read(): CraftInput;
}

/** Binds the keys, and with `touch` the pads: they are laid on `stage` and take their panel from `picture`. */
export function craftControls(stage: HTMLElement, picture: HTMLElement, touch: boolean, changed: () => void): CraftControls {
  const presses: Presses<Action> = touch
    ? new TouchDeck<Action>({
        stage,
        picture,
        keys: KEYS,
        haptics: new Haptics(),
        pads: [
          { action: 'left', label: '←', side: 'left' },
          { action: 'right', label: '→', side: 'left' },
          { action: 'down', label: '↓', side: 'right' },
          { action: 'up', label: '↑', side: 'right' },
          { action: 'thrust', label: 'Thrust', span: 1.5, side: 'right' },
        ],
        onPress: changed,
        onRelease: changed,
      }).presses
    : bindPresses<Action>({ keys: KEYS, onPress: changed, onRelease: changed });
  const held = (a: Action): number => (presses.has(a) ? 1 : 0);
  return {
    read: () => ({ thrust: held('thrust') - held('brake'), turn: held('right') - held('left'), climb: held('up') - held('down'), boost: presses.has('boost') }),
  };
}
