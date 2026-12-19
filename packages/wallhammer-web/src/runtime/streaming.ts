// World streaming, the execution part: runs the decisions of `StreamingManager` (module world) once per frame.
// It starts jobs on a provider (workers, files, or the main thread within a time budget), uploads finished cells to
// the GPU within a time budget, releases what the manager drops, and draws the manager's cover as a renderer layer.
// Clocks here decide only *when* work is done, never *what*: the manager's decisions do not see them (a failing
// cell's wait before its retry only holds its request back, through `StreamingManager.eligible`).
//
// Positions: the authoritative position is a double. The renderer works in a render space whose origin is the
// camera focus snapped to a coarse grid (`originGridM`), so every number the GPU sees is small. Each cell is drawn
// with `u_cellOffset = cell origin − render origin`, computed in double and only then handed to the GPU as floats;
// a large number never reaches the GPU. Because the render origin depends only on where the camera is, the same
// position gives the same image however the camera got there.

import type { MeshData } from '../base/data.ts';
import type { DrawState, Uniforms } from '../base/material.ts';
import type { Disposer } from '../base/dispose.ts';
import type { Vec3 } from '../base/math.ts';
import type { CullVolume, OriginAxes, View } from '../base/view.ts';
import { boxInVolume, distanceToBox, snapRenderOrigin } from '../base/view.ts';
import type { CellContent, CellId, WorldPos } from '../gen-core/cell.ts';
import { cellContentBytes, cellKey, shapeHash } from '../gen-core/cell.ts';
import type { InstanceBuffer, Mesh, Program, Texture } from '../gpu/index.ts';
import type { DrawContext, Layer, Material, Renderer } from '../render/index.ts';
import { SHADOW_MAP_UNIT } from '../render/index.ts';
import type { CellProvider, CellRequest, CellResult, StreamingCounters, StreamingOptions, Ticket } from '../world/index.ts';
import { StreamingManager, boxMaxRadius, horizonHidden } from '../world/index.ts';
import type { CellErrorListener, CellRetryOptions, FailingCell } from './cell-retry.ts';
import { CellRetry } from './cell-retry.ts';
import { instanceDistances } from './instance-lod.ts';
import { ditherFadeUniform } from '../core/index.ts';
import type { FormBand, ResolvedFade, StreamFadeOptions } from './cell-fade.ts';
import { FadeBook, formBands, formsBetween, inBands, resolveFade } from './cell-fade.ts';

function meshBytes(data: MeshData): number {
  return data.vertices.byteLength + (data.indices?.byteLength ?? 0);
}

/** A shape drawn many times: one material and a level-of-detail chain, finest first. */
export interface StreamArchetype {
  /**
   * The projection (pixels per radian, `pixelsPerRadian`) the interior ranges of `lods` are written at: the streamed
   * world rescales them to the frame's view. The last range remains the visibility limit. Without it the ranges are
   * plain metres.
   */
  referencePixelsPerRadian?: number;
  /**
   * The farthest distance, metres, the rescaling moves the last interior range to. Left out: half way from where it
   * is written to the last range. Used only with `referencePixelsPerRadian`.
   */
  lastSplitCapM?: number;
  /** Optional inspection of levels actually submitted in the colour pass. */
  onDrawLevel?(level: number): void;
  material: string;
  /** Each mesh is used while the cell is at most `maxDistanceM` metres from the eye; beyond the last, nothing is drawn. */
  lods: readonly { mesh: MeshData; maxDistanceM: number }[];
}

export interface StreamedWorldOptions {
  renderer: Renderer;
  /** The streaming's config; fields left out are those of `DEFAULT_STREAMING`. */
  config: StreamingOptions;
  provider: CellProvider;
  /**
   * Materials by the names cell meshes and archetypes use. Programs read `u_cellOffset` (vec3, cell origin minus
   * render origin) and may read `u_cellLevel` (float, the cell's quadtree level).
   */
  materials: Readonly<Record<string, Material>>;
  archetypes?: Readonly<Record<string, StreamArchetype>>;
  /** Grid the render origin snaps to, in metres. Default 1,024 m. */
  originGridM?: number;
  /**
   * Axes on which the render origin follows the focus. `'horizontal'` (default): x and z, its height stays 0, which
   * is exact enough while the viewer stays within a few kilometres of height 0. `'all'`: the height too, so the
   * numbers the GPU sees stay small at any height (and anywhere round a sphere). Heights handed to anything that
   * works in render space (the view, fog, clouds) then need `origin[1]` subtracted.
   */
  originAxes?: OriginAxes;
  /** Upload time per frame in ms (at least one cell per frame is uploaded). Default 3. */
  uploadMsPerFrame?: number;
  /**
   * Uploads the cells fetched ahead of need as well (the children a ticket will split next, the cells of `preload`
   * tickets), in what the wanted uploads leave of `uploadMsPerFrame`. They wait on the GPU without being drawn and
   * are on the screen in the very step a ticket wants them: a cut to a preloaded place shows it complete in its
   * first frame if they fit. Without uploadAheadBudgetBytes their GPU bytes are outside the manager's budgets. By default they wait on the
   * CPU and are uploaded when wanted.
   */
  uploadAhead?: boolean;
  /** Optional byte cap for GPU copies held only for uploadAhead. Also respect free GPU headroom. */
  uploadAheadBudgetBytes?: number;
  /** Main-thread generation time per frame in ms, for blocking providers (at least one job per frame). Default 6. */
  blockingMsPerFrame?: number;
  /** Called when streaming work wants another frame (a job finished, or more is waiting). */
  onActivity?: () => void;
  /** Wall clock for the budgets and the retry waits (ms), and for the blend (`fade`) unless `fadeNow` is given. Default `performance.now`. */
  now?: () => number;
  /**
   * Clock of the blend only (`fade`, ms): the coming-in and going-out of cells follow it, the budgets keep `now`.
   * A page that holds this clock (to look at a fade at a known time) still streams within its budgets. Default `now`.
   */
  fadeNow?: () => number;
  /**
   * Blend between levels of detail. When on, every program also gets `u_morphEye` (vec4: the viewer in render space
   * and its altitude), `u_morphUp` (vec3) and, per cell, `u_cellMorph` (vec2: where the blend into the parent's shape
   * starts and 1 / its length; 0, 0 for a cell with nothing to blend into). Materials read them through
   * `CELL_MORPH_GLSL` of gen-mesh. Shadows are redrawn when the viewer has moved far enough to change the blend.
   * Default off: none of these uniforms is set.
   */
  morph?: boolean;
  /**
   * Culling by the horizon of a sphere: a cell that the sphere's own bulge hides from the eye is left out of the
   * view's draws (the shadow pass keeps it). `center` is the sphere's centre in world metres. `radiusM` is the radius
   * of the sphere that hides; it must lie under everything that is drawn, so give the base radius plus the lowest
   * height the content has (a larger one cuts holes at the horizon). Uses the eye of `setEye`.
   * Default: unset, no cell is hidden this way.
   */
  horizon?: { center: WorldPos; radiusM: number };
  /**
   * Textures per material name, by sampler name: bound to the units after the shadow map before the material's cells
   * are drawn. The record stays reachable as `StreamedWorld.textures` and may be changed at any time.
   */
  textures?: Record<string, Record<string, Texture | null>>;
  /** Uniforms per material name, set after the shared `uniforms`. Reachable as `StreamedWorld.materialUniforms`. */
  materialUniforms?: Record<string, Uniforms>;
  /**
   * Draw order of the materials, by material name: lower first, a material not named takes 0, equal values draw by
   * name (`materialDrawOrder`). Use it to draw additive or transparent materials after the opaque ones. Every pass
   * follows it. A value that is not a finite number throws when the world is made. Default: every material 0, so the
   * materials draw by name.
   */
  materialOrder?: Readonly<Record<string, number>>;
  /**
   * Ceiling of GPU memory in bytes, measured on the device (`Device.memory().total`: everything the page holds, not
   * only the cells). Over it, the manager takes cells off the GPU, least recently wanted first, and holds uploads
   * back (`StreamingConfig.gpuBudgetBytes`, which this sets). Default off.
   */
  gpuCeilingBytes?: number;
  /** A cell was uploaded: its meshes on the GPU in the order of `content.meshes`. */
  onResident?: (cell: CellId, meshes: readonly { material: Material; mesh: Mesh }[], content: CellContent) => void;
  /** A cell left the GPU (its meshes are deleted). */
  onReleased?: (cell: CellId) => void;
  /**
   * A job of a cell failed (the provider rejected, or the cell was built for another world shape): called for every
   * failed attempt, with the error and the attempt's number (1 for the first), after the failure is recorded (so it
   * may call `retryFailed`). An exception it throws is logged and does not disturb streaming. Late failures of jobs
   * that were cancelled or replaced are not reported. Without it, the first failure of each cell is one console
   * warning and later attempts are silent.
   */
  onCellError?: CellErrorListener;
  /**
   * Waits before a cell that failed is handed to the provider again: `firstMs` after the first failure (default
   * 1,000), doubled after each further one up to `maxMs` (default 30,000). It is kept by cell, also while the manager
   * forgets the cell between requests, and replaces the manager's own wait in steps. Meanwhile the cell is not
   * requested and takes no slot of `maxInFlight` (other cells go ahead), and no frame is asked for on its behalf
   * until the wait is over (`onActivity` is then called once). Reset by `refresh` for its cells, by `retryFailed`
   * and when the content arrives.
   */
  retry?: CellRetryOptions;
  /**
   * Things that appear without a jump (see `StreamFadeOptions`): a blend band at every `maxDistanceM` of the
   * archetypes, and a timed coming-in and going-out of the cells that join or leave the drawn cover (newly uploaded
   * cells, a parent and its children swapping, a refreshed cell). Drawn by a screen-door dither (`DITHER_FADE_GLSL`
   * of core), only for materials whose programs take it: a program that uses `u_whFade` gets the fade of its cell per
   * draw, one that uses `u_whFadeBand` the bands of its archetype (with `u_whFadeEye`). Other materials are drawn as
   * without the option, and a cell that left the cover keeps only its fading materials until its fade is over.
   * Default off: nothing of this is set or drawn.
   */
  fade?: StreamFadeOptions;
  /**
   * With `fade`: per material name, a second material whose programs draw only what fades in this frame (the cells
   * coming in or going out, and the archetype batches that lie across a band); the material of that name then draws
   * everything else, so its programs need no dither (`u_whFade`, `u_whFadeBand`). The second material takes the
   * same uniforms and textures (those of the name) and must have the same attribute locations (the meshes are made
   * for the first; other locations throw when the world is made). A pass it has no program for is drawn with the first
   * material alone, as without this entry. Without an entry for a name (default: none), that material draws as before.
   */
  fadingMaterials?: Readonly<Record<string, Material>>;
}

/** Told when a cell of a `StreamedWorld` reaches the GPU or leaves it (`StreamedWorld.listen`); both parts optional. */
export interface StreamedCellListener {
  /** As `StreamedWorldOptions.onResident`: also for new content of a cell already resident (`refresh`). */
  resident?(cell: CellId, meshes: readonly { material: Material; mesh: Mesh }[], content: CellContent): void;
  /** As `StreamedWorldOptions.onReleased`. */
  released?(cell: CellId): void;
}

