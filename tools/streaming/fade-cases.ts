// Cases of `check:streaming` for things that appear without a jump (`StreamedWorldOptions.fade`, the dither of core):
//   - the dither: over a pixel grid, a form coming in and one going out at the same share cover every pixel exactly
//     once, for many shares and in the step mode; the shares are exact over every 8 × 8 tile and grow monotonically;
//     the GLSL computes the same matrix as the TypeScript twin;
//   - the bands of a chain of forms: no two bands overlap, neighbouring forms share their ramp, the last form ends at
//     its distance, and the two forms that meet cover every pixel exactly once at every distance across the band; the
//     edges as 32-bit floats (in order, of nonzero width, the same pixels from the float uniforms); a chain of 33 forms;
//   - the timing: a cell's threshold over its fade, a cell that leaves while coming in keeps the pixels it shows,
//     released cells kept within the byte ceiling (deleted in the order they left, before what replaces them is made)
//     and handed back when their going-out is over; interrupted swaps pixel by pixel (no pixel lost, none drawn twice,
//     masks that only grow coming in and only shrink going out);
//   - a `StreamedWorld` with a fake clock: frames are asked for while a cell fades and none after; a held fade clock
//     (`fadeNow`) stops the fades only;
//   - draw counts: one draw per batch outside a band, two inside it, the old count for a material that takes no fade;
//     a parent and its children crossing over pixel by pixel, also with a clock that moves on every read; cells going
//     out keep only their fading materials; the scene bounds hold the last cells going out; a program is left
//     neutral after a faded draw; shadows: the form of a material without the band, a jump over a band, the places
//     of the cells going out at `finishFades`;
//   - with the option off, every device call of a scripted run equals the world before this change (a committed
//     digest of its trace, `fade-off-trace.json`).
// Each case states numbers, so a pass is never empty.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { FACE_FLAT, FlatWorld, cellKey } from '../../packages/wallhammer-web/src/gen-core/index.ts';
import type { CellContent, CellId } from '../../packages/wallhammer-web/src/gen-core/index.ts';
import { DEFAULT_STREAMING, StreamingManager } from '../../packages/wallhammer-web/src/world/index.ts';
import type { CellProvider, StreamingConfig, Ticket } from '../../packages/wallhammer-web/src/world/index.ts';
import { StreamedWorld, materialDrawOrder } from '../../packages/wallhammer-web/src/runtime/streaming.ts';
import type { StreamedWorldOptions } from '../../packages/wallhammer-web/src/runtime/streaming.ts';
import { FadeBook, formBands, inBands } from '../../packages/wallhammer-web/src/runtime/cell-fade.ts';
import { DITHER_FADE_GLSL, ditherBandAt, ditherBandKept, ditherKept, ditherThreshold } from '../../packages/wallhammer-web/src/core/dither-fade.ts';
import type { DrawContext, Material, Renderer } from '../../packages/wallhammer-web/src/render/index.ts';
import { blankRenderer, fakeRenderer, statsAsRecorded } from './fakes.ts';

interface Result {
  ok: boolean;
  detail: string;
}
const pass = (detail: string): Result => ({ ok: true, detail });
const fail = (detail: string): Result => ({ ok: false, detail });

// --- The dither ------------------------------------------------------------------------------------------------------

/** Shares 0 … 1 in steps of 1/509 (not a divisor of 64) and every k/64 with its neighbours. */
function shares(): number[] {
  const out: number[] = [];
  for (let i = 0; i <= 509; i++) out.push(i / 509);
  for (let k = 0; k <= 64; k++) out.push(k / 64, Math.max(0, k / 64 - 1e-7), Math.min(1, k / 64 + 1e-7));
  return out;
}

async function ditherComplementary(): Promise<Result> {
  const W = 96;
  const H = 72;
  const ts = shares();
  let pixels = 0;
  let both = 0;
  let neither = 0;
  let tileOff = 0;
  let notMonotonic = 0;
  let mixed = 0;
  const prev = new Uint8Array(W * H);
  // The matrix is a permutation of 0–63 over every 8 × 8 tile.
  const seen = new Set<number>();
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) seen.add(Math.round(ditherThreshold(x, y) * 64 - 0.5));
  if (seen.size !== 64) return fail(`the 8 × 8 matrix holds ${seen.size} distinct entries, 64 expected`);
  for (const step of [false, true]) {
    prev.fill(0);
    for (const t of [...ts].sort((a, b) => a - b)) {
      let inCount = 0;
      const tile = new Map<string, number>();
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const h = ditherThreshold(x + 0.5, y + 0.5);
          const a = ditherKept(h, t, 'in', step);
          const b = ditherKept(h, t, 'out', step);
          pixels++;
          if (a && b) both++;
          if (!a && !b) neither++;
          if (a) inCount++;
          if (prev[y * W + x] && !a) notMonotonic++;
          prev[y * W + x] = a ? 1 : 0;
          if (a && !step) tile.set(`${x >> 3},${y >> 3}`, (tile.get(`${x >> 3},${y >> 3}`) ?? 0) + 1);
        }
      }
      if (inCount > 0 && inCount < W * H) mixed++;
      if (!step) {
        // Exact over every tile: the entries below t, i.e. round(64 t) of 64 (the same count in every tile).
        const want = Math.round(t * 64);
        for (let ty = 0; ty < H / 8; ty++) for (let tx = 0; tx < W / 8; tx++) if ((tile.get(`${tx},${ty}`) ?? 0) !== want && Math.abs(t * 64 - Math.round(t * 64) - 0.5) > 1e-6) tileOff++;
      }
    }
  }
  if (both || neither || notMonotonic || tileOff || mixed < 400) return fail(`${pixels} pixel tests: ${both} drawn twice, ${neither} holes, ${notMonotonic} not monotonic, ${tileOff} tiles off their share, ${mixed} shares with both forms`);
  return pass(`${ts.length} shares × ${W}×${H} px, dither and step: ${pixels} pixel tests, each pixel exactly once (0 twice, 0 holes), monotonic, every 8×8 tile exact; ${mixed} shares draw both forms`);
}

/** The GLSL matrix line, read back into arithmetic, gives the twin's entries. */
async function ditherGlslTwin(): Promise<Result> {
  const m = /uint v = ([^;]+);/.exec(DITHER_FADE_GLSL);
  if (!m) return fail('no `uint v = …;` line in DITHER_FADE_GLSL');
  const expr = m[1]!.replace(/(\d+)u/g, '$1').replace(/p\.x/g, 'px').replace(/p\.y/g, 'py');
  if (/[^\sa-z0-9()&|^<>]/.test(expr)) return fail(`unexpected characters in the GLSL expression: ${expr}`);
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const f = new Function('px', 'py', 'd', `return ${expr};`) as (px: number, py: number, d: number) => number;
  let off = 0;
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) if ((f(x & 7, y & 7, (x & 7) ^ (y & 7)) + 0.5) / 64 !== ditherThreshold(x, y)) off++;
  if (off) return fail(`${off} of 256 pixels differ between the GLSL line and ditherThreshold`);
  return pass('the GLSL matrix line equals ditherThreshold on 256 pixels');
}

// --- Bands -----------------------------------------------------------------------------------------------------------

async function bandsOfChains(): Promise<Result> {
  const chains: { d: number[]; o: { bandM: number | null; bandShare: number } }[] = [
    { d: [700, 2600], o: { bandM: null, bandShare: 0.1 } },
    { d: [400, 1500], o: { bandM: null, bandShare: 0.1 } },
    { d: [120, 140, 900], o: { bandM: null, bandShare: 0.5 } },
    { d: [100, 200, 300], o: { bandM: 500, bandShare: 0 } },
    { d: [700, Infinity], o: { bandM: null, bandShare: 0.1 } },
    { d: [50], o: { bandM: 10, bandShare: 0 } },
    { d: [80, 160], o: { bandM: 0, bandShare: 0 } },
  ];
  let tests = 0;
  const problems: string[] = [];
  for (const { d, o } of chains) {
    const b = formBands(d, o);
    for (let k = 1; k < b.length; k++) {
      const out = b[k - 1]!.band;
      const inn = b[k]!.band;
      if (Number.isFinite(d[k - 1]!) && (out[2] !== inn[0] || out[3] !== inn[1])) problems.push(`${d}: forms ${k - 1}/${k} do not share their ramp`);
      if (b[k]!.from < b[k - 1]!.from) problems.push(`${d}: spans out of order`);
    }
    // Ends: the last form ends at its distance (nothing beyond it).
    const last = b[b.length - 1]!;
    if (Number.isFinite(d[d.length - 1]!) && Math.abs(last.to - d[d.length - 1]!) > 1e-9) problems.push(`${d}: the last form ends at ${last.to}`);
    // Every distance: each pixel exactly once by one form while within reach, monotone hand-over.
    const reach = Number.isFinite(last.to) ? last.to : d[d.length - 2]! * 2;
    for (let dist = 0; dist <= reach * 1.05; dist += reach / 997) {
      for (let y = 0; y < 16; y++) {
        for (let x = 0; x < 16; x++) {
          const h = ditherThreshold(x, y);
          let n = 0;
          for (const f of b) if (ditherBandKept(h, ditherBandAt(dist, f.band))) n++;
          tests++;
          // Before the last form's out band starts every pixel has one form; after its end none.
          const lastOut = last.band[3] > 0 ? last.band[2] : Infinity;
          if (dist < lastOut && n !== 1) problems.push(`${d}: at ${dist.toFixed(2)} m pixel ${x},${y} has ${n} forms`);
          if (dist > last.to && n !== 0) problems.push(`${d}: at ${dist.toFixed(2)} m beyond the end, ${n} forms`);
          if (n > 1) problems.push(`${d}: ${n} forms at ${dist}`);
        }
      }
    }
    // The step of the shadow pass (threshold 0.5 for every pixel): exactly one form per copy within reach.
    for (let dist = 0; dist < (last.band[3] > 0 ? last.band[2] : reach); dist += reach / 991) {
      let n = 0;
      for (const f of b) if (ditherBandKept(0.5, ditherBandAt(dist, f.band))) n++;
      tests++;
      if (n !== 1) problems.push(`${d}: the step gives ${n} forms at ${dist.toFixed(2)} m`);
    }
    // Bands do not overlap: the in ramp of form k ends before its out ramp starts.
    for (const f of b) if (f.band[1] > 0 && f.band[3] > 0 && f.band[0] + 1 / f.band[1] > f.band[2] + 1e-9) problems.push(`${d}: bands overlap`);
  }
  if (problems.length > 0) return fail(`${problems.length} problems, first: ${problems.slice(0, 3).join('; ')}`);
  return pass(`${chains.length} chains (shares, metres, 0 m, infinite end, crowded): ${tests} pixel × distance tests, one form per pixel within reach, none beyond, one form per copy with the step of the shadow pass, ramps shared, no overlap`);
}

// --- Timing ----------------------------------------------------------------------------------------------------------

