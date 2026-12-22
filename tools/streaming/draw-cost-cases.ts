// Cases of `check:streaming` for the cost of drawing a `StreamedWorld` (its cull and its draw in every pass):
//   - draw-state-equal: a scripted run of 60 steps of a viewer flying across a world (the render origin moving with
//     it), colour and three shadow rectangles per step, in four configurations (the blend with `fadingMaterials`, the
//     morph, maps kept or redrawn; the world without the blend, with the morph and the horizon): per draw the program,
//     the mesh, every uniform value the program holds at that draw and the draw state; per cull what it kept and
//     returned; per step the stats, the scene bounds and the shadow redraws asked for. Equal to a committed digest
//     recorded from the world before the cull and draw were made cheaper (`draw-state-trace.json`): what is drawn,
//     and with which values, does not change, only how often a value that is already set is set again;
//   - draw-cell-uniforms-once: per pass, `u_cellOffset`, `u_cellLevel` and `u_cellMorph` are set exactly once per
//     group of draws of one cell with one program after it was put in use (a cell, a material, a program), not once
//     per draw.
// Each case states numbers, so a pass is never empty.

import { existsSync, readFileSync } from 'node:fs';
import { FACE_FLAT, FlatWorld, cellKey } from '../../packages/wallhammer-web/src/gen-core/index.ts';
import type { CellContent, CellId } from '../../packages/wallhammer-web/src/gen-core/index.ts';
import { DEFAULT_STREAMING } from '../../packages/wallhammer-web/src/world/index.ts';
import type { CellProvider, StreamingConfig, Ticket } from '../../packages/wallhammer-web/src/world/index.ts';
import { StreamedWorld } from '../../packages/wallhammer-web/src/runtime/streaming.ts';
import type { StreamedWorldOptions } from '../../packages/wallhammer-web/src/runtime/streaming.ts';
import type { CullVolume } from '../../packages/wallhammer-web/src/base/view.ts';
import type { DrawContext, Material, Renderer } from '../../packages/wallhammer-web/src/render/index.ts';
import { fakeRenderer, statsAsRecorded } from './fakes.ts';
import { traceDigest } from './fade-cases.ts';

interface Result {
  ok: boolean;
  detail: string;
}
const pass = (detail: string): Result => ({ ok: true, detail });
const fail = (detail: string): Result => ({ ok: false, detail });

const SHAPE = new FlatWorld();
const CONFIG: StreamingConfig = { ...DEFAULT_STREAMING, shape: SHAPE, face: FACE_FLAT, rootLevel: 4, leafLevel: 6, maxInFlight: 64, memoryBudgetBytes: 1e9 };
const STEPS = 60;
/** The uniforms set per cell. */
const CELL_UNIFORMS = ['u_cellOffset', 'u_cellLevel', 'u_cellMorph'] as const;

/** One configuration of the scripted run. */
interface DrawRun {
  name: string;
  options: Partial<StreamedWorldOptions>;
  /** The uniforms each program declares (`loc` answers for them; the fade and the band are taken only when named). */
  takes: Record<string, string[]>;
  shadowReuse: boolean;
  /** A fading material for 'prop' (`fadingMaterials`). */
  split: boolean;
}

export const DRAW_RUNS: DrawRun[] = [
  { name: 'blend, morph, cascades redrawn', options: { fade: { durationMs: 200, bandShare: 0.4 }, morph: true }, takes: { p1: ['u_whFade'], p2: ['u_whFade', 'u_whFadeBand'] }, shadowReuse: false, split: false },
  { name: 'blend with a fading material, morph, cascades kept', options: { fade: { durationMs: 200, bandShare: 0.1 }, morph: true }, takes: { p1: ['u_whFade'], p2: [], p3: ['u_whFade', 'u_whFadeBand'] }, shadowReuse: true, split: true },
  { name: 'no blend, morph, horizon, cascades redrawn', options: { morph: true, horizon: { center: [36000, -99700, 33000], radiusM: 100000 } }, takes: {}, shadowReuse: false, split: false },
  { name: 'no blend, cascades kept', options: {}, takes: {}, shadowReuse: true, split: false },
];

/** A cell's number, put into its meshes and instances so that the fake device knows which cell a draw is of. */
const cellNumbers = new Map<string, number>();
function cellNumber(cell: CellId): number {
  const k = cellKey(cell);
  let n = cellNumbers.get(k);
  if (n === undefined) cellNumbers.set(k, (n = cellNumbers.size + 1));
  return n;
}

