// Shader includes: named pieces of GLSL a source pulls in with a line `#include <name>`. An include may name the
// includes it needs (`needs`); expansion writes each of them before it unless the source has them already, and every
// include once per source, so a material lists only what it calls. A source that already lists its includes in
// their order (each once) expands to the same text as without the needs.
//
// Expansion also records where every line of the result came from (`SourceStretch` of gpu): the renderer hands the
// map to the device, and a compile error names the include and the include's own line.

import type { SourceStretch } from '../gpu/index.ts';

/** Options of `Renderer.defineInclude`. */
export interface IncludeOptions {
  /**
   * Includes this one calls into, written before it (in this order, each with its own needs first) where the source
   * has not included them yet. Never `header`, which every source names itself as its first line. Default none.
   */
  needs?: readonly string[];
}

/** A registered include: its text and the includes it needs. */
export interface IncludeEntry {
  readonly glsl: string;
  readonly needs: readonly string[];
}

/** An expanded source: its text and where its lines came from. */
export interface ExpandedSource {
  text: string;
  stretches: SourceStretch[];
}

/** An include line: the whole line, ending with its newline. */
const INCLUDE_LINE = /^#include <([\w-]+)>\n/gm;
/** What an include's name may be. */
const INCLUDE_NAME = /^[\w-]+$/;

/** Checks a name and its needs before they are registered; throws on a bad one. */
export function checkInclude(name: string, needs: readonly string[]): void {
  if (!INCLUDE_NAME.test(name)) throw new Error(`Shader include name "${name}": only letters, digits, _ and -`);
  for (const n of needs) {
    if (!INCLUDE_NAME.test(n)) throw new Error(`Shader include <${name}> needs "${n}": not an include name`);
    if (n === 'header') throw new Error(`Shader include <${name}> needs <header>: every source starts with #include <header> itself`);
    if (n === name) throw new Error(`Shader include <${name}> needs itself`);
  }
}

function newlines(text: string): number {
  let n = 0;
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) n++;
  return n;
}

/**
 * Replaces the include lines of `src` with the registered texts (`find`), each preceded by the includes it needs that
 * were not written yet, every include once; `afterHeader` follows the text of `header`. Throws on an unknown include
 * (naming the include that needed it) and on includes that need each other in a circle.
 */
export function expandIncludes(src: string, find: (name: string) => IncludeEntry | undefined, afterHeader = ''): ExpandedSource {
  const parts: string[] = [];
  const stretches: SourceStretch[] = [];
  let outLine = 1;
  const push = (text: string, include: string | null, line: number): void => {
    if (text.length === 0) return;
    stretches.push({ at: outLine, include, line });
    parts.push(text);
    outLine += newlines(text);
  };
  const written = new Set<string>();
  const emit = (name: string, chain: readonly string[]): void => {
    if (written.has(name)) return;
    if (chain.includes(name)) throw new Error(`Shader includes need each other in a circle: ${[...chain, name].map((n) => `<${n}>`).join(' → ')}`);
    const entry = find(name);
    if (entry === undefined) throw new Error(chain.length > 0 ? `Unknown shader include <${name}>, needed by <${chain[chain.length - 1]}>` : `Unknown shader include <${name}>`);
    for (const need of entry.needs) emit(need, [...chain, name]);
    written.add(name);
    push(name === 'header' ? entry.glsl + afterHeader : entry.glsl, name, 1);
  };
  let last = 0;
  let line = 1;
  for (const m of src.matchAll(INCLUDE_LINE)) {
    const own = src.slice(last, m.index);
    push(own, null, line);
    line += newlines(own) + 1;
    emit(m[1]!, []);
    last = m.index + m[0].length;
  }
  push(src.slice(last), null, line);
  return { text: parts.join(''), stretches };
}