interface GpuCell {
  byMaterial: Map<Material, Pick<GpuCell, 'meshes' | 'batches'>>;
  cell: CellId;
  key: string;
  origin: WorldPos;
  bounds: CellContent['bounds'];
  meshes: { material: Material; mesh: Mesh }[];
  batches: { archetype: string; material: Material; instances: InstanceBuffer; lods: Mesh[]; count: number }[];
  bytes: number;
  /** With `horizon`: the largest distance from the sphere's centre that the cell's box reaches. Otherwise 0. */
  maxRadius: number;
  /**
   * Kept shadow maps (`ShadowOptions.reuse`): the distances from the eye between which the levels of detail of the
   * cell's instances stay as they were drawn into the map (lo exclusive, hi inclusive; NaN before the first look), and
   * where its blend between levels stood when its shadow was drawn (wholly before it, under way, wholly beyond it).
   */
  lodLo: number;
  lodHi: number;
  morphing: 'near' | 'blend' | 'far';
  /** With `fade` and a step in the shadow pass: the side of its fade its shadow was drawn with. */
  fadeShadow: string;
  /** With `fade` and the dither in the shadow pass: the forms per batch its shadow was drawn with (and the snapped eye while in a band). */
  bandShadow: string;
}

/** The fade numbers of the last frame (`StreamedWorldStats.fade`, only with the `fade` option). */
export interface StreamFadeStats {
  /** Cells coming in, going out, and the GPU bytes of released cells kept drawn while they go out. */
  incoming: number;
  outgoing: number;
  outgoingBytes: number;
  /** Colour pass: batches drawn with two forms (or a form going out at its end) and the draws that added. */
  bandBatches: number;
  bandDraws: number;
  /** Colour pass: draws of cells going out. */
  outgoingDraws: number;
  /** Colour pass: draws made with a material of `fadingMaterials` (only when that option names one). */
  fadingDraws?: number;
  /** Shadow side: `'dither'` or `'step'` (the resolved `StreamFadeOptions.shadow`). */
  shadow: 'dither' | 'step';
}

export interface StreamedWorldStats extends StreamingCounters {
  /** With uploadAheadBudgetBytes, speculative GPU buffers and CPU-ready cells held back by byte limits. */
  aheadGpuBytes?: number;
  aheadDeferred?: number;
  /** Cells kept by the last view culling, and draw calls and triangles this layer issued in the last colour pass. */
  cellsVisible: number;
  drawCalls: number;
  triangles: number;
  instances: number;
  /** Last frame: upload and main-thread generation time, and how many cells each handled. */
  uploadMs: number;
  uploads: number;
  blockingMs: number;
  blockingJobs: number;
  /**
   * Average generation time of one cell, measured where it ran (`CellResult.ms`, or the page's clock for a blocking
   * provider whose results carry none), over `generateSamples` cells. Results read from a file or a store carry no
   * time and are not samples.
   */
  generateMsAvg: number;
  generateSamples: number;
  /** Average upload time of one cell. */
  uploadMsAvg: number;
  renderOrigin: WorldPos;
  /** Cells refused because they were built for another world shape (their jobs count as failed). */
  shapeMismatches: number;
  /** Cells the last view culling left out because they lie behind the horizon (0 without the `horizon` option). */
  horizonCulled: number;
  /** Distinct cells whose last job failed and that have not succeeded since. */
  failingCells: number;
  /** The failing cells with the most attempts (at most 8): key, attempts, last message, wait before the next one. */
  failures: FailingCell[];
  /** Failing cells still waiting for their retry (they are not requested before it). */
  retriesWaiting: number;
  /** As `StreamedWorld.stalled`. */
  stalled: boolean;
  /** With the `fade` option only. */
  fade?: StreamFadeStats;
}

/** What the blend between levels needs for one draw: the viewer and the range of every level in use. */
interface MorphFrame {
  eye: readonly [number, number, number, number];
  up: Vec3;
  /** Per level: [start distance, 1 / length]; [0, 0] where there is no blend. */
  range: (level: number) => readonly [number, number];
}

/** A pending blocking job. */
interface BlockingJob {
  req: CellRequest;
  abort: AbortController;
}

/** A finished job: its request, its controller, and the page's time for a blocking job. */
interface Arrived {
  req: CellRequest;
  abort: AbortController;
  result: CellResult;
  pageMs: number | undefined;
}

export class StreamedWorld implements Layer {
  /** Name in profiles (`Layer.name`). */
  readonly name: string = 'streamed-world';
  readonly manager: StreamingManager;
  readonly renderer: Renderer;
  readonly provider: CellProvider;
  /** Render-space origin in world metres (double); x and z snap to the grid, y is 0 unless `originAxes` is `'all'`. */
  origin: WorldPos = [0, 0, 0];
  /** Textures and uniforms per material name (see the options of the same names). */
  textures: Record<string, Record<string, Texture | null>>;
  materialUniforms: Record<string, Uniforms>;
  /** `StreamedWorldOptions.materialOrder`, or null. */
  private readonly materialOrder: Readonly<Record<string, number>> | null;
  private readonly gpuCeiling: number | undefined;
  private readonly uploadAhead: boolean;
  /** Cells on the GPU ahead of need (`uploadAhead`): uploaded, not yet RESIDENT for the manager, with their bytes. */
  private readonly aheadGpu = new Map<string, number>();
  private readonly aheadBudget: number | undefined;
  private readonly aheadBases = new Map<string, { bytes: number; refs: number }>();
  private aheadDeferred = 0;
  private aheadBytes = 0;
  private aheadWaiting = 0;
  /** Replaced, never changed in place, so a listener that stops itself (or another) during a notification skips no one. */
  private listeners: readonly StreamedCellListener[] = [];
  /** Uniforms set for every material before its cells are drawn. */
  uniforms: Uniforms = {};
  private readonly materials: Readonly<Record<string, Material>>;
  private readonly archetypes: Readonly<Record<string, StreamArchetype>>;
  private readonly grid: number;
  private readonly originAxes: OriginAxes;
  private readonly uploadMs: number;
  private readonly blockingMs: number;
  private readonly onActivity: () => void;
  private readonly now: () => number;
  private readonly fadeNow: () => number;
  private tickets: Ticket[] = [];
  private readonly cpu = new Map<string, CellContent>();
  private readonly gpu = new Map<string, GpuCell>();
  /**
   * The level-of-detail meshes of each archetype, uploaded once on first use and shared by the batches of every cell
   * (each batch draws them with its own instance buffer). They stay until `dispose`; the device counts them, so with a
   * GPU ceiling they are part of what everything but the cells holds.
   */
  private readonly archetypeMeshes = new Map<string, Mesh[]>();
  private readonly running = new Map<string, AbortController>();
  private readonly blocking: BlockingJob[] = [];
  private readonly arrived: Arrived[] = [];
  private readonly failedJobs: { req: CellRequest; error: unknown }[] = [];
  private readonly retry: CellRetry;
  /** The wake-up at the end of the earliest retry wait (a frame for the retry), and when it fires (`now`). */
  private wake: ReturnType<typeof setTimeout> | null = null;
  private wakeAt = Infinity;
  private pendingUploads: CellId[] = [];
  private drawList: GpuCell[] = [];
  private drawKey = '';
  /** What the draw list, the scene bounds and the key were made from: the manager's cover, the GPU cells, the origin. */
  private drawnSeen: readonly CellId[] | null = null;
  private gpuChanges = 0;
  private gpuSeen = -1;
  private originSeen: WorldPos = [NaN, NaN, NaN];
  private boundsSeen: { min: Vec3; max: Vec3 } | null = null;
  private morphSeen = '';
  /** Failing cells still waiting at the last step: one fewer means a wait ended and the manager must plan again. */
  private retryWaiting = 0;
  private viewList: GpuCell[] = [];
  private shadowList: GpuCell[] = [];
  private eye: Vec3 = [0, 0, 0];
  private eyeWorld: WorldPos = [0, 0, 0];
  private readonly horizon: { center: WorldPos; radiusM: number } | null;
  private horizonCulled = 0;
  private frame = { uploadMs: 0, uploads: 0, blockingMs: 0, blockingJobs: 0, drawCalls: 0, triangles: 0, instances: 0 };
  private totals = { genMs: 0, genJobs: 0, upMs: 0, upCells: 0 };
  private readonly undo: () => void;
  private readonly morph: boolean;
  /** Hash of the manager's world shape; a cell that states another one is refused. */
  private readonly shape: number;
  private shapeMismatches = 0;
  /** With `fade`: its options, the book of cells coming and going, the bands per archetype. Null without it. */
  private readonly fadeOptions: ResolvedFade | null;
  private readonly fades: FadeBook<GpuCell> | null;
  private lastProjection = 0;
  private readonly distances = new Map<string, number[]>();
  private readonly overrides = new Map<string, number>();
  private readonly bands = new Map<string, FormBand[]>();
  private readonly shadowDither: boolean;
  /** Grid of the eye the shadow pass measures the bands from (world, so the origin's moves change nothing), in metres. */
  private readonly shadowEyeGridM: number;
  private shadowEye: Vec3 = [0, 0, 0];
  private shadowEyeKey = '';
  private outView: GpuCell[] = [];
  private outShadow: GpuCell[] = [];
  private fadeFrame = { bandBatches: 0, bandDraws: 0, outgoingDraws: 0, fadingDraws: 0 };
  /** `fadingMaterials` (with `fade` only), or null. */
  private readonly fadingMaterials: Readonly<Record<string, Material>> | null;
  /** With `fade`: the time of this step (read once per step), and the book's set of cells going out the bounds were made with. */
  private stepNow = 0;
  /** With `fade`: whether a material's shadow program takes the band (seen at its last shadow draw). */
  private readonly shadowTakesBand = new Map<Material, boolean>();
  private fadesSeen = -1;
  /** Programs by whether they take the cell fade and the band. */
  private readonly takes = new WeakMap<object, { fade: boolean; band: boolean }>();

