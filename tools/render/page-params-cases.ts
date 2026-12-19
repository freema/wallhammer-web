// Cases of check:render for the page's parameters (`pageParams` of platform), in plain Node with a stand-in
// `location`: every address is read as the pages read theirs before the helper (`new URLSearchParams(
// location.hash.slice(1))`, `new URLSearchParams(location.search)`), also where the address is odd (a second `#` or
// `?`, an empty hash, a repeated name, `+` and percent-encoding, a name without `=`); the values come back as their
// defaults' types, and their types are the primitives, not the literals of the defaults (checked by the compiler:
// `pnpm typecheck` reads this file).

import { pageParams } from '../../packages/wallhammer-web/src/platform/index.ts';
import type { PageParams } from '../../packages/wallhammer-web/src/platform/index.ts';
import { fail, pass, type Result } from './result.ts';

/** True only for two types that are the same. */
type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

// Literal defaults (`as const`, or a constant's own literal type) give values of the primitive types: the address
// may hold any number, flag or word.
const literal = pageParams({ seed: 7, enabled: false, mode: 'day' } as const, { text: 'seed=12&enabled=1&mode=night' });
const widened: Same<typeof literal.values, { readonly seed: number; readonly enabled: boolean; readonly mode: string }> = true;
const plain = pageParams({ seed: 7, enabled: false, mode: 'day' }, { text: '' });
const unchanged: Same<typeof plain.values, { readonly seed: number; readonly enabled: boolean; readonly mode: string }> = true;
const typed: Same<PageParams<{ a: 1 | 2; b: true; c: number | string }>['values'], { readonly a: number; readonly b: boolean; readonly c: number | string }> = true;
// @ts-expect-error A value is not its default's literal: 12 may come back for a default of 7.
const narrow: 7 = literal.values.seed;
void narrow;

/** Runs `run` with a stand-in `location`, and puts back what was there. */
function withAddress<T>(hash: string, search: string, run: () => T): T {
  const g = globalThis as { location?: unknown };
  const had = Object.getOwnPropertyDescriptor(g, 'location');
  Object.defineProperty(g, 'location', { value: { hash, search, pathname: '/page/' }, configurable: true, writable: true });
  try {
    return run();
  } finally {
    if (had) Object.defineProperty(g, 'location', had);
    else delete g.location;
  }
}

const NAMES = ['world', '#world', '?world', 'a', 'b', 'name', 'flag', 'arrival', '?arrival', ''];

/** The address read by the helper and by hand, as the pages did: the same names given, the same texts. */
function asByHand(): Result {
  const problems: string[] = [];
  const same = (what: string, mine: { given(n: string): boolean; text(n: string): string | null }, byHand: URLSearchParams): void => {
    for (const n of NAMES) {
      if (mine.given(n) !== byHand.has(n) || mine.text(n) !== byHand.get(n)) problems.push(`${what}: '${n}' is ${mine.given(n) ? `'${mine.text(n)}'` : 'not given'}, by hand ${byHand.has(n) ? `'${byHand.get(n)}'` : 'not given'}`);
    }
  };
  // A hash as `location.hash` holds it: empty, or from its `#` on.
  const hashes = ['', '#', '#world=0', '##world=0', '#?world=0', '#world=0&world=2', '#a=1+2&b=%41%2B&name=x%20y', '#flag&a=', '#=5&a=1', '#a=1#world=0', '#&&a=1&'];
  for (const hash of hashes) {
    withAddress(hash, '', () => {
      same(`hash '${hash}'`, pageParams({}), new URLSearchParams(hash.slice(1)));
      // A page that kept the hash it was opened with hands it back with its `#`.
      same(`text '${hash}'`, pageParams({}, { text: hash }), new URLSearchParams(hash.slice(1)));
    });
  }
  const searches = ['', '?', '?arrival=1', '??arrival=1', '?#arrival=1', '?a=1+2&b=%41%2B', '?flag&a=', '?arrival=1&arrival=0'];
  for (const search of searches) {
    withAddress('#world=3', search, () => same(`search '${search}'`, pageParams({}, { from: 'search' }), new URLSearchParams(search)));
  }
  // A text without a mark is read as it stands.
  for (const text of ['world=2&life=0&rate=0&clouds=0', 'a=1+2&b=%41%2B', 'flag']) same(`text '${text}'`, pageParams({}, { text }), new URLSearchParams(text));
  // Outside a page there is nothing to read, and nothing fails.
  const none = pageParams({ a: 1 });
  if (none.values.a !== 1 || none.given('a')) problems.push('without a location the default is not kept');
  none.write({ a: 2 });
  if (problems.length) return fail(problems.join('; '));
  return pass(`${hashes.length} hashes (also handed back as text), ${searches.length} search parts and 3 plain texts give the names and texts of URLSearchParams read by hand: one leading '#' is the hash's own, a second one or a '?' after a '?' belongs to the first name`);
}

/** Values by their defaults' types; the static types above are the primitives. */
function valuesByType(): Result {
  const problems: string[] = [];
  if (!widened || !unchanged || !typed) problems.push('the type checks are off');
  const v = literal.values;
  if (v.seed !== 12 || v.enabled !== true || v.mode !== 'night') problems.push(`literal defaults read as ${JSON.stringify(v)}`);
  const read = (text: string) => pageParams({ n: 5, on: false, off: true, word: 'w' }, { text }).values;
  const cases: [string, ReturnType<typeof read>][] = [
    ['', { n: 5, on: false, off: true, word: 'w' }],
    ['n=2.5&on=1&off=0&word=x+y', { n: 2.5, on: true, off: false, word: 'x y' }],
    ['n=abc&on=yes&off=no', { n: 5, on: false, off: true, word: 'w' }],
    ['n=Infinity&on&off=false&word=', { n: 5, on: true, off: false, word: '' }],
    ['n=1&n=2&on=true', { n: 1, on: true, off: true, word: 'w' }],
    ['#n=-3e2&word=%23a', { n: -300, on: false, off: true, word: '#a' }],
  ];
  for (const [text, want] of cases) {
    const got = read(text);
    if (JSON.stringify(got) !== JSON.stringify(want)) problems.push(`'${text}' reads as ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
    if (!Object.isFrozen(got)) problems.push(`'${text}': the values can be written`);
  }
  if (problems.length) return fail(problems.join('; '));
  return pass(`${cases.length} texts read as numbers, flags and words over their defaults; values of literal defaults are typed number, boolean and string`);
}

export const PAGE_PARAMS_CASES: [string, () => Result][] = [
  ['page-params-as-by-hand', asByHand],
  ['page-params-values', valuesByType],
];
