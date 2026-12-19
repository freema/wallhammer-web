// A trace of every call the engine makes on the WebGL2 context, without a graphics card: a fake context answers
// every call (handles, complete framebuffers, compiled programs) and writes one line per call, with shader sources and
// array contents as hashes. The scripted runs here drive a whole engine (`createEngine`) through the depth modes,
// sample counts, a grade, the data pass, a resize and a context loss, and compile the materials of gen-arch, so the
// trace of an engine without bloom can be compared with that of the engine before bloom existed (tools/post/check.ts,
// committed digest off-trace.json).
//
// `traceRuns(root)` loads the engine's modules from a source root (`packages/wallhammer-web/src/` or a snapshot of it),
// so the same script runs against both.

import { createHash } from 'node:crypto';

const short = (s: string): string => createHash('sha256').update(s).digest('hex').slice(0, 16);

/** WebGL constants by name: stable numbers, so a trace does not depend on a browser's values. */
const constants = new Map<string, number>();
export const constant = (name: string): number => {
  let v = constants.get(name);
  if (v === undefined) {
    v = parseInt(createHash('sha256').update(name).digest('hex').slice(0, 7), 16);
    constants.set(name, v);
  }
  return v;
};

interface Handle {
  readonly id: number;
  readonly kind: string;
}

/** One argument as text: handles by id, arrays by length and hash, long strings by hash. */
function arg(v: unknown): string {
  if (v === null || v === undefined) return String(v);
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (typeof v === 'string') return v.length > 48 ? `str${v.length}:${short(v)}` : JSON.stringify(v);
  if (ArrayBuffer.isView(v)) {
    const b = Buffer.from(v.buffer, v.byteOffset, v.byteLength);
    return `${v.constructor.name}[${v.byteLength}]:${createHash('sha256').update(b).digest('hex').slice(0, 12)}`;
  }
  if (Array.isArray(v)) return `[${v.map(arg).join(',')}]`;
  if (typeof v === 'object' && 'id' in (v as Handle) && 'kind' in (v as Handle)) return `#${(v as Handle).kind}${(v as Handle).id}`;
  if (typeof v === 'object') return JSON.stringify(v);
  return typeof v;
}

/** What the fake context needs to know: its size, which extensions it has, whether it is lost. */
export interface FakeGlState {
  width: number;
  height: number;
  lost: boolean;
  /** Extension names the context has. */
  extensions: Set<string>;
  // Hooks for the failure cases; none of them is set in the scripted runs of the digest, so their trace is unchanged.
  /** Answers `checkFramebufferStatus`: false makes the framebuffer incomplete. Gets the log up to and with the call. */
  status?: (log: readonly string[]) => boolean;
  /** Answers `getInternalformatParameter(RENDERBUFFER, format, SAMPLES)` per internal format (default [4, 2]). */
  samples?: (internalFormat: number) => number[];
  /** True makes `create<Kind>` return null (kind in lower case, e.g. 'framebuffer'). */
  failCreate?: (kind: string) => boolean;
  /** Handles made and not deleted, id → kind (filled when present). */
  live?: Map<number, string>;
}