async function fadeTiming(): Promise<Result> {
  const p: string[] = [];
  // A cell coming in from 100 ms: its threshold 0, 0.5 at 300 ms, done (drawn whole) from 500 ms; a book of 0 ms fades nothing.
  const prog = new FadeBook<string>(400, 1000);
  prog.changed([], ['p'], 100);
  const at = (t: number): number | null => {
    prog.update(t);
    return prog.fadeOf('p', t)?.t ?? null;
  };
  let last = -1;
  for (let t = 100; t < 500; t += 7) {
    const v = prog.fadeOf('p', t)!.t;
    if (v < last) p.push(`not monotonic at ${t}`);
    last = v;
  }
  if (at(100) !== 0 || at(300) !== 0.5 || at(499) === null || at(500) !== null || prog.active) p.push('progress values');
  const none = new FadeBook<string>(0, 1000);
  none.changed([], ['p'], 100);
  if (none.fadeOf('p', 100) !== null || none.active) p.push('duration 0 must fade nothing');
  // Leaving while coming in: continues from the pixels shown (the same side and threshold, now shrinking).
  const book = new FadeBook<string>(400, 1000);
  book.changed([], ['a', 'b'], 0);
  const a100 = book.fadeOf('a', 100)!;
  book.changed(['a', 'b'], ['b'], 100);
  const out = book.fadeOf('a', 100)!;
  const later = book.fadeOf('a', 150)!;
  if (a100.side !== 'in' || a100.t !== 0.25 || out.side !== a100.side || out.t !== a100.t || !book.isLeaving('a') || !(later.t < out.t)) p.push(`continuity: in ${JSON.stringify(a100)} then out ${JSON.stringify(out)}, 50 ms later ${JSON.stringify(later)}`);
  // Released while drawn: kept, handed back when over.
  if (!book.release('b', true, 600, 100)) p.push('a drawn cell was not kept');
  if (book.release('c', false, 600, 100)) p.push('a cell that is not drawn was kept');
  const early = book.update(150);
  const late = book.update(250);
  if (early.length !== 0 || late.join() !== 'b' || book.active) p.push(`hand-back: ${early} / ${late}, active ${book.active}`);
  // The ceiling: the oldest released goes first.
  const c = new FadeBook<string>(400, 1000);
  c.changed([], ['x', 'y', 'z'], 0);
  c.changed(['x', 'y', 'z'], [], 400);
  c.release('x', false, 600, 400);
  c.release('y', false, 600, 401);
  const over = c.update(401);
  if (over.join() !== 'x' || c.counts().outgoingBytes !== 600) p.push(`ceiling: ${over} ${JSON.stringify(c.counts())}`);
  if (p.length) return fail(p.join('; '));
  return pass('threshold 0 → 0.5 → whole over 400 ms, monotonic, 0 ms fades nothing; leaving at 25 % in goes out from the same 25 % of its pixels; a released cell handed back after its fade; the ceiling drops the oldest');
}

// --- A StreamedWorld with recorded draws -----------------------------------------------------------------------------

const SHAPE = new FlatWorld();
const CONFIG: StreamingConfig = { ...DEFAULT_STREAMING, shape: SHAPE, face: FACE_FLAT, rootLevel: 4, leafLevel: 6, maxInFlight: 64, memoryBudgetBytes: 1e9 };
const LODS = [6000, 12000];

/** Every cell holds a ground mesh (material 'ground') and three instances of 'thing' at its origin. */
function content(cell: CellId): CellContent {
  const data = new Float32Array(12);
  return {
    cell,
    domainVersion: 1,
    bounds: { min: [0, 0, 0], max: [1, 1, 1] },
    meshes: [{ material: 'ground', mesh: { layout: { stride: 12, attribs: [] }, vertices: new Float32Array(9), count: 3 } as never }],
    instances: [{ archetype: 'thing', data: { layout: { stride: 16, attribs: [] }, data } as never, ids: new Uint32Array(6) }],
  };
}

const instant: CellProvider = { name: 'instant', blocking: false, request: (cell: CellId) => Promise.resolve({ content: content(cell), bytes: null, origin: 'generated' as const, ms: 1 }) };

interface Rec {
  log: string[];
  /** Per draw: material, mesh tag, the cell offset, level and the fade uniforms set before it. */
  draws: { pass: string; material: string; mesh: string; offset: string; level: number; fade: number[] | null; band: number[] | null; state: FakeDrawState }[];
  /** The draw state as the device would have it after the `setState` calls so far (not logged, so the trace is unchanged). */
  state: FakeDrawState;
  deleted: number;
  /** Meshes made and not deleted now, and the most there ever were at once. */
  live: number;
  peak: number;
  /** Calls of `invalidateShadows` and the boxes of `invalidateShadowsIn`. */
  invalidated: number;
  invalidatedIn: { min: number[]; max: number[] }[];
  /** Called as each mesh is made. */
  onAlloc?: () => void;
}

/** The renderer's shadow options a case may give the fake: kept maps, the mode. */
/** The fields of the draw state the cases look at. */
interface FakeDrawState {
  depthTest: boolean;
  depthFunc: string;
  depthWrite: boolean;
  cull: string;
  blend: unknown;
  polygonOffset: unknown;
}
/** What the renderer sets before every layer of a pass (`BASE_STATE`; the shadow pass adds its polygon offset). */
const FAKE_BASE: FakeDrawState = { depthTest: true, depthFunc: 'less', depthWrite: true, cull: 'back', blend: null, polygonOffset: null };
/** `Device.setState` on the fake: every given field is applied, `cull` wins over `cullBack`. */
function applyFakeState(c: FakeDrawState, s: Record<string, unknown>): void {
  for (const k of ['depthTest', 'depthFunc', 'depthWrite', 'blend', 'polygonOffset'] as const) if (s[k] !== undefined) (c as unknown as Record<string, unknown>)[k] = s[k];
  const cull = s.cull ?? (s.cullBack === undefined ? undefined : s.cullBack ? 'back' : 'none');
  if (cull !== undefined) c.cull = cull as string;
}

interface FakeShadows {
  shadowReuse?: boolean;
  shadowMode?: string;
}

function recordingWorld(o: Partial<StreamedWorldOptions>, takes: Record<string, string[]>, World: typeof StreamedWorld = StreamedWorld, clock?: { t: number }, shadows: FakeShadows = {}, names: readonly string[] = ['ground', 'prop'], split: Readonly<Record<string, string>> = {}): { w: StreamedWorld; rec: Rec; activity: () => number; frame: (pass: 'color' | 'shadow') => void; renderer: Record<string, unknown>; states: Record<string, Record<string, unknown>>; materials: Record<string, Material> } {
  const rec: Rec = { log: [], draws: [], deleted: 0, live: 0, peak: 0, invalidated: 0, invalidatedIn: [], state: { ...FAKE_BASE } };
  const deletedMeshes = new WeakSet<object>();
  let tags = 0;
  const r = fakeRenderer() as unknown as Record<string, unknown>;
  Object.assign(r, shadows);
  r.invalidateShadows = (): void => void rec.invalidated++;
  r.invalidateShadowsIn = (min: number[], max: number[]): void => void rec.invalidatedIn.push({ min: [...min], max: [...max] });
  r.createMesh = (): object => {
    rec.live++;
    rec.peak = Math.max(rec.peak, rec.live);
    rec.onAlloc?.();
    return { tag: `m${tags++}`, triangles: 2, instances: 0 };
  };
  r.createInstances = (d: { data: Float32Array }): object => ({ count: d.data.length / 4 });
  r.device = {
    ...(r.device as object),
    shareMesh: (base: { tag: string }, _a: unknown, inst: { count: number }) => {
      rec.live++;
      rec.peak = Math.max(rec.peak, rec.live);
      rec.onAlloc?.();
      return { tag: base.tag, triangles: 2, instances: inst.count };
    },
    deleteMesh: (mesh: object) => {
      deletedMeshes.add(mesh);
      rec.deleted++;
      rec.live--;
    },
    deleteInstances() {},
  };
  const materials: Record<string, Material> = {};
  const states: Record<string, Record<string, unknown>> = {};
  for (const name of names) {
    const state: Record<string, unknown> = { fade: null, band: null, offset: '', level: 0 };
    const program = {
      loc: (u: string) => ((takes[name] ?? []).includes(u) ? u : null),
      set: (u: string, v: { vec4?: number[] }) => {
        rec.log.push(`${name}.set ${u} ${JSON.stringify(v)}`);
        if (u === 'u_whFade') state.fade = [...v.vec4!];
        if (u === 'u_whFadeBand') state.band = [...v.vec4!];
      },
      vec3: (u: string, ...a: number[]) => {
        rec.log.push(`${name}.vec3 ${u} ${a}`);
        if (u === 'u_cellOffset') state.offset = a.join(',');
      },
      vec2: (u: string, ...a: number[]) => rec.log.push(`${name}.vec2 ${u} ${a}`),
      float: (u: string, v: number) => {
        rec.log.push(`${name}.float ${u} ${v}`);
        if (u === 'u_cellLevel') state.level = v;
      },
      int: (u: string, v: number) => rec.log.push(`${name}.int ${u} ${v}`),
      mat4: (u: string) => rec.log.push(`${name}.mat4 ${u}`),
      state,
    };
    states[name] = state;
    materials[name] = { name, program: () => program, state: {}, attribs: {} } as unknown as Material;
  }
  let current = '';
  const ctxOf = (pass: 'color' | 'shadow'): DrawContext =>
    ({
      pass,
      view: {},
      lightRender: new Float32Array(16),
      count: (n: number) => rec.log.push(`count ${n}`),
      device: {
        setState: (s: Record<string, unknown>) => {
          rec.log.push('state');
          applyFakeState(rec.state, s);
        },
        use: (p: { state: unknown }) => {
          current = Object.entries(materials).find(([, m]) => (m.program(pass) as unknown) === p)![0];
          rec.log.push(`use ${current}`);
        },
        texture: () => rec.log.push('texture'),
        draw: (m: { tag: string; instances: number }) => {
          if (deletedMeshes.has(m)) throw new Error('Drew a deleted mesh in the ' + pass + ' pass: ' + m.tag);
          rec.log.push(`draw ${m.tag} ${m.instances}`);
          const st = (materials[current]!.program(pass) as unknown as { state: Record<string, unknown> }).state;
          rec.draws.push({ pass, material: current, mesh: m.tag, offset: st.offset as string, level: st.level as number, fade: st.fade as number[] | null, band: st.band as number[] | null, state: { ...rec.state } });
        },
      },
    }) as unknown as DrawContext;
  let activity = 0;
  // `split`: a material name and the name of its fading material (`fadingMaterials`); the fading ones are not the world's materials.
  const seconds = new Set(Object.values(split));
  const own = Object.fromEntries(Object.entries(materials).filter(([n]) => !seconds.has(n)));
  const w = new World({
    renderer: r as unknown as Renderer,
    provider: instant,
    config: CONFIG,
    materials: own,
    ...(seconds.size > 0 ? { fadingMaterials: Object.fromEntries(Object.entries(split).map(([n, f]) => [n, materials[f]!])) } : {}),
    archetypes: { thing: { material: 'prop', lods: LODS.map((d) => ({ mesh: { count: 3 } as never, maxDistanceM: d })) } },
    onActivity: () => void activity++,
    ...(clock ? { now: () => clock.t } : {}),
    ...o,
  });
  const all = { kind: 'frustum' as const, planes: [] as [number, number, number, number][] };
  const frame = (pass: 'color' | 'shadow'): void => {
    w.cull(all, pass === 'color' ? 'view' : 'shadow');
    // The renderer sets the pass's base state before every layer.
    rec.state = { ...FAKE_BASE, ...(pass === 'shadow' ? { polygonOffset: 'shadow' } : {}) };
    w.draw(ctxOf(pass));
  };
  return { w, rec, activity: () => activity, frame, renderer: r, states, materials };
}

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const camera = (x: number, z: number, alt = 50): Ticket[] => [{ id: 'camera', kind: 'camera', center: [x, 0, z], altitude: alt, base: 0 }];

/** Frames are asked for while anything fades, and none after. */
async function framesWhileFading(): Promise<Result> {
  const clock = { t: 0 };
  const { w, activity } = recordingWorld({ fade: { durationMs: 300 } }, { prop: ['u_whFade', 'u_whFadeBand'] }, StreamedWorld, clock);
  w.setTickets(camera(30000, 30000));
  w.setEye([30000, 50, 30000]);
  let fadingSteps = 0;
  let missed = 0;
  let quietAfter = -1;
  let asked = 0;
  let movedOnce = false;
  for (let i = 0; i < 3000; i++) {
    const before = activity();
    w.step();
    clock.t += 16;
    await tick();
    const req = activity() > before;
    if (w.fading) {
      fadingSteps++;
      if (!req) missed++;
    }
    if (!w.fading && !w.busy && w.settled) {
      if (quietAfter < 0) quietAfter = i;
      if (i > quietAfter && req) asked++;
      if (i - quietAfter >= 60) {
        if (movedOnce) break;
        // A second round: the camera moves so cells are swapped and released while it fades.
        movedOnce = true;
        quietAfter = -1;
        w.setTickets(camera(30000 + 3000, 30000));
        w.setEye([33000, 50, 30000]);
      }
    } else quietAfter = -1;
  }
  const s = w.stats().fade;
  w.dispose();
  if (!movedOnce || fadingSteps < 2 * Math.floor(300 / 16) || missed > 0 || asked > 0) return fail(`fading steps ${fadingSteps}, steps fading without a frame asked ${missed}, frames asked after the fades ${asked}, moved ${movedOnce}`);
  return pass(`a first fill and a move: ${fadingSteps} steps fading, each asked for a frame; 0 frames asked in 2 × 60 quiet steps after; last stats ${JSON.stringify(s)}`);
}

