// The page's global object and its address, for the script interface of a page (`exposeScriptApi` of tools): the
// only place that names the global object to put something on it.

import type { Disposer } from '../base/dispose.ts';

/**
 * Sets the property `name` of the page's global object (`window` in a page, `globalThis` anywhere) to `value`, where a
 * script running in the page (a picture tool, a test, an agent) finds it. Returns a function that takes it off again:
 * the property gets back the value it had before, or is deleted when it had none. Does nothing when the property
 * holds another value by then (someone set it since).
 */
export function exposeGlobal(name: string, value: unknown): Disposer {
  const g = globalThis as Record<string, unknown>;
  const had = Object.prototype.hasOwnProperty.call(g, name);
  const before = g[name];
  g[name] = value;
  let done = false;
  return () => {
    if (done) return;
    done = true;
    if (g[name] !== value) return;
    if (had) g[name] = before;
    else delete g[name];
  };
}

/** The URL hash of the page as it stands, without `#`; empty outside a page. */
export function addressHash(): string {
  return typeof location === 'undefined' ? '' : location.hash.replace(/^#/, '');
}
