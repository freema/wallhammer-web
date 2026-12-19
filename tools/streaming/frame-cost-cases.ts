// Cases of `check:streaming` for the cost of a frame in which nothing relevant changed:
//   - the streaming manager answers a step without planning when its tickets and its cells are as they were at the
//     last step that planned (`StreamingConfig.replan`), and every result is the same as with planning in every step:
//     actions, request log, drawn cover, counters, blend ranges, GPU pressure, over a script with a standing and a
//     moving camera, failing jobs and their retries, `refresh`, a GPU ceiling whose reserve changes, `clearFailures`
//     and a lost context; once with levels by `splitLevel`, once by screen-space error;
//   - how many steps plan: none while the camera stands after the cells arrived, every step while it moves;
//   - `ticketMoveM` lets a drifting camera stand; without it every drift plans;
//   - a `StreamedWorld` over a provider that answers at once: a standing camera after settling neither plans nor
//     rebuilds its draw list nor redraws the shadows; a new cell redraws them.
// Each case states numbers, so a pass is never empty.

import { FACE_FLAT, FlatWorld, cellKey } from '../../packages/wallhammer-web/src/gen-core/index.ts';
import type { CellId } from '../../packages/wallhammer-web/src/gen-core/index.ts';
import { DEFAULT_STREAMING, StreamingManager } from '../../packages/wallhammer-web/src/world/index.ts';
import type { CellRequest, StreamingConfig, Ticket } from '../../packages/wallhammer-web/src/world/index.ts';
import { StreamedWorld } from '../../packages/wallhammer-web/src/runtime/streaming.ts';
import type { Renderer } from '../../packages/wallhammer-web/src/render/index.ts';
import { EMPTY, fakeRenderer } from './fakes.ts';

interface Result {
  ok: boolean;
  detail: string;
}
const pass = (detail: string): Result => ({ ok: true, detail });
const fail = (detail: string): Result => ({ ok: false, detail });

const SHAPE = new FlatWorld();
const BASE: StreamingConfig = { ...DEFAULT_STREAMING, shape: SHAPE, face: FACE_FLAT, rootLevel: 4, leafLevel: 9, maxInFlight: 12, memoryBudgetBytes: 14_000_000 };
const SCREEN: StreamingConfig = {
  ...BASE,
  prefetch: 0.2,
  hysteresis: 0.3,
  memoryBudgetBytes: 1e9,
  screenError: { errorPerEdge: 1 / 256, minErrorPerEdge: 1 / 1024, maxErrorPx: 2, maxCells: 400, pixelsPerRadian: 1158 },
  gpuBudgetBytes: 9_000_000,
};

/** Where the camera is at step `s`: stands, flies east, stands, drifts by millimetres, jumps, stands. */
function ticketsAt(s: number): Ticket[] {
  const x = s < 60 ? 0 : s < 110 ? (s - 60) * 70 : s < 200 ? 3500 : s < 230 ? 3500 + (s - 200) * 0.001 : s < 240 ? 3500.03 : 40_000;
  const moving = s >= 60 && s < 110;
  const t: Ticket[] = [{ id: 'camera', kind: 'camera', center: [x, 0, 0], altitude: 120, base: 0, dir: [1, 0] }];
  if (moving) t.push({ id: 'predict', kind: 'predict', center: [x + 300, 0, 0], altitude: 120, base: 1, dir: [1, 0] });
  return t;
}
const STEPS = 380;

/** Events between steps of the script, by step. */
function scriptedEvents(m: StreamingManager, s: number): void {
  if (s === 150) m.refresh(m.drawn().slice(0, 3));
  if (s === 170) m.gpuReserveBytes = 1_500_000;
  if (s === 175) m.gpuReserveBytes = 0;
  if (s === 185) m.clearFailures();
  if (s === 190) m.dropResident();
}

/**
 * The script with a fake executor: jobs finish a step after their request, ten per step; every 23rd job fails before
 * step 140 (and is retried by the manager's own wait); six uploads per step. Returns one line per step with
 * everything a caller can read, and the plan passes.
 */
