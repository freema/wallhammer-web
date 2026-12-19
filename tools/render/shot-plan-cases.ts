// Cases of check:render for the decisions of the picture and shader tools that need no browser (tools/shot/plan.mjs):
// the order in which shot.mjs sets a view and the clocks (the command line over a preset over the default time, and
// `--tick` over `--time` on one clock), run on stand-ins of the pages' `__wh`; the views asked for that a page lacks;
// the pages of a whole shader run against shader-counts.json in both directions.

import fs from 'node:fs';
import { comparePages, missingViews, pageCalls } from '../shot/plan.mjs';
import { SHADER_VARIANTS } from '../shot/shader-variants.mjs';
import { fail, pass, type Result } from './result.ts';

type Shot = Parameters<typeof pageCalls>[0];
interface View {
  name: string;
  hour?: number;
  time?: number;
}

/** A page whose `setTime` and `setTick` drive one clock of `hz` ticks a second, and whose presets may set it. */
function oneClockPage(hz: number) {
  const state = { tick: -1, hour: -1, view: 'start' };
  const wh: Record<string, (a: never) => void> = {
    setTime: (s: number) => void (state.tick = Math.round(s * hz)),
    setTick: (n: number) => void (state.tick = Math.round(n)),
    setTimeOfDay: (h: number) => void (state.hour = h),
    setView: (v: View) => {
      state.view = v.name;
      if (v.hour !== undefined) state.hour = v.hour;
      if (v.time !== undefined) state.tick = Math.round(v.time * hz);
    },
  };
  return { state, wh };
}

/** A page with two clocks: the animation time and a simulation's tick. */
function twoClockPage() {
  const state = { time: -1, tick: -1, hour: -1, view: 'start' };
  const wh: Record<string, (a: never) => void> = {
    setTime: (s: number) => void (state.time = s),
    setTick: (n: number) => void (state.tick = n),
    setTimeOfDay: (h: number) => void (state.hour = h),
    setView: (v: View) => void (state.view = v.name),
  };
  return { state, wh };
}

function run<S>(page: { state: S; wh: Record<string, (a: never) => void> }, shot: Shot): S {
  for (const [member, argument] of pageCalls(shot)) page.wh[member]!(argument as never);
  return page.state;
}

const PLAIN: View = { name: 'plain' };
const NIGHT: View = { name: 'night', hour: 22.5 };
const LATER: View = { name: 'later', time: 40 };

/** The command line over the preset over the default time; `--tick` over `--time` where they share a clock. */
function clockPrecedence(): Result {
  const problems: string[] = [];
  const want = (what: string, got: unknown, expected: unknown): void => {
    if (JSON.stringify(got) !== JSON.stringify(expected)) problems.push(`${what}: ${JSON.stringify(got)}, not ${JSON.stringify(expected)}`);
  };
  const base = { tod: null, time: 0, timeGiven: false, tick: null };
  // One clock, 60 ticks a second.
  want('--tick 600 alone', run(oneClockPage(60), { ...base, view: PLAIN, tick: 600 }).tick, 600);
  want('--tick 600 with --time 12', run(oneClockPage(60), { ...base, view: PLAIN, tick: 600, time: 12, timeGiven: true }).tick, 600);
  want('--time 12 alone', run(oneClockPage(60), { ...base, view: PLAIN, time: 12, timeGiven: true }).tick, 720);
  want('nothing given', run(oneClockPage(60), { ...base, view: PLAIN }).tick, 0);
  want("a preset's own time", run(oneClockPage(60), { ...base, view: LATER }).tick, 2400);
  want("--time 5 over a preset's time", run(oneClockPage(60), { ...base, view: LATER, time: 5, timeGiven: true }).tick, 300);
  want("--tick 7 over a preset's time", run(oneClockPage(60), { ...base, view: LATER, tick: 7 }).tick, 7);
  want('--time 0 given keeps 0', run(oneClockPage(60), { ...base, view: LATER, time: 0, timeGiven: true }).tick, 0);
  // The hour of the day.
  want("a preset's own hour", run(oneClockPage(60), { ...base, view: NIGHT }).hour, 22.5);
  want("--tod 12 over a preset's hour", run(oneClockPage(60), { ...base, view: NIGHT, tod: 12 }).hour, 12);
  // Two clocks: both hold, and the animation time is frozen at 0 by default.
  want('two clocks, --tick 600', run(twoClockPage(), { ...base, view: PLAIN, tick: 600 }), { time: 0, tick: 600, hour: -1, view: 'plain' });
  want('two clocks, --time 3 --tick 600 --tod 13', run(twoClockPage(), { view: PLAIN, tod: 13, time: 3, timeGiven: true, tick: 600 }), { time: 3, tick: 600, hour: 13, view: 'plain' });
  // The view the page opened in is kept: no setView, the clocks as asked.
  want('the current view', run(twoClockPage(), { ...base, view: null, tick: 5 }), { time: 0, tick: 5, hour: -1, view: 'start' });
  want('the calls of a full shot', pageCalls({ view: NIGHT, tod: 12, time: 3, timeGiven: true, tick: 9 }).map(([m]) => m), ['setView', 'setTimeOfDay', 'setTime', 'setTick']);
  want('the calls of a default shot', pageCalls({ ...base, view: PLAIN }).map(([m]) => m), ['setTime', 'setView']);
  if (problems.length) return fail(problems.join('; '));
  return pass('one clock: --tick 600 shows tick 600 with and without --time, a preset keeps its time against the default 0 and loses to --time and --tick; --tod wins over a preset hour; two clocks both hold');
}