/** A fake WebGL2 context that logs every call into `log`. */
export function fakeGl(log: string[], state: FakeGlState): WebGL2RenderingContext {
  let next = 1;
  const handle = (kind: string): Handle => ({ id: next++, kind });
  const ext: Record<string, object> = {
    EXT_clip_control: {
      LOWER_LEFT_EXT: constant('LOWER_LEFT_EXT'),
      NEGATIVE_ONE_TO_ONE_EXT: constant('NEGATIVE_ONE_TO_ONE_EXT'),
      ZERO_TO_ONE_EXT: constant('ZERO_TO_ONE_EXT'),
      clipControlEXT: (...a: unknown[]) => void log.push(`clipControlEXT(${a.map(arg).join(',')})`),
    },
    EXT_color_buffer_float: {},
    EXT_color_buffer_half_float: {},
    WEBGL_lose_context: {
      loseContext: () => void log.push('loseContext()'),
      restoreContext: () => void log.push('restoreContext()'),
    },
  };
  const answers: Record<string, (...a: unknown[]) => unknown> = {
    isContextLost: () => state.lost,
    getExtension: (name) => (state.extensions.has(name as string) ? (ext[name as string] ?? {}) : null),
    getSupportedExtensions: () => [...state.extensions],
    getParameter: (p) => {
      if (p === constant('MAX_SAMPLES')) return 4;
      if (p === constant('SAMPLES')) return 4;
      if (p === constant('MAX_TEXTURE_SIZE') || p === constant('MAX_RENDERBUFFER_SIZE')) return 8192;
      if (p === constant('MAX_3D_TEXTURE_SIZE')) return 2048;
      if (p === constant('MAX_CUBE_MAP_TEXTURE_SIZE')) return 8192;
      if (p === constant('MAX_COMBINED_TEXTURE_IMAGE_UNITS') || p === constant('MAX_TEXTURE_IMAGE_UNITS')) return 16;
      if (p === constant('RENDERER') || p === constant('VERSION') || p === constant('VENDOR')) return 'trace';
      return 0;
    },
    getInternalformatParameter: () => new Int32Array([4, 2]),
    getProgramParameter: () => true,
    getShaderParameter: () => true,
    getShaderInfoLog: () => '',
    getProgramInfoLog: () => '',
    getUniformLocation: () => handle('loc'),
    getUniformBlockIndex: () => 0,
    getAttribLocation: () => 0,
    checkFramebufferStatus: () => constant('FRAMEBUFFER_COMPLETE'),
    getQueryParameter: () => 0,
    getError: () => 0,
    isQuery: () => true,
  };
  const target = {} as Record<string, unknown>;
  return new Proxy(target, {
    get(_t, prop) {
      if (typeof prop !== 'string') return undefined;
      if (prop === 'drawingBufferWidth') return state.width;
      if (prop === 'drawingBufferHeight') return state.height;
      if (prop === 'canvas') return null;
      if (prop === 'INVALID_INDEX') return 0xffffffff;
      if (/^[A-Z0-9_]+$/.test(prop)) return constant(prop);
      return (...a: unknown[]): unknown => {
        log.push(`${prop}(${a.map(arg).join(',')})`);
        if (prop === 'checkFramebufferStatus' && state.status && !state.status(log)) return constant('FRAMEBUFFER_INCOMPLETE_ATTACHMENT');
        if (prop === 'getInternalformatParameter' && state.samples) return new Int32Array(state.samples(a[1] as number));
        if (prop in answers) return answers[prop]!(...a);
        if (prop.startsWith('create')) {
          const kind = prop.slice(6).toLowerCase();
          if (state.failCreate?.(kind)) return null;
          const h = handle(kind);
          state.live?.set(h.id, kind);
          return h;
        }
        if (prop.startsWith('delete') && state.live && a[0] && typeof a[0] === 'object') state.live.delete((a[0] as Handle).id);
        return undefined;
      };
    },
  }) as unknown as WebGL2RenderingContext;
}

/** A canvas with the fake context; the context attributes it is asked for go into the log. */
export function fakeCanvas(log: string[], state: FakeGlState): HTMLCanvasElement {
  const listeners = new Map<string, (e: Event) => void>();
  const gl = fakeGl(log, state);
  const canvas = {
    width: state.width,
    height: state.height,
    get clientWidth(): number {
      return state.width;
    },
    get clientHeight(): number {
      return state.height;
    },
    style: {},
    getContext: (type: string, attrs: unknown) => {
      log.push(`getContext(${JSON.stringify(type)},${JSON.stringify(attrs)})`);
      return gl;
    },
    addEventListener: (name: string, fn: (e: Event) => void) => void listeners.set(name, fn),
    removeEventListener: (name: string) => void listeners.delete(name),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: state.width, height: state.height }),
    /** Fires a listener, as the browser does on a context loss and restore. */
    fire: (name: string) => listeners.get(name)?.({ preventDefault() {} } as Event),
  };
  return canvas as unknown as HTMLCanvasElement;
}

/** The globals the engine's platform pieces touch in a page, as do-nothing stand-ins. */
export function installPageStandIns(): void {
  const g = globalThis as Record<string, unknown>;
  g.window ??= { devicePixelRatio: 1, addEventListener() {}, removeEventListener() {} };
  g.ResizeObserver ??= class {
    observe(): void {}
    disconnect(): void {}
  };
  g.requestAnimationFrame ??= () => 0;
  g.cancelAnimationFrame ??= () => {};
  g.document ??= { addEventListener() {}, removeEventListener() {}, visibilityState: 'visible' };
}

/** Options of one scripted run. */
export interface TraceRun {
  name: string;
  depth?: 'standard' | 'reversed' | 'logarithmic';
  samples?: 0 | 2 | 4;
  readableDepth?: boolean;
  grade?: boolean;
  shareShaderStages?: boolean;
  /** The data pass in the last frame. */
  data?: boolean;
  /** A context loss and restore between frames. */
  restore?: boolean;
  /** Extra renderer options (bloom). */
  renderer?: Record<string, unknown>;
  /** Engine options on top. */
  engine?: Record<string, unknown>;
  /** Hooks of the fake context (`FakeGlState`), for the cases with bloom; unset in the runs of the digest. */
  glState?: Partial<FakeGlState>;
  /** Called after every frame with its marker, the fake context's state and the engine. */
  afterFrame?: (marker: string, state: FakeGlState, engine: any) => void;
}