  constructor(o: StreamedWorldOptions) {
    this.renderer = o.renderer;
    this.manager = new StreamingManager(o.gpuCeilingBytes === undefined ? o.config : { ...o.config, gpuBudgetBytes: o.gpuCeilingBytes });
    this.gpuCeiling = o.gpuCeilingBytes;
    this.uploadAhead = o.uploadAhead ?? false;
    this.aheadBudget = o.uploadAheadBudgetBytes;
    if (this.aheadBudget !== undefined && (!Number.isSafeInteger(this.aheadBudget) || this.aheadBudget < 0))
      throw new RangeError('uploadAheadBudgetBytes must be a non-negative safe integer');
    this.textures = o.textures ?? {};
    this.materialUniforms = o.materialUniforms ?? {};
    // The entries are read once: the checked values are the ones kept (a getter cannot answer differently later), and
    // changing the caller's object afterwards changes nothing (the order is fixed).
    const orderEntries = o.materialOrder ? Object.entries(o.materialOrder) : null;
    if (orderEntries) for (const [name, v] of orderEntries) if (!Number.isFinite(v)) throw new Error(`StreamedWorld: materialOrder of '${name}' is ${v}, not a finite number`);
    this.materialOrder = orderEntries ? Object.freeze(Object.fromEntries(orderEntries)) : null;
    if (o.onResident || o.onReleased) this.listeners = [{ ...(o.onResident ? { resident: o.onResident } : {}), ...(o.onReleased ? { released: o.onReleased } : {}) }];
    this.provider = o.provider;
    this.materials = o.materials;
    this.archetypes = o.archetypes ?? {};
    this.grid = o.originGridM ?? 1024;
    this.originAxes = o.originAxes ?? 'horizontal';
    this.uploadMs = o.uploadMsPerFrame ?? 3;
    this.blockingMs = o.blockingMsPerFrame ?? 6;
    this.onActivity = o.onActivity ?? ((): void => {});
    this.now = o.now ?? ((): number => performance.now());
    this.fadeNow = o.fadeNow ?? this.now;
    this.morph = o.morph ?? false;
    this.horizon = o.horizon ?? null;
    this.shape = shapeHash(o.config.shape);
    this.retry = new CellRetry(o.retry ?? {}, o.onCellError ?? null, this.now);
    this.fadeOptions = o.fade ? resolveFade(o.fade) : null;
    const split = o.fade && o.fadingMaterials && Object.keys(o.fadingMaterials).length > 0 ? { ...o.fadingMaterials } : null;
    if (split) {
      for (const [name, m] of Object.entries(split)) {
        const plain = o.materials[name];
        if (!plain) throw new Error(`StreamedWorld: fadingMaterials names '${name}', which is not a material`);
        const a = plain.attribs;
        const b = m.attribs;
        const same = Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((k) => b[k] === a[k]);
        if (!same) throw new Error(`StreamedWorld: the fading material of '${name}' has other attribute locations than '${name}'`);
      }
    }
    this.fadingMaterials = split ? Object.freeze(split) : null;
    const shape = this.manager.config.shape;
    // Two cells are one place when one lies in the other: the closer the levels, the closer the relation (a parent
    // before a grandparent). A copy of the same cell comes last: the two hold the same surface, so where both draw a
    // pixel it shows the same surface, while two levels drawn at once would fight in depth.
    const relation = (a: GpuCell, b: GpuCell): number => {
      let [fine, coarse] = a.cell.level >= b.cell.level ? [a.cell, b.cell] : [b.cell, a.cell];
      const levels = fine.level - coarse.level;
      if (fine.face !== coarse.face) return Infinity;
      while (fine.level > coarse.level) {
        const up = shape.parent(fine);
        if (!up) return Infinity;
        fine = up;
      }
      if (!(fine.x === coarse.x && fine.y === coarse.y && fine.face === coarse.face)) return Infinity;
      return levels > 0 ? levels : 64;
    };
    this.fades = this.fadeOptions && this.fadeOptions.durationMs > 0 ? new FadeBook<GpuCell>(this.fadeOptions.durationMs, this.fadeOptions.maxLeavingBytes, relation) : null;
    const fo = this.fadeOptions;
    let narrowest = Infinity;
    for (const [name, arch] of Object.entries(this.archetypes)) {
      this.updateInstanceRanges(name, arch);
      if (fo) {
        const b = this.bands.get(name)!;
        for (const f of b) {
          if (f.band[1] > 0) narrowest = Math.min(narrowest, 1 / f.band[1]);
          if (f.band[3] > 0) narrowest = Math.min(narrowest, 1 / f.band[3]);
        }
      }
    }
    const mode = fo?.shadow ?? 'step';
    this.shadowDither = mode === 'dither' || (mode === 'auto' && (o.renderer.shadowReuse || (o.renderer.shadowMode ?? 'single') !== 'single'));
    this.shadowEyeGridM = Math.max(0.25, Number.isFinite(narrowest) ? narrowest / 16 : 1);
    // A failing cell is not requested while it waits for its retry: it takes no slot from cells that would succeed.
    this.manager.eligible = (key) => this.retry.count === 0 || this.retry.waitMs(key) <= 0;
    // Its answers change only when a wait ends (seen in `step`), with a failure or a success (the manager sees those)
    // and with `retryFailed` and `refresh`: told to the manager, so a step that changes nothing can skip its plan.
    this.manager.eligibleSignals = true;
    const stopStep = this.renderer.onBeforeFrame((view) => this.step(view));
    // A device that keeps its uploads restores the meshes itself; otherwise the cells are uploaded again.
    const device = this.renderer.device;
    const unwatch = device.onRestored(() => {
      if (!device.retainUploads) this.reupload();
    });
    this.undo = () => {
      unwatch();
      stopStep();
    };
  }

  /**
   * Forgets every GPU object of the cells without deleting it and has the manager list the cells for upload again
   * (from the CPU data this layer keeps). For a fresh graphics context after a loss, on a device that did not keep
   * the uploads; the cover fills in again within the upload budget of the next frames.
   */
  reupload(): void {
    for (const key of [...this.gpu.keys()]) {
      const g = this.gpu.get(key)!;
      this.gpu.delete(key);
      this.gpuChanges++;
      if (!this.aheadGpu.has(key)) this.emitReleased(g.cell);
    }
    this.aheadGpu.clear();
    this.aheadBases.clear();
    this.aheadDeferred = this.aheadWaiting = 0;
    this.aheadBytes = 0;
    // Cells going out died with the context too: forgotten, not deleted.
    this.fades?.finish();
    this.outView = [];
    this.outShadow = [];
    // The shared archetype meshes died with the context as well: made again on their next use.
    this.archetypeMeshes.clear();
    this.manager.dropResident();
    this.drawList = [];
    this.viewList = [];
    this.shadowList = [];
    this.drawKey = '';
    this.drawnSeen = null;
    this.onActivity();
  }

  /**
   * Moves the render origin to the grid point at or below `p` (x and z; y too with `originAxes: 'all'`), and sets the
   * renderer's world origin.
   */
  setFocus(p: WorldPos): void {
    this.origin = snapRenderOrigin(p, this.grid, this.originAxes);
    this.renderer.worldOrigin = [this.origin[0], this.origin[1], this.origin[2]];
  }

  /** World position (double) → render space (small numbers). */
  toRender(p: WorldPos): Vec3 {
    return [p[0] - this.origin[0], p[1] - this.origin[1], p[2] - this.origin[2]];
  }

  /** Render space → world position (double). */
  toWorld(p: readonly [number, number, number]): WorldPos {
    return [p[0] + this.origin[0], p[1] + this.origin[1], p[2] + this.origin[2]];
  }

  /** The reasons to load for the coming frames. */
  setTickets(tickets: readonly Ticket[]): void {
    this.tickets = [...tickets];
  }

  /** Eye position in world metres, for level-of-detail choice of instances. */
  setEye(p: WorldPos): void {
    this.eye = this.toRender(p);
    this.eyeWorld = [p[0], p[1], p[2]];
  }

  /**
   * True when every wanted cell is on the GPU and drawn, and no upload waits. A wanted cell that keeps failing keeps
   * it false; `stalled` tells that case apart.
   */
  get settled(): boolean {
    return this.manager.settled && this.pendingUploads.length === 0 && this.drawList.length === this.manager.drawn().length;
  }

  /**
   * True when the image is not settled and only failing cells hold it back: a wanted cell is failing and waits for
   * its retry, no job runs or waits for the main thread or a slot, no result or upload waits, and nothing new was
   * loaded that could change the plan. The next change can only come from a retry (or new tickets). A page that
   * waits for `settled` may stop at `settled || stalled` and show `stats().failures`.
   */
  get stalled(): boolean {
    if (this.settled || this.retry.count === 0) return false;
    if (this.running.size > 0 || this.blocking.length > 0 || this.arrived.length > 0 || this.failedJobs.length > 0 || this.pendingUploads.length > 0 || this.manager.stale) return false;
    const c = this.manager.counters();
    if (c.inFlight > 0 || c.queued > 0) return false;
    return this.manager.wanted().some((cell) => this.retry.has(cellKey(cell)));
  }

  /** Forgets every failure: failing cells are tried again at once (for example after the provider's data changed). */
  retryFailed(): void {
    this.retry.reset();
    this.manager.clearFailures();
    this.manager.invalidate();
    this.onActivity();
  }

  /**
   * True when the image is settled (`settled`) and everything the tickets fetch ahead of need is loaded as well
   * (`StreamingManager.prefetched`): with `preload` tickets along a coming path (`preloadTickets`), the cells they
   * ask for are on the CPU and only wait for their upload, which happens within `uploadMsPerFrame` once the viewer
   * wants them on the screen. With uploadAhead, waits for uploads that fit. Check aheadDeferred for CPU-only cells.
   */
  get preloaded(): boolean {
    return this.settled && this.manager.prefetched && this.aheadWaiting === 0;
  }

  /** True while jobs run or wait for a slot, or uploads wait. A failing cell waiting for its retry does not count. */
  get busy(): boolean {
    const c = this.manager.counters();
    return c.inFlight > 0 || c.queued > 0 || this.pendingUploads.length > 0 || this.blocking.length > 0 || this.arrived.length > 0 || this.manager.stale || this.manager.refreshes().pending > 0;
  }

  /**
   * True when the picture is complete and nothing will change it by itself: `settled` (every wanted cell drawn), not
   * `busy` (no job, result, upload, plan or refresh waits; `settled` alone can be true while a refresh of drawn cells or
   * a cell fetched ahead is still on its way) and no fade under way (`fading`). What a picture or a test waits for
   * (`Engine.settle`). A failing cell keeps it false, as it keeps `settled` false: `stalled` tells that case apart. A
   * page that holds the fades' clock to show a fade halfway (`fadeNow`) is never idle while one runs.
   */
  get idle(): boolean {
    return this.settled && !this.busy && !this.fading;
  }

  stats(): StreamedWorldStats {
    return {
      ...this.manager.counters(),
      ...(this.aheadBudget === undefined ? {} : { aheadGpuBytes: this.aheadBytes, aheadDeferred: this.aheadDeferred }),
      cellsVisible: this.viewList.length,
      ...this.frame,
      generateMsAvg: this.totals.genJobs ? this.totals.genMs / this.totals.genJobs : 0,
      generateSamples: this.totals.genJobs,
      uploadMsAvg: this.totals.upCells ? this.totals.upMs / this.totals.upCells : 0,
      renderOrigin: this.origin,
      shapeMismatches: this.shapeMismatches,
      horizonCulled: this.horizonCulled,
      failingCells: this.retry.count,
      failures: this.retry.list(),
      retriesWaiting: this.retry.waiting(),
      stalled: this.stalled,
      ...(this.fadeOptions ? { fade: { ...(this.fades?.counts() ?? { incoming: 0, outgoing: 0, outgoingBytes: 0 }), ...this.fadeStats(), shadow: this.shadowDither ? ('dither' as const) : ('step' as const) } } : {}),
    };
  }

  /**
   * Adds generation time measured elsewhere to the average. Results that carry their own time (`CellResult.ms`, as
   * `WorkerCellProvider` gives) are counted already; call this only for time the results do not report.
   */
  recordGeneration(ms: number, jobs: number): void {
    this.totals.genMs += ms;
    this.totals.genJobs += jobs;
  }

  /** Inspect a single resident mesh level at the same camera pose. Null restores automatic selection. */
  setInstanceLod(name: string, level: number | null): void {
    const arch = this.archetypes[name];
    if (!arch) throw new Error('Unknown archetype: ' + name);
    if ((this.overrides.get(name) ?? null) === level) return;
    this.updateInstanceRanges(name, arch, level);
    if (level === null) this.overrides.delete(name);
    else this.overrides.set(name, level);
    this.invalidateInstanceShadows();
    this.onActivity();
  }

