// The page's own parameters in its address (`#seed=7&dist=110&fade=1`), read with types, and the one place that writes
// them back (`history.replaceState`, so no entry of the history per change).

/** A parameter's value: a number, a flag or a word. */
export type PageParamValue = number | boolean | string;

export interface PageParamsOptions {
  /** Where the parameters are: the address's `hash` (default) or its `search` part. */
  from?: 'hash' | 'search';
  /**
   * Read these parameters instead of the address (`k=v&k=v`; one leading `#` is dropped, then one leading `?`, as from
   * an address); `write` still writes the address.
   */
  text?: string;
}

export interface PageParams<T extends Record<string, PageParamValue>> {
  /**
   * Each parameter as its default's type: a number when the text is a finite number, a flag from `1`, `true` or an
   * empty value (true) and `0` or `false` (false), a word as it stands; missing or unreadable, the default. The type
   * is the default's primitive, never its literal: a default of `7` or `false` gives a `number` or a `boolean`.
   */
  readonly values: { readonly [K in keyof T]: T[K] extends number ? number : T[K] extends boolean ? boolean : T[K] extends string ? string : T[K] };
  /** Whether the address names the parameter (whatever its value). */
  given(name: string): boolean;
  /** The raw text of a parameter, also of one without a default, or null. */
  text(name: string): string | null;
  /**
   * Writes parameters into the address with `history.replaceState`, keeping the others and their order; `null`
   * removes one. A flag is written `1` or `0`. Does nothing outside a page.
   */
  write(changes: Readonly<Record<string, PageParamValue | null>>): void;
}

function readAddress(from: 'hash' | 'search'): string {
  if (typeof location === 'undefined') return '';
  return from === 'hash' ? location.hash : location.search;
}

/**
 * The parameters of a hash, a search part or a given text. The `#` of a hash is dropped here; `URLSearchParams` drops
 * one leading `?` itself. Nothing more: a second `#` or `?` belongs to the first name, as for a page that reads
 * `new URLSearchParams(location.hash.slice(1))` or `new URLSearchParams(location.search)`.
 */
function parse(text: string): URLSearchParams {
  return new URLSearchParams(text.startsWith('#') ? text.slice(1) : text);
}

function parseFlag(v: string): boolean | null {
  if (v === '' || v === '1' || v === 'true') return true;
  if (v === '0' || v === 'false') return false;
  return null;
}

/** Reads the page's parameters over `defaults`. See `PageParams`. */
export function pageParams<T extends Record<string, PageParamValue>>(defaults: T, options: PageParamsOptions = {}): PageParams<T> {
  const from = options.from ?? 'hash';
  const q = parse(options.text ?? readAddress(from));
  const values: Record<string, PageParamValue> = {};
  for (const [name, d] of Object.entries(defaults)) {
    const v = q.get(name);
    if (v === null) values[name] = d;
    else if (typeof d === 'number') values[name] = Number.isFinite(Number(v)) ? Number(v) : d;
    else if (typeof d === 'boolean') values[name] = parseFlag(v) ?? d;
    else values[name] = v;
  }
  return {
    values: Object.freeze(values) as PageParams<T>['values'],
    given: (name) => q.has(name),
    text: (name) => q.get(name),
    write(changes) {
      if (typeof location === 'undefined' || typeof history === 'undefined') return;
      const now = parse(readAddress(from));
      for (const [k, v] of Object.entries(changes)) {
        if (v === null) now.delete(k);
        else now.set(k, typeof v === 'boolean' ? (v ? '1' : '0') : String(v));
      }
      const text = now.toString();
      if (from === 'hash') history.replaceState(history.state, '', `${location.pathname}${location.search}${text ? `#${text}` : ''}`);
      else history.replaceState(history.state, '', `${location.pathname}${text ? `?${text}` : ''}${location.hash}`);
    },
  };
}