function runScript(config: StreamingConfig): { lines: string[]; log: string[]; passes: { planned: number; skipped: number }; plannedStill: number; plannedMoving: number; standingSteps: number } {
  const m = new StreamingManager(config);
  const queue: { req: CellRequest; due: number }[] = [];
  const lines: string[] = [];
  let jobs = 0;
  let plannedStill = 0;
  let plannedMoving = 0;
  let standingSteps = 0;
  for (let s = 0; s < STEPS; s++) {
    scriptedEvents(m, s);
    const before = m.planPasses().planned;
    const a = m.update(ticketsAt(s));
    const planned = m.planPasses().planned - before;
    // Right after the requests of a moving step: jobs in flight are cancelled and requested again.
    if (s === 80 || s === 95) m.refresh([...m.wanted(), ...a.requests.map((r) => r.cell)]);
    // A standing camera well after a change (the cells had time to arrive).
    if (s >= STEPS - 50) {
      standingSteps++;
      plannedStill += planned;
    }
    if (s >= 60 && s < 110) plannedMoving += planned;
    for (const c of a.cancels) {
      const i = queue.findIndex((j) => j.req.key === c.key && j.req.epoch === c.epoch);
      if (i >= 0) queue.splice(i, 1);
    }
    for (const r of a.requests) queue.push({ req: r, due: s + 1 });
    for (const c of a.uploads.slice(0, 6)) m.resident(c, 20_000);
    let done = 0;
    for (let i = 0; i < queue.length && done < 10; ) {
      if (queue[i]!.due > s) {
        i++;
        continue;
      }
      const { req } = queue.splice(i, 1)[0]!;
      jobs++;
      if (s < 140 && jobs % 23 === 0) m.fail(req);
      else {
        const ok = m.complete(req, 30_000, 0.05 * (req.cell.level + 1));
        if (ok && m.state(req.cell) === 'RESIDENT') m.swapped(req.cell, 20_000);
      }
      done++;
    }
    const keyList = (l: readonly CellId[]): string => l.map(cellKey).join(',');
    const morph = [5, 6, 7, 8, 9].map((l) => m.morphRange(l)).map((r) => (r ? `${r.startM.toFixed(6)}-${r.endM.toFixed(6)}` : '-'));
    lines.push(
      [
        s,
        `req ${a.requests.map((r) => `${r.key}@${r.epoch}`).join(',')}`,
        `can ${a.cancels.map((r) => `${r.key}@${r.epoch}`).join(',')}`,
        `up ${keyList(a.uploads)}`,
        `rel ${keyList(a.releases)}`,
        `ev ${keyList(a.evictions)}`,
        `drawn ${keyList(m.drawn())}`,
        `wanted ${keyList(m.wanted())}`,
        `ahead ${keyList(m.ahead())}`,
        `c ${JSON.stringify(m.counters())}`,
        `p ${JSON.stringify(m.gpuPressure())} ${JSON.stringify(m.refreshes())} ${m.settled} ${m.prefetched} ${m.stale}`,
        `m ${morph.join(' ')} ${JSON.stringify(m.viewer())}`,
      ].join(' | '),
    );
  }
  return { lines, log: [...m.log], passes: m.planPasses(), plannedStill, plannedMoving, standingSteps };
}

/** First difference of two line lists, for the report. */
function firstDifference(a: readonly string[], b: readonly string[]): string | null {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return `line ${i}:\n  always:  ${(a[i] ?? '(none)').slice(0, 600)}\n  changed: ${(b[i] ?? '(none)').slice(0, 600)}`;
  return null;
}