  private updateInstanceRanges(name: string, arch: StreamArchetype, level: number | null = null): void {
    const projection = this.lastProjection || arch.referencePixelsPerRadian || 1;
    const ranges = instanceDistances(arch.lods, projection, arch.referencePixelsPerRadian, level ?? undefined, arch.lastSplitCapM);
    this.distances.set(name, ranges);
    if (this.fadeOptions) this.bands.set(name, formBands(ranges, this.fadeOptions));
  }

  /**
   * The distances, metres, up to which each level of an archetype is drawn now (one per level, the last the
   * visibility limit; a single entry while `setInstanceLod` forces a level): `lods[].maxDistanceM` scaled to the
   * frame's view for an archetype with `referencePixelsPerRadian`. For inspection and tests.
   */
  instanceRanges(name: string): readonly number[] {
    const ranges = this.distances.get(name);
    if (!ranges) throw new Error('Unknown archetype: ' + name);
    return ranges;
  }

  private invalidateInstanceShadows(): void {
    for (const g of this.gpu.values()) {
      g.lodLo = NaN;
      g.bandShadow = '';
    }
    this.renderer.invalidateShadows();
  }

  private instanceLevel(name: string, index: number, pass: string): number {
    const level = this.overrides.get(name) ?? index;
    if (pass === 'color') this.archetypes[name]!.onDrawLevel?.(level);
    return level;
  }

  /**
   * One streaming step. Runs at the start of every rendered frame (`Renderer.onBeforeFrame`) with the frame's view.
   * A perspective `view` gives the live projection (pixels per radian, `1 / view.pixelGrowth`) for the archetypes with
   * `referencePixelsPerRadian`; without a view, or with an orthographic one, their ranges stay as they are.
   */
  step(view?: View): void {
    const projection = view && view.pixelGrowth > 0 ? 1 / view.pixelGrowth : 0;
    if (projection > 0 && Number.isFinite(projection) && projection !== this.lastProjection) {
      this.lastProjection = projection;
      for (const [name, arch] of Object.entries(this.archetypes)) {
        if (arch.referencePixelsPerRadian !== undefined && !this.overrides.has(name)) this.updateInstanceRanges(name, arch);
      }
      this.invalidateInstanceShadows();
    }
    const m = this.manager;
    // The blend reads the clock once per step: every fade that starts, turns or ends in it shares that time.
    if (this.fades) this.stepNow = this.fadeNow();
    // 1. Results that arrived since the last frame.
    for (const a of this.arrived.splice(0)) this.accept(a);
    for (const { req, error } of this.failedJobs.splice(0)) this.failed(req, error);

    // 2. Decisions. With a GPU ceiling the manager is told what everything but the cells holds right now.
    // Cells uploaded ahead of need are neither the manager's nor part of the reserve.
    if (this.retry.count > 0) {
      const waiting = this.retry.waiting();
      if (waiting < this.retryWaiting) m.invalidate();
      this.retryWaiting = waiting;
    } else this.retryWaiting = 0;
    if (this.gpuCeiling !== undefined) m.gpuReserveBytes = Math.max(0, this.renderer.device.memory().total - m.counters().gpuBytes - this.aheadBytes);
    const a = m.update(this.tickets);
    for (const c of a.cancels) {
      this.running.get(c.key)?.abort();
      this.running.delete(c.key);
      const i = this.blocking.findIndex((j) => j.req.key === c.key);
      if (i >= 0) this.blocking.splice(i, 1);
    }
    for (const c of a.releases) this.release(cellKey(c));
    for (const c of a.evictions) {
      const k = cellKey(c);
      this.release(k);
      this.cpu.delete(k);
    }
    // The blend's byte ceiling holds before anything new is allocated.
    this.trimFades();
    for (const req of a.requests) this.dispatch(req, new AbortController());

    // 3. Main-thread jobs within the budget (at least one).
    const t0 = this.now();
    let jobs = 0;
    while (this.blocking.length > 0 && (jobs === 0 || this.now() - t0 < this.blockingMs)) {
      const job = this.blocking.shift()!;
      const tj = this.now();
      // The page's time of the call; a result that reports its own time (`CellResult.ms`) is counted by that instead.
      const timed = { ms: undefined as number | undefined };
      this.provider.request(job.req.cell, job.abort.signal).then(
        (result) => this.arrived.push({ req: job.req, abort: job.abort, result, pageMs: timed.ms }),
        (error: unknown) => {
          // Only a job this part cancelled is dropped silently; any other rejection is a failure, whatever its name.
          if (!job.abort.signal.aborted) this.failedJobs.push({ req: job.req, error });
        },
      );
      timed.ms = this.now() - tj;
      jobs++;
    }
    this.frame.blockingMs = this.now() - t0;
    this.frame.blockingJobs = jobs;
    // A blocking provider resolves at once, but the promise callbacks run after this frame: take them next frame.

    // 4. Uploads within the budget (at least one), most urgent first.
    // A wanted cell that was uploaded ahead of need is there already: the manager is told, nothing is uploaded.
    if (this.aheadGpu.size > 0) {
      const there: { cell: CellId; gpuBytes: number }[] = [];
      for (const c of a.uploads) {
        const k = cellKey(c);
        const bytes = this.aheadGpu.get(k);
        if (bytes === undefined || !this.gpu.has(k) || !this.cpu.has(k)) continue;
        this.aheadGpu.delete(k);
        this.aheadBytes -= bytes;
        if (this.aheadBases.size) for (const b of this.gpu.get(k)!.batches) this.adoptBase(b.archetype);
        there.push({ cell: c, gpuBytes: bytes });
      }
      m.residentAll(there);
      for (const { cell } of there) this.emitResident(cell, this.gpu.get(cellKey(cell))!.meshes, this.cpu.get(cellKey(cell))!);
    }
    this.pendingUploads = a.uploads.filter((c) => this.cpu.has(cellKey(c)) && !this.gpu.has(cellKey(c)));
    const u0 = this.now();
    let ups = 0;
    while (this.pendingUploads.length > 0 && (ups === 0 || this.now() - u0 < this.uploadMs)) {
      const c = this.pendingUploads.shift()!;
      const k = cellKey(c);
      const tu = this.now();
      const content = this.cpu.get(k)!;
      const g = this.upload(content);
      this.gpu.set(k, g);
      this.gpuChanges++;
      m.resident(c, g.bytes);
      this.emitResident(c, g.meshes, content);
      this.totals.upMs += this.now() - tu;
      this.totals.upCells++;
      ups++;
    }
    if (this.uploadAhead) {
      // Cells fetched ahead of need: uploaded in what is left of the budget, dropped once nothing asks for them.
      const ahead = m.ahead();
      const asked = new Set(ahead.map(cellKey));
      for (const k of [...this.aheadGpu.keys()]) if (!asked.has(k)) this.release(k);
      this.aheadDeferred = 0;
      if (this.aheadBudget !== undefined) this.trimAhead();
      let room = this.aheadBudget === undefined ? Infinity : Math.min(this.aheadBudget - this.aheadBytes, this.aheadRoom());
      const waiting = ahead.filter((c) => this.cpu.has(cellKey(c)) && !this.gpu.has(cellKey(c)));
      this.aheadWaiting = waiting.length;
      for (const c of waiting) {
        const k = cellKey(c);
        const content = this.cpu.get(k)!;
        if (this.aheadBudget !== undefined) {
          const bytes = this.uploadCost(content);
          if (bytes > room) {
            this.aheadDeferred++;
            this.aheadWaiting--;
            continue;
          }
          room -= bytes;
        }
        if (this.pendingUploads.length || this.now() - u0 >= this.uploadMs) break;
        this.aheadWaiting--;
        const tu = this.now();
        const g = this.upload(content, true);
        this.gpu.set(k, g);
        this.gpuChanges++;
        this.aheadGpu.set(k, g.bytes);
        this.aheadBytes += g.bytes;
        this.totals.upMs += this.now() - tu;
        this.totals.upCells++;
        ups++;
      }
      if (this.aheadWaiting > 0) this.onActivity();
    }
    this.frame.uploadMs = this.now() - u0;
    this.frame.uploads = ups;

    // 5. What to draw; scene bounds in render space; shadows refit when the set changes.
    // Made again only when the cover, the cells on the GPU or the origin changed: a frame that changes nothing
    // compares a few numbers here.
    const drawn = m.drawn();
    const o = this.origin;
    let listStale = false;
    if (drawn !== this.drawnSeen || this.gpuChanges !== this.gpuSeen) {
      this.drawnSeen = drawn;
      this.gpuSeen = this.gpuChanges;
      const list = drawn.map((c) => this.gpu.get(cellKey(c))).filter((g): g is GpuCell => g !== undefined);
      listStale = list.length !== this.drawList.length || list.some((g, i) => g !== this.drawList[i]);
      if (listStale) {
        // Kept shadow maps: the places of the cells that came and went are drawn again.
        if (this.renderer.shadowReuse) this.shadowsChanged(this.drawList, list);
        // release() already handed departing GPU cells to the fade book. A trim before
        // upload may even have deleted them. Only still-resident objects can start a
        // new departure here, including when a refresh reused the same cell key.
        this.fades?.changed(this.drawList.filter(g => this.gpu.get(g.key) === g), list, this.stepNow);
        this.drawList = list;
      }
    }
    const fading = this.fadeOptions ? this.fadeStep() : false;
    const originMoved = o[0] !== this.originSeen[0] || o[1] !== this.originSeen[1] || o[2] !== this.originSeen[2];
    if (originMoved) this.originSeen = [o[0], o[1], o[2]];
    // The scene bounds hold the cells going out as well: made again when that set changes.
    let boundsStale = listStale || originMoved;
    if (this.fades && this.fades.revision !== this.fadesSeen) {
      this.fadesSeen = this.fades.revision;
      boundsStale = true;
    }
    const morphKey = this.morph ? this.morphKey() : '';
    if (this.renderer.shadowReuse) {
      // Kept shadow maps: an origin that moved changes nothing; a blend that moved on redraws the cells blending.
      if (morphKey !== this.morphSeen) {
        this.morphSeen = morphKey;
        this.morphShadows();
      }
      if (this.fadeOptions) this.bandShadows();
      else this.lodShadows();
      if (boundsStale) this.boundsSeen = this.sceneBounds();
    } else if (listStale || originMoved || morphKey !== this.morphSeen || this.drawKey === '' || fading) {
      this.morphSeen = morphKey;
      const key = `${o[0]},${o[1]},${o[2]}|${this.drawList.map((g) => g.key).join(';')}${morphKey}${fading ? `|f${this.now()}` : ''}`;
      if (key !== this.drawKey) {
        this.drawKey = key;
        this.renderer.invalidateShadows();
      }
      if (boundsStale) this.boundsSeen = this.sceneBounds();
    } else if (boundsStale) this.boundsSeen = this.sceneBounds();
    this.renderer.bounds = this.boundsSeen;
    if (this.busy || this.fades?.active) this.onActivity();
    this.armWake();
  }

  /** Asks for a frame when the earliest retry wait ends (nothing else may ask for one meanwhile). */
  private armWake(): void {
    const ms = this.retry.nextWaitMs();
    if (ms === null) {
      this.cancelWake();
      return;
    }
    const at = this.now() + ms;
    if (this.wake !== null && this.wakeAt <= at) return;
    this.cancelWake();
    this.wakeAt = at;
    this.wake = setTimeout(() => {
      this.wake = null;
      this.wakeAt = Infinity;
      this.onActivity();
    }, ms + 1);
    // In Node the wake-up does not keep the process alive.
    (this.wake as { unref?: () => void }).unref?.();
  }