/** Draw counts in and out of a band, a material that takes no fade, the hand-over of a parent and its children. */
async function drawCounts(): Promise<Result> {
  const p: string[] = [];
  const numbers: string[] = [];
  const at = async (fade: StreamedWorldOptions['fade'] | undefined, takes: Record<string, string[]>, eyeDist: number): Promise<{ props: number; grounds: number; cells: number; band: number }> => {
    const { w, rec, frame } = recordingWorld(fade ? { fade } : {}, takes);
    // The cell 4/8/8 (origin 32768, 32768) is drawn; the eye stands `eyeDist` away from every cell origin of interest.
    w.setTickets(camera(32768 + 100, 32768 + 100, 50));
    for (let i = 0; i < 400 && !w.settled; i++) {
      w.step();
      await tick();
    }
    w.finishFades();
    w.step();
    // Every drawn cell's box is a metre at its origin: place the eye straight above each by eyeDist, one at a time.
    let props = 0;
    let grounds = 0;
    let band = 0;
    const cells = w.manager.drawn();
    for (const c of cells) {
      const o = SHAPE.origin(c);
      w.setEye([o[0] + 0.5, o[1] + 0.5 + eyeDist, o[2] + 0.5]);
      w.step();
      rec.draws.length = 0;
      frame('color');
      const key = `${o[0]},${o[1]},${o[2]}`;
      props += rec.draws.filter((d) => d.material === 'prop' && d.offset === key && d.level === c.level).length;
      grounds += rec.draws.filter((d) => d.material === 'ground' && d.offset === key && d.level === c.level).length;
      // The stats count every cell of the frame; this cell is in the band when any is.
      band += (w.stats().fade?.bandDraws ?? 0) > 0 ? 1 : 0;
    }
    w.dispose();
    return { props, grounds, cells: cells.length, band };
  };
  const take = { prop: ['u_whFade', 'u_whFadeBand'] };
  const cases: [string, StreamedWorldOptions['fade'] | undefined, Record<string, string[]>, number, number][] = [
    // name, fade, takes, eye distance (the box is 1 m: near ≈ far), draws of props per cell expected
    ['off, before the first threshold', undefined, take, 3000, 1],
    ['off, within the first band', undefined, take, 6000, 1],
    ['off, beyond the reach', undefined, take, 13000, 0],
    ['on, before the first threshold', { bandShare: 0.1 }, take, 3000, 1],
    ['on, within the form change band', { bandShare: 0.1 }, take, 6000, 2],
    ['on, between the bands', { bandShare: 0.1 }, take, 9000, 1],
    ['on, within the end band', { bandShare: 0.1 }, take, 11500, 1],
    ['on, beyond the reach', { bandShare: 0.1 }, take, 12500, 0],
    ['on, material without the band', { bandShare: 0.1 }, {}, 6000, 1],
  ];
  for (const [name, fade, takes, dist, per] of cases) {
    const r = await at(fade, takes, dist);
    numbers.push(`${name}: ${r.props}/${r.cells}`);
    if (r.cells === 0 || r.props !== per * r.cells || r.grounds !== r.cells) p.push(`${name}: ${r.props} prop draws and ${r.grounds} ground draws over ${r.cells} cells (${per} per cell expected)`);
    if (fade && per === 2 && r.band !== r.cells) p.push(`${name}: band draws ${r.band}, ${r.cells} expected`);
  }
  if (p.length) return fail(p.join('; '));
  return pass(`prop draws / cells: ${numbers.join('; ')}`);
}

// --- Inside a world: its book of fades, its origin, its boxes -------------------------------------------------------

interface FadedCell {
  cell: CellId;
  origin: readonly number[];
  bounds: { min: readonly number[]; max: readonly number[] };
}
interface Inside {
  fades: { outgoing(): Iterable<FadedCell>; incoming(): Iterable<FadedCell> } | null;
  origin: readonly number[];
  archetypeMeshes: Map<string, { tag: string }[]>;
  drawList: FadedCell[];
}
const inside = (w: StreamedWorld): Inside => w as unknown as Inside;
/** The key of a cell as the recorded draws name it: its offset in render space and its level. */
const drawKeyOf = (w: StreamedWorld, g: FadedCell): string => {
  const o = inside(w).origin;
  return `${g.origin[0]! - o[0]!},${g.origin[1]! - o[1]!},${g.origin[2]! - o[2]!}|${g.cell.level}`;
};
const renderBox = (w: StreamedWorld, g: FadedCell): { min: number[]; max: number[] } => {
  const o = inside(w).origin;
  return { min: [0, 1, 2].map((i) => g.origin[i]! - o[i]! + g.bounds.min[i]!), max: [0, 1, 2].map((i) => g.origin[i]! - o[i]! + g.bounds.max[i]!) };
};
/** Whether a pixel of dither threshold `h` is drawn by a draw with these `u_whFade` numbers (none: drawn). */
const keptBy = (fade: number[] | null, h: number): boolean => !fade || fade.every((v) => v === 0) || ditherKept(h, fade[0]!, fade[1] === 1 ? 'in' : 'out', fade[2] === 1);
const THRESHOLDS = Array.from({ length: 64 }, (_, k) => (k + 0.5) / 64);

/**
 * Pixel by pixel over the 64 thresholds of the pattern, an interrupted swap at one place: a parent P comes in over a
 * child G (or over nothing) and is replaced 100 ms into its 400 ms arrival, by G coming back, by C (a new copy of the
 * child's cell), or released first and then replaced; and three turns in a row. At every frame: no pixel of the place
 * that was drawn is lost; an item going out only loses pixels and one coming in only gains them; a turn keeps exactly
 * the pixels it shows; no pixel is drawn by both levels (two copies of the child may share pixels: they hold the
 * same surface); at the end exactly the last list is drawn whole.
 */
async function interruptedSwap(): Promise<Result> {
  type Step = { at: number; before: string[]; after: string[]; release?: string[] };
  const scenarios: { name: string; start: string[]; steps: Step[] }[] = [
    { name: 'the child comes back', start: ['G'], steps: [{ at: 0, before: ['G'], after: ['P'] }, { at: 100, before: ['P'], after: ['G'] }] },
    { name: 'parent over nothing, then a new child', start: [], steps: [{ at: 0, before: [], after: ['P'] }, { at: 100, before: ['P'], after: ['C'] }] },
    { name: 'parent released, then a new child', start: ['G'], steps: [{ at: 0, before: ['G'], after: ['P'] }, { at: 100, before: ['P'], after: ['C'], release: ['P'] }] },
    { name: 'a new child while the old goes out', start: ['G'], steps: [{ at: 0, before: ['G'], after: ['P'] }, { at: 100, before: ['P'], after: ['C'] }] },
    { name: 'three turns', start: ['G'], steps: [{ at: 0, before: ['G'], after: ['P'] }, { at: 60, before: ['P'], after: ['G'] }, { at: 130, before: ['G'], after: ['P'] }, { at: 300, before: ['P'], after: ['G'] }] },
  ];
  /** The level of an item: the parent, or the child (either copy). */
  const level = (g: string): number => (g === 'P' ? 0 : 1);
  const problems: string[] = [];
  let frames = 0;
  let pixelTests = 0;
  for (const sc of scenarios) {
    // As the world relates cells: a parent and its child at 1, two copies of one cell last.
    const book = new FadeBook<string>(400, 1e9, (a, b) => (level(a) !== level(b) ? 1 : 64));
    let list = [...sc.start];
    const items = [...new Set<string>([...sc.start, ...sc.steps.flatMap((s) => [...s.before, ...s.after])])];
    const look = (now: number): { px: Map<string, boolean[]>; role: Map<string, string> } => {
      const px = new Map<string, boolean[]>();
      const role = new Map<string, string>();
      for (const g of items) {
        const f = book.fadeOf(g, now);
        px.set(g, THRESHOLDS.map((h) => (f ? ditherKept(h, f.t, f.side) : list.includes(g))));
        role.set(g, book.isLeaving(g) ? 'out' : f ? 'in' : list.includes(g) ? 'whole' : 'none');
      }
      return { px, role };
    };
    const compare = (a: ReturnType<typeof look>, b: ReturnType<typeof look>, now: number, turn: boolean): void => {
      for (let k = 0; k < 64; k++) {
        pixelTests++;
        const was = items.some((g) => a.px.get(g)![k]);
        const levels = new Set(items.filter((g) => b.px.get(g)![k]).map(level));
        if (was && levels.size === 0) problems.push(`${sc.name}: pixel ${k} lost at ${now} ms${turn ? ' (turn)' : ''}`);
        if (levels.size > 1) problems.push(`${sc.name}: pixel ${k} drawn by both levels at ${now} ms${turn ? ' (turn)' : ''}`);
      }
      for (const g of items) {
        const x = a.px.get(g)!;
        const y = b.px.get(g)!;
        const gained = y.some((v, k) => v && !x[k]);
        const lost = y.some((v, k) => !v && x[k]);
        const r = b.role.get(g)!;
        if (turn) {
          // A turn, or a whole item that starts to go out: exactly the pixels it showed.
          if (a.role.get(g) !== 'none' && (gained || lost)) problems.push(`${sc.name}: ${g} changes its pixels as it turns from ${a.role.get(g)} to ${r} at ${now} ms`);
        } else {
          if (r === 'out' && gained) problems.push(`${sc.name}: ${g} gains pixels while going out at ${now} ms`);
          if (r === 'in' && lost) problems.push(`${sc.name}: ${g} loses pixels while coming in at ${now} ms`);
        }
      }
    };
    let prev: ReturnType<typeof look> | null = null;
    const times = new Set<number>();
    for (let t = -8; t <= 700; t += 4) times.add(t);
    for (const s of sc.steps) times.add(s.at);
    for (const now of [...times].sort((a, b) => a - b)) {
      book.update(now);
      const pre = look(now);
      if (prev) compare(prev, pre, now, false);
      const events = sc.steps.filter((s) => s.at === now);
      let cur = pre;
      if (events.length > 0) {
        for (const s of events) {
          for (const g of s.release ?? []) book.release(g, list.includes(g), 1, now);
          book.changed(s.before, s.after, now);
          list = [...s.after];
        }
        cur = look(now);
        compare(pre, cur, now, true);
      }
      frames++;
      prev = cur;
    }
    for (const g of items) {
      const want = list.includes(g);
      if (prev!.px.get(g)!.some((v) => v !== want)) problems.push(`${sc.name}: ${g} at the end ${want ? 'not whole' : 'still drawn'}`);
    }
    if (book.active) problems.push(`${sc.name}: still fading at the end`);
  }
  if (frames === 0 || pixelTests === 0) return fail('vacuous: no frame looked at');
  if (problems.length) return fail(`${problems.length} problems over ${frames} frames, first: ${problems.slice(0, 4).join('; ')}`);
  return pass(`${scenarios.length} interrupted swaps, ${frames} frames, ${pixelTests} pixel tests: no pixel lost, none drawn by both levels, turns keep their pixels exactly, masks only grow coming in and only shrink going out, the last list whole at the end`);
}

/** A cell that left while drawn whole, and one that left while coming in, are deleted by the ceiling in the order they left. */
async function ceilingOrder(): Promise<Result> {
  const book = new FadeBook<string>(400, 1000);
  book.changed([], ['B'], 0);
  // A drawn whole (never in the book) leaves at 50 ms; B, 25 % in, leaves at 100 ms (its fade is turned, not new).
  book.changed(['A', 'B'], ['B'], 50);
  book.release('A', true, 600, 50);
  book.changed(['B'], [], 100);
  book.release('B', true, 600, 100);
  const cut = book.update(100);
  const left = book.counts();
  if (cut.join() !== 'A' || left.outgoingBytes !== 600) return fail(`over the ceiling the book deleted [${cut}] (A left first), ${left.outgoingBytes} bytes left`);
  return pass('A left at 50 ms, B (turned while coming in) at 100 ms: over the ceiling A is deleted first, 600 bytes left');
}

