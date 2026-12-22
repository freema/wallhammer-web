// Cases of `check:streaming` for the cost of a streaming step while the viewer moves (every step plans):
//   - step-plan-equal: three scripted runs of 200 steps of a viewer that stands, flies and stands again: the
//     manager alone with levels by screen-space error (a GPU ceiling, prefetch) and by `splitLevel`, with failing jobs,
//     `refresh`, `clearFailures`, a changing GPU reserve and a lost context; and a `StreamedWorld` with `uploadAhead`
//     over a provider that answers at once, on a clock that counts its own reads. Per step: the requests, cancels,
//     uploads in their order, releases, evictions, the drawn cover, the wanted and ahead cells, the counters, the request
//     log; for the world also its draw list, the cells it announced and released in their order and its stats. Equal to
//     a digest recorded from the streaming before the planning stopped copying and sorting every record per step
//     (`step-plan-trace.json`): what a step decides, and in which order, does not change, only how it is worked out;
//   - step-plan-no-full-sort: while the viewer moves, no step that plans sorts the whole list of tracked cells (the
//     manager keeps them in cell order as they come and go);
//   - step-upload-cell-ms: the stats name the time of the last upload of one cell and the longest one.
// Each case states numbers, so a pass is never empty.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { FACE_FLAT, FlatWorld, cellKey } from '../../packages/wallhammer-web/src/gen-core/index.ts';
import type { CellId } from '../../packages/wallhammer-web/src/gen-core/index.ts';
import { DEFAULT_STREAMING, StreamingManager } from '../../packages/wallhammer-web/src/world/index.ts';
import type { CellRequest, StreamingActions, StreamingConfig, Ticket } from '../../packages/wallhammer-web/src/world/index.ts';
import { StreamedWorld } from '../../packages/wallhammer-web/src/runtime/streaming.ts';
import { EMPTY, fakeRenderer, statsAsRecorded } from './fakes.ts';

interface Result {
  ok: boolean;
  detail: string;
}
const pass = (detail: string): Result => ({ ok: true, detail });
const fail = (detail: string): Result => ({ ok: false, detail });

const SHAPE = new FlatWorld();
const BASE: StreamingConfig = { ...DEFAULT_STREAMING, shape: SHAPE, face: FACE_FLAT, rootLevel: 4, leafLevel: 9, maxInFlight: 12, prefetch: 0.5, memoryBudgetBytes: 14_000_000 };
const SCREEN: StreamingConfig = {
  ...BASE,
  prefetch: 0.2,
  hysteresis: 0.3,
  memoryBudgetBytes: 1e9,
  screenError: { errorPerEdge: 1 / 256, minErrorPerEdge: 1 / 1024, maxErrorPx: 2, maxCells: 400, pixelsPerRadian: 1158 },
  gpuBudgetBytes: 9_000_000,
};
const STEPS = 200;
/** Steps of the flight: the viewer stands before and after. */
const FLY_FROM = 20;
const FLY_TO = 160;

/** Where the viewer is at step `s`: stands, flies east and a little north at 60 m a step, stands. */
function ticketsAt(s: number): Ticket[] {
  const k = Math.min(Math.max(s - FLY_FROM, 0), FLY_TO - FLY_FROM);
  const x = k * 60;
  const z = k * 13;
  const moving = s >= FLY_FROM && s < FLY_TO;
  const t: Ticket[] = [{ id: 'camera', kind: 'camera', center: [x, 0, z], altitude: 120, base: 0, dir: [1, 0.2] }];
  if (moving) t.push({ id: 'predict', kind: 'predict', center: [x + 600, 0, z + 130], altitude: 120, base: 1, dir: [1, 0.2] });
  return t;
}

/** Events between steps of the script, by step. */
function scriptedEvents(m: StreamingManager, s: number): void {
  if (s === 60) m.refresh(m.drawn().slice(0, 4));
  if (s === 100) m.gpuReserveBytes = 1_200_000;
  if (s === 110) m.gpuReserveBytes = 0;
  if (s === 120) m.clearFailures();
  if (s === 150) m.dropResident();
}

const keyList = (l: readonly CellId[]): string => l.map(cellKey).join(',');

/**
 * The manager alone with a fake executor: jobs finish a step after their request, ten per step; every 19th job fails
 * before step 130; six uploads per step. One line per step with everything a caller can read, then the request log.
 * `around` runs each step's `update` itself (for the sort count).
 */