  private cancelWake(): void {
    if (this.wake !== null) clearTimeout(this.wake);
    this.wake = null;
    this.wakeAt = Infinity;
  }

  /**
   * Accepts a finished job. A stale result (the cell's job was cancelled or replaced meanwhile) changes nothing but the
   * manager's stale count: not the successor's controller, not the cell's retry state.
   */
  private accept(job: Arrived): void {
    const { req, abort, result } = job;
    if (this.running.get(req.key) === abort) this.running.delete(req.key);
    const content = result.content;
    // One time per generated cell: where it was generated (a worker), or the page's for a blocking provider.
    const ms = result.ms ?? job.pageMs;
    if (ms !== undefined) {
      this.totals.genMs += ms;
      this.totals.genJobs++;
    }
    if (!this.manager.isCurrent(req)) {
      this.manager.complete(req, 0);
      return;
    }
    // A cell built for another world shape (another radius, another root edge) must not be drawn in this one.
    if (content.shapeHash !== undefined && content.shapeHash !== this.shape) {
      this.shapeMismatches++;
      this.failed(req, new Error(`cell ${req.key} was built for another world shape (${content.shapeHash}, expected ${this.shape})`));
      return;
    }
    this.retry.succeeded(req.key);
    if (!this.manager.complete(req, cellContentBytes(content), content.error)) return;
    this.cpu.set(req.key, content);
    // New content of a cell drawn with out-of-date content (`refresh`): swapped on the GPU before this frame draws.
    if (this.manager.state(req.cell) === 'RESIDENT') this.swap(req.cell, content);
  }

  /** Replaces the GPU data of a RESIDENT cell; it stays drawn, the frame that follows shows the new content. */
  private swap(cell: CellId, content: CellContent): void {
    const k = cellKey(cell);
    const tu = this.now();
    const before = this.gpu.get(k);
    // The old data is released first: with the blend, over its byte ceiling, it is deleted before the new is made.
    this.release(k);
    this.trimFades();
    const g = this.upload(content);
    this.gpu.set(k, g);
    this.gpuChanges++;
    this.manager.swapped(cell, g.bytes);
    this.emitResident(cell, g.meshes, content);
    if (this.renderer.shadowReuse) {
      if (before) this.shadowChangedAt(before);
      this.shadowChangedAt(g);
    } else this.renderer.invalidateShadows();
    this.totals.upMs += this.now() - tu;
    this.totals.upCells++;
  }

  /**
   * Calls `listener` when a cell reaches the GPU and when it leaves it, beside the options' `onResident` and
   * `onReleased` and any other listener. Cells already resident are not announced again: `forEachResident` lists them.
   * Returns the function that stops it. A listener added or stopped while the listeners are being told takes effect
   * from the next notification.
   */
  listen(listener: StreamedCellListener): Disposer {
    this.listeners = [...this.listeners, listener];
    return () => {
      const i = this.listeners.indexOf(listener);
      if (i >= 0) this.listeners = this.listeners.filter((_, k) => k !== i);
    };
  }

  /** Calls `fn` for every cell that is resident now (announced and not released), with its content. */
  forEachResident(fn: (cell: CellId, content: CellContent) => void): void {
    for (const [key, g] of this.gpu) {
      if (this.aheadGpu.has(key)) continue;
      const content = this.cpu.get(key);
      if (content) fn(g.cell, content);
    }
  }

  private emitResident(cell: CellId, meshes: readonly { material: Material; mesh: Mesh }[], content: CellContent): void {
    const ls = this.listeners;
    for (let i = 0; i < ls.length; i++) ls[i]!.resident?.(cell, meshes, content);
  }

  private emitReleased(cell: CellId): void {
    const ls = this.listeners;
    for (let i = 0; i < ls.length; i++) ls[i]!.released?.(cell);
  }

  /**
   * A job failed: the manager is told, the failure is counted and the retry waits, then it is reported
   * (`onCellError`). The wait of the retry replaces the manager's wait in steps. A late failure of a job that was
   * cancelled or replaced (its epoch is old) is not counted.
   */
  private failed(req: CellRequest, error: unknown): void {
    if (!this.manager.isCurrent(req)) return;
    this.manager.fail(req);
    this.manager.clearFailures([req.cell]);
    this.retry.failed(req.key, req.cell, error);
  }

  /**
   * The content of these cells is out of date (`StreamingManager.refresh`): cells on the GPU stay drawn and are
   * swapped when their new content arrives, other loaded cells are built again when wanted. Their failures are
   * forgotten (they are tried at once). Returns how many tracked cells it touched.
   */
  refresh(cells: Iterable<CellId>): number {
    const list = [...cells];
    this.retry.reset(list.map(cellKey));
    this.manager.clearFailures(list);
    this.manager.invalidate();
    const n = this.manager.refresh(list);
    if (n > 0) this.onActivity();
    return n;
  }

  /** The viewer and the blend ranges for one draw, from the manager's last step. */
  private morphFrame(): MorphFrame {
    const m = this.manager;
    const t = m.viewer();
    const none = [0, 0] as const;
    if (!t) return { eye: [0, 0, 0, 0], up: [0, 1, 0], range: () => none };
    const e = this.toRender(t.center);
    const cache = new Map<number, readonly [number, number]>();
    return {
      eye: [e[0], e[1], e[2], t.altitude ?? 0],
      up: m.config.shape.upAt(t.center),
      range: (level) => {
        let r = cache.get(level);
        if (!r) {
          const w = m.morphRange(level);
          r = w && w.endM > w.startM ? [w.startM, 1 / (w.endM - w.startM)] : none;
          cache.set(level, r);
        }
        return r;
      },
    };
  }

  /**
   * Changes when the viewer has moved far enough to change the blended shape visibly: its position and altitude in
   * steps of 1/16 of the finest drawn cell's blend length. Part of the key that decides when shadows are redrawn.
   */
  private morphKey(): string {
    const t = this.manager.viewer();
    if (!t) return '';
    let finest = -1;
    for (const g of this.drawList) if (g.cell.level > finest) finest = g.cell.level;
    const w = finest >= 0 ? this.manager.morphRange(finest) : null;
    if (!w) return '';
    const q = Math.max(1e-3, (w.endM - w.startM) / 16);
    return `|m${Math.round(t.center[0] / q)},${Math.round(t.center[1] / q)},${Math.round(t.center[2] / q)},${Math.round((t.altitude ?? 0) / q)},${finest}`;
  }

  private dispatch(req: CellRequest, abort: AbortController): void {
    if (this.provider.blocking) {
      this.blocking.push({ req, abort });
      return;
    }
    this.running.set(req.key, abort);
    this.provider.request(req.cell, abort.signal).then(
      (result) => {
        this.arrived.push({ req, abort, result, pageMs: undefined });
        this.onActivity();
      },
      (e: unknown) => {
        // A cancelled job may already have a successor under the same key; leave that one's controller alone.
        if (this.running.get(req.key) === abort) this.running.delete(req.key);
        // Only a job this part cancelled (its signal fired; the manager raised the cell's epoch) is dropped silently.
        // A rejection named AbortError with the signal still live is a failure like any other.
        if (!abort.signal.aborted) this.failedJobs.push({ req, error: e });
        this.onActivity();
      },
    );
  }

  /** Headroom for speculative buffers. Never feed them back as pressure on the live plan. */
  private aheadRoom(): number {
    const limit = this.manager.config.gpuBudgetBytes;
    if (limit === undefined) return Infinity;
    if (this.gpuCeiling !== undefined) return limit - this.renderer.device.memory().total;
    return limit - this.manager.gpuReserveBytes - this.manager.counters().gpuBytes - this.aheadBytes;
  }

  /** GPU buffers only. IDs and grid reconstruction data stay on the CPU. Count a cold archetype once. */
  private uploadCost(c: CellContent): number {
    let bytes = 0;
    for (const m of c.meshes) bytes += meshBytes(m.mesh);
    if (!c.instances.length) return bytes;
    const cold = new Set<string>();
    for (const b of c.instances) {
      bytes += b.data.data.byteLength;
      if (!b.data.data.length || this.archetypeMeshes.has(b.archetype) || cold.has(b.archetype)) continue;
      cold.add(b.archetype);
      for (const l of this.archetypes[b.archetype]!.lods) bytes += meshBytes(l.mesh);
    }
    return bytes;
  }

  /** A shared base first used by a wanted cell now belongs to the ordinary archetype cache. */
  private adoptBase(name: string): void {
    const base = this.aheadBases.get(name);
    if (base) {
      this.aheadBytes -= base.bytes;
      this.aheadBases.delete(name);
    }
  }

  /** Drop speculative copies before a live allocation or when other device users grow. */
  private trimAhead(needed = 0): void {
    if (!this.aheadGpu.size) return;
    const room = this.aheadRoom();
    if (room >= needed) return;
    const before = this.aheadBytes;
    for (const k of [...this.aheadGpu.keys()].reverse()) {
      this.release(k);
      if (room + (before - this.aheadBytes) >= needed) break;
    }
  }

  private upload(c: CellContent, speculative = false): GpuCell {
    if (!speculative && this.aheadBudget !== undefined && this.aheadGpu.size) {
      for (const b of c.instances) if (b.data.data.length) this.adoptBase(b.archetype);
      if (this.manager.config.gpuBudgetBytes !== undefined) this.trimAhead(this.uploadCost(c));
    }
    const r = this.renderer;
    const key = cellKey(c.cell);
    const g: GpuCell = { byMaterial: new Map(), cell: c.cell, key, origin: this.manager.config.shape.origin(c.cell), bounds: c.bounds, meshes: [], batches: [], bytes: 0, maxRadius: 0, lodLo: NaN, lodHi: NaN, morphing: 'near', fadeShadow: '', bandShadow: '' };
    if (this.horizon) {
      const o = g.origin;
      const b = c.bounds;
      g.maxRadius = boxMaxRadius([o[0] + b.min[0], o[1] + b.min[1], o[2] + b.min[2]], [o[0] + b.max[0], o[1] + b.max[1], o[2] + b.max[2]], this.horizon.center);
    }
    const groupFor = (material: Material) => {
      let group = g.byMaterial.get(material);
      if (!group) {
        group = { meshes: [], batches: [] };
        g.byMaterial.set(material, group);
      }
      return group;
    };
    for (const cm of c.meshes) {
      const material = this.materials[cm.material];
      if (!material) throw new Error(`streamed cell ${key}: unknown material "${cm.material}"`);
      const entry = { material, mesh: r.createMesh(cm.mesh, material) };
      g.meshes.push(entry);
      groupFor(material).meshes.push(entry);
      g.bytes += meshBytes(cm.mesh);
    }
    for (const b of c.instances) {
      const arch = this.archetypes[b.archetype];
      if (!arch) throw new Error(`streamed cell ${key}: unknown archetype "${b.archetype}"`);
      const material = this.materials[arch.material];
      if (!material) throw new Error(`archetype ${b.archetype}: unknown material "${arch.material}"`);
      const count = (b.data.data.length * 4) / b.data.layout.stride;
      if (count === 0) continue;
      const instances = r.createInstances(b.data);
      // The archetype's own meshes are uploaded once; the cell adds only its instances (a VAO per level of detail).
      let base = this.archetypeMeshes.get(b.archetype);
      if (!base) {
        base = arch.lods.map((l) => r.createMesh(l.mesh, material));
        this.archetypeMeshes.set(b.archetype, base);
        if (speculative && this.aheadBudget !== undefined) {
          const bytes = arch.lods.reduce((n, level) => n + meshBytes(level.mesh), 0);
          this.aheadBases.set(b.archetype, { bytes, refs: 0 });
          this.aheadBytes += bytes;
        }
      }
      if (speculative && this.aheadBudget !== undefined) {
        const shared = this.aheadBases.get(b.archetype);
        if (shared) shared.refs++;
      }
      const lods = base.map((m) => r.device.shareMesh(m, material.attribs, instances));
      const entry = { archetype: b.archetype, material, instances, lods, count };
      g.batches.push(entry);
      groupFor(material).batches.push(entry);
      g.bytes += b.data.data.byteLength;
    }
    return g;
  }

