// Named actions from keys and touch: a key or a finger on an element presses an action, letting go releases it. For
// buttons that are held and tapped, on a keyboard and on several fingers at once. What an action does is the app's.

/** An element that presses an action. */
export interface PressZone<A extends string> {
  element: HTMLElement;
  action: A;
  /** Asked at every press: false leaves it out (a pad that is greyed out). */
  when?: () => boolean;
}

export interface PressOptions<A extends string> {
  /** Actions by `KeyboardEvent.code`. Several keys may name one action. */
  keys?: Readonly<Record<string, A>>;
  /** Elements that press an action while a pointer is down on them. */
  zones?: readonly PressZone<A>[];
  onPress: (action: A) => void;
  onRelease?: (action: A) => void;
}

export interface Presses<A extends string> {
  /** Off: held actions are released and nothing new is pressed. */
  enabled: boolean;
  has(action: A): boolean;
  /** Releases everything that is held. */
  clear(): void;
  dispose(): void;
}

/**
 * Binds keys and elements to actions. An action held by two sources (a key and a finger) is released with the last of
 * them. Key repeats, modifier combinations and typing into form fields are ignored; a bound key does not scroll the
 * page while enabled. Losing the window's focus releases everything.
 */
export function bindPresses<A extends string>(o: PressOptions<A>): Presses<A> {
  const keys = new Map(Object.entries(o.keys ?? {}) as [string, A][]);
  /** Source (a key's code or a pointer's id) → the action it holds. */
  const held = new Map<string, A>();
  const abort = new AbortController();
  const { signal } = abort;
  let enabled = true;
  const has = (action: A): boolean => {
    for (const a of held.values()) if (a === action) return true;
    return false;
  };
  const press = (source: string, action: A): void => {
    if (held.has(source)) return;
    const fresh = !has(action);
    held.set(source, action);
    if (fresh) o.onPress(action);
  };
  const release = (source: string): void => {
    const action = held.get(source);
    if (action === undefined) return;
    held.delete(source);
    if (!has(action)) o.onRelease?.(action);
  };
  const clear = (): void => {
    for (const source of [...held.keys()]) release(source);
  };
  const typing = (t: EventTarget | null): boolean => t instanceof HTMLElement && (t.isContentEditable || t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement);

  window.addEventListener(
    'keydown',
    (e) => {
      const action = keys.get(e.code);
      if (!enabled || action === undefined || e.ctrlKey || e.metaKey || e.altKey || typing(e.target)) return;
      e.preventDefault();
      if (!e.repeat) press(e.code, action);
    },
    { signal },
  );
  window.addEventListener('keyup', (e) => release(e.code), { signal });
  window.addEventListener('blur', clear, { signal });
  for (const { element, action, when } of o.zones ?? []) {
    element.addEventListener(
      'pointerdown',
      (e) => {
        if (!enabled || (e.pointerType === 'mouse' && e.button !== 0)) return;
        e.preventDefault();
        if (when && !when()) return;
        press(`pointer ${e.pointerId}`, action);
      },
      { signal },
    );
    element.addEventListener('contextmenu', (e) => e.preventDefault(), { signal });
  }
  // A finger may slide off its element before it lifts.
  for (const type of ['pointerup', 'pointercancel'] as const) window.addEventListener(type, (e) => release(`pointer ${e.pointerId}`), { signal });

  return {
    get enabled() {
      return enabled;
    },
    set enabled(on: boolean) {
      enabled = on;
      if (!on) clear();
    },
    has,
    clear,
    dispose: () => {
      held.clear();
      abort.abort();
    },
  };
}