/** The cells that cross over in a world: per pixel, a child coming in and the parent going out around it. */
async function crossOverWith(ticking: boolean): Promise<Result> {
  const clock = { t: 0 };
  const now = ticking ? { now: () => (clock.t += 0.37) } : {};
  const { w, rec, frame } = recordingWorld({ fade: { durationMs: 200, bandShare: 0 }, ...now, archetypes: { thing: { material: 'prop', lods: [{ mesh: { count: 3 } as never, maxDistanceM: 1e6 }] } } }, { prop: ['u_whFade'] }, StreamedWorld, clock);
  let comparisons = 0;
  let comparedFrames = 0;
  let partial = 0;
  let both = 0;
  let neither = 0;
  let threeLevels = 0;
  let twiceThree = 0;
  let outGrounds = 0;
  let outDraws = 0;
  let first = '';
  const check = (): void => {
    const book = inside(w).fades!;
    // By place and level; a cell whose new copy is drawn while its old copy goes out is left out (the draws do not
    // tell the two apart).
    const drawn = new Set(inside(w).drawList.map((g) => drawKeyOf(w, g)));
    const going = new Set([...book.outgoing()].map((g) => drawKeyOf(w, g)).filter((k) => !drawn.has(k)));
    const coming = new Set([...book.incoming()].map((g) => drawKeyOf(w, g)));
    const props = rec.draws.filter((d) => d.material === 'prop');
    const outs = props.filter((d) => going.has(`${d.offset}|${d.level}`));
    const ins = props.filter((d) => coming.has(`${d.offset}|${d.level}`));
    outDraws += outs.length;
    // A cell going out draws no ground: the ground takes no fade.
    for (const d of rec.draws) if (d.material === 'ground' && going.has(`${d.offset}|${d.level}`)) outGrounds++;
    let compared = false;
    for (const c of ins) {
      const [cx, , cz] = c.offset.split(',').map(Number) as [number, number, number];
      for (const par of outs) {
        if (par.level !== c.level - 1) continue;
        const [px, , pz] = par.offset.split(',').map(Number) as [number, number, number];
        const e = SHAPE.edgeM(par.level);
        if (!(cx >= px && cx < px + e && cz >= pz && cz < pz + e)) continue;
        // Inside its parent: compared pixel by pixel, also when the parent was not whole as it began to go out. Where
        // the child's own children still go out too (a third level at the place), one threshold cannot split the
        // pixels three ways: there no pixel may be lost, and the pixels drawn twice are counted apart.
        const kids = outs.filter((k) => {
          if (k.level <= c.level) return false;
          const [kx, , kz] = k.offset.split(',').map(Number) as [number, number, number];
          const ce = SHAPE.edgeM(c.level);
          return kx >= cx && kx < cx + ce && kz >= cz && kz < cz + ce;
        });
        comparisons++;
        compared = true;
        if (kids.length > 0) threeLevels++;
        if (par.fade && par.fade[0] !== 0 && par.fade[0] !== 1) partial++;
        for (const h of THRESHOLDS) {
          const a = keptBy(c.fade, h);
          const b = keptBy(par.fade, h);
          if (kids.length > 0) {
            // Over each grandchild's area.
            for (const d of kids) {
              const k = keptBy(d.fade, h);
              if (!a && !b && !k) neither++;
              if ((a ? 1 : 0) + (b ? 1 : 0) + (k ? 1 : 0) > 1) twiceThree++;
            }
            continue;
          }
          if (a && b) both++;
          if (!a && !b) neither++;
          if (a === b && !first) first = `child ${c.offset}|${c.level} ${JSON.stringify(c.fade)} and parent ${par.offset}|${par.level} ${JSON.stringify(par.fade)} at ${clock.t}`;
        }
      }
    }
    if (compared) comparedFrames++;
  };
  const go = async (x: number, frames: number): Promise<void> => {
    w.setTickets(camera(x, 32768 + 100, 50));
    w.setEye([x, 50, 32768 + 100]);
    for (let i = 0; i < frames; i++) {
      w.step();
      clock.t += 16;
      await tick();
      rec.draws.length = 0;
      frame('color');
      check();
    }
  };
  await go(32768 + 100, 600);
  await go(32768 + 100 + 20000, 600);
  await go(32768 + 100, 600);
  // Back and forth within a fade: swaps interrupted while under way.
  for (let k = 0; k < 6; k++) await go(32768 + 100 + (k % 2 ? 9000 : 0), 7);
  await go(32768 + 100, 300);
  const deleted = rec.deleted;
  w.dispose();
  const detail = `${comparedFrames} frames with a child inside its parent going out, ${comparisons} child/parent comparisons (${partial} with a parent between whole and gone, ${threeLevels} with the child's own children still going out): ${both} pixels drawn by both of two levels, ${neither} by none; ${twiceThree} pixels drawn twice where three levels meet; ${outDraws} draws of props going out, ${outGrounds} of their grounds; ${deleted} meshes deleted`;
  if (comparisons === 0 || both > 0 || neither > 0 || outGrounds > 0 || outDraws === 0) return fail(`${detail}${first ? `; first: ${first}` : ''}`);
  return pass(detail);
}

/** The world reads one time per step: with a clock that moves on every read, children and parents still cross over per pixel. */
const crossOver = (): Promise<Result> => crossOverWith(false);
const crossOverOneClock = (): Promise<Result> => crossOverWith(true);

/** Fills the cover, ends the fades and steps once. */
async function filled(w: StreamedWorld, x = 32768 + 100): Promise<void> {
  w.setTickets(camera(x, 32768 + 100, 50));
  for (let i = 0; i < 400 && !w.settled; i++) {
    w.step();
    await tick();
  }
  w.finishFades();
  w.step();
}

/** When every ticket goes, the cells going out are still drawn: the scene bounds hold them until they are gone. */
async function lastCellsBounds(): Promise<Result> {
  const clock = { t: 0 };
  const { w, rec, frame, renderer } = recordingWorld({ fade: { durationMs: 200 } }, { prop: ['u_whFade'] }, StreamedWorld, clock);
  w.setEye([32768 + 100, 50, 32768 + 100]);
  await filled(w);
  const cells = w.manager.drawn().length;
  w.setTickets([]);
  let fadingFrames = 0;
  let nullWhileDrawing = 0;
  let outDraws = 0;
  let boundsAfter: unknown = 'not reached';
  for (let i = 0; i < 60; i++) {
    clock.t += 16;
    w.step();
    await tick();
    rec.draws.length = 0;
    frame('color');
    const out = w.stats().fade?.outgoingDraws ?? 0;
    if (w.fading) fadingFrames++;
    if (out > 0) {
      outDraws += out;
      // The renderer clears and draws nothing for null bounds.
      if (renderer.bounds === null) nullWhileDrawing++;
    }
    if (!w.fading && boundsAfter === 'not reached') boundsAfter = renderer.bounds;
  }
  w.dispose();
  const detail = `${cells} cells drawn, then no ticket: ${fadingFrames} frames fading, ${outDraws} draws going out, ${nullWhileDrawing} of those frames with null scene bounds; bounds after the fades ${JSON.stringify(boundsAfter)}`;
  if (cells === 0 || fadingFrames === 0 || outDraws === 0 || nullWhileDrawing > 0 || boundsAfter !== null) return fail(detail);
  return pass(detail);
}

/** Kept shadow maps: `finishFades` draws again the places of the cells going out, also those outside every drawn cell. */
async function finishRedrawsOutgoing(): Promise<Result> {
  const clock = { t: 0 };
  const { w, rec } = recordingWorld({ fade: { durationMs: 200 } }, { prop: ['u_whFade'] }, StreamedWorld, clock, { shadowReuse: true });
  await filled(w);
  // A jump: the old cover goes out while the new one comes in.
  w.setTickets(camera(32768 + 100 + 40000, 32768 + 100, 50));
  let outgoing: FadedCell[] = [];
  for (let i = 0; i < 200 && outgoing.length === 0; i++) {
    clock.t += 1;
    w.step();
    await tick();
    outgoing = [...(inside(w).fades?.outgoing() ?? [])];
  }
  const boxes = outgoing.map((g) => renderBox(w, g));
  rec.invalidatedIn.length = 0;
  w.finishFades();
  const within = (b: { min: number[]; max: number[] }): boolean => rec.invalidatedIn.some((r) => [0, 1, 2].every((i) => r.min[i]! <= b.min[i]! + 1e-9 && r.max[i]! >= b.max[i]! - 1e-9));
  const missed = boxes.filter((b) => !within(b)).length;
  w.dispose();
  const detail = `${boxes.length} cells going out at the cut, ${rec.invalidatedIn.length} places drawn again, ${missed} cells going out whose place was not`;
  if (boxes.length === 0 || missed > 0) return fail(detail);
  return pass(detail);
}

/** Cells with a ground mesh, three 'thing' copies and three 'stone' copies (material 'ground', which takes no fade). */
function twoArchetypes(cell: CellId): CellContent {
  const c = content(cell);
  return { ...c, instances: [...c.instances, { archetype: 'stone', data: { layout: { stride: 16, attribs: [] }, data: new Float32Array(12) } as never, ids: new Uint32Array(6) }] };
}
const twoProvider: CellProvider = { name: 'two', blocking: false, request: (cell: CellId) => Promise.resolve({ content: twoArchetypes(cell), bytes: null, origin: 'generated' as const, ms: 1 }) };

/**
 * A material whose shadow program takes no band, beside one that does: its shadow shows the form of the actual eye,
 * as without the option (not the form of the snapped eye of the shadow pass).
 */
async function shadowLodOfPlainMaterial(): Promise<Result> {
  const lods = LODS.map((d) => ({ mesh: { count: 3 } as never, maxDistanceM: d }));
  const { w, rec, frame } = recordingWorld({ fade: { bandShare: 0.1 }, provider: twoProvider, archetypes: { thing: { material: 'prop', lods }, stone: { material: 'ground', lods } } }, { prop: ['u_whFade', 'u_whFadeBand'] }, StreamedWorld);
  await filled(w);
  const cell = w.manager.drawn()[0]!;
  const o = SHAPE.origin(cell);
  // 6009 m above the 1 m box: form 1 by the actual eye; the shadow pass's eye, snapped to 37.5 m, stands at 6000 m.
  w.setEye([o[0] + 0.5, 6010, o[2] + 0.5]);
  w.step();
  rec.draws.length = 0;
  frame('shadow');
  frame('color');
  const stone = inside(w).archetypeMeshes.get('stone')!.map((m) => m.tag);
  const g = inside(w).drawList.find((d) => d.cell === cell || (d.cell.level === cell.level && d.cell.x === cell.x && d.cell.y === cell.y))!;
  const key = drawKeyOf(w, g);
  const formOf = (pass: string): number[] => rec.draws.filter((d) => d.pass === pass && d.material === 'ground' && `${d.offset}|${d.level}` === key && stone.includes(d.mesh)).map((d) => stone.indexOf(d.mesh));
  const sh = formOf('shadow');
  const co = formOf('color');
  w.dispose();
  const detail = `stone of cell ${cellKey(cell)} at 6009 m: colour draws form [${co}], shadow draws form [${sh}] (form 1 expected in both)`;
  if (co.join() !== '1' || sh.join() !== '1') return fail(detail);
  return pass(detail);
}