/** The runs whose traces must not change while bloom is off. */
export const OFF_RUNS: readonly TraceRun[] = [
  { name: 'standard' },
  { name: 'standard, sky and particles', engine: { sky: true } },
  { name: 'logarithmic', depth: 'logarithmic' },
  { name: 'reversed', depth: 'reversed' },
  { name: 'two samples', samples: 2 },
  { name: 'no samples', samples: 0 },
  { name: 'readable depth', readableDepth: true },
  { name: 'graded', grade: true },
  { name: 'graded logarithmic', grade: true, depth: 'logarithmic' },
  { name: 'data pass', data: true, readableDepth: true },
  { name: 'context restored', restore: true, depth: 'logarithmic' },
];

const SOLID_VS = /* glsl */ `#include <header>
in vec3 a_pos;
out vec3 v_world;
void main() {
  v_world = a_pos;
  gl_Position = u_viewProj * vec4(a_pos, 1.0);
}`;

const SOLID_FS = /* glsl */ `#include <header>
#include <noise>
#include <lighting>
in vec3 v_world;
out vec4 o_color;
void main() {
  vec3 n = normalize(cross(dFdx(v_world), dFdy(v_world)));
  o_color = vec4(applyFog(toDisplay(vec3(0.6) * lightOn(n, 1.0, 1.0)), v_world), 1.0);
}`;

/** A few triangles: a ground square and a box on it. */
function sceneMesh(): { layout: unknown; vertices: Float32Array; indices: Uint32Array; count: number } {
  const v: number[] = [-20, 0, -20, 20, 0, -20, 20, 0, 20, -20, 0, 20];
  const idx: number[] = [0, 2, 1, 0, 3, 2];
  const b = [-2, 0, -2, 2, 3, 2];
  const base = v.length / 3;
  for (let i = 0; i < 8; i++) v.push(i & 1 ? b[3]! : b[0]!, i & 2 ? b[4]! : b[1]!, i & 4 ? b[5]! : b[2]!);
  const faces = [0, 1, 3, 2, 4, 6, 7, 5, 0, 4, 5, 1, 2, 3, 7, 6, 0, 2, 6, 4, 1, 5, 7, 3];
  for (let f = 0; f < 6; f++) {
    const [a, c, d, e] = faces.slice(f * 4, f * 4 + 4) as [number, number, number, number];
    idx.push(base + a, base + c, base + d, base + a, base + d, base + e);
  }
  return { layout: { stride: 12, attribs: [{ name: 'a_pos', size: 3, type: 'f32', offset: 0 }] }, vertices: new Float32Array(v), indices: new Uint32Array(idx), count: idx.length };
}

/** Modules of the engine loaded from one source root. */
interface Lib {
  runtime: Record<string, any>;
  render: Record<string, any>;
  camera: typeof import('../../packages/wallhammer-web/src/camera/index.ts');
  core: typeof import('../../packages/wallhammer-web/src/core/index.ts');
  arch: Record<string, any>;
  ground: Record<string, any>;
}

async function load(root: URL): Promise<Lib> {
  const at = (p: string): Promise<any> => import(new URL(p, root).href);
  return { runtime: await at('runtime/index.ts'), render: await at('render/index.ts'), camera: await at('camera/index.ts'), core: await at('core/index.ts'), arch: await at('gen-arch/index.ts'), ground: await at('gen-ground/index.ts') };
}