  private release(key: string): void {
    const g = this.gpu.get(key);
    if (!g) return;
    // The blend: a cell that is drawn (or going out) stays drawn until its going-out is over, then it is deleted.
    const kept = this.fades !== null && !this.aheadGpu.has(key) && this.fades.release(g, this.drawList.includes(g), g.bytes, this.stepNow);
    if (!kept) this.deleteGpu(g);
    this.gpu.delete(key);
    this.gpuChanges++;
    // A cell uploaded ahead of need was never announced as resident.
    const ahead = this.aheadGpu.get(key);
    if (ahead !== undefined) {
      this.aheadGpu.delete(key);
      this.aheadBytes -= ahead;
      if (this.aheadBases.size) for (const b of g.batches) {
        const base = this.aheadBases.get(b.archetype);
        if (base && --base.refs === 0) {
          for (const mesh of this.archetypeMeshes.get(b.archetype)!) this.renderer.device.deleteMesh(mesh);
          this.archetypeMeshes.delete(b.archetype);
          this.aheadBases.delete(b.archetype);
          this.aheadBytes -= base.bytes;
        }
      }
      return;
    }
    this.emitReleased(g.cell);
  }

  private deleteGpu(g: GpuCell): void {
    const d = this.renderer.device;
    for (const m of g.meshes) d.deleteMesh(m.mesh);
    for (const b of g.batches) {
      for (const l of b.lods) d.deleteMesh(l);
      d.deleteInstances(b.instances);
    }
  }

  /** True while a cell comes in or goes out (`fade`): the page keeps drawing frames until it is false. */
  get fading(): boolean {
    return this.fades?.active ?? false;
  }

  /** Over the blend's byte ceiling: the released cells that left first are deleted now. */
  private trimFades(): void {
    if (!this.fades) return;
    const cut = this.fades.trim();
    for (const g of cut) {
      if (this.renderer.shadowReuse) this.shadowChangedAt(g);
      this.deleteGpu(g);
    }
    if (cut.length > 0 && !this.renderer.shadowReuse) this.renderer.invalidateShadows();
  }

  /** Ends every coming-in and going-out at once (after a cut, for a picture that must not wait). */
  finishFades(): void {
    if (!this.fades) return;
    // Kept shadow maps: the places of the cells going out are drawn again too (they may lie outside every drawn cell).
    if (this.renderer.shadowReuse) for (const g of this.fades.outgoing()) this.shadowChangedAt(g);
    for (const g of this.fades.finish()) this.deleteGpu(g);
    this.outView = [];
    this.outShadow = [];
    if (this.renderer.shadowReuse) for (const g of this.drawList) this.shadowChangedAt(g);
    else this.renderer.invalidateShadows();
    this.onActivity();
  }

  /**
   * The blend's part of a step: ends the fades that are over (and deletes the released cells among them), redraws
   * the shadows of what fades and moves the eye of the shadow pass's bands. Returns true when the shadow map of a
   * renderer without kept maps must be drawn again this frame.
   */
  private fadeStep(): boolean {
    const now = this.stepNow;
    let redraw = false;
    if (this.fades) {
      const was = this.fades.active;
      // The shadows of every cell that fades now or ended its fade in this step.
      const touched: GpuCell[] = [...this.fades.incoming(), ...this.fades.outgoing()];
      for (const g of this.fades.update(now)) this.deleteGpu(g);
      if (touched.length > 0) {
        if (this.shadowDither) {
          redraw = true;
          if (this.renderer.shadowReuse) for (const g of touched) this.shadowChangedAt(g);
        } else {
          // A step: only where a cell's shadow switches (half way) or the cell is gone.
          for (const g of touched) {
            const f = this.fades.fadeOf(g, now);
            const sig = f ? `${f.side}${f.t > 0.5 ? 1 : 0}` : 'whole';
            if (sig === g.fadeShadow) continue;
            g.fadeShadow = sig;
            redraw = true;
            if (this.renderer.shadowReuse) this.shadowChangedAt(g);
          }
        }
      }
      if (was && !this.fades.active) redraw = true;
    }
    // The bands of the shadow pass are measured from an eye snapped to a world grid: a shadow changes only in steps.
    const q = this.shadowEyeGridM;
    const e = this.eyeWorld;
    const sx = Math.round(e[0] / q);
    const sy = Math.round(e[1] / q);
    const sz = Math.round(e[2] / q);
    const key = `${sx},${sy},${sz}`;
    const moved = key !== this.shadowEyeKey;
    this.shadowEyeKey = key;
    this.shadowEye = this.toRender([sx * q, sy * q, sz * q]);
    if (moved && !this.renderer.shadowReuse && this.bands.size > 0) {
      // Without kept maps: redrawn when a cell lies in a band, or when the forms a cell draws changed (the eye may
      // have crossed a whole band between two steps).
      for (const g of this.drawList) {
        if (g.batches.length === 0) continue;
        const sig = this.formSignature(g, this.shadowEye);
        if (sig !== g.bandShadow) {
          if (g.bandShadow !== '') redraw = true;
          g.bandShadow = sig;
        }
        if (!redraw && this.cellInBand(g, this.shadowEye)) redraw = true;
      }
    }
    return redraw;
  }

  /** The forms the cell's batches draw in the shadow pass, seen from `eye`, as a string. */
  private formSignature(g: GpuCell, eye: Vec3): string {
    const b = this.box(g);
    const near = distanceToBox(eye, b);
    const far = farthest(eye, b);
    let sig = '';
    for (const batch of g.batches) {
      if (this.shadowTakesBand.get(batch.material) === false) {
        const d = distanceToBox(this.eye, b);
        sig += `l${this.distances.get(batch.archetype)!.findIndex(limit => d <= limit)},`;
      } else sig += `${formsBetween(this.bands.get(batch.archetype)!, near, far).join(' ')},`;
    }
    return sig;
  }

  /** Whether any batch of the cell that takes the band lies across one of its archetype's bands, seen from `eye`. */
  private cellInBand(g: GpuCell, eye: Vec3): boolean {
    const b = this.box(g);
    const near = distanceToBox(eye, b);
    const far = farthest(eye, b);
    for (const batch of g.batches) {
      const bands = this.bands.get(batch.archetype);
      if (bands && inBands(bands, near, far)) return true;
    }
    return false;
  }

  /**
   * Kept shadow maps with the bands (dither or step): a cell is drawn again when the forms its batches draw change or,
   * while it lies in a band, when the snapped eye of the shadow pass moved.
   */
  private bandShadows(): void {
    const eye = this.shadowEye;
    for (const g of this.drawList) {
      if (g.batches.length === 0) continue;
      const b = this.box(g);
      const near = distanceToBox(eye, b);
      const far = farthest(eye, b);
      let sig = '';
      let band = false;
      for (const batch of g.batches) {
        const bands = this.bands.get(batch.archetype)!;
        if (this.shadowTakesBand.get(batch.material) === false) {
          // A shadow program without the band draws the form of the actual eye's distance, as without the option.
          const d = distanceToBox(this.eye, b);
          sig += `l${this.distances.get(batch.archetype)!.findIndex(limit => d <= limit)},`;
          continue;
        }
        sig += `${formsBetween(bands, near, far).join(' ')},`;
        if (inBands(bands, near, far)) band = true;
      }
      if (band) sig += this.shadowEyeKey;
      // The first look after the upload: its place is drawn as it joins the list.
      if (g.bandShadow !== '' && g.bandShadow !== sig) this.shadowChangedAt(g);
      g.bandShadow = sig;
    }
  }

  /** Kept shadow maps: the place of a cell is drawn again in the next frame. */
  private shadowChangedAt(g: GpuCell): void {
    const b = this.box(g);
    this.renderer.invalidateShadowsIn(b.min, b.max);
  }

  /** Kept shadow maps: the cells that left the draw list and those that joined it are drawn again. */
  private shadowsChanged(before: readonly GpuCell[], after: readonly GpuCell[]): void {
    const was = new Set(before);
    const now = new Set(after);
    for (const g of before) if (!now.has(g)) this.shadowChangedAt(g);
    const blend = this.morph ? this.morphProbe() : null;
    for (const g of after) {
      if (was.has(g)) continue;
      this.shadowChangedAt(g);
      if (blend) g.morphing = this.blendState(g, blend);
    }
  }

  /** The viewer of the blend in render space, its up and altitude, or null without one. */
  private morphProbe(): { eye: Vec3; up: Vec3; altitude: number } | null {
    const t = this.manager.viewer();
    if (!t) return null;
    return { eye: this.toRender(t.center), up: this.manager.config.shape.upAt(t.center), altitude: t.altitude ?? 0 };
  }

  /**
   * Whether part of the cell may lie within its level's blend (between `startM` and `endM` of `morphRange`) as seen
   * from the viewer ('blend'): the distance in the blend's metric lies between the distance to the box less its
   * extent along up and the distance to its farthest corner with the altitude added. Otherwise the whole cell lies
   * before the blend ('near', also without a blend) or beyond it ('far').
   */
  private blendState(g: GpuCell, p: { eye: Vec3; up: Vec3; altitude: number }): 'near' | 'blend' | 'far' {
    const w = this.manager.morphRange(g.cell.level);
    if (!w || !(w.endM > w.startM)) return 'near';
    const b = this.box(g);
    let far = 0;
    let along = 0;
    for (let k = 0; k < 8; k++) {
      const x = (k & 1 ? b.max[0] : b.min[0]) - p.eye[0];
      const y = (k & 2 ? b.max[1] : b.min[1]) - p.eye[1];
      const z = (k & 4 ? b.max[2] : b.min[2]) - p.eye[2];
      far = Math.max(far, x * x + y * y + z * z);
      along = Math.max(along, Math.abs(x * p.up[0] + y * p.up[1] + z * p.up[2]));
    }
    const lower = Math.max(0, distanceToBox(p.eye, b) - along);
    const upper = Math.sqrt(far + p.altitude * p.altitude);
    if (lower < w.endM && upper > w.startM) return 'blend';
    return upper <= w.startM ? 'near' : 'far';
  }

  /** Kept shadow maps, after the blend moved on: the cells blending now or when their shadow was drawn are drawn again. */
  private morphShadows(): void {
    const p = this.morphProbe();
    if (!p) return;
    for (const g of this.drawList) {
      // Blending now or when its shadow was drawn, or moved from wholly before the blend to wholly beyond it (or back).
      const now = this.blendState(g, p);
      if (now === 'blend' || now !== g.morphing) this.shadowChangedAt(g);
      g.morphing = now;
    }
  }