/** After a faded draw, a program shared with a world drawn without the blend holds no fade and no band. */
async function sharedProgramLeftNeutral(): Promise<Result> {
  const clock = { t: 0 };
  const { w, frame, states } = recordingWorld({ fade: { durationMs: 200, bandShare: 0.1 } }, { prop: ['u_whFade', 'u_whFadeBand'] }, StreamedWorld, clock);
  w.setTickets(camera(32768 + 100, 32768 + 100, 50));
  let fadingFrames = 0;
  let left = 0;
  let firstLeft = '';
  for (let i = 0; i < 400; i++) {
    clock.t += 4;
    w.step();
    await tick();
    // The eye at the middle of the first form change of one drawn cell: its batch draws in the band.
    const c = w.manager.drawn()[0];
    if (c) {
      const o = SHAPE.origin(c);
      w.setEye([o[0] + 0.5, 6000.5, o[2] + 0.5]);
    }
    frame('color');
    frame('shadow');
    if (w.fading) fadingFrames++;
    const st = states.prop!;
    const busy = (v: unknown): boolean => Array.isArray(v) && v.some((x) => x !== 0);
    if (busy(st.fade) || busy(st.band)) {
      left++;
      firstLeft ||= `fade ${JSON.stringify(st.fade)} band ${JSON.stringify(st.band)}`;
    }
  }
  const bands = w.stats().fade?.bandBatches ?? 0;
  w.dispose();
  const detail = `${fadingFrames} frames fading, ${bands} batches in a band in the last; ${left} frames left the shared program with a fade or a band${firstLeft ? ` (first: ${firstLeft})` : ''}`;
  if (fadingFrames === 0 || bands === 0 || left > 0) return fail(detail);
  return pass(detail);
}

/**
 * The edges of the bands are the shader's 32-bit floats: in order, never overlapping (also for distances closer than
 * the smallest band), and the ramps from the float uniforms keep the same pixels as the CPU's at every edge.
 */
async function bandEdgesInFloat(): Promise<Result> {
  const chains: { d: number[]; o: { bandM: number | null; bandShare: number } }[] = [
    { d: [10, 10.0001, 20], o: { bandM: null, bandShare: 0.1 } },
    { d: [1000, 65536], o: { bandM: 0, bandShare: 0 } },
    { d: [65535.999, 65536], o: { bandM: 0, bandShare: 0 } },
    { d: [10, 10, 20], o: { bandM: null, bandShare: 0.5 } },
    { d: [100, 100.00001, 100.00002, 5000], o: { bandM: 1, bandShare: 0 } },
    { d: [700, 2600], o: { bandM: null, bandShare: 0.1 } },
    { d: [6_000_000.3, 6_000_000.7, 9_000_000], o: { bandM: 0, bandShare: 0 } },
  ];
  const f = Math.fround;
  /** The ramps as the GPU computes them: float uniforms, float arithmetic. */
  const gpuAt = (d: number, band: readonly number[]): [number, number] => {
    const b = band.map(f);
    const c = (v: number): number => Math.min(1, Math.max(0, v));
    return [b[1]! > 0 ? c(f(f(f(d) - b[0]!) * b[1]!)) : 1, b[3]! > 0 ? c(f(f(f(d) - b[2]!) * b[3]!)) : 0];
  };
  const problems: string[] = [];
  let tests = 0;
  for (const { d, o } of chains) {
    const b = formBands(d, o);
    // The edges in order: [out start, out end] of each form, each starting where the one before ended or later.
    let prevEnd = -Infinity;
    for (let k = 0; k < b.length; k++) {
      const band = b[k]!.band;
      if (!(band[3] > 0)) continue;
      const a = band[2];
      const e = a + 1 / band[3];
      if (!Number.isFinite(1 / band[3]) || !(e > a)) problems.push(`${d}: edge ${k} of no width`);
      if (a < prevEnd) problems.push(`${d}: edge ${k} starts at ${a}, before the edge before it ends (${prevEnd})`);
      prevEnd = e;
    }
    // Every edge end, in float, and points next to it: the same pixels from the CPU's ramps and the GPU's.
    const points = new Set<number>();
    for (const form of b) for (const v of [form.band[0], form.band[0] + 1 / form.band[1], form.band[2], form.band[2] + 1 / form.band[3]]) if (Number.isFinite(v)) for (const p of [v, f(v)]) points.add(p);
    for (const dist of points) {
      for (const form of b) {
        const cpu = ditherBandAt(f(dist), form.band);
        const gpu = gpuAt(dist, form.band);
        for (const h of THRESHOLDS) {
          tests++;
          if (ditherBandKept(h, cpu) !== ditherBandKept(h, gpu)) {
            problems.push(`${d}: at ${dist} m the CPU and the GPU differ (cpu ${cpu}, gpu ${gpu})`);
            break;
          }
        }
      }
    }
  }
  if (tests === 0) return fail('vacuous: no point tested');
  if (problems.length) return fail(`${problems.length} problems, first: ${problems.slice(0, 3).join('; ')}`);
  return pass(`${chains.length} chains (crowded, equal, at 2**16 m and beyond 6,000 km): edges in order and of nonzero width, ${tests} pixel tests at every edge end with the same pixels from the float uniforms`);
}

/** A chain of 33 forms: a cell in the last form's span draws that form alone (not also form 0). */
async function longChain(): Promise<Result> {
  const lods = Array.from({ length: 33 }, (_, k) => ({ mesh: { count: 3 } as never, maxDistanceM: 100 * (k + 1) }));
  const { w, rec, frame } = recordingWorld({ fade: { bandM: 10 }, archetypes: { thing: { material: 'prop', lods } } }, { prop: ['u_whFade', 'u_whFadeBand'] }, StreamedWorld);
  await filled(w);
  const tags = () => inside(w).archetypeMeshes.get('thing')!.map((m) => m.tag);
  let cells = 0;
  const wrong: string[] = [];
  for (const c of w.manager.drawn().slice(0, 6)) {
    const o = SHAPE.origin(c);
    // 3250 m above the 1 m box: within form 32 (3205 … 3290 m), outside every band.
    w.setEye([o[0] + 0.5, 3251, o[2] + 0.5]);
    w.step();
    rec.draws.length = 0;
    frame('color');
    const g = inside(w).drawList.find((d) => d.cell.level === c.level && d.cell.x === c.x && d.cell.y === c.y)!;
    const key = drawKeyOf(w, g);
    const forms = rec.draws.filter((d) => d.material === 'prop' && `${d.offset}|${d.level}` === key).map((d) => tags().indexOf(d.mesh));
    cells++;
    if (forms.join() !== '32') wrong.push(`${cellKey(c)}: forms [${forms}]`);
  }
  w.dispose();
  const detail = `${cells} cells at 3250 m with a chain of 33 forms; ${wrong.length} drew other than form 32 alone${wrong.length ? ` (${wrong.slice(0, 2).join('; ')})` : ''}`;
  if (cells === 0 || wrong.length > 0) return fail(detail);
  return pass(detail);
}

/** A map not kept (a mode other than 'single', reuse off): an eye that jumps over a whole band draws the shadows again. */
async function shadowsAfterBandJump(): Promise<Result> {
  const lods = [1e6, 2e6].map((d) => ({ mesh: { count: 3 } as never, maxDistanceM: d }));
  const { w, rec, frame } = recordingWorld({ fade: { bandShare: 0.1 }, archetypes: { thing: { material: 'prop', lods } } }, { prop: ['u_whFade', 'u_whFadeBand'] }, StreamedWorld, undefined, { shadowMode: 'snapped' });
  await filled(w);
  const c = w.manager.drawn()[0]!;
  const o = SHAPE.origin(c);
  w.setEye([o[0], 1000, o[2]]);
  w.step();
  frame('shadow');
  w.step();
  const before = rec.invalidated;
  // From wholly before the band at 1,000 km (950 … 1,050 km) to wholly after it.
  w.setEye([o[0], 1_500_000, o[2]]);
  w.step();
  frame('shadow');
  const redrawn = rec.invalidated - before;
  w.dispose();
  const detail = `every cell from form 0 at 1 km to form 1 at 1,500 km in one step: shadows invalidated ${redrawn} times`;
  if (redrawn === 0) return fail(detail);
  return pass(detail);
}

/**
 * The byte ceiling holds when what replaces the cells going out is made: at every mesh made during jumps and swaps of
 * refreshed cells, the bytes
 * kept for going out are within the ceiling (a ceiling of 0 and one of two cells); and with 0 the world never holds
 * more meshes at once than without the blend.
 */
async function ceilingBeforeUploads(): Promise<Result> {
  const run = async (fade: StreamedWorldOptions['fade'] | undefined, ceiling: number): Promise<{ peak: number; base: number; allocs: number; over: number; most: number }> => {
    const clock = { t: 0 };
    const { w, rec, frame } = recordingWorld(fade ? { fade } : {}, { ground: ['u_whFade'], prop: ['u_whFade'] }, StreamedWorld, clock);
    await filled(w);
    const base = rec.live;
    rec.peak = rec.live;
    // Include the first frames after jumps and refreshes, when trimmed draws can reappear.
    function checkDraws(): void {
      frame('color');
      frame('shadow');
      rec.log.length = rec.draws.length = 0;
    }
    let allocs = 0;
    let over = 0;
    let most = 0;
    rec.onAlloc = () => {
      allocs++;
      const b = w.stats().fade?.outgoingBytes ?? 0;
      most = Math.max(most, b);
      if (b > ceiling) over++;
    };
    for (const x of [40000, 80000, 120000]) {
      w.setTickets(camera(32768 + 100 + x, 32768 + 100, 50));
      for (let i = 0; i < 300; i++) {
        clock.t += 16;
        w.step();
        if (i < 10) checkDraws();
        await tick();
      }
    }
    // New content of every drawn cell (`refresh`): each is swapped on the GPU, its old data going out.
    for (let r = 0; r < 3; r++) {
      w.refresh(w.manager.drawn());
      for (let i = 0; i < 60; i++) {
        clock.t += 16;
        w.step();
        if (i < 10) checkDraws();
        await tick();
      }
    }
    w.dispose();
    return { peak: rec.peak, base, allocs, over, most };
  };
  const off = await run(undefined, 0);
  const zero = await run({ durationMs: 400, maxLeavingBytes: 0 }, 0);
  const two = await run({ durationMs: 400, maxLeavingBytes: 200 }, 200);
  const detail = `three jumps and three refreshes of the cover: meshes at once ${off.peak} without the blend, ${zero.peak} with a ceiling of 0; meshes made over the ceiling: ${zero.over} of ${zero.allocs} (ceiling 0, most kept ${zero.most} B), ${two.over} of ${two.allocs} (ceiling 200 B, most kept ${two.most} B)`;
  if (off.peak === 0 || zero.allocs === 0 || two.allocs === 0 || zero.peak > off.peak || zero.over > 0 || two.over > 0) return fail(detail);
  return pass(detail);
}

/** The blend's own clock (`fadeNow`): held, the fades stand still while the budgets keep the world's clock. */
async function heldFadeClock(): Promise<Result> {
  const clock = { t: 0 };
  const held = 1000;
  const { w, rec, frame } = recordingWorld({ fade: { durationMs: 200 }, now: () => (clock.t += 0.5), fadeNow: () => held } as Partial<StreamedWorldOptions>, { prop: ['u_whFade'] }, StreamedWorld, clock);
  w.setTickets(camera(32768 + 100, 32768 + 100, 50));
  w.setEye([32768 + 100, 50, 32768 + 100]);
  const seen = new Map<string, string>();
  let moved = 0;
  let fadingFrames = 0;
  for (let i = 0; i < 120; i++) {
    clock.t += 16;
    w.step();
    await tick();
    rec.draws.length = 0;
    frame('color');
    if (w.fading) fadingFrames++;
    for (const d of rec.draws) {
      if (d.material !== 'prop' || !d.fade) continue;
      const k = `${d.offset}|${d.level}`;
      const v = JSON.stringify(d.fade);
      if (seen.has(k) && seen.get(k) !== v) moved++;
      seen.set(k, v);
    }
  }
  const settled = w.settled;
  w.dispose();
  const detail = `fade clock held at ${held} ms, the world's clock running: ${fadingFrames} frames fading, ${seen.size} cells drawn, ${moved} changes of a cell's fade; streaming settled ${settled}`;
  if (fadingFrames === 0 || seen.size === 0 || moved > 0 || !settled) return fail(detail);
  return pass(detail);
}

/**
 * Kept shadow maps and the blend between levels (`morph`): a cell that goes in one step from wholly before its blend
 * to wholly beyond it (or back) has its shadow drawn again.
 */