/** Runs one scripted run against the engine at `root` and returns its trace, one line per call. */
export async function traceRun(root: URL, run: TraceRun, lib?: Lib): Promise<string[]> {
  installPageStandIns();
  const L = lib ?? (await load(root));
  const log: string[] = [];
  const state: FakeGlState = { width: 320, height: 180, lost: false, extensions: new Set(['EXT_clip_control', 'EXT_color_buffer_float', 'EXT_color_buffer_half_float', 'WEBGL_lose_context']), ...run.glState };
  const canvas = fakeCanvas(log, state);
  const view = new L.camera.PerspectiveOrbitRig({ fovYDeg: 45, minDistanceM: 5, maxDistanceM: 400 }, { state: { yawDeg: 30, pitchDeg: 25, distance: 40 } });
  view.target = [0, 1, 0];
  const engine = L.runtime.createEngine({
    shareShaderStages: run.shareShaderStages ?? false,
    canvas,
    view,
    palette: L.core.definePalette({ a: '#808080' }),
    background: [0.1, 0.12, 0.2],
    slots: [L.ground.snowSlot(), L.arch.windowLightSlot()],
    environment: { mode: 'day', site: { latitudeDeg: 50, longitudeDeg: 0, dayOfYear: 200, utcOffsetHours: 0 }, hour: 21.5 },
    renderer: {
      shadows: { softnessM: 0.3 },
      ...(run.depth ? { depth: run.depth } : {}),
      ...(run.samples !== undefined ? { samples: run.samples } : {}),
      ...(run.readableDepth ? { readableDepth: true } : {}),
      ...(run.renderer ?? {}),
    },
    ...(run.grade ? { grade: { exposure: 1.1, contrast: 1.05, saturation: 0.95, lift: [0.01, 0.01, 0.02], gamma: [1, 1, 1.02], gain: [1, 0.98, 0.96] } } : {}),
    ...(run.restore ? { contextRecovery: true } : {}),
    ...(run.engine ?? {}),
  });
  engine.env.day?.pause?.();
  const renderer = engine.renderer;
  renderer.bounds = { min: [-20, -1, -20], max: [20, 6, 20] };
  const solid = renderer.material({ name: 'trace solid', attribs: { a_pos: 0 }, passes: { color: { vs: SOLID_VS, fs: SOLID_FS }, shadow: 'depth' } });
  const mesh = renderer.createMesh(sceneMesh(), solid);
  renderer.add(new L.render.MeshLayer({ material: solid, mesh, name: 'trace solid' }));
  // The materials of gen-arch: compiled (their shader text goes into the trace), not drawn.
  const dims = { plinthHeight: 0.5, wallBaseShadeHeight: 1.2, parapetHeight: 0.9 };
  renderer.material(L.arch.structureMaterial(dims));
  renderer.material(L.arch.structureMaterial(dims, { finishes: true }));
  renderer.material(L.arch.structureMaterial(dims, { damage: true }));
  renderer.material(L.arch.massingMaterial(dims));
  // Light added onto the scene and a lit puff.
  const sources = [
    { position: [0, 3.5, 0], count: 24, life: 1.2, size: [0.3, 0.1], rise: 1, spread: [0.2, 0.1], colorStart: [3, 1.6, 0.5, 1], colorEnd: [1, 0.3, 0.1, 0], blend: 'add', shape: 'core' },
    { position: [3, 3, 0], count: 16, life: 3, size: [0.5, 1.5], rise: 0.5, spread: [0.3, 0.2], colorStart: [0.5, 0.5, 0.5, 0.6], colorEnd: [0.4, 0.4, 0.4, 0] },
  ];
  renderer.add(new L.render.ParticleLayer(renderer, sources, { budget: 64 }));
  log.push('— frame 1');
  engine.renderNow();
  run.afterFrame?.('— frame 1', state, engine);
  log.push('— frame 2');
  engine.renderNow();
  run.afterFrame?.('— frame 2', state, engine);
  // A resize: the offscreen targets are made again at the new size.
  state.width = 256;
  state.height = 160;
  log.push('— frame 3 (resized)');
  engine.renderNow();
  run.afterFrame?.('— frame 3 (resized)', state, engine);
  if (run.restore) {
    state.lost = true;
    (canvas as unknown as { fire(n: string): void }).fire('webglcontextlost');
    log.push('— frame while lost');
    engine.renderNow();
    run.afterFrame?.('— frame while lost', state, engine);
    state.lost = false;
    // Every object of the old context is gone with it.
    state.live?.clear();
    (canvas as unknown as { fire(n: string): void }).fire('webglcontextrestored');
    log.push('— frame 4 (restored)');
    engine.renderNow();
    run.afterFrame?.('— frame 4 (restored)', state, engine);
  }
  if (run.data) {
    renderer.mode = 'data';
    log.push('— frame 5 (data)');
    engine.renderNow();
    run.afterFrame?.('— frame 5 (data)', state, engine);
    renderer.mode = 'color';
  }
  engine.dispose();
  run.afterFrame?.('— disposed', state, engine);
  return log;
}

/** Every run of `runs` against the engine at `root`, each trace prefixed by the run's name. */
export async function traceRuns(root: URL, runs: readonly TraceRun[] = OFF_RUNS): Promise<string[]> {
  const lib = await load(root);
  const out: string[] = [];
  for (const run of runs) {
    out.push(`=== ${run.name}`);
    out.push(...(await traceRun(root, run, lib)));
  }
  return out;
}

/** A digest of a trace: call count, draw count, its SHA-256 and the hashes of runs of `chunkCalls` calls. */
export function traceDigest(log: readonly string[], chunkCalls = 2000): { calls: number; draws: number; sha256: string; chunkCalls: number; chunks: string[] } {
  const sha = (lines: readonly string[]): string => createHash('sha256').update(lines.join('\n')).digest('hex');
  const chunks: string[] = [];
  for (let i = 0; i < log.length; i += chunkCalls) chunks.push(sha(log.slice(i, i + chunkCalls)).slice(0, 12));
  return { calls: log.length, draws: log.filter((l) => l.startsWith('draw')).length, sha256: sha(log), chunkCalls, chunks };
}