/**
 * Every cell: two meshes of 'ground' and one of 'rock' (both drawn by one program), instances of 'thing' and 'bush'
 * (material 'prop') and of 'stone' (material 'rock'); its box grows with its number.
 */
function content(cell: CellId): CellContent {
  const n = cellNumber(cell);
  const e = SHAPE.edgeM(cell.level);
  const mesh = () => ({ layout: { stride: 12, attribs: [] }, vertices: new Float32Array([n, 0, 0, 0, 0, 0, 0, 0, 0]), count: 3 }) as never;
  const inst = (archetype: string, copies: number) => {
    const data = new Float32Array(4 * copies);
    data[0] = n;
    return { archetype, data: { layout: { stride: 16, attribs: [] }, data } as never, ids: new Uint32Array(copies) };
  };
  return {
    cell,
    domainVersion: 1,
    bounds: { min: [0, -5 - (n % 3), 0], max: [e, 20 + (n % 7) * 15, e] },
    meshes: [
      { material: 'ground', mesh: mesh() },
      { material: 'rock', mesh: mesh() },
      { material: 'ground', mesh: mesh() },
    ],
    instances: [inst('thing', 3), inst('bush', 2), inst('stone', 1)],
  };
}

const instant: CellProvider = { name: 'instant', blocking: false, request: (cell: CellId) => Promise.resolve({ content: content(cell), bytes: null, origin: 'generated' as const, ms: 1 }) };
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** What one pass (one `draw` call) did: its draws, the groups they fall in and the cell uniforms it set. */
interface PassCount {
  label: string;
  draws: number;
  groups: Set<string>;
  sets: Record<string, number>;
}

