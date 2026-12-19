// The decisions of the picture and shader tools that need no browser, kept apart so a check can run them in plain
// Node (tools/render/shot-plan-cases.ts): the order in which shot.mjs sets a view and the clocks on an example page,
// the views asked for that a page does not have, and the pages of a shader run against shader-counts.json.

/**
 * The calls shot.mjs makes on an example page's `__wh` for one picture, in order: `[member, argument]`.
 *
 * Precedence, lowest first:
 *   1. the default animation time 0 (only when `--time` was not given: it freezes the animation for a picture that
 *      is the same every run),
 *   2. the view, with whatever its preset sets itself (an hour, a time of its own),
 *   3. what the command line says: `--tod`, then `--time`, then `--tick`.
 * So a preset never overrides the command line, and the default time never overrides a preset or `--tick`. Where a
 * page's `setTime` and `setTick` drive the same clock (a tick is 1 / hz seconds of it), `--tick` is applied last and
 * wins over `--time`; where they are two clocks (animation time and simulation), both hold.
 *
 * @param {{ view: object | null, tod: number | null, time: number, timeGiven: boolean, tick: number | null }} shot
 *   `view` null: the view the page opened in is kept.
 * @returns {[string, unknown][]}
 */
export function pageCalls({ view, tod, time, timeGiven, tick }) {
  const calls = [];
  if (!timeGiven) calls.push(['setTime', time]);
  if (view !== null) calls.push(['setView', view]);
  if (tod !== null) calls.push(['setTimeOfDay', tod]);
  if (timeGiven) calls.push(['setTime', time]);
  if (tick !== null) calls.push(['setTick', tick]);
  return calls;
}

/**
 * The names of `wanted` that are not among `names`, each once, in the order asked.
 * @param {readonly string[]} wanted
 * @param {readonly string[]} names
 * @returns {string[]}
 */
export function missingViews(wanted, names) {
  return [...new Set(wanted)].filter((n) => !names.includes(n));
}

/**
 * The pages of a whole shader run against the pages of shader-counts.json, in both directions.
 *
 * @param {Readonly<Record<string, number>>} counts shader-counts.json
 * @param {readonly string[]} discovered the pages of the run that the counts speak of: the examples the server
 *   lists, and with `variants` the listed variants (not the pages of `--more`)
 * @param {readonly string[]} variantNames every variant there is (shader-variants.mjs)
 * @param {boolean} variants whether the run includes the variants
 * @returns {{ missing: string[], unlisted: string[] }} `missing`: in the counts and not in the run (a page or a
 *   variant that disappeared from discovery); `unlisted`: in the run and not in the counts (a new page nobody counted)
 */
export function comparePages(counts, discovered, variantNames, variants) {
  const expected = Object.keys(counts).filter((n) => variants || !variantNames.includes(n));
  return {
    missing: expected.filter((n) => !discovered.includes(n)),
    unlisted: [...new Set(discovered)].filter((n) => !Object.hasOwn(counts, n)),
  };
}
