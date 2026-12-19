// Keys that do one thing each (toggle, step, reset): a map from a key to an action, one listener. Held keys for
// continuous movement are `trackHeldKeys`.

import type { Disposer } from '../base/dispose.ts';

export interface BindKeysOptions {
  /**
   * What the map's names are: `'code'` (default) the physical key (`KeyboardEvent.code`: 'KeyP', 'BracketLeft',
   * 'Space'), `'key'` the character in lower case (`KeyboardEvent.key`: 'p', '[', ' ', 'home').
   */
  by?: 'code' | 'key';
  /** Act on the auto-repeat of a held key too. Default false. */
  repeat?: boolean;
  /** Leave keys pressed with Ctrl, Meta or Alt to the browser. Default true. */
  ignoreModified?: boolean;
  /** Call `preventDefault` on a key the map handles. Default true. */
  preventDefault?: boolean;
  /** Called after every action (redraw, write the address). */
  afterKey?(name: string, e: KeyboardEvent): void;
}

/**
 * Calls `map[name]` on a key-down on `target` (the window, a canvas). Keys typed into a form field are left alone.
 * Returns the function that removes the listener.
 */
export function bindKeys(target: EventTarget, map: Readonly<Record<string, (e: KeyboardEvent) => void>>, options: BindKeysOptions = {}): Disposer {
  const byKey = options.by === 'key';
  const repeat = options.repeat ?? false;
  const ignoreModified = options.ignoreModified ?? true;
  const prevent = options.preventDefault ?? true;
  const onKey = (ev: Event): void => {
    const e = ev as KeyboardEvent;
    if (e.repeat && !repeat) return;
    if (ignoreModified && (e.ctrlKey || e.metaKey || e.altKey)) return;
    const t = e.target;
    if (typeof HTMLElement !== 'undefined' && (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement)) return;
    const name = byKey ? e.key.toLowerCase() : e.code;
    const fn = Object.prototype.hasOwnProperty.call(map, name) ? map[name] : undefined;
    if (!fn) return;
    if (prevent) e.preventDefault();
    fn(e);
    options.afterKey?.(name, e);
  };
  target.addEventListener('keydown', onKey);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    target.removeEventListener('keydown', onKey);
  };
}