async function morphShadowJump(): Promise<Result> {
  const clock = { t: 0 };
  const { w, rec, frame } = recordingWorld({ morph: true }, {}, StreamedWorld, clock, { shadowReuse: true });
  const x = 32768 + 100;
  w.setTickets(camera(x, x, 50));
  for (let i = 0; i < 400 && !w.settled; i++) {
    w.step();
    await tick();
  }
  w.step();
  frame('shadow');
  // Where a cell lies against its level's blend, from the viewer: before it, within it, beyond it (the test the
  // documentation of `morph` gives, computed here from the box and the blend's distances).
  const of = (g: FadedCell): string => {
    const t = w.manager.viewer()!;
    const r = w.manager.morphRange(g.cell.level);
    if (!r || !(r.endM > r.startM)) return 'near';
    const o = inside(w).origin;
    const eye = [0, 1, 2].map((i) => t.center[i]! - o[i]!);
    const up = SHAPE.upAt();
    const b = renderBox(w, g);
    let far = 0;
    let along = 0;
    let near = 0;
    for (let i = 0; i < 3; i++) near += Math.max(b.min[i]! - eye[i]!, 0, eye[i]! - b.max[i]!) ** 2;
    for (let k = 0; k < 8; k++) {
      const d = [0, 1, 2].map((i) => ((k >> i) & 1 ? b.max[i]! : b.min[i]!) - eye[i]!);
      far = Math.max(far, d[0]! ** 2 + d[1]! ** 2 + d[2]! ** 2);
      along = Math.max(along, Math.abs(d[0]! * up[0] + d[1]! * up[1] + d[2]! * up[2]));
    }
    const lower = Math.max(0, Math.sqrt(near) - along);
    const upper = Math.sqrt(far + (t.altitude ?? 0) ** 2);
    if (lower < r.endM && upper > r.startM) return 'blend';
    return upper <= r.startM ? 'near' : 'far';
  };
  const cells = [...inside(w).drawList];
  const before = new Map(cells.map((g) => [g, of(g)]));
  // One step with the viewer 3 km away: cells still drawn lie elsewhere in their blends.
  w.setTickets(camera(x + 3000, x, 50));
  rec.invalidatedIn.length = 0;
  const invalidatedBefore = rec.invalidated;
  w.step();
  const kept = new Set(inside(w).drawList);
  const same = cells.filter((g) => kept.has(g)).length;
  const after = new Map(cells.filter((g) => kept.has(g)).map((g) => [g, of(g)]));
  const jumped = [...after.keys()].filter((g) => before.get(g) !== 'blend' && after.get(g) !== 'blend' && before.get(g) !== after.get(g));
  const within = (b: { min: number[]; max: number[] }): boolean => rec.invalidated > invalidatedBefore || rec.invalidatedIn.some((r) => [0, 1, 2].every((i) => r.min[i]! <= b.min[i]! + 1e-9 && r.max[i]! >= b.max[i]! - 1e-9));
  const missed = jumped.filter((g) => !within(renderBox(w, g))).length;
  const counts = (m: Map<FadedCell, string>): string => ['near', 'blend', 'far'].map((k) => `${[...m.values()].filter((v) => v === k).length} ${k}`).join(', ');
  w.dispose();
  const detail = `${cells.length} cells, ${same} still drawn after the step; before ${counts(before)}, after ${counts(after)}; ${jumped.length} went from one end of the blend to the other, ${missed} of them without their shadow drawn again`;
  if (jumped.length === 0 || missed > 0) return fail(detail);
  return pass(detail);
}

/** The scripted run of `fadeOffIdentical`: every device call of 400 frames, colour and shadow, with the option off. */
export async function offTrace(W: typeof StreamedWorld, takes: Record<string, string[]>): Promise<string[]> {
  const clock = { t: 0 };
  const { w, rec, frame } = recordingWorld({}, takes, W, clock);
  const path = [0, 0, 0, 2000, 4000, 8000, 8000, 8000, 30000, 30000, 31000];
  for (let i = 0; i < 400; i++) {
    const x = 32768 + path[Math.min(path.length - 1, Math.floor(i / 36))]!;
    w.setTickets(camera(x, 32868, 50 + (i % 7)));
    w.setEye([x, 50 + i * 20, 32868]);
    w.step();
    clock.t += 16;
    await tick();
    frame('color');
    frame('shadow');
    rec.log.push(JSON.stringify(statsAsRecorded(w.stats())));
  }
  w.dispose();
  rec.log.push(`deleted ${rec.deleted}`);
  return rec.log;
}

/** Calls per chunk of the digest. */
const TRACE_CHUNK = 5000;

/** A compact digest of a trace: its counts, the SHA-256 of the whole and the first 12 hex digits of each chunk's. */
export function traceDigest(log: readonly string[]): { calls: number; draws: number; sha256: string; chunkCalls: number; chunks: string[] } {
  const sha = (lines: readonly string[]): string => createHash('sha256').update(lines.join('\n')).digest('hex');
  const chunks: string[] = [];
  for (let i = 0; i < log.length; i += TRACE_CHUNK) chunks.push(sha(log.slice(i, i + TRACE_CHUNK)).slice(0, 12));
  return { calls: log.length, draws: log.filter((l) => l.startsWith('draw ')).length, sha256: sha(log), chunkCalls: TRACE_CHUNK, chunks };
}

/** The committed digest of the trace of the world before the blend (`fade-off-trace.json`). */
const OFF_TRACE = new URL('./fade-off-trace.json', import.meta.url);

/** With the option off, every device call equals the world before this change (a committed digest of its trace). */
async function offIdentical(): Promise<Result> {
  if (!existsSync(OFF_TRACE)) return fail(`no digest of the world before the change at ${OFF_TRACE.pathname}`);
  const want = JSON.parse(readFileSync(OFF_TRACE, 'utf8')) as ReturnType<typeof traceDigest>;
  const runs: [string, Record<string, string[]>][] = [['plain programs', {}], ['programs that declare the fade', { prop: ['u_whFade', 'u_whFadeBand'] }]];
  const problems: string[] = [];
  for (const [name, takes] of runs) {
    const got = traceDigest(await offTrace(StreamedWorld, takes));
    if (got.sha256 === want.sha256 && got.calls === want.calls) continue;
    const chunk = got.chunks.findIndex((c, i) => c !== want.chunks[i]);
    problems.push(`${name}: ${got.calls} calls (${got.draws} draws) against ${want.calls} (${want.draws}); first differing chunk ${chunk} (calls ${chunk * want.chunkCalls} …)`);
  }
  if (want.calls === 0 || want.draws === 0) return fail('the committed digest is empty');
  if (problems.length) return fail(problems.join('; '));
  return pass(`400 scripted frames, colour and shadow: ${want.calls} calls (${want.draws} draws) equal to the committed trace of the world before the change, also for programs that declare the fade`);
}

// --- Material draw order (`StreamedWorldOptions.materialOrder`) -------------------------------------------------------

/** A small deterministic generator for the property checks (no Math.random). */
function lcg(seed: number): () => number {
  let x = seed >>> 0;
  return () => ((x = (Math.imul(x, 1664525) + 1013904223) >>> 0) / 4294967296);
}

/** The pure order: without an order, or with only zeros, it is `[...names].sort()`; else sorted by order, ties by name. */
async function materialOrderPure(): Promise<Result> {
  const rnd = lcg(91);
  const letters = 'abcz-_ZA09é';
  let trials = 0;
  for (let t = 0; t < 2000; t++) {
    const n = Math.floor(rnd() * 9);
    const names = new Set<string>();
    while (names.size < n) {
      let s = '';
      const len = 1 + Math.floor(rnd() * 5);
      for (let k = 0; k < len; k++) s += letters[Math.floor(rnd() * letters.length)]!;
      names.add(s);
    }
    const list = [...names];
    const plain = [...list].sort();
    const zeros = Object.fromEntries(list.map((k) => [k, 0]));
    for (const [what, got] of [['no order', materialDrawOrder(list)], ['null', materialDrawOrder(list, null)], ['{}', materialDrawOrder(list, {})], ['all 0', materialDrawOrder(list, zeros)]] as const) {
      if (got.join('|') !== plain.join('|')) return fail(`${what}: ${JSON.stringify(got)} against ${JSON.stringify(plain)}`);
    }
    // Some names get an order from a few values (many ties), some none (0).
    const order: Record<string, number> = {};
    for (const k of list) if (rnd() < 0.7) order[k] = [-2, -1, 0, 1, 1, 2.5][Math.floor(rnd() * 6)]!;
    const got = materialDrawOrder(list, order);
    if (got.length !== list.length || [...got].sort().join('|') !== plain.join('|')) return fail(`not a permutation: ${JSON.stringify(got)}`);
    for (let k = 1; k < got.length; k++) {
      const a = order[got[k - 1]!] ?? 0;
      const b = order[got[k]!] ?? 0;
      if (a > b) return fail(`order not respected: ${got[k - 1]} (${a}) before ${got[k]} (${b})`);
      if (a === b && !(got[k - 1]! < got[k]!)) return fail(`tie not by name: ${got[k - 1]} before ${got[k]} (both ${a})`);
    }
    if (materialDrawOrder(list, order).join('|') !== got.join('|')) return fail('two calls differ');
    trials++;
  }
  return pass(`${trials} random name sets: no order, null, {} and all zeros equal [...names].sort(); explicit orders ascending, ties by name, a permutation, repeatable`);
}

/** The world: an explicit order is followed in the colour and shadow passes, with and without the fade; a bad value throws. */
async function coverageOrder(): Promise<Result> {
  const camera: Ticket = { id: 'eye', kind: 'camera', center: [100, 0, 100], altitude: 1, base: 0 };
  const probe = new StreamingManager({ ...CONFIG, maxInFlight: 4096 });
  const all = probe.update([camera]).requests;
  const roots = new Set(all.filter(r => r.cell.level === CONFIG.rootLevel).map(r => r.key));
  const wanted = new Set(probe.wanted().map(cellKey));
  const child = all.findLast(r => r.cell.level === CONFIG.rootLevel + 1 && wanted.has(r.key));
  if (!child) return fail('missing child priority fixture');
  const plan = (prefer: boolean, block = false, cover = true) => {
    const cfg = { ...CONFIG, maxInFlight: 4096 };
    const manager = new StreamingManager(cfg);
    if (cover) {
      manager.eligible = key => roots.has(key);
      for (const req of manager.update([camera]).requests) {
        manager.complete(req, 1);
        manager.resident(req.cell, 1);
      }
    }
    manager.config.maxInFlight = 1;
    manager.eligible = block ? key => key !== child.key : null;
    if (prefer) manager.preferRootChildren = () => new Set([child.key]);
    manager.invalidate();
    return manager.update([camera]).requests;
  };
  const normal = plan(false)[0]?.key;
  if (!normal || normal === child.key) return fail('fixture needs a competing request');
  const promoted = plan(true);
  if (promoted.length !== 1 || promoted[0]!.key !== child.key) return fail('child did not receive the only slot');
  if (plan(true, true)[0]?.key !== normal) return fail('priority bypassed eligibility');
  if (plan(true, false, false)[0]?.key !== all[0]?.key) return fail('priority displaced missing root cover');
  return pass('selected child gets the first slot, eligibility and original order preserved');
}

async function emptyMaterial(): Promise<Result> {
  for (const fade of [false, true]) {
    const { w, materials, frame } = recordingWorld(fade ? { fade: { durationMs: 0 } } : {}, {},
      StreamedWorld, undefined, undefined, ['ground', 'prop', 'unused']);
    w.setEye([32868, 50, 32868]);
    await filled(w);
    let lookups = 0;
    materials.unused!.program = () => { lookups++; return null; };
    frame('color');
    frame('shadow');
    w.dispose();
    if (lookups) return fail('empty material triggered program lookup');
  }
  return pass('unused materials skipped for plain and faded colour and shadow passes');
}