function managerRun(config: StreamingConfig, around?: (m: StreamingManager, s: number, update: () => void) => void): string[] {
  const m = new StreamingManager(config);
  const queue: { req: CellRequest; due: number }[] = [];
  const lines: string[] = [];
  let jobs = 0;
  for (let s = 0; s < STEPS; s++) {
    scriptedEvents(m, s);
    let a = null as StreamingActions | null;
    const run = (): void => void (a = m.update(ticketsAt(s)));
    if (around) around(m, s, run);
    else run();
    if (a === null) throw new Error('step without an update');
    const act: StreamingActions = a;
    for (const c of act.cancels) {
      const i = queue.findIndex((j) => j.req.key === c.key && j.req.epoch === c.epoch);
      if (i >= 0) queue.splice(i, 1);
    }
    for (const r of act.requests) queue.push({ req: r, due: s + 1 });
    for (const c of act.uploads.slice(0, 6)) m.resident(c, 20_000 + 1000 * c.level);
    let done = 0;
    for (let i = 0; i < queue.length && done < 10; ) {
      if (queue[i]!.due > s) {
        i++;
        continue;
      }
      const { req } = queue.splice(i, 1)[0]!;
      jobs++;
      if (s < 130 && jobs % 19 === 0) m.fail(req);
      else {
        const ok = m.complete(req, 30_000 + 500 * req.cell.level, 0.05 * (req.cell.level + 1));
        if (ok && m.state(req.cell) === 'RESIDENT') m.swapped(req.cell, 21_000);
      }
      done++;
    }
    lines.push(
      [
        s,
        `req ${act.requests.map((r) => `${r.key}@${r.epoch}`).join(',')}`,
        `can ${act.cancels.map((r) => `${r.key}@${r.epoch}`).join(',')}`,
        `up ${keyList(act.uploads)}`,
        `rel ${keyList(act.releases)}`,
        `ev ${keyList(act.evictions)}`,
        `drawn ${keyList(m.drawn())}`,
        `wanted ${keyList(m.wanted())}`,
        `ahead ${keyList(m.ahead())}`,
        `c ${JSON.stringify(m.counters())}`,
        `p ${JSON.stringify(m.gpuPressure())} ${JSON.stringify(m.refreshes())} ${m.settled} ${m.prefetched} ${m.stale} ${JSON.stringify(m.planPasses())}`,
      ].join(' | '),
    );
  }
  return [...lines, ...m.log];
}

/**
 * A `StreamedWorld` with `uploadAhead` over a provider that answers at once, on a clock that moves 0.25 ms per read (so
 * the upload budget admits a known number of cells per frame). One line per step: its draw list, the cells announced
 * and released in their order, its stats; then the manager's request log.
 */
async function worldRun(): Promise<string[]> {
  let clock = 0;
  const now = (): number => (clock += 0.25);
  const provider = { name: 'instant', blocking: false, request: (cell: CellId) => Promise.resolve({ content: EMPTY(cell), bytes: null, origin: 'generated' as const, ms: 1 }) };
  const w = new StreamedWorld({ renderer: fakeRenderer(), provider, materials: {}, config: { ...BASE, memoryBudgetBytes: 1e9 }, uploadAhead: true, uploadMsPerFrame: 2, now });
  const events: string[] = [];
  w.listen({ resident: (c) => void events.push(`+${cellKey(c)}`), released: (c) => void events.push(`-${cellKey(c)}`) });
  const lines: string[] = [];
  for (let s = 0; s < STEPS; s++) {
    const t = ticketsAt(s);
    w.setTickets(t);
    w.setEye([t[0]!.center[0], 120, t[0]!.center[2]]);
    if (s === 60) w.refresh(w.manager.drawn().slice(0, 4));
    w.step();
    await new Promise((r) => setTimeout(r, 0));
    const st = statsAsRecorded(w.stats());
    const drawList = (w as unknown as { drawList: { key: string }[] }).drawList;
    lines.push(`${s} | list ${drawList.map((g) => g.key).join(',')} | ev ${events.splice(0).join(',')} | s ${JSON.stringify(st)}`);
  }
  const log = [...w.manager.log];
  w.dispose();
  return [...lines, ...log];
}

/** The runs of the trace, by name. */
export async function stepPlanRuns(): Promise<Record<string, string[]>> {
  return { 'manager, screen error': managerRun(SCREEN), 'manager, split level': managerRun(BASE), 'world, upload ahead': await worldRun() };
}

const sha = (lines: readonly string[]): string => createHash('sha256').update(lines.join('\n')).digest('hex');
/** Digest of a run: the number of lines, the SHA-256 of all of them, and of every step's line (first 12 hex digits). */
export function stepPlanDigest(lines: readonly string[]): { lines: number; sha256: string; steps: string[] } {
  return { lines: lines.length, sha256: sha(lines), steps: lines.slice(0, STEPS).map((l) => sha([l]).slice(0, 12)) };
}

/** The committed digest of the runs before the change (`step-plan-trace.json`). */
const TRACE = new URL('./step-plan-trace.json', import.meta.url);