  /**
   * Kept shadow maps: a cell whose instances would now be drawn at another level of detail (the eye crossed one of
   * the archetypes' `maxDistanceM`) is drawn again.
   */
  private lodShadows(): void {
    for (const g of this.drawList) {
      if (g.batches.length === 0) continue;
      const d = distanceToBox(this.eye, this.box(g));
      if (d > g.lodLo && d <= g.lodHi) continue;
      let lo = -Infinity;
      let hi = Infinity;
      for (const b of g.batches) {
        for (const limit of this.distances.get(b.archetype)!) {
          if (limit < d) lo = Math.max(lo, limit);
          else hi = Math.min(hi, limit);
        }
      }
      // The first look after the upload: its place is drawn as it joins the list.
      if (!Number.isNaN(g.lodLo)) this.shadowChangedAt(g);
      g.lodLo = lo;
      g.lodHi = hi;
    }
  }

  /** Render-space box of a drawn cell. */
  private box(g: GpuCell): { min: Vec3; max: Vec3 } {
    const ox = g.origin[0] - this.origin[0];
    const oy = g.origin[1] - this.origin[1];
    const oz = g.origin[2] - this.origin[2];
    return {
      min: [ox + g.bounds.min[0], oy + g.bounds.min[1], oz + g.bounds.min[2]],
      max: [ox + g.bounds.max[0], oy + g.bounds.max[1], oz + g.bounds.max[2]],
    };
  }

  private sceneBounds(): { min: Vec3; max: Vec3 } | null {
    const cells = this.fades ? [...this.drawList, ...this.fades.outgoing()] : this.drawList;
    if (cells.length === 0) return null;
    const min: Vec3 = [Infinity, Infinity, Infinity];
    const max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const g of cells) {
      const b = this.box(g);
      for (let i = 0; i < 3; i++) {
        min[i] = Math.min(min[i]!, b.min[i]!);
        max[i] = Math.max(max[i]!, b.max[i]!);
      }
    }
    return { min, max };
  }

  cull(volume: CullVolume, purpose: 'shadow' | 'view'): number {
    let kept = this.drawList.filter((g) => boxInVolume(this.box(g), volume));
    if (purpose === 'view' && this.horizon) {
      // Behind the horizon: the nearest point of the cell's box is farther than its highest point could be seen.
      const h = this.horizon;
      const eye = this.toRender(this.eyeWorld);
      const fromCenter = [this.eyeWorld[0] - h.center[0], this.eyeWorld[1] - h.center[1], this.eyeWorld[2] - h.center[2]] as const;
      const inView = kept.length;
      kept = kept.filter((g) => !horizonHidden(fromCenter, h.radiusM, distanceToBox(eye, this.box(g)), g.maxRadius));
      this.horizonCulled = inView - kept.length;
    }
    if (purpose === 'shadow') this.shadowList = kept;
    else this.viewList = kept;
    if (this.fades) {
      // Cells going out are culled alike (the horizon does not hide them: they are few and leave soon).
      const out: GpuCell[] = [];
      for (const g of this.fades.outgoing()) if (boxInVolume(this.box(g), volume)) out.push(g);
      if (purpose === 'shadow') this.outShadow = out;
      else this.outView = out;
    }
    return purpose === 'view' ? kept.reduce((s, g) => s + g.batches.reduce((t, b) => t + b.count, 0), 0) : 0;
  }

  draw(ctx: DrawContext): void {
    if (this.fadeOptions) {
      this.drawFaded(ctx);
      return;
    }
    const list = ctx.pass === 'shadow' ? this.shadowList : this.viewList;
    if (list.length === 0) return;
    const counting = ctx.pass === 'color' || ctx.pass === 'data';
    if (counting) this.frame = { ...this.frame, drawCalls: 0, triangles: 0, instances: 0 };
    const names = materialDrawOrder(Object.keys(this.materials), this.materialOrder);
    const morph = this.morph ? this.morphFrame() : null;
    let stateSet = false;
    for (const name of names) {
      const material = this.materials[name]!;
      if (!list.some(cell => cell.byMaterial.has(material))) continue;
      const program = material.program(ctx.pass);
      if (!program) continue;
      let used = false;
      const begin = (): void => {
        if (used) return;
        used = true;
        stateSet = materialState(ctx, this.renderer.passDrawState(ctx.pass), material.state[ctx.pass], stateSet);
        ctx.device.use(program);
        if (ctx.pass === 'shadow') program.mat4('u_lightRender', ctx.lightRender);
        else program.int('u_shadowMap', SHADOW_MAP_UNIT);
        for (const u in this.uniforms) program.set(u, this.uniforms[u]!);
        const own = this.materialUniforms[name];
        if (own) for (const u in own) program.set(u, own[u]!);
        const textures = this.textures[name];
        if (textures) {
          let unit = SHADOW_MAP_UNIT + 1;
          for (const sampler in textures) {
            ctx.device.texture(unit, textures[sampler]!);
            program.int(sampler, unit++);
          }
        }
        if (morph) {
          program.set('u_morphEye', { vec4: morph.eye });
          program.vec3('u_morphUp', morph.up[0], morph.up[1], morph.up[2]);
        }
      };
      for (const g of list) {
        const group = g.byMaterial.get(material);
        if (!group) continue;
        const ox = g.origin[0] - this.origin[0];
        const oy = g.origin[1] - this.origin[1];
        const oz = g.origin[2] - this.origin[2];
        const blend = morph ? morph.range(g.cell.level) : null;
        for (const m of group.meshes) {
          begin();
          program.vec3('u_cellOffset', ox, oy, oz);
          program.float('u_cellLevel', g.cell.level);
          if (blend) program.vec2('u_cellMorph', blend[0], blend[1]);
          ctx.device.draw(m.mesh);
          ctx.count(m.mesh.triangles);
          if (counting) {
            this.frame.drawCalls++;
            this.frame.triangles += m.mesh.triangles;
          }
        }
        let dist = -1;
        for (const b of group.batches) {
          if (dist < 0) dist = distanceToBox(this.eye, this.box(g));
          const lod = this.distances.get(b.archetype)!.findIndex(limit => dist <= limit);
          if (lod < 0) continue;
          begin();
          program.vec3('u_cellOffset', ox, oy, oz);
          program.float('u_cellLevel', g.cell.level);
          if (blend) program.vec2('u_cellMorph', blend[0], blend[1]);
          const mesh = b.lods[this.instanceLevel(b.archetype, lod, ctx.pass)]!;
          ctx.device.draw(mesh);
          ctx.count(mesh.triangles * mesh.instances);
          if (counting) {
            this.frame.drawCalls++;
            this.frame.triangles += mesh.triangles * mesh.instances;
            this.frame.instances += mesh.instances;
          }
        }
      }
    }
  }

  /** Whether a program takes the fade of its cell (`u_whFade`) and the bands (`u_whFadeBand`). */
  private takesOf(program: object): { fade: boolean; band: boolean } {
    let t = this.takes.get(program);
    if (!t) {
      const p = program as { loc?: (name: string) => unknown };
      t = typeof p.loc === 'function' ? { fade: p.loc('u_whFade') !== null, band: p.loc('u_whFadeBand') !== null } : { fade: false, band: false };
      this.takes.set(program, t);
    }
    return t;
  }

  /**
   * `draw` with the `fade` option: as without it for materials that take no fade; for the others every draw gets the
   * fade of its cell, a batch whose distances meet its archetype's bands draws every form whose span it meets, each
   * with its ramps, and the cells going out are drawn after the list.
   */
  private drawFaded(ctx: DrawContext): void {
    const shadow = ctx.pass === 'shadow';
    const list = shadow ? this.shadowList : this.viewList;
    const out = shadow ? this.outShadow : this.outView;
    const counting = ctx.pass === 'color' || ctx.pass === 'data';
    if (counting) this.frame = { ...this.frame, drawCalls: 0, triangles: 0, instances: 0 };
    if (ctx.pass === 'color') this.fadeFrame = { bandBatches: 0, bandDraws: 0, outgoingDraws: 0, fadingDraws: 0 };
    if (list.length === 0 && out.length === 0) return;
    const names = materialDrawOrder(Object.keys(this.materials), this.materialOrder);
    const morph = this.morph ? this.morphFrame() : null;
    const now = this.stepNow;
    // A step in the shadow pass: the fade switches half way and every copy in a band shows one form, the one of the
    // band's middle (the fixed threshold 0.5 in place of the pattern), so outside the bands the shadow has the form
    // the colour shows. The shadow pass measures from the snapped eye: its shadows change in steps of the grid.
    const step = shadow && !this.shadowDither;
    const eye = shadow ? this.shadowEye : this.eye;
    const book = this.fades;
    const none = [0, 0, 0, 0] as const;
    let stateSet = false;
    // `pick`: 'all' draws everything of the material (as without `fadingMaterials`); 'plain' only what does not fade
    // in this frame, 'fading' only what does, with the material `drawn` (a material of `fadingMaterials`). `bandForms`:
    // the batches choose their forms by the bands (from this pass's eye), as a program that takes the band does; the
    // plain program follows its fading program in this, so both draw a batch in the same form.
    const drawMaterial = (name: string, material: Material, drawn: Material, program: Program, pick: 'all' | 'plain' | 'fading', bandForms: boolean): void => {
      const takes = this.takesOf(program);
      if (shadow && pick !== 'fading') this.shadowTakesBand.set(material, bandForms);
      let used = false;
      const begin = (): void => {
        if (used) return;
        used = true;
        stateSet = materialState(ctx, this.renderer.passDrawState(ctx.pass), drawn.state[ctx.pass], stateSet);
        ctx.device.use(program);
        if (ctx.pass === 'shadow') program.mat4('u_lightRender', ctx.lightRender);
        else program.int('u_shadowMap', SHADOW_MAP_UNIT);
        for (const u in this.uniforms) program.set(u, this.uniforms[u]!);
        const own = this.materialUniforms[name];
        if (own) for (const u in own) program.set(u, own[u]!);
        const textures = this.textures[name];
        if (textures) {
          let unit = SHADOW_MAP_UNIT + 1;
          for (const sampler in textures) {
            ctx.device.texture(unit, textures[sampler]!);
            program.int(sampler, unit++);
          }
        }
        if (morph) {
          program.set('u_morphEye', { vec4: morph.eye });
          program.vec3('u_morphUp', morph.up[0], morph.up[1], morph.up[2]);
        }
        if (takes.band) program.vec3('u_whFadeEye', eye[0], eye[1], eye[2]);
      };
      const drawCell = (g: GpuCell, leaving: boolean): void => {
        const group = g.byMaterial.get(material);
        if (!group) return;
        // A cell going out keeps only what can fade.
        if (leaving && !takes.fade) return;
        // With two materials: whether the whole cell fades (coming in or going out), and whether a batch fades (the
        // cell does, or the batch lies across a band of its archetype, seen from this pass's eye).
        const cellFades = pick === 'all' ? false : leaving || (book !== null && book.fadeOf(g, now) !== null);
        if (pick === 'plain' && leaving) return;
        let pickNear = -1;
        let pickFar = -1;
        const batchFades = (archetype: string): boolean => {
          if (cellFades) return true;
          const bands = this.bands.get(archetype);
          if (!bands) return false;
          if (pickNear < 0) {
            const box = this.box(g);
            pickNear = distanceToBox(eye, box);
            pickFar = farthest(eye, box);
          }
          return inBands(bands, pickNear, pickFar);
        };
        const ox = g.origin[0] - this.origin[0];
        const oy = g.origin[1] - this.origin[1];
        const oz = g.origin[2] - this.origin[2];
        const blend = morph ? morph.range(g.cell.level) : null;
        const f = takes.fade && book ? book.fadeOf(g, now) : null;
        const cellUniforms = (): void => {
          program.vec3('u_cellOffset', ox, oy, oz);
          program.float('u_cellLevel', g.cell.level);
          if (blend) program.vec2('u_cellMorph', blend[0], blend[1]);
          if (takes.fade) program.set('u_whFade', { vec4: f ? ditherFadeUniform(f.t, f.side, step) : none });
        };
        const drew = (mesh: Mesh, instanced: boolean): void => {
          ctx.device.draw(mesh);
          const tris = instanced ? mesh.triangles * mesh.instances : mesh.triangles;
          ctx.count(tris);
          if (counting) {
            this.frame.drawCalls++;
            this.frame.triangles += tris;
            if (instanced) this.frame.instances += mesh.instances;
          }
          if (leaving && ctx.pass === 'color') this.fadeFrame.outgoingDraws++;
          if (pick === 'fading' && ctx.pass === 'color') this.fadeFrame.fadingDraws++;
        };
        for (const m of group.meshes) {
          if (pick !== 'all' && cellFades !== (pick === 'fading')) continue;
          begin();
          cellUniforms();
          if (takes.band) program.set('u_whFadeBand', { vec4: none });
          drew(m.mesh, false);
        }
        let near = -1;
        let far = -1;
        for (const b of group.batches) {
          if (pick !== 'all' && batchFades(b.archetype) !== (pick === 'fading')) continue;
          if (bandForms) {
            if (near < 0) {
              const box = this.box(g);
              near = distanceToBox(eye, box);
              far = farthest(eye, box);
            }
            const bands = this.bands.get(b.archetype)!;
            let n = 0;
            for (const k of formsBetween(bands, near, far)) {
              begin();
              cellUniforms();
              if (takes.band) program.set('u_whFadeBand', { vec4: bands[k]!.band });
              drew(b.lods[this.instanceLevel(b.archetype, k, ctx.pass)]!, true);
              n++;
            }
            if (ctx.pass === 'color' && inBands(bands, near, far)) {
              this.fadeFrame.bandBatches++;
              this.fadeFrame.bandDraws += Math.max(0, n - 1);
            }
            continue;
          }
          // Without the band the form is chosen as without the option: from the actual eye, in every pass.
          const dist = distanceToBox(this.eye, this.box(g));
          const lod = this.distances.get(b.archetype)!.findIndex(limit => dist <= limit);
          if (lod < 0) continue;
          begin();
          cellUniforms();
          if (takes.band) program.set('u_whFadeBand', { vec4: none });
          drew(b.lods[this.instanceLevel(b.archetype, lod, ctx.pass)]!, true);
        }
      };
      for (const g of list) drawCell(g, false);
      for (const g of out) drawCell(g, true);
      // The program may be shared with layers or worlds drawn without the blend: it is left neutral.
      if (used) {
        if (takes.fade) program.set('u_whFade', { vec4: none });
        if (takes.band) program.set('u_whFadeBand', { vec4: none });
      }
    };
    for (const name of names) {
      const material = this.materials[name]!;
      const usesMaterial = (cell: GpuCell) => cell.byMaterial.has(material);
      if (!list.some(usesMaterial) && !out.some(usesMaterial)) continue;
      const program = material.program(ctx.pass);
      if (!program) continue;
      const second = this.fadingMaterials?.[name];
      const fadingProgram = second ? second.program(ctx.pass) : null;
      if (!second || !fadingProgram) {
        drawMaterial(name, material, material, program, 'all', this.takesOf(program).band);
        continue;
      }
      const bandForms = this.takesOf(fadingProgram).band || this.takesOf(program).band;
      drawMaterial(name, material, material, program, 'plain', bandForms);
      drawMaterial(name, material, second, fadingProgram, 'fading', bandForms);
    }
  }

  /** The colour pass's fade numbers for `stats` (the count of the fading materials only when there are some). */
  private fadeStats(): { bandBatches: number; bandDraws: number; outgoingDraws: number; fadingDraws?: number } {
    const f = this.fadeFrame;
    const base = { bandBatches: f.bandBatches, bandDraws: f.bandDraws, outgoingDraws: f.outgoingDraws };
    return this.fadingMaterials ? { ...base, fadingDraws: f.fadingDraws } : base;
  }

  /** Releases every GPU resource, aborts jobs and detaches from the renderer. */
  dispose(): void {
    this.undo();
    for (const a of this.running.values()) a.abort();
    this.running.clear();
    this.cancelWake();
    if (this.fades) for (const g of this.fades.finish()) this.deleteGpu(g);
    for (const k of [...this.gpu.keys()]) this.release(k);
    if (this.fades) for (const g of this.fades.finish()) this.deleteGpu(g);
    for (const lods of this.archetypeMeshes.values()) for (const m of lods) this.renderer.device.deleteMesh(m);
    this.archetypeMeshes.clear();
    this.cpu.clear();
    this.renderer.remove(this);
  }
}