async function materialOrderWorld(): Promise<Result> {
  const out: string[] = [];
  for (const fade of [false, true]) {
    for (const [order, want] of [[undefined, 'ground,prop'], [{ ground: 1 }, 'prop,ground'], [{ prop: -1 }, 'prop,ground'], [{ ground: 0, prop: 0 }, 'ground,prop']] as const) {
      const { w, rec, frame } = recordingWorld({ ...(order ? { materialOrder: order } : {}), ...(fade ? { fade: { bandShare: 0.1, durationMs: 0 } } : {}) }, {});
      w.setEye([32768 + 100, 50, 32768 + 100]);
      await filled(w);
      for (const pass of ['color', 'shadow'] as const) {
        rec.log.length = 0;
        frame(pass);
        const used = rec.log.filter((l) => l.startsWith('use ')).map((l) => l.slice(4));
        const seq = used.filter((m, i) => used.indexOf(m) === i).join(',');
        if (used.length === 0) return fail(`${pass}, fade ${fade}: nothing drawn`);
        if (seq !== want) return fail(`${pass}, fade ${fade}, order ${JSON.stringify(order)}: drew ${seq}, want ${want}`);
      }
      w.dispose();
    }
    out.push(`fade ${fade ? 'on' : 'off'}: 4 orders followed in both passes`);
  }
  let threw = '';
  try {
    recordingWorld({ materialOrder: { ground: Number.NaN } }, {});
  } catch (e) {
    threw = (e as Error).message;
  }
  if (!threw) return fail('materialOrder NaN did not throw');
  return pass(`${out.join('; ')}; NaN throws ("${threw}")`);
}

/**
 * Review 6, finding 12: a material draws with its own state on top of the pass's base, whatever came before it; a
 * material without a state of its own draws with the base even after one that changed it.
 */
async function materialOrderState(): Promise<Result> {
  const own = { cull: 'none', depthWrite: false, blend: { src: 'one', dst: 'one' }, polygonOffset: [1, 1] };
  const out: string[] = [];
  const problems: string[] = [];
  for (const fade of [false, true]) {
    for (const [what, groundState] of [['none', {}], ['partial', { color: { depthFunc: 'lequal' }, shadow: { depthFunc: 'lequal' } }]] as const) {
      for (const order of [{ prop: -1 }, { ground: -1 }] as Record<string, number>[]) {
        const { w, rec, frame, materials } = recordingWorld({ materialOrder: order, ...(fade ? { fade: { bandShare: 0.1, durationMs: 0 } } : {}) }, {});
        (materials.prop as unknown as { state: unknown }).state = { color: own, shadow: { cull: 'none' } };
        (materials.ground as unknown as { state: unknown }).state = groundState;
        w.setEye([32768 + 100, 50, 32768 + 100]);
        await filled(w);
        for (const pass of ['color', 'shadow'] as const) {
          rec.draws.length = 0;
          frame(pass);
          const tag = `fade ${fade}, ground state ${what}, order ${JSON.stringify(order)}, ${pass}`;
          const grounds = rec.draws.filter((d) => d.material === 'ground');
          const props = rec.draws.filter((d) => d.material === 'prop');
          if (grounds.length === 0 || props.length === 0) {
            problems.push(`${tag}: ${grounds.length} ground and ${props.length} prop draws`);
            continue;
          }
          const wantFunc = what === 'partial' ? 'lequal' : 'less';
          const badGround = grounds.filter((d) => d.state.cull !== 'back' || !d.state.depthWrite || d.state.blend !== null || d.state.depthFunc !== wantFunc || (pass === 'color' && d.state.polygonOffset !== null)).length;
          const badProp = props.filter((d) => d.state.cull !== 'none' || (pass === 'color' && (d.state.depthWrite || d.state.blend === null || d.state.polygonOffset === null))).length;
          if (badGround || badProp) problems.push(`${tag}: ${badGround} of ${grounds.length} ground draws with another material's state (e.g. ${JSON.stringify(grounds[0]!.state)}), ${badProp} of ${props.length} prop draws without their own`);
        }
        w.dispose();
      }
    }
    out.push(`fade ${fade ? 'on' : 'off'}`);
  }
  if (problems.length) return fail(problems.join('; '));
  return pass(`${out.join(', ')}: a culling-off, depth-write-off, additive, offset material before or after a material without a state (or with a partial one), colour and shadow: each draws with its own state on the pass's base`);
}

/** Review 6, finding 13: the world keeps its own copy of `materialOrder`; changing the caller's object later changes nothing. */
async function materialOrderOwned(): Promise<Result> {
  const order: Record<string, number> = { ground: 1 };
  const { w, rec, frame } = recordingWorld({ materialOrder: order }, {});
  w.setEye([32768 + 100, 50, 32768 + 100]);
  await filled(w);
  const seq = (): string => {
    rec.log.length = 0;
    frame('color');
    const used = rec.log.filter((l) => l.startsWith('use ')).map((l) => l.slice(4));
    return used.filter((m, i) => used.indexOf(m) === i).join(',');
  };
  const before = seq();
  order.ground = -1;
  const afterChange = seq();
  order.ground = Number.NaN;
  let afterNaN = '';
  try {
    afterNaN = seq();
  } catch (e) {
    afterNaN = `threw ${(e as Error).message}`;
  }
  w.dispose();
  if (before !== 'prop,ground' || afterChange !== before || afterNaN !== before) return fail(`order {ground: 1} drew ${before}; after the caller set ground to -1: ${afterChange}; to NaN: ${afterNaN}`);
  return pass(`order {ground: 1} draws ${before}; the caller's later -1 and NaN change nothing`);
}

/** Review 7: a getter in `materialOrder` is read once; the value checked is the value kept. */
async function materialOrderOneRead(): Promise<Result> {
  let reads = 0;
  const order = {} as Record<string, number>;
  Object.defineProperty(order, 'ground', { enumerable: true, get: () => (reads++ === 0 ? 1 : Number.NaN) });
  let threw = '';
  let kept: unknown;
  let seq = '';
  try {
    const { w, rec, frame } = recordingWorld({ materialOrder: order }, {});
    kept = (w as unknown as { materialOrder: Record<string, number> }).materialOrder.ground;
    w.setEye([32768 + 100, 50, 32768 + 100]);
    await filled(w);
    rec.log.length = 0;
    frame('color');
    const used = rec.log.filter((l) => l.startsWith('use ')).map((l) => l.slice(4));
    seq = used.filter((m, i) => used.indexOf(m) === i).join(',');
    w.dispose();
  } catch (e) {
    threw = (e as Error).message;
  }
  if (threw) return fail(`a getter answering 1 then NaN: threw "${threw}"`);
  if (reads !== 1 || kept !== 1 || seq !== 'prop,ground') return fail(`a getter answering 1 then NaN: read ${reads} times, kept ${kept}, drew ${seq}`);
  return pass(`a getter answering 1 then NaN is read once, 1 is kept and followed (${seq})`);
}

/** Review 7: what `Renderer.passDrawState` hands out cannot be changed by a caller; the shadow offset is the renderer's own. */
async function passDrawStateFrozen(): Promise<Result> {
  const problems: string[] = [];
  const renderer = blankRenderer();
  const passDrawState = (pass: 'color' | 'shadow' | 'data') => renderer.passDrawState(pass);
  const offset = (r: typeof renderer): string => JSON.stringify(r.passDrawState('shadow').polygonOffset);
  if (offset(renderer) !== '[2,4]') problems.push(`the default shadow offset is ${offset(renderer)}, not [2,4]`);
  const own = blankRenderer({ polygonOffset: [1, 3] });
  if (offset(own) !== '[1,3]' || offset(renderer) !== '[2,4]') problems.push(`shadows.polygonOffset [1, 3] gives ${offset(own)} (another renderer: ${offset(renderer)})`);
  own.setShadows({ polygonOffset: [0.5, 1] });
  if (offset(own) !== '[0.5,1]' || own.passDrawState('color').polygonOffset !== null) problems.push(`setShadows({ polygonOffset: [0.5, 1] }) gives ${offset(own)}`);
  for (const pass of ['color', 'shadow', 'data'] as const) {
    const st = passDrawState(pass) as unknown as Record<string, unknown>;
    if (!Object.isFrozen(st)) problems.push(`${pass}: the state object is not frozen`);
    if (st.polygonOffset && !Object.isFrozen(st.polygonOffset)) problems.push(`${pass}: its polygon offset tuple is not frozen`);
    try {
      st.depthWrite = false;
    } catch {
      // Strict mode throws on a frozen object; the value is checked below either way.
    }
    if (passDrawState(pass).depthWrite !== true) problems.push(`${pass}: depthWrite was changed by a caller`);
  }
  if (problems.length) return fail(problems.join('; '));
  return pass('the colour, shadow and data base states and the shadow offset tuple are frozen; an assignment changes nothing');
}

/**
 * Review 7: after a material with a state, the base is set once for the materials without one that follow, not again
 * for each of them.
 */
async function materialStateOnce(): Promise<Result> {
  const third = (cell: CellId): CellContent => {
    const c = content(cell);
    return { ...c, meshes: [...c.meshes, { material: 'xtra', mesh: { layout: { stride: 12, attribs: [] }, vertices: new Float32Array(9), count: 3 } as never }] };
  };
  const provider: CellProvider = { name: 'three', blocking: false, request: (cell: CellId) => Promise.resolve({ content: third(cell), bytes: null, origin: 'generated' as const, ms: 1 }) };
  const out: string[] = [];
  for (const fade of [false, true]) {
    const { w, rec, frame, materials } = recordingWorld({ provider, materialOrder: { prop: -1 }, ...(fade ? { fade: { bandShare: 0.1, durationMs: 0 } } : {}) }, {}, StreamedWorld, undefined, {}, ['ground', 'prop', 'xtra']);
    (materials.prop as unknown as { state: unknown }).state = { color: { cull: 'none', depthWrite: false } };
    w.setEye([32768 + 100, 50, 32768 + 100]);
    await filled(w);
    rec.log.length = 0;
    rec.draws.length = 0;
    frame('color');
    w.dispose();
    const used = rec.log.filter((l) => l.startsWith('use ')).map((l) => l.slice(4));
    const seq = used.filter((m, i) => used.indexOf(m) === i).join(',');
    const states = rec.log.filter((l) => l === 'state').length;
    const bad = rec.draws.filter((d) => d.material !== 'prop' && (d.state.cull !== 'back' || !d.state.depthWrite)).length;
    if (seq !== 'prop,ground,xtra') return fail(`fade ${fade}: drew ${seq}`);
    if (bad) return fail(`fade ${fade}: ${bad} draws after the stateful material without the base`);
    if (states !== 2) return fail(`fade ${fade}: ${states} state calls for prop (own state), ground and xtra (none); wanted 2 (prop's, then the base once)`);
    out.push(`fade ${fade ? 'on' : 'off'}`);
  }
  return pass(`${out.join(', ')}: prop (own state), ground, xtra: 2 state calls, every later draw on the base`);
}

// --- A second material for what fades (`StreamedWorldOptions.fadingMaterials`) -----------------------------------------

/** One frame of a pass in `fadeTrace`: its draws and, per drawn cell key (offset|level), whether the cell fades. */
interface TraceFrame {
  pass: 'color' | 'shadow';
  draws: Rec['draws'];
  /** Keys of cells coming in or going out, and of drawn cells with a batch across a band (seen from the pass's eye). */
  fadingCells: Set<string>;
  bandCells: Set<string>;
  /** Keys held by two copies, one fading and one whole (the draws do not tell them apart). */
  twoCopies: Set<string>;
}

/**
 * A scripted run with the blend on (the path of `offTrace`, its eye climbing through the bands at 6,000 and 12,000 m,
 * the cover swapping as it goes): every device call of 400 frames, colour and shadow, and per frame its draws.
 */
