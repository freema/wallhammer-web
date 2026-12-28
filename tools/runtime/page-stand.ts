// A page made of stand-ins for the checks of the platform's parts: as much of an element as they use, and a window that
// can be fired at.

export interface Result {
  ok: boolean;
  detail: string;
}
export type Handler = (e: Record<string, unknown>) => void;

/** As much of an element as the platform's parts use; `clientHeight` and `offsetWidth` are what layout would give. */
export class Stand {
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
  offsetWidth = 0;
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
  setPointerCapture(): void {}
  getBoundingClientRect(): { left: number; top: number } {
    return { left: 0, top: 0 };
  }
  addEventListener(type: string, fn: Handler, o?: { signal?: AbortSignal }): void {
    this.handlers.set(type, [...(this.handlers.get(type) ?? []), fn]);
    o?.signal?.addEventListener('abort', () => this.handlers.set(type, (this.handlers.get(type) ?? []).filter((h) => h !== fn)));
  }
  fire(type: string, e: Record<string, unknown> = {}): void {
    for (const fn of this.handlers.get(type) ?? []) fn({ preventDefault() {}, button: 0, pointerType: 'touch', ...e });
  }
}

/** Runs `body` with a window that can be fired at and puts the page's globals back. */
export function onPage<T>(extra: Record<string, unknown>, body: (page: Stand) => T): T {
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
export const el = (s: Stand): HTMLElement => s as unknown as HTMLElement;