async function equalResults(config: StreamingConfig, name: string): Promise<Result> {
  const always = runScript({ ...config, replan: 'always' });
  const changed = runScript(config);
  const diff = firstDifference(always.lines, changed.lines) ?? firstDifference(always.log, changed.log);
  if (diff) return fail(`${name}: a step differs with replan 'changed': ${diff}`);
  if (always.passes.skipped !== 0 || always.passes.planned !== STEPS) return fail(`${name}: replan 'always' must plan every step (${JSON.stringify(always.passes)})`);
  // Not vacuous: the script must request, fail, cancel, evict, and skip steps.
  const last = JSON.parse(changed.lines.at(-1)!.split(' | ')[9]!.slice(2)) as { requested: number; failed: number; cancelled: number };
  if (last.requested < 50 || last.failed === 0 || last.cancelled === 0) return fail(`${name}: the script exercises too little (${JSON.stringify(last)})`);
  if (changed.passes.skipped < 60) return fail(`${name}: only ${changed.passes.skipped} of ${STEPS} steps skipped their plan`);
  if (changed.plannedStill !== 0) return fail(`${name}: ${changed.plannedStill} plans in the last ${changed.standingSteps} steps of a standing camera`);
  if (changed.plannedMoving !== 50) return fail(`${name}: ${changed.plannedMoving} of 50 steps of a moving camera planned`);
  return pass(
    `${name}: ${STEPS} steps equal (${always.log.length} requests, ${last.failed} failures, ${last.cancelled} cancels); planned ${changed.passes.planned}, skipped ${changed.passes.skipped}; standing still at the end ${changed.plannedStill} plans in ${changed.standingSteps} steps, moving 50 of 50`,
  );
}

/** With `ticketMoveM` a drift of millimetres plans nothing; without it every drifting step plans. */
async function driftThreshold(): Promise<Result> {
  const drift = (moveM: number): number => {
    const m = new StreamingManager({ ...BASE, ticketMoveM: moveM, memoryBudgetBytes: 1e9 });
    const at = (x: number): Ticket[] => [{ id: 'camera', kind: 'camera', center: [x, 0, 0], altitude: 120, base: 0 }];
    // Settle at x = 0 (every request completes at once and is uploaded).
    for (let s = 0; s < 400 && !m.prefetched; s++) {
      const a = m.update(at(0));
      for (const r of a.requests) m.complete(r, 1000);
      for (const c of a.uploads) m.resident(c, 1000);
    }
    m.update(at(0));
    if (!m.settled) throw new Error('did not settle');
    const before = m.planPasses().planned;
    for (let s = 0; s < 30; s++) m.update(at(s * 0.01));
    const planned = m.planPasses().planned - before;
    if (moveM > 0 && Math.abs((m.viewer()?.center[0] ?? 0) - 0.29) > 1e-9) throw new Error(`the viewer did not follow the newest tickets (${m.viewer()?.center[0]})`);
    return planned;
  };
  const exact = drift(0);
  const loose = drift(0.5);
  if (exact !== 29 || loose !== 0) return fail(`30 steps drifting 1 cm each: ${exact} plans exact (29 expected), ${loose} with ticketMoveM 0.5 (0 expected)`);
  return pass(`30 steps drifting 1 cm each: ${exact} plans exact, ${loose} with ticketMoveM 0.5 (the viewer follows)`);
}

/** A renderer stand-in that counts shadow invalidations and the scene bounds it is handed. */
function countingRenderer(): { renderer: Renderer; invalidations: () => number; boundsSets: () => number } {
  const r = fakeRenderer() as unknown as Record<string, unknown>;
  let inv = 0;
  let sets = 0;
  let bounds: unknown = null;
  r.invalidateShadows = (): void => {
    inv++;
  };
  Object.defineProperty(r, 'bounds', {
    get: () => bounds,
    set: (b: unknown) => {
      if (b !== bounds) sets++;
      bounds = b;
    },
  });
  return { renderer: r as unknown as Renderer, invalidations: () => inv, boundsSets: () => sets };
}