/** The scripted run: one log line per draw, cull and step (the digest is taken of it), and the counts per pass. */
export async function drawStateTrace(W: typeof StreamedWorld, run: DrawRun): Promise<{ log: string[]; passes: PassCount[] }> {
  cellNumbers.clear();
  const log: string[] = [];
  const passes: PassCount[] = [];
  let current: PassCount | null = null;
  let segment = 0;
  let tags = 0;
  const clock = { t: 0 };
  const r = fakeRenderer() as unknown as Record<string, unknown>;
  r.shadowReuse = run.shadowReuse;
  r.shadowMode = 'cascades';
  let invalidated = 0;
  let boxes: string[] = [];
  r.invalidateShadows = (): void => void invalidated++;
  r.invalidateShadowsIn = (min: number[], max: number[]): void => void boxes.push(`${min}/${max}`);
  r.createMesh = (cpu: { vertices?: Float32Array }): object => ({ tag: `m${tags++}`, triangles: 2, instances: 0, cell: cpu.vertices ? cpu.vertices[0] : -1 });
  r.createInstances = (d: { data: Float32Array }): object => ({ count: d.data.length / 4, cell: d.data[0] });
  r.device = {
    ...(r.device as object),
    shareMesh: (base: { tag: string }, _a: unknown, inst: { count: number; cell: number }) => ({ tag: `${base.tag}.${tags++}`, triangles: 2, instances: inst.count, cell: inst.cell }),
    deleteMesh() {},
    deleteInstances() {},
  };
  // Programs: 'p1' draws 'ground' and 'rock', 'p2' draws 'prop', 'p3' is the fading material of 'prop'.
  interface FakeProgram {
    id: string;
    values: Map<string, string>;
  }
  const programs: Record<string, FakeProgram & Record<string, unknown>> = {};
  for (const id of ['p1', 'p2', 'p3']) {
    const values = new Map<string, string>();
    const put = (u: string, v: string): void => {
      values.set(u, v);
      if (current && (CELL_UNIFORMS as readonly string[]).includes(u)) current.sets[u] = (current.sets[u] ?? 0) + 1;
      if (current && u === 'u_whFade') current.sets[u] = (current.sets[u] ?? 0) + 1;
    };
    programs[id] = {
      id,
      values,
      loc: (u: string) => ((run.takes[id] ?? []).includes(u) ? u : null),
      set: (u: string, v: Record<string, ArrayLike<number> | number>) => put(u, JSON.stringify(Object.entries(v).map(([k, x]) => [k, typeof x === 'number' ? x : Array.from(x)]))),
      vec3: (u: string, ...a: number[]) => put(u, `v3 ${a}`),
      vec2: (u: string, ...a: number[]) => put(u, `v2 ${a}`),
      float: (u: string, v: number) => put(u, `f ${v}`),
      int: (u: string, v: number) => put(u, `i ${v}`),
      mat4: (u: string, m: ArrayLike<number>) => put(u, `m4 ${Array.from(m)}`),
    };
  }
  const material = (name: string, program: string): Material => ({ name, program: () => programs[program], state: name === 'rock' ? { cull: 'none' } : {}, attribs: {} }) as unknown as Material;
  const materials: Record<string, Material> = { ground: material('ground', 'p1'), rock: material('rock', 'p1'), prop: material('prop', 'p2') };
  let program: FakeProgram | null = null;
  let state = '';
  const textures: string[] = [];
  const ctxOf = (label: string, p: 'color' | 'shadow'): DrawContext =>
    ({
      pass: p,
      view: {},
      lightRender: new Float32Array(16).fill(label.length),
      count: () => {},
      device: {
        setState: (s: Record<string, unknown>) => void (state = JSON.stringify(s)),
        use: (q: FakeProgram) => {
          program = q;
          segment++;
        },
        texture: (unit: number) => void textures.push(String(unit)),
        draw: (m: { tag: string; instances: number; cell: number }) => {
          const q = program!;
          const values = [...q.values].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`);
          log.push(`draw ${label} ${q.id} ${m.tag} ${m.instances} cell ${m.cell} | ${values.join(' ')} | ${state}`);
          current!.draws++;
          current!.groups.add(`${segment}|${m.cell}`);
        },
      },
    }) as unknown as DrawContext;
  const w = new W({
    renderer: r as unknown as Renderer,
    provider: instant,
    config: CONFIG,
    materials,
    ...(run.split ? { fadingMaterials: { prop: material('propFading', 'p3') } } : {}),
    archetypes: {
      thing: { material: 'prop', lods: [800, 3000].map((d) => ({ mesh: { count: 3 } as never, maxDistanceM: d })) },
      bush: { material: 'prop', lods: [500, 1500, 5000].map((d) => ({ mesh: { count: 3 } as never, maxDistanceM: d })) },
      stone: { material: 'rock', lods: [2000].map((d) => ({ mesh: { count: 3 } as never, maxDistanceM: d })) },
    },
    uniforms: { u_shared: { vec4: [1, 2, 3, 4] } },
    materialUniforms: { prop: { u_own: { float: 0.5 } } },
    textures: { ground: { u_tex: null } },
    now: () => clock.t,
    ...run.options,
  } as StreamedWorldOptions);
  const inside = w as unknown as Record<'viewList' | 'shadowList' | 'outView' | 'outShadow', { key: string }[]> & { horizonCulled: number };
  const keys = (l: readonly { key: string }[]): string => l.map((g) => g.key).join(',');
  const cull = (volume: CullVolume, purpose: 'view' | 'shadow', label: string): void => {
    const n = w.cull(volume, purpose);
    const list = purpose === 'view' ? inside.viewList : inside.shadowList;
    const out = purpose === 'view' ? inside.outView : inside.outShadow;
    log.push(`cull ${label} ${n} [${keys(list)}] out [${keys(out)}] horizon ${inside.horizonCulled}`);
  };
  const draw = (label: string, p: 'color' | 'shadow'): void => {
    current = { label, draws: 0, groups: new Set(), sets: {} };
    passes.push(current);
    // The renderer sets the pass's base state before every layer.
    state = 'base';
    w.draw(ctxOf(label, p));
    current = null;
  };
  /** A box around the eye in render space, as planes of a frustum (`boxInVolume`). */
  const around = (e: readonly number[], back: number, ahead: number, side: number): CullVolume => ({
    kind: 'frustum',
    planes: [
      [1, 0, 0, back - e[0]!],
      [-1, 0, 0, e[0]! + ahead],
      [0, 0, 1, side - e[2]!],
      [0, 0, -1, e[2]! + side],
    ],
  });
  for (let s = 0; s < STEPS; s++) {
    // Flies east and a little north, climbing from 40 m to about 7 km, a stand of three steps in the middle.
    const t = s < 28 ? s : s < 31 ? 28 : s - 3;
    const eye: [number, number, number] = [30000 + t * 180, 40 + t * 120, 32868 + t * 40];
    const ticket: Ticket = { id: 'camera', kind: 'camera', center: eye, altitude: eye[1], base: 0, dir: [1, 0] };
    w.setTickets([ticket]);
    w.setFocus(eye);
    w.setEye(eye);
    invalidated = 0;
    boxes = [];
    w.step();
    clock.t += 16;
    await tick();
    const e = w.toRender(eye);
    log.push(`step ${s} origin ${w.origin} bounds ${JSON.stringify(r.bounds)} invalidated ${invalidated} in ${boxes.join(' ')}`);
    cull(around(e, 500, 9000, 6000), 'view', `${s}c`);
    draw(`${s}c`, 'color');
    [1500, 4000, 12000].forEach((size, i) => {
      cull(around(e, size, size, size), 'shadow', `${s}s${i}`);
      draw(`${s}s${i}`, 'shadow');
    });
    log.push(JSON.stringify(statsAsRecorded(w.stats())));
  }
  w.dispose();
  return { log, passes };
}

/** The committed digests of `drawStateTrace` per run (`draw-state-trace.json`), recorded from the world before the change. */
const TRACE = new URL('./draw-state-trace.json', import.meta.url);

async function drawStateEqual(): Promise<Result> {
  if (!existsSync(TRACE)) return fail(`no digest of the world before the change at ${TRACE.pathname}`);
  const want = JSON.parse(readFileSync(TRACE, 'utf8')) as { runs: Record<string, ReturnType<typeof traceDigest>> };
  const problems: string[] = [];
  const counts: string[] = [];
  for (const run of DRAW_RUNS) {
    const w = want.runs[run.name];
    if (!w || w.calls === 0 || w.draws === 0) {
      problems.push(`${run.name}: no committed digest`);
      continue;
    }
    const { log } = await drawStateTrace(StreamedWorld, run);
    const got = traceDigest(log);
    counts.push(`${run.name}: ${w.draws} draws in ${w.calls} lines`);
    if (got.sha256 === w.sha256 && got.calls === w.calls) continue;
    const chunk = got.chunks.findIndex((c, i) => c !== w.chunks[i]);
    problems.push(`${run.name}: ${got.calls} lines (${got.draws} draws) against ${w.calls} (${w.draws}); first differing chunk ${chunk} (lines ${chunk * w.chunkCalls} …)`);
  }
  if (problems.length) return fail(problems.join('; '));
  return pass(`${STEPS} steps, colour and 3 shadow rectangles each, every draw's program, mesh, uniform values and state, every cull, the stats, bounds and shadow redraws equal to the world before the change (${counts.join('; ')})`);
}

async function cellUniformsOnce(): Promise<Result> {
  const problems: string[] = [];
  const totals: string[] = [];
  for (const run of DRAW_RUNS) {
    const { passes } = await drawStateTrace(StreamedWorld, run);
    let draws = 0;
    let groups = 0;
    const sets: Record<string, number> = {};
    let first: string | null = null;
    for (const p of passes) {
      draws += p.draws;
      groups += p.groups.size;
      for (const [u, n] of Object.entries(p.sets)) sets[u] = (sets[u] ?? 0) + n;
      for (const u of CELL_UNIFORMS) {
        const n = p.sets[u] ?? 0;
        const wanted = u === 'u_cellMorph' && !run.options.morph ? 0 : p.groups.size;
        if (n !== wanted && first === null) first = `pass ${p.label}: ${u} set ${n} times for ${p.groups.size} groups (${p.draws} draws)`;
      }
    }
    if (first) problems.push(`${run.name}: ${first}`);
    totals.push(`${run.name}: ${draws} draws in ${groups} groups, sets ${CELL_UNIFORMS.map((u) => `${u.slice(6)} ${sets[u] ?? 0}`).join(', ')}${sets.u_whFade !== undefined ? `, whFade ${sets.u_whFade}` : ''}`);
    if (draws <= groups) problems.push(`${run.name}: the script draws no group twice (${draws} draws, ${groups} groups)`);
  }
  if (problems.length) return fail(`${problems.join('; ')} [${totals.join('; ')}]`);
  return pass(totals.join('; '));
}

export const DRAW_COST_CASES: [string, () => Promise<Result>, number][] = [
  ['draw-state-equal', drawStateEqual, 60_000],
  ['draw-cell-uniforms-once', cellUniformsOnce, 60_000],
];