async function stepPlanEqual(): Promise<Result> {
  if (!existsSync(TRACE)) return fail(`no digest of the streaming before the change at ${TRACE.pathname}`);
  const want = JSON.parse(readFileSync(TRACE, 'utf8')) as { runs: Record<string, ReturnType<typeof stepPlanDigest>> };
  const runs = await stepPlanRuns();
  const notes: string[] = [];
  for (const [name, lines] of Object.entries(runs)) {
    const got = stepPlanDigest(lines);
    const w = want.runs[name];
    if (!w) return fail(`${name}: no recorded digest`);
    if (got.sha256 !== w.sha256) {
      const i = got.steps.findIndex((h, k) => h !== w.steps[k]);
      return fail(`${name}: differs from the recorded run ${i >= 0 ? `first at step ${i}: ${lines[i]!.slice(0, 400)}` : `in the request log (${got.lines} lines, ${w.lines} recorded)`}`);
    }
    const reqs = lines.slice(0, STEPS).reduce((n, l) => n + (/\| req [^ |]/.test(l) ? 1 : 0), 0);
    notes.push(`${name} ${got.lines} lines${reqs ? `, ${reqs} steps with requests` : ''}`);
  }
  return pass(`${STEPS} steps each, equal to the recorded digest: ${notes.join('; ')}`);
}

/** While the viewer moves, no planning step sorts the whole list of tracked cells. */
async function noFullSort(): Promise<Result> {
  const proto = Array.prototype as unknown as { sort: (this: unknown[], cmp?: (a: unknown, b: unknown) => number) => unknown[] };
  const sort = proto.sort;
  let full = 0;
  let sorted = 0;
  let planned = 0;
  let tracked = 0;
  managerRun(SCREEN, (m, s, update) => {
    if (s < FLY_FROM + 10 || s >= FLY_TO) return update();
    const cells = (m as unknown as { cells: Map<string, unknown> }).cells;
    const p0 = m.planPasses().planned;
    proto.sort = function (this: unknown[], cmp?: (a: unknown, b: unknown) => number): unknown[] {
      sorted += this.length;
      if (cells.size >= 100 && this.length >= 0.9 * cells.size) full++;
      return sort.call(this, cmp);
    };
    try {
      update();
    } finally {
      proto.sort = sort;
    }
    planned += m.planPasses().planned - p0;
    tracked = Math.max(tracked, cells.size);
  });
  const detail = `${planned} planning steps while moving (up to ${tracked} tracked cells): ${full} sorts of the whole list of cells, ${(sorted / Math.max(1, planned)).toFixed(0)} elements sorted per step`;
  if (planned < 100) return fail(`not enough planning steps: ${detail}`);
  if (full !== 0) return fail(detail);
  return pass(detail);
}

/**
 * The upload time of one cell in the stats, on a clock that moves 0.25 ms per read: one cell takes 7 ms more (its
 * listener moves the clock while the upload is timed). `uploadCellMsMax` is that cell's 7.25 ms, `uploadCellMsLast`
 * the 0.25 ms of the last cell, the average lies between.
 */
async function uploadCellMs(): Promise<Result> {
  let clock = 0;
  const now = (): number => (clock += 0.25);
  const provider = { name: 'instant', blocking: false, request: (cell: CellId) => Promise.resolve({ content: EMPTY(cell), bytes: null, origin: 'generated' as const, ms: 1 }) };
  const w = new StreamedWorld({ renderer: fakeRenderer(), provider, materials: {}, config: { ...BASE, memoryBudgetBytes: 1e9 }, now });
  let slowSeen = false;
  w.listen({
    resident: (c) => {
      if (cellKey(c) !== '7/4/0/0') return;
      slowSeen = true;
      clock += 7;
    },
  });
  w.setTickets(ticketsAt(0));
  w.setEye([0, 120, 0]);
  for (let s = 0; s < 200 && !w.settled; s++) {
    w.step();
    await new Promise((r) => setTimeout(r, 0));
  }
  const st = w.stats();
  w.dispose();
  const detail = `settled ${w.settled}, slow cell uploaded ${slowSeen}: uploadCellMsMax ${st.uploadCellMsMax}, uploadCellMsLast ${st.uploadCellMsLast}, uploadMsAvg ${st.uploadMsAvg.toFixed(3)}`;
  if (!slowSeen || st.uploadCellMsMax !== 7.25 || st.uploadCellMsLast !== 0.25 || !(st.uploadMsAvg > 0.25 && st.uploadMsAvg < 7.25)) return fail(detail);
  return pass(detail);
}

export const STEP_PLAN_CASES: [string, () => Promise<Result>, number][] = [
  ['step-plan-equal', stepPlanEqual, 60_000],
  ['step-plan-no-full-sort', noFullSort, 30_000],
  ['step-upload-cell-ms', uploadCellMs, 20_000],
];