/** `StreamedWorld` over a provider that answers at once: standing still costs no plan, no list, no shadow redraw. */
async function worldStanding(): Promise<Result> {
  const { renderer, invalidations, boundsSets } = countingRenderer();
  const provider = { name: 'instant', blocking: false, request: (cell: CellId) => Promise.resolve({ content: EMPTY(cell), bytes: null, origin: 'generated' as const, ms: 1 }) };
  const w = new StreamedWorld({ renderer, provider, materials: {}, config: { ...BASE, memoryBudgetBytes: 1e9 } });
  const at = (x: number): Ticket[] => [{ id: 'camera', kind: 'camera', center: [x, 0, 0], altitude: 120, base: 0 }];
  const frame = async (): Promise<void> => {
    w.step();
    await new Promise((r) => setTimeout(r, 0));
  };
  w.setTickets(at(0));
  w.setEye([0, 120, 0]);
  for (let i = 0; i < 400 && !(w.settled && w.manager.prefetched); i++) await frame();
  if (!w.settled || !w.manager.prefetched) return fail(`not settled after 400 frames (${JSON.stringify(w.stats().drawn)})`);
  for (let i = 0; i < 5; i++) await frame();
  const p0 = w.manager.planPasses();
  const inv0 = invalidations();
  const b0 = boundsSets();
  for (let i = 0; i < 120; i++) await frame();
  const p1 = w.manager.planPasses();
  const standing = { planned: p1.planned - p0.planned, skipped: p1.skipped - p0.skipped, invalidations: invalidations() - inv0, bounds: boundsSets() - b0 };
  if (standing.planned !== 0 || standing.skipped !== 120 || standing.invalidations !== 0 || standing.bounds !== 0) return fail(`120 standing frames after settling: ${JSON.stringify(standing)}`);
  // A cell arrives: the camera moves one root on; the drawn set changes and the shadows are redrawn.
  w.setTickets(at(SHAPE.edgeM(4)));
  for (let i = 0; i < 400 && (i < 2 || !w.settled); i++) await frame();
  const moved = { planned: w.manager.planPasses().planned - p1.planned, invalidations: invalidations() - inv0 };
  if (!w.settled || moved.planned === 0 || moved.invalidations === 0) return fail(`after a move: settled ${w.settled}, ${JSON.stringify(moved)}`);
  w.dispose();
  return pass(`120 standing frames: 0 plans, 120 skipped, 0 shadow invalidations, bounds kept; a move one root on: ${moved.planned} plans, ${moved.invalidations} invalidations until settled`);
}

/**
 * A caller that changes a ticket in place after a step that planned, then passes an equal fresh ticket: the step may
 * be skipped (the tickets equal the plan's), and the viewer and the blend still follow the tickets the plan was made
 * for, not the changed object.
 */
async function ownedTickets(): Promise<Result> {
  const m = new StreamingManager(BASE);
  const a: Ticket = { id: 'camera', kind: 'camera', center: [0, 0, 0], altitude: 120, base: 0 };
  // Quiet: every request answered at once, until a step plans and changes nothing.
  for (let s = 0; s < 200; s++) {
    const act = m.update([a]);
    for (const r of act.requests) m.complete(r, 1000);
    for (const c of act.uploads) m.resident(c, 1000);
  }
  const before = m.planPasses();
  (a.center as unknown as number[])[0] = 100;
  const b: Ticket = { id: 'camera', kind: 'camera', center: [0, 0, 0], altitude: 120, base: 0 };
  m.update([b]);
  const after = m.planPasses();
  const skipped = after.skipped - before.skipped;
  const seen = m.viewer()?.center[0];
  const detail = `after a quiet plan at x = 0 the caller moved its ticket object to x = 100 and passed an equal fresh ticket at 0: ${skipped} step skipped, the viewer at x = ${seen}`;
  if (skipped !== 1 || seen !== 0) return fail(detail);
  return pass(detail);
}

export const FRAME_COST_CASES: [string, () => Promise<Result>, number][] = [
  ['replan-equal-split-level', () => equalResults(BASE, 'split level'), 30_000],
  ['replan-equal-screen-error', () => equalResults(SCREEN, 'screen error'), 60_000],
  ['replan-drift-threshold', driftThreshold, 10_000],
  ['world-standing-costs-nothing', worldStanding, 20_000],
  ['replan-owned-tickets', ownedTickets, 10_000],
];