export async function fadeTrace(W: typeof StreamedWorld, takes: Record<string, string[]>, split: Readonly<Record<string, string>> = {}): Promise<{ log: string[]; frames: TraceFrame[] }> {
  const clock = { t: 0 };
  const names = ['ground', 'prop', ...Object.values(split)];
  const { w, rec, frame } = recordingWorld({ fade: { durationMs: 200, bandShare: 0.1 } }, takes, W, clock, {}, names, split);
  const path = [0, 0, 0, 2000, 4000, 8000, 8000, 8000, 30000, 30000, 31000];
  const frames: TraceFrame[] = [];
  const inner = w as unknown as { eye: number[]; shadowEye: number[]; bands: Map<string, ReturnType<typeof formBands>>; box(g: unknown): { min: number[]; max: number[] }; fades: Inside['fades']; drawList: FadedCell[] };
  const look = (pass: 'color' | 'shadow'): TraceFrame => {
    const book = inner.fades!;
    const fading = new Set([...book.incoming(), ...book.outgoing()].map((g) => drawKeyOf(w, g)));
    const whole = new Set(inner.drawList.filter((g) => ![...book.incoming()].includes(g)).map((g) => drawKeyOf(w, g)));
    const twoCopies = new Set([...fading].filter((k) => whole.has(k)));
    const bands = inner.bands.get('thing')!;
    const eye = pass === 'shadow' ? inner.shadowEye : inner.eye;
    const bandCells = new Set<string>();
    for (const g of [...inner.drawList, ...book.outgoing()]) {
      const b = inner.box(g);
      let near = 0;
      let far = 0;
      for (let i = 0; i < 3; i++) {
        const d = Math.max(b.min[i]! - eye[i]!, 0, eye[i]! - b.max[i]!);
        near += d * d;
        const e = Math.max(Math.abs(eye[i]! - b.min[i]!), Math.abs(eye[i]! - b.max[i]!));
        far += e * e;
      }
      if (inBands(bands, Math.sqrt(near), Math.sqrt(far))) bandCells.add(drawKeyOf(w, g));
    }
    return { pass, draws: [], fadingCells: fading, bandCells, twoCopies };
  };
  for (let i = 0; i < 400; i++) {
    const x = 32768 + path[Math.min(path.length - 1, Math.floor(i / 36))]!;
    w.setTickets(camera(x, 32868, 50 + (i % 7)));
    w.setEye([x, 50 + i * 20, 32868]);
    w.step();
    clock.t += 16;
    await tick();
    for (const pass of ['color', 'shadow'] as const) {
      const f = look(pass);
      rec.draws.length = 0;
      frame(pass);
      f.draws = [...rec.draws];
      frames.push(f);
    }
    rec.log.push(JSON.stringify(statsAsRecorded(w.stats())));
  }
  w.dispose();
  rec.log.push(`deleted ${rec.deleted}`);
  return { log: rec.log, frames };
}

/** The committed digests of `fadeTrace` by the world before `fadingMaterials` (`fade-on-trace.json`), per program kind. */
const ON_TRACE = new URL('./fade-on-trace.json', import.meta.url);
/** The runs of `fadeTrace` the digests hold: programs that take nothing, and programs that take the fade and the band. */
export const ON_TRACE_RUNS: [string, Record<string, string[]>][] = [
  ['plain programs', {}],
  ['programs that take the fade', { ground: ['u_whFade'], prop: ['u_whFade', 'u_whFadeBand'] }],
];

/** With the blend on and no `fadingMaterials`, every device call equals the world before that option. */
async function fadeOnIdentical(): Promise<Result> {
  if (!existsSync(ON_TRACE)) return fail(`no digest of the world before the option at ${ON_TRACE.pathname}`);
  const want = JSON.parse(readFileSync(ON_TRACE, 'utf8')) as Record<string, ReturnType<typeof traceDigest>>;
  const problems: string[] = [];
  const counts: string[] = [];
  for (const [name, takes] of ON_TRACE_RUNS) {
    const w = want[name];
    if (!w || w.calls === 0 || w.draws === 0) {
      problems.push(`${name}: no committed digest`);
      continue;
    }
    const got = traceDigest((await fadeTrace(StreamedWorld, takes)).log);
    counts.push(`${name} ${w.calls} calls (${w.draws} draws)`);
    if (got.sha256 === w.sha256 && got.calls === w.calls) continue;
    const chunk = got.chunks.findIndex((c, i) => c !== w.chunks[i]);
    problems.push(`${name}: ${got.calls} calls (${got.draws} draws) against ${w.calls} (${w.draws}); first differing chunk ${chunk} (calls ${chunk * w.chunkCalls} …)`);
  }
  if (problems.length) return fail(problems.join('; '));
  return pass(`400 scripted frames with the blend on, colour and shadow: ${counts.join(', ')}, equal to the committed traces of the world before fadingMaterials`);
}

/**
 * With `fadingMaterials`: the fading material draws exactly what fades (the cells coming in or going out, the batches
 * across a band) and the plain one everything else, in both passes; and the draws, with their fade and band uniforms,
 * are the same as with one program that takes the fade (so every pixel is covered as before), frame by frame.
 */
async function fadingMaterialsSplit(): Promise<Result> {
  const one = await fadeTrace(StreamedWorld, { ground: ['u_whFade'], prop: ['u_whFade', 'u_whFadeBand'] });
  const two = await fadeTrace(StreamedWorld, { groundFading: ['u_whFade'], propFading: ['u_whFade', 'u_whFadeBand'] }, { ground: 'groundFading', prop: 'propFading' });
  const problems: string[] = [];
  let fadingDraws = 0;
  let plainDraws = 0;
  let bandDraws = 0;
  let cellDraws = 0;
  let shadowFading = 0;
  let skipped = 0;
  const zero = (v: number[] | null): boolean => !v || v.every((x) => x === 0);
  // A band's ramps change pixels only where the batch's box meets the band (every fragment lies between its box's
  // nearest and farthest distance): elsewhere the band uniform one program is given keeps every pixel, as none does.
  const key = (d: Rec['draws'][number], f: TraceFrame): string => {
    const cell = `${d.offset}|${d.level}`;
    const band = zero(d.band) || !f.bandCells.has(cell) ? '-' : d.band!.join(',');
    return `${d.material.replace(/Fading$/, '')} ${d.mesh} ${cell} ${zero(d.fade) ? '-' : d.fade!.join(',')} ${band}`;
  };
  if (one.frames.length !== two.frames.length) problems.push(`${one.frames.length} frames against ${two.frames.length}`);
  for (let i = 0; i < Math.min(one.frames.length, two.frames.length); i++) {
    const a = one.frames[i]!;
    const b = two.frames[i]!;
    const ka = a.draws.map((d) => key(d, b)).sort();
    const kb = b.draws.map((d) => key(d, b)).sort();
    if (ka.join('\n') !== kb.join('\n') && problems.length < 4) problems.push(`frame ${i >> 1} ${b.pass}: ${ka.length} draws with one program, ${kb.length} with two, not the same`);
    for (const d of b.draws) {
      const cell = `${d.offset}|${d.level}`;
      if (b.twoCopies.has(cell)) {
        skipped++;
        continue;
      }
      const fadingMaterial = d.material.endsWith('Fading');
      const fades = b.fadingCells.has(cell) || (d.material.startsWith('prop') && b.bandCells.has(cell));
      if (fadingMaterial !== fades && problems.length < 8) problems.push(`frame ${i >> 1} ${b.pass}: ${d.material} drew ${cell}, which ${fades ? 'fades' : 'does not fade'}`);
      if (fadingMaterial) {
        fadingDraws++;
        if (b.pass === 'shadow') shadowFading++;
        if (b.fadingCells.has(cell)) cellDraws++;
        else bandDraws++;
      } else plainDraws++;
    }
  }
  const detail = `400 frames, colour and shadow: ${fadingDraws} draws with the fading materials (${cellDraws} of cells coming in or going out, ${bandDraws} of batches across a band; ${shadowFading} in the shadow pass), ${plainDraws} with the plain ones, ${skipped} of places held by two copies not judged; the draws and their fade uniforms equal to one program's in every frame`;
  if (fadingDraws === 0 || plainDraws === 0 || cellDraws === 0 || bandDraws === 0 || shadowFading === 0 || problems.length) return fail(`${detail}${problems.length ? `; ${problems.join('; ')}` : ''}`);
  return pass(detail);
}

/** `fadingMaterials`: the colour pass's count in the stats, and a fading material with other attribute locations refused. */
async function fadingMaterialsStats(): Promise<Result> {
  const clock = { t: 0 };
  // One form out to 1,000 km: no batch lies across a band, only the cells' coming in fades.
  const archetypes = { thing: { material: 'prop', lods: [{ mesh: { count: 3 } as never, maxDistanceM: 1e6 }] } };
  const { w, frame } = recordingWorld({ fade: { durationMs: 200 }, archetypes }, { propFading: ['u_whFade'] }, StreamedWorld, clock, {}, ['ground', 'prop', 'propFading'], { prop: 'propFading' });
  w.setEye([32768 + 100, 50, 32768 + 100]);
  w.setTickets(camera(32768 + 100, 32768 + 100, 50));
  let most = 0;
  let sum = 0;
  let frames = 0;
  for (let i = 0; i < 600 && (i < 2 || w.fading || !w.settled); i++, frames++) {
    w.step();
    clock.t += 16;
    await tick();
    frame('color');
    const n = w.stats().fade?.fadingDraws ?? -1;
    most = Math.max(most, n);
    sum += n;
  }
  w.step();
  frame('color');
  const quiet = w.stats().fade?.fadingDraws;
  w.dispose();
  const plain = recordingWorld({ fade: { durationMs: 200 } }, {});
  const without = 'fadingDraws' in (plain.w.stats().fade ?? {});
  plain.w.dispose();
  let refused = '';
  try {
    const m = { name: 'x', program: () => null, state: {}, attribs: { a_position: 3 } } as unknown as Material;
    recordingWorld({ fade: {}, fadingMaterials: { prop: m } }, {}).w.dispose();
  } catch (e) {
    refused = (e as Error).message;
  }
  const detail = `a first fill: most fading draws in a frame ${most}, ${sum} over ${frames} frames, ${quiet} once quiet; without the option the stats have no count: ${!without}; other attribute locations: ${refused || 'accepted'}`;
  if (most === 0 || quiet !== 0 || without || !refused) return fail(detail);
  return pass(detail);
}

export const FADE_CASES: [string, () => Promise<Result>, number][] = [
  ['fade-dither-complementary', ditherComplementary, 30_000],
  ['fade-dither-glsl-twin', ditherGlslTwin, 5_000],
  ['fade-bands', bandsOfChains, 30_000],
  ['fade-timing', fadeTiming, 5_000],
  ['fade-frames-while-fading', framesWhileFading, 60_000],
  ['fade-draw-counts', drawCounts, 60_000],
  ['fade-cross-over', crossOver, 60_000],
  ['fade-cross-over-one-clock', crossOverOneClock, 60_000],
  ['fade-interrupted-swap', interruptedSwap, 30_000],
  ['fade-ceiling-order', ceilingOrder, 5_000],
  ['fade-ceiling-before-uploads', ceilingBeforeUploads, 60_000],
  ['fade-last-cells-bounds', lastCellsBounds, 30_000],
  ['fade-finish-redraws-outgoing', finishRedrawsOutgoing, 30_000],
  ['fade-shadow-lod-plain-material', shadowLodOfPlainMaterial, 30_000],
  ['fade-shared-program-neutral', sharedProgramLeftNeutral, 30_000],
  ['fade-band-edges-float', bandEdgesInFloat, 10_000],
  ['fade-long-chain', longChain, 30_000],
  ['fade-shadows-band-jump', shadowsAfterBandJump, 30_000],
  ['fade-held-clock', heldFadeClock, 30_000],
  ['morph-shadow-jump', morphShadowJump, 30_000],
  ['fade-off-identical', offIdentical, 60_000],
  ['fade-on-identical', fadeOnIdentical, 60_000],
  ['fading-materials-split', fadingMaterialsSplit, 60_000],
  ['fading-materials-stats', fadingMaterialsStats, 30_000],
  ['material-order-pure', materialOrderPure, 10_000],
  ['material-order-coverage', coverageOrder, 10_000],
  ['material-order-empty', emptyMaterial, 30_000],
  ['material-order-world', materialOrderWorld, 60_000],
  ['material-order-state', materialOrderState, 60_000],
  ['material-order-owned', materialOrderOwned, 30_000],
  ['material-order-one-read', materialOrderOneRead, 30_000],
  ['material-order-state-once', materialStateOnce, 30_000],
  ['pass-draw-state-frozen', passDrawStateFrozen, 5_000],
];