/** Views asked for that the page lacks. */
function viewsAsked(): Result {
  const names = ['free-low', 'free-mid', 'free-high'];
  const problems: string[] = [];
  const want = (wanted: string[], expected: string[]): void => {
    const got = missingViews(wanted, names);
    if (JSON.stringify(got) !== JSON.stringify(expected)) problems.push(`asked ${wanted.join(',')}: missing ${JSON.stringify(got)}, not ${JSON.stringify(expected)}`);
  };
  want(['free-low', 'free-high'], []);
  want(['origin', 'far'], ['origin', 'far']);
  want(['free-low', 'far', 'far'], ['far']);
  want([], []);
  if (problems.length) return fail(problems.join('; '));
  return pass('every asked view that the page lacks is named once; a full match names none');
}

/** A page or a variant that leaves the run, and one that nobody counted, are both seen in a whole run. */
function shaderPages(): Result {
  const problems: string[] = [];
  const counts = JSON.parse(fs.readFileSync(new URL('../shot/shader-counts.json', import.meta.url), 'utf8')) as Record<string, number>;
  const variants: readonly string[] = SHADER_VARIANTS;
  const examples = Object.keys(counts).filter((n) => !variants.includes(n));
  const want = (what: string, got: { missing: string[]; unlisted: string[] }, missing: string[], unlisted: string[]): void => {
    if (JSON.stringify(got) !== JSON.stringify({ missing, unlisted })) problems.push(`${what}: ${JSON.stringify(got)}, not ${JSON.stringify({ missing, unlisted })}`);
  };
  // The file as it is: the whole run with the variants is exactly its keys, and every variant is counted.
  want('the whole run', comparePages(counts, [...examples, ...variants], variants, true), [], []);
  want('the run without variants', comparePages(counts, examples, variants, false), [], []);
  if (examples.length === 0 || variants.length === 0) problems.push('shader-counts.json or the variant list is empty');
  // A page that the server no longer lists, a variant taken off the list, a new page.
  const gone = examples[0]!;
  want('an example gone', comparePages(counts, [...examples.slice(1), ...variants], variants, true), [gone], []);
  want('an example gone, no variants', comparePages(counts, examples.slice(1), variants, false), [gone], []);
  want('a variant gone', comparePages(counts, [...examples, ...variants.slice(1)], variants, true), [variants[0]!], []);
  want('a new page', comparePages(counts, [...examples, 'new-page', ...variants], variants, true), [], ['new-page']);
  want('a new variant', comparePages(counts, [...examples, ...variants, 'endless#new=1'], [...variants, 'endless#new=1'], true), [], ['endless#new=1']);
  want('nothing discovered', comparePages({ a: 1, 'a#x=1': 2 }, [], ['a#x=1'], true), ['a', 'a#x=1'], []);
  if (problems.length) return fail(problems.join('; '));
  return pass(`shader-counts.json holds the ${examples.length} examples and the ${variants.length} variants of the list; a page or variant missing from a whole run and a page without a count are both reported`);
}

export const SHOT_PLAN_CASES: [string, () => Result][] = [
  ['shot-clock-precedence', clockPrecedence],
  ['shot-views-asked', viewsAsked],
  ['shader-pages-both-ways', shaderPages],
];