/**
 * Sets a material's draw state at its turn in a layer that draws several: its own fields on the pass's base state
 * (`Renderer.passDrawState`), so it does not inherit what a material before it changed. A material without a state of its own
 * gets the base, but only after a material before it in this layer set one (the renderer set the base before the
 * layer). Returns whether the device now holds a material's state rather than the base.
 */
function materialState(ctx: DrawContext, base: Readonly<Required<DrawState>>, own: DrawState | undefined, setBefore: boolean): boolean {
  if (own) {
    const full: DrawState = { ...base, ...own };
    // `cull` wins over `cullBack`: a material that names only `cullBack` must not get the base's `cull`.
    if (own.cull === undefined && own.cullBack !== undefined) full.cull = own.cullBack ? 'back' : 'none';
    ctx.device.setState(full);
    return true;
  }
  // Once the base is back, the device holds it: the next material without a state needs nothing.
  if (setBefore) ctx.device.setState(base);
  return false;
}

/**
 * The order in which a `StreamedWorld` draws its materials: by `order[name]` (0 for a name it lacks), lower first, and
 * equal values by name in the order of `Array.prototype.sort` on strings (UTF-16 code units). Without an order this is
 * `[...names].sort()`. Pure; returns a new array.
 */
export function materialDrawOrder(names: readonly string[], order?: Readonly<Record<string, number>> | null): string[] {
  const sorted = [...names].sort();
  if (!order) return sorted;
  const of = (n: string): number => (Object.hasOwn(order, n) ? order[n]! : 0);
  // Array.prototype.sort is stable: equal orders keep the name order of `sorted`.
  return sorted.sort((a, b) => of(a) - of(b));
}

/** Tickets for a viewer: one at the eye, and one at the predicted point ahead when it moves (design: `predict`). */
export function viewTickets(eye: WorldPos, altitude: number, forward: readonly [number, number], velocity: readonly [number, number] = [0, 0], lookAheadS = 2): Ticket[] {
  const t: Ticket[] = [{ id: 'camera', kind: 'camera', center: eye, altitude: Math.max(0, altitude), base: 0, dir: forward }];
  const speed = Math.sqrt(velocity[0] * velocity[0] + velocity[1] * velocity[1]);
  if (speed > 0.5) {
    t.push({ id: 'predict', kind: 'predict', center: [eye[0] + velocity[0] * lookAheadS, eye[1], eye[2] + velocity[1] * lookAheadS], altitude: Math.max(0, altitude), base: 1, dir: velocity });
  }
  return t;
}

/**
 * Tickets for a viewer on any world shape: as `viewTickets`, with the directions as world vectors and, for selection
 * by screen-space error, the pixels one radian covers on the viewer's screen (`pixelsPerRadian` of world).
 */
export function viewerTickets(o: {
  eye: WorldPos;
  /** Height of the eye above the surface under it. */
  altitude: number;
  forward: readonly [number, number, number];
  velocity?: readonly [number, number, number];
  lookAheadS?: number;
  pixelsPerRadian?: number;
}): Ticket[] {
  const altitude = Math.max(0, o.altitude);
  const px = o.pixelsPerRadian !== undefined ? { pixelsPerRadian: o.pixelsPerRadian } : {};
  const t: Ticket[] = [{ id: 'camera', kind: 'camera', center: o.eye, altitude, base: 0, dir: o.forward, ...px }];
  const v = o.velocity ?? [0, 0, 0];
  const look = o.lookAheadS ?? 2;
  if (Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]) > 0.5) {
    t.push({ id: 'predict', kind: 'predict', center: [o.eye[0] + v[0] * look, o.eye[1] + v[1] * look, o.eye[2] + v[2] * look], altitude, base: 1, dir: v, ...px });
  }
  return t;
}

/** A coming pose of the viewer, for `preloadTickets`. */
export interface PreloadPose {
  /** World position of the eye. */
  eye: WorldPos;
  /** Height of the eye above the surface under it (as for `viewerTickets`). */
  altitude: number;
  /** View direction in world space; cells in front of it are fetched first. Optional. */
  forward?: readonly [number, number, number];
  /** Pixels one radian covers on the viewer's screen at that pose (selection by screen-space error). */
  pixelsPerRadian?: number;
}

/**
 * Tickets that load what a viewer will need at coming poses (a camera path sampled ahead) without changing what is
 * drawn now: one `preload` ticket per pose, `kind` 'travel', base 0 (the rings of the viewer itself), with stable ids
 * `<prefix>-000`, `<prefix>-001`, … in the order of the poses. Hand them to `StreamedWorld.setTickets` together with
 * the viewer's own tickets and wait for `StreamedWorld.preloaded`. With selection by screen-space error the cells
 * they alone ask for stay on the CPU until the viewer arrives; with `splitLevel` selection a preload ticket counts as
 * any ticket (its cells are drawn and `settled` waits for them).
 */
export function preloadTickets(poses: readonly PreloadPose[], prefix = 'preload'): Ticket[] {
  const width = Math.max(3, String(Math.max(0, poses.length - 1)).length);
  return poses.map((p, i) => ({
    id: `${prefix}-${String(i).padStart(width, '0')}`,
    kind: 'travel',
    center: [p.eye[0], p.eye[1], p.eye[2]],
    altitude: Math.max(0, p.altitude),
    base: 0,
    preload: true,
    ...(p.forward ? { dir: [p.forward[0], p.forward[1], p.forward[2]] as const } : {}),
    ...(p.pixelsPerRadian !== undefined ? { pixelsPerRadian: p.pixelsPerRadian } : {}),
  }));
}

/** Distance from a point to the farthest corner of a box. */
function farthest(p: Vec3, b: { min: Vec3; max: Vec3 }): number {
  const dx = Math.max(Math.abs(p[0] - b.min[0]), Math.abs(p[0] - b.max[0]));
  const dy = Math.max(Math.abs(p[1] - b.min[1]), Math.abs(p[1] - b.max[1]));
  const dz = Math.max(Math.abs(p[2] - b.min[2]), Math.abs(p[2] - b.max[2]));
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}
