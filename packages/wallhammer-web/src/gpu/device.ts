// The device: everything the modules above gpu may ask of the graphics card, without touching WebGL themselves.
// Draw state is cached, so setting the same state twice costs nothing.
//
// Depth. The device owns the depth convention of whatever target is bound, so nothing above it handles a depth mode
// (`DepthMode`, chosen once with `setDepthMode`):
// - A depth target (shadow map) always holds standard depth: 0 nearest, 1 farthest, clip z from −w to +w.
// - The main target in the standard mode is the canvas with its own depth buffer, exactly as without depth modes.
// - In the reversed and logarithmic modes the main target is an offscreen multisampled target with a 32-bit float
//   depth buffer (a canvas cannot have one); `present` copies it to the canvas. Reversed: clip z from 0 to w (`EXT_clip_control`), 1 nearest,
//   0 farthest, so the device clears depth to 0, turns `'less'` into "greater" and flips the sign of the polygon offset.
//   Logarithmic: standard convention, but programs write their own depth, which takes the pipeline's polygon offset
//   out of play; the device hands the offset to the program instead (`Program.depthBias`).
// `DrawState` keeps one meaning in every mode: `'less'` passes what is nearer, a positive polygon offset pushes away.
// Samples (`setMainSamples`): with 2 samples the standard mode draws into the offscreen target too (standard depth
// convention, 32-bit float depth), as a canvas cannot be asked for a sample count. `setReadableDepth(true)` does the
// same with the samples it has, so `sceneDepth` can read the depth in the standard mode. `setSceneFormat` draws
// offscreen too and chooses the colour format of the target: `'rgba16f'` keeps colours above 1 for a pass after the
// scene (bloom of render), handed to `present` as a `PresentPass`.

import type { Disposer } from '../base/dispose.ts';
import { texelBytes } from '../base/data.ts';
import type { InstanceData, MeshData, ScalarType, TextureData, TextureFormat, TextureSampling, VertexLayout } from '../base/data.ts';
import type { BlendFactor, BlendSpec, CullMode, DrawState, Uniforms } from '../base/material.ts';
import type { DepthMode, DepthProjection } from '../base/view.ts';
import { TEXTURE_UNITS } from '../base/texture-units.ts';
import type { GL, GpuBuffer, MainSamples, Mesh, ProgramFault, SourceStretch, Texture } from './gl.ts';
import { Program, bindAttribs, createBuffer, createTexture, drawMesh, forgetContextExtensions, rendererName, tryCreateTexture } from './gl.ts';
import type { AttribSpec } from './gl.ts';
import type { DisplayGrade } from '../core/display-grade.ts';

/** A per-instance buffer shared by several meshes; culling rewrites its start. */
export interface InstanceBuffer {
  readonly buffer: GpuBuffer;
  readonly layout: VertexLayout;
  /** Floats in the buffer. */
  readonly floats: number;
}

/**
 * Bytes of GPU memory the device has allocated and not yet deleted, by kind. `buffers`: vertex, index, instance and
 * uniform buffers. `textures`: uploaded and baked textures (mipmaps included). `targets`: depth and colour render targets.
 * The canvas's own drawing buffer is not counted (the browser owns it).
 */
export interface GpuMemory {
  buffers: number;
  textures: number;
  targets: number;
  total: number;
}

type MemoryKind = 'buffers' | 'textures' | 'targets';

/** One input of a bake, bound to the unit of its position in the list. */
export interface BakeInput {
  sampler: string;
  texture: TextureData;
}

/** Line maps of expanded sources a device keeps for programs not made yet (`Device.noteSourceOrigins`). */
const SOURCE_ORIGINS_KEPT = 256;

/** Full-screen triangle without vertex data, built from `gl_VertexID`. */
export const FULLSCREEN_VS = /* glsl */ `#version 300 es
void main() {
  // One triangle across the whole target.
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

/** A uniform block shared by all programs at a fixed binding point. */
export interface UniformBlock {
  readonly floats: number;
  update(data: Float32Array): void;
}

/** Depth-only render target with a comparison sampler, for shadow maps. */
export interface DepthTarget {
  readonly size: number;
  readonly texture: Texture;
}

interface DepthTargetImpl extends DepthTarget {
  fbo: WebGLFramebuffer;
  repeat: boolean;
}

/**
 * What a colour target stores per texel. `'rgba16f'` holds values outside 0–1 with about three decimal digits.
 * `'rg11b10f'` holds colours from 0 up in half the memory (32 bits, no alpha, nothing negative) with about two digits:
 * steps of 1/128 (blue 1/64) between 0.5 and 1, finer the darker the colour.
 */
export type ColorTargetFormat = 'rgba8' | 'rgba16f' | 'rg11b10f';

/**
 * Colour render target: textures of one size and format that a program draws into again and again (`Device.fill`),
 * for a table a layer keeps up to date on the graphics card. The textures are read with linear filtering and
 * clamped coordinates.
 */
export interface ColorTarget {
  readonly width: number;
  readonly height: number;
  readonly format: ColorTargetFormat;
  /** One texture per output of the fragment shader, in order. Read them when they are used: a restore replaces them. */
  readonly textures: readonly Texture[];
}

interface ColorTargetImpl extends ColorTarget {
  fbo: WebGLFramebuffer;
  textures: Texture[];
  /** False when its owner makes it again after a restore (`ColorTargetOptions.restore`). */
  restore: boolean;
}

/** Options of `Device.colorTarget`. */
export interface ColorTargetOptions {
  /**
   * False: a context restore does not make the target again; it is left without framebuffer and textures (its
   * `textures` entries are null) for its owner, who deletes it and makes a new one (`onRestored`). Saves allocating
   * a target that is thrown away at once. Default true.
   */
  restore?: boolean;
}

/** What a volume target stores per texel: one channel or four, 8 bits each, read as 0–1. */
export type VolumeFormat = 'r8' | 'rgba8';

/**
 * A 3D texture that programs draw into one layer (one z slice) at a time (`Device.fillLayer`), for a table in space
 * kept on the graphics card (a tileable noise volume). Read as a `sampler3D` (declare it `highp`): linear filtering,
 * coordinates wrap around in all three axes. Bind it with `Device.volumeTexture`.
 */
export interface VolumeTarget {
  readonly kind: 'volume';
  readonly width: number;
  readonly height: number;
  readonly depth: number;
  readonly format: VolumeFormat;
  /** The 3D texture. Read it when it is used: a restore after a context loss replaces it (empty). */
  readonly texture: Texture;
}

/**
 * A cube map that programs draw into one face at a time (`Device.fillLayer`, faces in the order +x, −x, +y, −y, +z,
 * −z), for a table over all directions (a field over a sphere). Read as a `samplerCube`: linear filtering, and the
 * faces are filtered across their edges (always so in WebGL2), so a field drawn by direction has no seam. Bind it with
 * `Device.cubeTexture`.
 */
export interface CubeTarget {
  readonly kind: 'cube';
  /** Edge of one face in texels. */
  readonly size: number;
  readonly format: ColorTargetFormat;
  /** The cube map texture. Read it when it is used: a restore after a context loss replaces it (empty). */
  readonly texture: Texture;
}

interface LayeredImpl {
  fbo: WebGLFramebuffer | null;
  texture: Texture;
}
type VolumeTargetImpl = VolumeTarget & LayeredImpl;
type CubeTargetImpl = CubeTarget & LayeredImpl;

/** How a mesh was made, kept (with `retainUploads`) so it can be made again after a context loss. */
interface MeshRecipe {
  /** The data of an uploaded mesh, or the mesh whose buffers a shared mesh draws. */
  data: MeshData | null;
  base: Mesh | null;
  locations: Readonly<Record<string, number>>;
  instances: InstanceBuffer | undefined;
  /** Bytes written into the vertex buffer since the upload, by offset (the last write at an offset counts). */
  patches: Map<number, Uint8Array> | null;
}

/** A bake that can be run again: the textures it stands behind and the call that makes them. */
interface BakeRecipe {
  keys: Texture[];
  alive: number;
  run: () => WebGLTexture[];
}

/** The `WEBGL_lose_context` extension object. */
interface LoseContext {
  loseContext(): void;
  restoreContext(): void;
}

/** The `EXT_clip_control` extension object (typed here: not every DOM library version knows it). */
interface ClipControl {
  readonly LOWER_LEFT_EXT: number;
  readonly NEGATIVE_ONE_TO_ONE_EXT: number;
  readonly ZERO_TO_ONE_EXT: number;
  clipControlEXT(origin: number, depth: number): void;
}

/**
 * The offscreen main target of the reversed and logarithmic depth modes: a multisampled colour and depth buffer to
 * draw into, and a plain texture the samples are resolved to before the copy to the canvas.
 */
interface SceneTarget {
  fbo: WebGLFramebuffer;
  color: WebGLRenderbuffer;
  depth: WebGLRenderbuffer;
  resolveFbo: WebGLFramebuffer;
  resolved: Texture;
  width: number;
  height: number;
  /** Colour format of the samples and of `resolved`. */
  format: SceneFormat;
  /** Samples per pixel of `color` and `depth`. */
  samples: number;
  /** One depth value per pixel, made on the first `sceneDepth` call. */
  depthCopy: { texture: Texture; fbo: WebGLFramebuffer } | null;
  /** The picture between two present passes in `RGBA8`, made on the first frame that has both. */
  between: { texture: Texture; fbo: WebGLFramebuffer } | null;
}

/** Why `makeScene` failed when the context hands out no objects (lost): no other format is tried then. */
const NO_OBJECTS = 'Cannot create the offscreen main target';

/** Copies the resolved main target to the canvas, pixel for pixel. */
const PRESENT_FS = /* glsl */ `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D u_src;
out vec4 o_color;
void main() {
  o_color = vec4(texelFetch(u_src, ivec2(gl_FragCoord.xy), 0).rgb, 1.0);
}`;

// The grade of the finished picture (`Device.grade`): its type, default and CPU twin live in core.
export { DEFAULT_DISPLAY_GRADE } from '../core/display-grade.ts';
export type { DisplayGrade } from '../core/display-grade.ts';

/**
 * The uniforms of a `DisplayGrade` in a program that copies the main target to the canvas (`PRESENT_GRADE_FS`, or the
 * program of a `PresentPass`); `present` sets them while `Device.grade` is set.
 */
export const GRADE_UNIFORMS_GLSL = /* glsl */ `uniform vec4 u_gradeLift;  // rgb lift, w exposure
uniform vec4 u_gradeGamma; // rgb 1 / gamma, w saturation
uniform vec4 u_gradeGain;  // rgb gain, w contrast
`;

/** The grade after the exposure, on `vec3 c` (statements; the result still to clamp to 0–1). */
export const GRADE_GLSL = /* glsl */ `  c = (c + u_gradeLift.rgb * (1.0 - c)) * u_gradeGain.rgb;
  c = pow(max(c, 0.0), u_gradeGamma.rgb);
  c = mix(vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))), c, u_gradeGamma.w);
  c = (c - 0.5) * u_gradeGain.w + 0.5;
`;

/** The same copy with a `DisplayGrade`. */
const PRESENT_GRADE_FS = /* glsl */ `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D u_src;
${GRADE_UNIFORMS_GLSL}out vec4 o_color;
void main() {
  vec3 c = texelFetch(u_src, ivec2(gl_FragCoord.xy), 0).rgb * u_gradeLift.w;
${GRADE_GLSL}  o_color = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;

/** Time a stretch of work takes on the graphics card (`Device.gpuTimer`). */
export interface GpuTimer {
  /** Starts the stretch (skipped while all queries wait for results). */
  begin(): void;
  /** Ends the stretch begun last. */
  end(): void;
  /** Milliseconds of the latest stretch whose result has come in, or null before the first (and after a restore). */
  readonly ms: number | null;
  /** Deletes the timer's queries; the timer does nothing afterwards. */
  dispose(): void;
}

/** The `EXT_disjoint_timer_query_webgl2` extension object (typed here: not every DOM library version knows it). */
interface TimerQueryExt {
  readonly TIME_ELAPSED_EXT: number;
  readonly GPU_DISJOINT_EXT: number;
}

/** A `GpuTimer` over a small ring of queries, read when their results are in. */
class QueryTimer implements GpuTimer {
  ms: number | null = null;
  private free: WebGLQuery[] = [];
  private readonly waiting: WebGLQuery[] = [];
  private running: WebGLQuery | null = null;
  private readonly gl: GL;
  private ext: TimerQueryExt | null;
  /** Unregisters `reset` from the device's restore (set by `Device.gpuTimer`). */
  unlisten: () => void = () => {};
  constructor(gl: GL, ext: TimerQueryExt) {
    this.gl = gl;
    this.ext = ext;
  }

  begin(): void {
    const gl = this.gl;
    const ext = this.ext;
    if (!ext || this.running || gl.isContextLost()) return;
    // Results in order of their stretches; a stretch during which the GPU was disjoint is dropped.
    while (this.waiting.length > 0 && gl.getQueryParameter(this.waiting[0]!, gl.QUERY_RESULT_AVAILABLE)) {
      const q = this.waiting.shift()!;
      const ns = gl.getQueryParameter(q, gl.QUERY_RESULT) as number;
      if (!gl.getParameter(ext.GPU_DISJOINT_EXT)) this.ms = ns / 1e6;
      this.free.push(q);
    }
    let q = this.free.pop() ?? null;
    if (!q && this.waiting.length < 4) q = gl.createQuery();
    if (!q) return;
    gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
    this.running = q;
  }

  end(): void {
    if (!this.running || !this.ext) return;
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    this.waiting.push(this.running);
    this.running = null;
  }

  /**
   * After a context loss: the queries are gone with the old context, its reading no longer applies, and the extension
   * is asked for again in the fresh one (null where it lacks it: the timer then does nothing).
   */
  reset(): void {
    this.free = [];
    this.waiting.length = 0;
    this.running = null;
    this.ms = null;
    // Asked every time, also after a restore that lacked it: a later restore may have it again.
    this.ext = this.gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerQueryExt | null;
  }

  dispose(): void {
    const gl = this.gl;
    if (this.running && this.ext && !gl.isContextLost()) gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    for (const q of [...this.free, ...this.waiting, ...(this.running ? [this.running] : [])]) gl.deleteQuery(q);
    this.free = [];
    this.waiting.length = 0;
    this.running = null;
    this.ext = null;
    this.unlisten();
  }
}

/** Colour format of the offscreen main target (`Device.setSceneFormat`). */
export type SceneFormat = ColorTargetFormat;

/**
 * A copy of the main target to the canvas that adds something of its own (`Device.present`), such as bloom. Its
 * fragment shader reads the resolved main target from `u_src` on unit 0 at `gl_FragCoord` and writes the colour to
 * show, clamped to 0–1; with `graded` it also declares `GRADE_UNIFORMS_GLSL` and applies the exposure and
 * `GRADE_GLSL`, whose uniforms the device sets. As the second pass of a frame (`present(pass, after)`) it reads the
 * picture the first one made, already graded and clamped, and is asked for its program without the grade.
 */
export interface PresentPass {
  /** The renderer supplies its current projection before presenting a colour frame, null without scene bounds.
   * The projection is borrowed for this frame only. A direct caller of Device.present supplies it itself if needed. */
  setProjection?(projection: Readonly<DepthProjection> | null): void;
  /** The program, with the grade (`graded`) or without. Make it once and hand out the same one every frame. */
  program(graded: boolean): Program;
  /**
   * Binds the pass's own textures (units 1 and up) and sets its uniforms, with `program` in use. It may call
   * `Device.sceneDepth()` for the depth of the frame; it draws nothing itself.
   */
  bind(program: Program): void;
  /** Called after the draw, to unbind what `bind` bound. */
  done(): void;
  /**
   * Optional. Frees what the pass made. `Engine.dispose` calls it for the pass made by `RendererOptions.present`; one
   * handed over later (`Renderer.setPresentPass`) stays its maker's to dispose.
   */
  dispose?(): void;
}

/** Samples per pixel of the offscreen main target (what a canvas with antialiasing usually has). */
const SCENE_SAMPLES = 4;

/** A unit's binding the device did not follow (after a context was made again). */
const UNKNOWN_BINDING: unique symbol = Symbol('unknown binding');

export class Device {
  private readonly gl: GL;
  readonly name: string;
  private emptyVao: WebGLVertexArrayObject;
  private readonly state: Required<Omit<DrawState, 'cullBack' | 'cull'>> & { cull: CullMode } = {
    depthTest: false,
    depthFunc: 'less',
    depthWrite: true,
    cull: 'none',
    blend: null,
    alphaToCoverage: false,
    polygonOffset: null,
  };
  /** The face `gl.cullFace` names now; it is switched only when a draw culls the other one. */
  private cullSide: 'back' | 'front' = 'back';

  private depth: DepthMode = 'standard';
  /** Samples of the offscreen main target, and whether the standard mode draws offscreen too (`setMainSamples`). */
  private sceneSamples = SCENE_SAMPLES;
  private standardOffscreen = false;
  /** The standard mode draws offscreen so its depth can be read (`setReadableDepth`). */
  private readableDepth = false;
  /** The colour format asked for with `setSceneFormat`, or null: no call, the main target as before. */
  private sceneFormatWanted: SceneFormat | null = null;
  /** True between `resolveScene` and `present`: the samples of this frame are resolved already. */
  private sceneResolved = false;
  private clip: ClipControl | null = null;
  private scene: SceneTarget | null = null;
  private presentProgram: Program | null = null;
  private gradeProgram: Program | null = null;
  /**
   * A grade of the finished picture (`DisplayGrade`), or null for none. Applied in `present`, so only where the main
   * target is offscreen: the reversed and logarithmic depth modes, a readable depth, two samples. Change it or its
   * values at any time.
   */
  get grade(): DisplayGrade | null { return this.displayGrade; }
  set grade(value: DisplayGrade | null) {
    this.displayGrade = value;
    if (this.shareShaderStages && value && this.offscreen()) this.gradeProgram ??= this.program('present (graded)', FULLSCREEN_VS, PRESENT_GRADE_FS);
  }
  private displayGrade: DisplayGrade | null = null;
  /** Depth convention of the bound target: true = 1 nearest, 0 farthest (the main target in the reversed mode). */
  private reversedNow = false;
  /** True while the bound program applies the polygon offset itself (the main target in the logarithmic mode). */
  private biasInProgram = false;
  /** The program in use, as far as the device knows (null after code that uses a program behind its back). */
  private current: Program | null = null;
  /** The framebuffer `target` bound last (null: the canvas), so a bake in the middle of a pass can put it back. */
  private boundFbo: WebGLFramebuffer | null = null;
  /** Sampler uniforms with a fixed texture unit (`fixSampler`) and the programs that already have them set. */
  private readonly fixedSamplers: Record<string, number> = {};
  private hasFixedSamplers = false;
  private samplersSet = new WeakSet<Program>();

  /**
   * Context loss (see `contextRestored`). Off by default. When on, the device keeps what every mesh, instance buffer
   * and texture was made from (references to the caller's arrays, not copies; for a bake its inputs) and makes all of
   * them again, in place, in the fresh context: holders of a `Mesh`, `InstanceBuffer` or `Texture` notice nothing.
   * The price is memory: uploaded data stays reachable for as long as its GPU object lives. Set it before anything
   * is uploaded; what was uploaded before is not kept.
   */
  retainUploads = false;
  private readonly programs: Program[] = [];
  /** Line maps of the sources expanded last (`noteSourceOrigins`), by their text, the oldest dropped first. */
  private readonly sourceOrigins = new Map<string, readonly SourceStretch[]>();
  private readonly blocks: (() => void)[] = [];
  private readonly depthTargets = new Set<DepthTargetImpl>();
  private readonly colorTargets = new Set<ColorTargetImpl>();
  private readonly layeredTargets = new Set<VolumeTargetImpl | CubeTargetImpl>();
  private readonly meshRecipes = new Map<Mesh, MeshRecipe>();
  /** The vertex arrays of the meshes made (`createMesh`, `shareMesh`) and not deleted, for `dispose`. */
  private readonly vaos = new Set<WebGLVertexArrayObject>();
  private disposed = false;
  /** Vertex buffer → the mesh that owns it, for `writeBuffer`. */
  private readonly vertexOwner = new Map<GpuBuffer, Mesh>();
  private readonly instanceRecipes = new Map<InstanceBuffer, InstanceData>();
  /** RGBA8 textures eligible for partial uploads, keyed by their stable handles. */
  private readonly rgba8Atlases = new WeakMap<Texture, { width: number; height: number; retained?: Uint8Array }>();
  /** The handle a caller holds → how to make the texture again (not for baked ones, see `bakeOf`). */
  private readonly textureRecipes = new Map<Texture, () => WebGLTexture>();
  private readonly bakeOf = new Map<Texture, BakeRecipe>();
  /** The handle a caller holds → the texture that stands behind it now (only once the two differ). */
  private readonly liveTexture = new Map<Texture, WebGLTexture | null>();
  /**
   * What each texture unit holds as far as the device knows, three entries per unit (2D, 3D, cube): a texture, null
   * (nothing), or `UNKNOWN_BINDING` after a context was made again. For the held units (`holdTexture`); nothing reads
   * it to skip a bind.
   */
  private readonly unitBinds: (WebGLTexture | null | typeof UNKNOWN_BINDING)[] = [];
  /** The unit `activeTexture` selected last (a fresh context selects unit 0). */
  private activeUnit = 0;
  /** The units held for the frame (`holdTexture`), and per unit the 2D texture held there. */
  private readonly heldList: number[] = [];
  private readonly heldTexture: (WebGLTexture | null)[] = [];
  private readonly restoredListeners: (() => void)[] = [];
  private loseExt: LoseContext | null = null;

  /** Bytes per live GPU object, so a delete subtracts what its create added. */
  private compilingPrograms: Program[] = [];
  private readonly allocated = new Map<object, { kind: MemoryKind; bytes: number }>();
  private readonly totals: Record<MemoryKind, number> = { buffers: 0, textures: 0, targets: 0 };

  /** Share identical shader stages while programs are linking. */
  shareShaderStages = false;

  constructor(gl: GL) {
    this.gl = gl;
    this.name = rendererName(gl);
    const vao = gl.createVertexArray();
    if (!vao) throw new Error('Cannot create a VAO');
    this.emptyVao = vao;
    gl.cullFace(gl.BACK);
    this.cullSide = 'back';
    this.setState({ ...this.state }, true);
  }

  /** The depth mode in effect (see `setDepthMode`). */
  get depthMode(): DepthMode {
    return this.depth;
  }

  /**
   * Chooses how the main target stores depth. Call it once, before the first frame and before anything is drawn.
   * Returns the mode in effect: `'reversed'` becomes `'logarithmic'` when the browser lacks `EXT_clip_control`.
   * For the two modes other than `'standard'` create the context with `createContext(canvas, mode)`: the device
   * brings its own multisampled target, so the canvas needs neither antialiasing nor a depth buffer.
   */
  setDepthMode(requested: DepthMode): DepthMode {
    const gl = this.gl;
    let mode = requested;
    if (mode === 'reversed') {
      this.clip ??= gl.getExtension('EXT_clip_control') as ClipControl | null;
      if (!this.clip) mode = 'logarithmic';
    }
    if (mode === this.depth) return mode;
    this.depth = mode;
    if (!this.offscreen()) this.dropScene();
    // The convention flags describe the bound target; until the next `target` call that is the main one.
    this.convention(true);
    return mode;
  }

  /**
   * Chooses the samples per pixel of the main target: 0 (no antialiasing), 2 or 4. Call it once, before the first
   * frame, and create the context with the same count (`createContext(canvas, mode, samples)`). Without this call
   * nothing changes: the canvas's own antialiasing in the standard mode, 4 samples in the others. In the standard
   * mode 0 and 4 keep drawing into the canvas (made without or with antialiasing); 2 draws into an offscreen target
   * as the other modes do, as a canvas cannot be asked for a sample count.
   */
  setMainSamples(samples: MainSamples): void {
    if (samples === this.sceneSamples && this.standardOffscreen === (samples === 2)) return;
    this.dropScene();
    this.sceneSamples = samples;
    this.standardOffscreen = samples === 2;
  }

  /**
   * Makes the depth of the main target readable (`sceneDepth`) in the standard depth mode too: the device then draws
   * into its offscreen target (standard convention, 32-bit float depth, the samples of `setMainSamples`, 4 without it)
   * and copies it to the canvas in `present`, as the other modes do. Call it once, before the first frame, and create
   * the context with `createContext(canvas, mode, samples, true)`, so the canvas is made without antialiasing and
   * depth of its own. The other depth modes draw offscreen anyway; there it changes nothing.
   */
  setReadableDepth(on: boolean): void {
    if (on === this.readableDepth) return;
    this.dropScene();
    this.readableDepth = on;
  }

  /**
   * Draws the main target offscreen, as `setReadableDepth(true)` does in the standard depth mode, with colours of
   * `format`: `'rgba16f'` (half floats, which keep values above 1 for a pass after the scene) needs
   * `EXT_color_buffer_float` or `EXT_color_buffer_half_float`; without them the target stays `'rgba8'`. Returns the
   * format in effect. Call it once, before the first frame, and create the context as for `setReadableDepth`
   * (`createContext(canvas, mode, samples, true)`). With `'rgba16f'` the samples are at most what the format allows
   * (`MAX_SAMPLES` of RGBA16F). The target is resolved to a texture of the same format with linear filtering.
   * `'rg11b10f'` does the same in 32 bits a pixel, without alpha: for phones, whose graphics cards keep the picture
   * in a small tile memory that half floats with several samples do not fit. It needs `EXT_color_buffer_float`;
   * without it `'rgba16f'` is tried.
   */
  setSceneFormat(format: SceneFormat): SceneFormat {
    if (format !== this.sceneFormatWanted) {
      this.dropScene();
      this.sceneFormatWanted = format;
    }
    return this.sceneFormat;
  }

  /**
   * The colour format of the main target: `'rgba16f'` where `setSceneFormat('rgba16f')` was called and the context
   * can draw half floats (also after a context loss, in the fresh context), `'rg11b10f'` likewise, otherwise `'rgba8'`.
   */
  get sceneFormat(): SceneFormat {
    if (this.scene) return this.scene.format;
    return this.floatFormats()[0] ?? 'rgba8';
  }

  /** The float formats to try for the wanted main target, best first (asking for the extension switches it on). */
  private floatFormats(): SceneFormat[] {
    const want = this.sceneFormatWanted;
    if (want === null || want === 'rgba8' || this.gl.isContextLost()) return [];
    return (want === 'rg11b10f' ? (['rg11b10f', 'rgba16f'] as const) : (['rgba16f'] as const)).filter((f) => drawable(this.gl, f));
  }

  /** True when the main target is the device's offscreen target rather than the canvas. */
  private offscreen(): boolean {
    return this.depth !== 'standard' || this.standardOffscreen || this.readableDepth || this.sceneFormatWanted !== null;
  }

  /** Switches clip range, depth comparison and polygon offset to the convention of the target just bound. */
  private convention(main: boolean): void {
    const reversed = main && this.depth === 'reversed';
    const biasInProgram = main && this.depth === 'logarithmic';
    if (reversed === this.reversedNow && biasInProgram === this.biasInProgram) return;
    this.reversedNow = reversed;
    this.biasInProgram = biasInProgram;
    const clip = this.clip;
    if (clip) clip.clipControlEXT(clip.LOWER_LEFT_EXT, reversed ? clip.ZERO_TO_ONE_EXT : clip.NEGATIVE_ONE_TO_ONE_EXT);
    // The cached draw state keeps its meaning; what it maps to in WebGL has just changed.
    this.gl.depthFunc(this.depthFunc(this.state.depthFunc));
    this.applyPolygonOffset(this.state.polygonOffset);
  }

  /** WebGL comparison for "nearer" (`'less'`) or "nearer or equal" (`'lequal'`) in the bound target's convention. */
  private depthFunc(f: 'less' | 'lequal'): number {
    const gl = this.gl;
    if (this.reversedNow) return f === 'less' ? gl.GREATER : gl.GEQUAL;
    return f === 'less' ? gl.LESS : gl.LEQUAL;
  }

  /** Polygon offset in the bound target's convention: positive always pushes away from the viewer. */
  private applyPolygonOffset(o: readonly [number, number] | null): void {
    const gl = this.gl;
    // A program that writes its own depth takes the offset as a uniform right before the draw (`syncDepthBias`).
    if (o && !this.biasInProgram) {
      gl.enable(gl.POLYGON_OFFSET_FILL);
      if (this.reversedNow) gl.polygonOffset(-o[0], -o[1]);
      else gl.polygonOffset(o[0], o[1]);
    } else gl.disable(gl.POLYGON_OFFSET_FILL);
  }

  /** Hands the polygon offset of the draw state to the program in use, for programs that write their own depth. */
  private syncDepthBias(): void {
    const p = this.current;
    if (!p) return;
    const o = this.state.polygonOffset;
    p.depthBias(o ? o[0] : 0, o ? o[1] : 0);
  }

  /**
   * The offscreen main target, (re)allocated to the size of the drawing surface. A half-float target that the driver
   * will not complete is tried again without samples and then given up for `RGBA8` (`sceneFormat` then reports
   * `'rgba8'`), and `RGBA8` too is tried again without samples; what a failed try made is deleted again. Throws when no
   * try succeeds, with a message that tells a context lost meanwhile from a target no format completes.
   */
  private sceneTarget(): SceneTarget {
    const gl = this.gl;
    const width = gl.drawingBufferWidth;
    const height = gl.drawingBufferHeight;
    if (this.scene && this.scene.width === width && this.scene.height === height) return this.scene;
    this.dropScene();
    let s: SceneTarget | string | null = null;
    for (const f of this.floatFormats()) {
      s = this.makeScene(width, height, f, () => this.floatSamples(f));
      if (typeof s === 'string' && s !== NO_OBJECTS) s = this.makeScene(width, height, f, () => 0);
      if (typeof s !== 'string' || s === NO_OBJECTS) break;
    }
    if (s === null || typeof s === 'string') {
      let samples = 0;
      s = this.makeScene(width, height, 'rgba8', () => (samples = Math.min(this.sceneSamples, gl.getParameter(gl.MAX_SAMPLES) as number)));
      // A driver may complete RGBA8 with depth only without samples.
      if (typeof s === 'string' && s !== NO_OBJECTS && samples > 0) s = this.makeScene(width, height, 'rgba8', () => 0);
    }
    if (typeof s === 'string') {
      // A context lost while the target was made is not a missing format: the frame is dropped, the restore makes it again.
      if (gl.isContextLost()) throw new Error(`The graphics context was lost while the offscreen main target was made (${s})`);
      throw new Error(`The offscreen main target cannot be made in any format (${s})`);
    }
    // Four bytes of colour (eight in half floats) and four of depth per sample, and the resolved colour.
    const colorBytes = targetTexel(s.format);
    this.track(s, 'targets', width * height * (s.samples > 0 ? s.samples * (colorBytes + 4) + colorBytes : colorBytes + 4));
    this.presentProgram ??= this.program('present', FULLSCREEN_VS, PRESENT_FS);
    this.scene = s;
    return s;
  }

  /** A main target of `format`, or why it cannot be made; a failed try deletes what it made. */
  private makeScene(width: number, height: number, format: SceneFormat, samplesOf: () => number): SceneTarget | string {
    const gl = this.gl;
    const fbo = gl.createFramebuffer();
    const resolveFbo = gl.createFramebuffer();
    const color = gl.createRenderbuffer();
    const depth = gl.createRenderbuffer();
    let resolved: Texture | null = null;
    const undo = (why: string): string => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.deleteFramebuffer(fbo);
      gl.deleteFramebuffer(resolveFbo);
      gl.deleteRenderbuffer(color);
      gl.deleteRenderbuffer(depth);
      if (resolved) gl.deleteTexture(resolved);
      return why;
    };
    if (!fbo || !resolveFbo || !color || !depth) return undo(NO_OBJECTS);
    const samples = samplesOf();
    // Without samples there is nothing to resolve: the scene is drawn straight into the texture (`direct`).
    const direct = samples <= 0;
    if (!direct) {
      gl.bindRenderbuffer(gl.RENDERBUFFER, color);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, storage(gl, format).internalFormat, width, height);
    }
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.DEPTH_COMPONENT32F, width, height);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    if (!direct) gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, color);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
    if (!direct && gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return undo('The offscreen main target is incomplete');
    // The texture is created on the active unit; the renderer and the layers bind what they need before every draw.
    resolved =
      format === 'rgba8'
        ? tryCreateTexture(gl, { ...storage(gl, format), width, height })
        : tryCreateTexture(gl, { ...storage(gl, format), width, height, minFilter: gl.LINEAR, magFilter: gl.LINEAR });
    if (!resolved) return undo('Cannot create the resolve texture');
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.noteBind(0, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, direct ? fbo : resolveFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, resolved, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return undo(direct ? 'The offscreen main target is incomplete' : 'The resolve target is incomplete');
    return { fbo, color, depth, resolveFbo, resolved, width, height, format, samples, depthCopy: null, between: null };
  }

  /**
   * Samples of a main target in floats: the asked count, at most the largest the format allows, and one that the
   * depth format allows too (colour and depth must have the same count); the smallest common count above the asked
   * one where none is below it, 0 where they share none.
   */
  private floatSamples(format: SceneFormat): number {
    const gl = this.gl;
    const colors = gl.getInternalformatParameter(gl.RENDERBUFFER, storage(gl, format).internalFormat, gl.SAMPLES) as Int32Array | null;
    const depths = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.DEPTH_COMPONENT32F, gl.SAMPLES) as Int32Array | null;
    const cap = Math.min(this.sceneSamples, gl.getParameter(gl.MAX_SAMPLES) as number);
    if (cap <= 0 || !colors) return 0;
    let below = 0;
    let above = 0;
    for (const c of colors) {
      if (c <= 0 || (depths && !depths.includes(c))) continue;
      if (c <= cap) below = Math.max(below, c);
      else above = above === 0 ? c : Math.min(above, c);
    }
    return below > 0 ? below : above;
  }

  private dropScene(): void {
    const s = this.scene;
    if (!s) return;
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.boundFbo = null;
    gl.deleteFramebuffer(s.fbo);
    gl.deleteFramebuffer(s.resolveFbo);
    gl.deleteRenderbuffer(s.color);
    gl.deleteRenderbuffer(s.depth);
    gl.deleteTexture(s.resolved);
    this.textureGone(s.resolved);
    this.untrack(s);
    if (s.depthCopy) {
      gl.deleteFramebuffer(s.depthCopy.fbo);
      gl.deleteTexture(s.depthCopy.texture);
      this.textureGone(s.depthCopy.texture);
      this.untrack(s.depthCopy);
    }
    if (s.between) {
      gl.deleteFramebuffer(s.between.fbo);
      gl.deleteTexture(s.between.texture);
      this.textureGone(s.between.texture);
      this.untrack(s.between);
    }
    this.scene = null;
  }

  /** The `RGBA8` target between two present passes, of the main target's size; null when it cannot be made. */
  private betweenTarget(s: SceneTarget): { texture: Texture; fbo: WebGLFramebuffer } | null {
    if (s.between) return s.between;
    const gl = this.gl;
    const texture = tryCreateTexture(gl, { ...storage(gl, 'rgba8'), width: s.width, height: s.height });
    if (!texture) return null;
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.noteBind(0, null);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    if (fbo) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    const complete = fbo !== null && gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.boundFbo);
    if (!complete) {
      gl.deleteFramebuffer(fbo);
      gl.deleteTexture(texture);
      return null;
    }
    s.between = { texture, fbo };
    this.track(s.between, 'targets', s.width * s.height * 4);
    return s.between;
  }

  /**
   * The depth of the main target as drawn so far, one value per pixel (the first sample of each), in a texture of
   * the drawing surface's size: a `DEPTH_COMPONENT32F` texture to read with `texelFetch` (its `.r`, in the depth
   * mode's own convention, see `depthViewProj` of base). Copies the depth when called, in the middle of the colour
   * pass too; afterwards the main target is bound again. Null where the main target is the canvas (the standard
   * mode without `setMainSamples(2)` or `setReadableDepth(true)`), whose depth cannot be read, and while the context is lost. On a tiled GPU the
   * copy splits the pass: the main target is written out and read back in, which costs about as much as a
   * full-screen draw.
   */
  sceneDepth(): Texture | null {
    const gl = this.gl;
    if (!this.offscreen() || gl.isContextLost()) return null;
    const s = this.sceneTarget();
    if (!s.depthCopy) {
      const texture = createTexture(gl, { internalFormat: gl.DEPTH_COMPONENT32F, format: gl.DEPTH_COMPONENT, type: gl.FLOAT, width: s.width, height: s.height });
      gl.bindTexture(gl.TEXTURE_2D, null);
      this.noteBind(0, null);
      const fbo = gl.createFramebuffer();
      if (!fbo) throw new Error('Cannot create the depth copy');
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, texture, 0);
      gl.drawBuffers([gl.NONE]);
      gl.readBuffer(gl.NONE);
      const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.boundFbo);
      if (!complete) {
        gl.deleteFramebuffer(fbo);
        gl.deleteTexture(texture);
        return null;
      }
      s.depthCopy = { texture, fbo };
      this.track(s.depthCopy, 'targets', s.width * s.height * 4);
    }
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, s.fbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, s.depthCopy.fbo);
    gl.blitFramebuffer(0, 0, s.width, s.height, 0, 0, s.width, s.height, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.boundFbo);
    return s.depthCopy.texture;
  }

  /**
   * Shows the frame. In the reversed and logarithmic depth modes this resolves the samples of the offscreen main
   * target and copies the result to the canvas; in the standard mode the canvas was drawn directly and nothing
   * happens. Afterwards the canvas is the bound framebuffer in every mode, so `finish` reads from it. The copy changes
   * the viewport, the draw state and the texture on unit 0; the next frame sets them again. With `pass` the copy is
   * drawn with the pass's program (`PresentPass`), which adds its own part, instead of the plain or graded copy. With
   * `after` too, the finished picture of `pass` goes into a target of its own (`RGBA8`, the drawing surface's size)
   * and `after` copies that to the canvas; where that target cannot be made, `after` alone draws the main target.
   */
  present(pass?: PresentPass, after?: PresentPass): void {
    const s = this.scene;
    if (!s || !this.presentProgram || !this.offscreen()) return;
    const between = pass && after ? this.betweenTarget(s) : null;
    const first = after && !between ? after : pass;
    const grade = this.grade;
    let program: Program;
    if (first) program = first.program(grade !== null);
    else program = grade ? (this.gradeProgram ??= this.program('present (graded)', FULLSCREEN_VS, PRESENT_GRADE_FS)) : this.presentProgram;
    // Samples → one colour per pixel. Same size and same format on both sides, as a multisample resolve requires.
    if (!this.sceneResolved) this.resolveSamples(s, true);
    this.sceneResolved = false;
    // Resolved colour → canvas, as a plain draw: valid whatever format and antialiasing the canvas has.
    this.copyPicture(s, s.resolved, between ? between.fbo : null, program, grade, first);
    if (between && after) this.copyPicture(s, between.texture, null, after.program(false), null, after);
  }

  /** Draws the picture `src` over the whole of `fbo` (null: the canvas) with `program`, the pass's when `pass` is given. */
  private copyPicture(s: SceneTarget, src: Texture, fbo: WebGLFramebuffer | null, program: Program, grade: DisplayGrade | null, pass: PresentPass | undefined): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    this.boundFbo = fbo;
    gl.viewport(0, 0, s.width, s.height);
    this.setState({ depthTest: false, cullBack: false, blend: null, alphaToCoverage: false, polygonOffset: null });
    this.use(program);
    this.texture(0, src);
    program.int('u_src', 0);
    if (grade) {
      program.set('u_gradeLift', { vec4: [grade.lift[0], grade.lift[1], grade.lift[2], grade.exposure] });
      program.set('u_gradeGamma', { vec4: [1 / Math.max(grade.gamma[0], 1e-3), 1 / Math.max(grade.gamma[1], 1e-3), 1 / Math.max(grade.gamma[2], 1e-3), grade.saturation] });
      program.set('u_gradeGain', { vec4: [grade.gain[0], grade.gain[1], grade.gain[2], grade.contrast] });
    }
    if (pass) {
      pass.bind(program);
      // The first copy of the depth in `bind` (`sceneDepth`) empties the unit its texture is made on.
      if (this.unitBinds[0] !== src) this.texture(0, src);
    }
    this.drawFullscreen();
    this.texture(0, null);
    if (pass) pass.done();
    gl.bindVertexArray(null);
  }

  /**
   * Blits the samples of the main target into its resolved texture (without samples the scene is there already).
   * `last`: nothing is drawn into the target after this, so its samples are given up. A tiled GPU (every phone) keeps
   * them in its tiles and would otherwise write them to memory at the end of the pass. The depth is kept: the next
   * frame may read it before its clear (`sceneDepth` from a layer's `prepare`, as the cloud volume does to end its
   * rays on the scene), and given-up depth is undefined there.
   */
  private resolveSamples(s: SceneTarget, last: boolean): void {
    const gl = this.gl;
    if (s.samples <= 0) return;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, s.fbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, s.resolveFbo);
    gl.blitFramebuffer(0, 0, s.width, s.height, 0, 0, s.width, s.height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    if (last) gl.invalidateFramebuffer(gl.READ_FRAMEBUFFER, [gl.COLOR_ATTACHMENT0]);
  }

  /**
   * The main target as drawn so far, one colour per pixel: resolves its samples into a texture of the drawing
   * surface's size and format (`sceneFormat`; linear filtering for the float formats) and returns it, for a pass after the
   * scene that reads it before `present`. The framebuffer bound before is bound again; `present` then does not resolve
   * a second time unless something is drawn into the main target in between (`target`). Null where the main target is
   * the canvas or nothing was drawn, and while the context is lost. Without samples the texture is the main target
   * itself: do not draw into the one while reading the other. `last`: nothing more is drawn into the main target in
   * this frame; its depth and samples are given up, which spares a phone's GPU writing them to memory.
   */
  resolveScene(last = false): Texture | null {
    const s = this.scene;
    if (!s || !this.offscreen() || this.gl.isContextLost()) return null;
    this.resolveSamples(s, last);
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, this.boundFbo);
    this.sceneResolved = true;
    return s.resolved;
  }

  /**
   * A timer of a stretch of work on the graphics card (`EXT_disjoint_timer_query_webgl2`), or null without the
   * extension. Its result comes some frames late. Only one timer may run at a time on a context: do not start one
   * while a tool that times whole frames (tools/bench) measures.
   */
  gpuTimer(): GpuTimer | null {
    const gl = this.gl;
    if (gl.isContextLost()) return null;
    const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerQueryExt | null;
    if (!ext) return null;
    const timer = new QueryTimer(gl, ext);
    timer.unlisten = this.onRestored(() => timer.reset());
    return timer;
  }

  /** True while the graphics context is lost: nothing can be drawn or uploaded until it is restored. */
  get lost(): boolean {
    return this.gl.isContextLost();
  }

  /**
   * Registers a function called at the end of `contextRestored`, when the device's own objects exist again. For
   * owners of GPU objects the device could not make again itself (everything uploaded without `retainUploads`) and
   * for whatever depends on GPU contents that are gone (a rendered shadow map). Returns a function that unregisters.
   */
  onRestored(fn: () => void): Disposer {
    this.restoredListeners.push(fn);
    return () => {
      const i = this.restoredListeners.indexOf(fn);
      if (i >= 0) this.restoredListeners.splice(i, 1);
    };
  }

  /**
   * The browser handed back a fresh context after a loss (the platform's `watchContextLoss` reports it): every object
   * of the old one is void. The device puts the context state back and makes again, in place, what it knows how to
   * make: every program (same `Program` objects), uniform block and depth target, and with `retainUploads` every
   * mesh, instance buffer, texture and bake. Then the `onRestored` listeners run. Contents drawn on the GPU (shadow
   * maps) are not kept; whoever drew them draws them again.
   */
  contextRestored(): void {
    const gl = this.gl;
    if (gl.isContextLost()) return;
    forgetContextExtensions(gl);
    this.loseExt = null;
    const vao = gl.createVertexArray();
    if (!vao) throw new Error('Cannot create a VAO');
    this.emptyVao = vao;
    gl.cullFace(gl.BACK);
    this.cullSide = 'back';
    // The offscreen main target is gone with the context; `target` allocates it again.
    if (this.scene) {
      this.untrack(this.scene);
      if (this.scene.depthCopy) this.untrack(this.scene.depthCopy);
      if (this.scene.between) this.untrack(this.scene.between);
      this.scene = null;
    }
    // The old context took every object with it. What is made again below is counted again there; what nobody can
    // make again (uploaded without `retainUploads`) must leave the memory count, or `memory()` would report it for
    // ever. A texture that is made again keeps its entry: it is counted under the handle its holder has.
    for (const [obj, a] of this.allocated) {
      if (a.kind === 'textures' && (this.textureRecipes.has(obj as Texture) || this.bakeOf.has(obj as Texture))) continue;
      this.totals[a.kind] -= a.bytes;
      this.allocated.delete(obj);
    }
    this.boundFbo = null;
    this.current = null;
    // The vertex arrays of the old context are gone; the meshes made again below add theirs.
    this.vaos.clear();
    // A fresh context selects unit 0; what the objects made again below leave bound is not followed: every unit is
    // unknown and every hold forgotten, until the holders hold their units again.
    this.activeUnit = 0;
    this.unitBinds.fill(UNKNOWN_BINDING);
    for (let i = this.unitBinds.length; i < 96; i++) this.unitBinds[i] = UNKNOWN_BINDING;
    this.heldList.length = 0;
    this.samplersSet = new WeakSet<Program>();
    this.clip = this.depth === 'reversed' ? (gl.getExtension('EXT_clip_control') as ClipControl | null) : null;
    // A fresh context has the standard convention; the next `target` call switches to the depth mode's own.
    this.reversedNow = false;
    this.biasInProgram = false;
    this.setState({ ...this.state }, true);

    for (const p of this.programs) p.restore();
    this.compilingPrograms = [...this.programs];
    for (const fill of this.blocks) fill();
    for (const t of this.depthTargets) {
      if (t.texture) this.untrack(t.texture);
      Object.assign(t, this.makeDepthTarget(t.size, t.repeat));
    }
    for (const t of this.colorTargets) {
      this.untrack(t);
      const made = t.restore ? this.makeColorTarget(t.width, t.height, t.textures.length, t.format) : null;
      // A fresh context that cannot hold the format any more leaves the target without textures; fills are skipped.
      Object.assign(t, made ?? { fbo: null, textures: t.textures.map(() => null as unknown as Texture) });
      if (made) this.track(t, 'targets', colorTargetBytes(t));
    }
    // Volume and cube targets come back empty; their owners fill them again (`onRestored`).
    for (const t of this.layeredTargets) {
      this.untrack(t);
      const made = this.makeLayered(t);
      Object.assign(t, made ?? { fbo: null, texture: null as unknown as Texture });
      if (made) this.track(t, 'targets', layeredBytes(t));
    }
    for (const [b, data] of this.instanceRecipes) {
      if (b.buffer) this.untrack(b.buffer);
      const buffer = createBuffer(gl, gl.ARRAY_BUFFER, data.data, gl.DYNAMIC_DRAW);
      this.track(buffer, 'buffers', data.data.byteLength);
      (b as { buffer: GpuBuffer }).buffer = buffer;
    }
    // In the order they were made: a mesh that shares buffers comes after the mesh that owns them.
    for (const [m, r] of this.meshRecipes) {
      for (const b of m.buffers ?? []) {
        this.untrack(b);
        this.vertexOwner.delete(b);
      }
      const fresh = r.data ? this.buildMesh(r.data, r.locations, r.instances) : r.base ? this.buildShared(r.base, r.locations, r.instances) : null;
      if (!fresh) continue;
      // Meshes that share this one's buffers hold its `source` object: it is refilled, not replaced.
      const source = m.source;
      Object.assign(m, fresh);
      if (r.data && source && fresh.source) {
        Object.assign(source, fresh.source);
        m.source = source;
      }
      const vb = r.data ? m.buffers?.[0] : undefined;
      if (!vb) continue;
      this.vertexOwner.set(vb, m);
      if (r.patches) {
        gl.bindBuffer(gl.ARRAY_BUFFER, vb);
        for (const [offset, bytes] of r.patches) gl.bufferSubData(gl.ARRAY_BUFFER, offset, bytes);
      }
    }
    for (const [key, make] of this.textureRecipes) this.liveTexture.set(key, make());
    for (const recipe of new Set(this.bakeOf.values())) {
      if (recipe.alive <= 0) continue;
      const made = recipe.run();
      recipe.keys.forEach((key, i) => {
        if (this.bakeOf.get(key) === recipe) this.liveTexture.set(key, made[i]!);
        else gl.deleteTexture(made[i]!);
      });
    }
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    for (const fn of [...this.restoredListeners]) fn();
  }

  /**
   * Takes the context away on purpose (`WEBGL_lose_context`), as a driver reset would: for tests of the recovery.
   * Returns false when the browser lacks the extension. `restoreContext` asks the browser to hand a fresh one back.
   */
  loseContext(): boolean {
    this.loseExt ??= this.gl.getExtension('WEBGL_lose_context') as LoseContext | null;
    if (!this.loseExt || this.gl.isContextLost()) return false;
    this.loseExt.loseContext();
    return true;
  }

  restoreContext(): boolean {
    if (!this.loseExt || !this.gl.isContextLost()) return false;
    this.loseExt.restoreContext();
    return true;
  }

  /** GPU memory allocated through this device and not deleted, by kind. */
  memory(): GpuMemory {
    const t = this.totals;
    return { buffers: t.buffers, textures: t.textures, targets: t.targets, total: t.buffers + t.textures + t.targets };
  }

  private track(obj: object, kind: MemoryKind, bytes: number): void {
    this.allocated.set(obj, { kind, bytes });
    this.totals[kind] += bytes;
  }

  private untrack(obj: object): void {
    const a = this.allocated.get(obj);
    if (!a) return;
    this.totals[a.kind] -= a.bytes;
    this.allocated.delete(obj);
  }

  uniformBlock(binding: number, data: Float32Array, dynamic: boolean): UniformBlock {
    const gl = this.gl;
    let b = gl.createBuffer();
    if (!b && !gl.isContextLost()) throw new Error('Cannot create a uniform buffer');
    // The data last handed over (a reference), so the block can be filled again after a context loss.
    let last = data;
    const fill = (): void => {
      gl.bindBuffer(gl.UNIFORM_BUFFER, b);
      gl.bufferData(gl.UNIFORM_BUFFER, data.byteLength, dynamic ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
      gl.bufferSubData(gl.UNIFORM_BUFFER, 0, last);
      gl.bindBufferBase(gl.UNIFORM_BUFFER, binding, b);
    };
    if (b) {
      this.track(b, 'buffers', data.byteLength);
      gl.bindBuffer(gl.UNIFORM_BUFFER, b);
      gl.bufferData(gl.UNIFORM_BUFFER, data, dynamic ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
      gl.bindBufferBase(gl.UNIFORM_BUFFER, binding, b);
    }
    this.blocks.push(() => {
      if (b) this.untrack(b);
      b = gl.createBuffer();
      if (!b) return;
      this.track(b, 'buffers', data.byteLength);
      fill();
    });
    return {
      floats: data.length,
      update(next: Float32Array): void {
        last = next;
        gl.bindBuffer(gl.UNIFORM_BUFFER, b);
        gl.bufferSubData(gl.UNIFORM_BUFFER, 0, next);
      },
    };
  }

  /** `repeat`: texture coordinates outside 0–1 wrap around instead of clamping to the edge (default off). */
  depthTarget(size: number, repeat = false): DepthTarget {
    if (this.gl.isContextLost()) {
      // Made in the fresh context by `contextRestored`.
      const t: DepthTargetImpl = { size, repeat, texture: null as unknown as Texture, fbo: null as unknown as WebGLFramebuffer };
      this.depthTargets.add(t);
      return t;
    }
    const t: DepthTargetImpl = { size, repeat, ...this.makeDepthTarget(size, repeat) };
    this.depthTargets.add(t);
    return t;
  }

  /** The texture and framebuffer of a depth target. Read `DepthTarget.texture` when it is used: a restore replaces it. */
  private makeDepthTarget(size: number, repeat: boolean): { texture: Texture; fbo: WebGLFramebuffer } {
    const gl = this.gl;
    const texture = createTexture(gl, {
      internalFormat: gl.DEPTH_COMPONENT24,
      format: gl.DEPTH_COMPONENT,
      type: gl.UNSIGNED_INT,
      width: size,
      height: size,
      minFilter: gl.LINEAR,
      magFilter: gl.LINEAR,
      ...(repeat ? { wrap: gl.REPEAT } : {}),
    });
    this.noteBind(0, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    const fbo = gl.createFramebuffer();
    if (!fbo) throw new Error('Cannot create a depth target');
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, texture, 0);
    gl.drawBuffers([gl.NONE]);
    gl.readBuffer(gl.NONE);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Depth target is incomplete');
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.track(texture, 'targets', size * size * 4);
    return { texture, fbo };
  }

  /**
   * A colour target of `count` textures (one per output of the fragment shader that fills it). Returns null where
   * the format cannot be drawn into: `'rgba16f'` needs `EXT_color_buffer_float` or `EXT_color_buffer_half_float`,
   * `'rg11b10f'` the first of the two,
   * and nothing can be made while the context is lost. The caller then does without the target. A restore makes it
   * again in place, unless `options.restore` is false.
   */
  colorTarget(width: number, height: number, count: number, format: ColorTargetFormat, options: ColorTargetOptions = {}): ColorTarget | null {
    if (this.gl.isContextLost()) return null;
    const made = this.makeColorTarget(width, height, count, format);
    if (!made) return null;
    const t: ColorTargetImpl = { width, height, format, ...made, restore: options.restore ?? true };
    this.colorTargets.add(t);
    this.track(t, 'targets', colorTargetBytes(t));
    return t;
  }

  /** The textures and framebuffer of a colour target, or null when the format cannot be drawn into. */
  private makeColorTarget(width: number, height: number, count: number, format: ColorTargetFormat): { textures: Texture[]; fbo: WebGLFramebuffer } | null {
    const gl = this.gl;
    // Asking for the extension is what switches it on, also in a context made again after a loss.
    if (!drawable(gl, format)) return null;
    const f = storage(gl, format);
    const textures: Texture[] = [];
    for (let i = 0; i < count; i++) {
      const t = tryCreateTexture(gl, { ...f, width, height, minFilter: gl.LINEAR, magFilter: gl.LINEAR });
      if (!t) {
        gl.bindTexture(gl.TEXTURE_2D, null);
        this.noteBind(0, null);
        for (const made of textures) gl.deleteTexture(made);
        return null;
      }
      textures.push(t);
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.noteBind(0, null);
    const fbo = gl.createFramebuffer();
    if (!fbo) {
      for (const t of textures) gl.deleteTexture(t);
      return null;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    textures.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0));
    gl.drawBuffers(textures.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
    const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.boundFbo);
    if (complete) return { textures, fbo };
    gl.deleteFramebuffer(fbo);
    for (const t of textures) gl.deleteTexture(t);
    return null;
  }

  /** Deletes a colour target (to make one of another size); it must not be used afterwards. */
  deleteColorTarget(t: ColorTarget): void {
    const impl = t as ColorTargetImpl;
    if (!this.colorTargets.delete(impl)) return;
    this.untrack(impl);
    if (impl.fbo) this.gl.deleteFramebuffer(impl.fbo);
    for (const tex of impl.textures) {
      if (!tex) continue;
      this.gl.deleteTexture(tex);
      this.textureGone(tex);
    }
    (impl as { fbo: WebGLFramebuffer | null }).fbo = null;
  }

  /**
   * Draws one triangle across the whole of a colour target with `program`: its fragment shader has one output per
   * texture of the target and writes every texel, so nothing is cleared. Afterwards the target bound before is
   * bound again. The viewport and the draw state are changed: call it between passes (`Layer.prepare` of render),
   * where the next pass sets both, not in the middle of one.
   */
  fill(t: ColorTarget, program: Program, uniforms: Uniforms = {}): void {
    const fbo = (t as ColorTargetImpl).fbo;
    if (!fbo) return;
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.viewport(0, 0, t.width, t.height);
    this.setState({ depthTest: false, depthWrite: false, cullBack: false, blend: null, alphaToCoverage: false, polygonOffset: null });
    this.use(program);
    for (const name in uniforms) program.set(name, uniforms[name]!);
    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.boundFbo);
  }

  /**
   * A 3D texture of `width` × `height` × `depth` texels to draw into one layer at a time (`fillLayer`). Returns null
   * while the context is lost or where the size exceeds the device's limit (`MAX_3D_TEXTURE_SIZE`, at least 256);
   * the caller then does without it. Counted under `targets` in `memory()`.
   */
  volumeTarget(width: number, height: number, depth: number, format: VolumeFormat): VolumeTarget | null {
    if (this.gl.isContextLost()) return null;
    const t = { kind: 'volume', width, height, depth, format, fbo: null, texture: null as unknown as Texture } as VolumeTargetImpl;
    const made = this.makeLayered(t);
    if (!made) return null;
    Object.assign(t, made);
    this.layeredTargets.add(t);
    this.track(t, 'targets', layeredBytes(t));
    return t;
  }

  /**
   * A cube map of six faces of `size` × `size` texels to draw into one face at a time (`fillLayer`). Null as for
   * `colorTarget` (`'rgba16f'` needs a float colour extension) or past `MAX_CUBE_MAP_TEXTURE_SIZE`. Counted under
   * `targets` in `memory()`.
   */
  cubeTarget(size: number, format: ColorTargetFormat): CubeTarget | null {
    if (this.gl.isContextLost()) return null;
    const t = { kind: 'cube', size, format, fbo: null, texture: null as unknown as Texture } as CubeTargetImpl;
    const made = this.makeLayered(t);
    if (!made) return null;
    Object.assign(t, made);
    this.layeredTargets.add(t);
    this.track(t, 'targets', layeredBytes(t));
    return t;
  }

  /** Deletes a volume or cube target; it must not be used afterwards. */
  deleteLayeredTarget(t: VolumeTarget | CubeTarget): void {
    const impl = t as VolumeTargetImpl | CubeTargetImpl;
    if (!this.layeredTargets.delete(impl)) return;
    this.untrack(impl);
    if (impl.fbo) this.gl.deleteFramebuffer(impl.fbo);
    if (impl.texture) {
      this.gl.deleteTexture(impl.texture);
      this.textureGone(impl.texture);
    }
    impl.fbo = null;
  }

  /** The texture and framebuffer (attached to layer 0) of a volume or cube target, or null when it cannot be made. */
  private makeLayered(t: VolumeTarget | CubeTarget): LayeredImpl | null {
    const gl = this.gl;
    const cube = t.kind === 'cube';
    const kind = cube ? gl.TEXTURE_CUBE_MAP : gl.TEXTURE_3D;
    if (cube) {
      if (t.size > (gl.getParameter(gl.MAX_CUBE_MAP_TEXTURE_SIZE) as number)) return null;
      if (!drawable(gl, t.format)) return null;
    } else if (Math.max(t.width, t.height, t.depth) > (gl.getParameter(gl.MAX_3D_TEXTURE_SIZE) as number)) return null;
    const texture = gl.createTexture();
    if (!texture) return null;
    gl.bindTexture(kind, texture);
    if (cube) {
      gl.texStorage2D(gl.TEXTURE_CUBE_MAP, 1, storage(gl, t.format).internalFormat, t.size, t.size);
      gl.texParameteri(kind, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(kind, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    } else {
      gl.texStorage3D(gl.TEXTURE_3D, 1, t.format === 'r8' ? gl.R8 : gl.RGBA8, t.width, t.height, t.depth);
      gl.texParameteri(kind, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(kind, gl.TEXTURE_WRAP_T, gl.REPEAT);
      gl.texParameteri(kind, gl.TEXTURE_WRAP_R, gl.REPEAT);
    }
    gl.texParameteri(kind, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(kind, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.bindTexture(kind, null);
    this.noteBind(cube ? 2 : 1, null);
    const fbo = gl.createFramebuffer();
    if (!fbo) throw new Error('Cannot create a layered target');
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    if (cube) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X, texture, 0);
    else gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, texture, 0, 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
    const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.boundFbo);
    if (complete) return { fbo, texture };
    gl.deleteFramebuffer(fbo);
    gl.deleteTexture(texture);
    return null;
  }

  /**
   * `fill` for one layer of a volume target (its z slice `layer`, 0 … depth − 1) or one face of a cube target (0 … 5:
   * +x, −x, +y, −y, +z, −z). The program learns which one from its uniforms (pass the layer among `uniforms`); its
   * fragment shader has one output and writes every texel of the layer. The same rules as for `fill`: call it between
   * passes; the viewport and the draw state change, and the target bound before is bound again.
   */
  fillLayer(t: VolumeTarget | CubeTarget, layer: number, program: Program, uniforms: Uniforms = {}): void {
    const impl = t as VolumeTargetImpl | CubeTargetImpl;
    if (!impl.fbo) return;
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, impl.fbo);
    if (t.kind === 'cube') {
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X + Math.min(5, Math.max(0, layer | 0)), impl.texture, 0);
      gl.viewport(0, 0, t.size, t.size);
    } else {
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, impl.texture, 0, Math.min(t.depth - 1, Math.max(0, layer | 0)));
      gl.viewport(0, 0, t.width, t.height);
    }
    this.setState({ depthTest: false, depthWrite: false, cullBack: false, blend: null, alphaToCoverage: false, polygonOffset: null });
    this.use(program);
    for (const name in uniforms) program.set(name, uniforms[name]!);
    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.boundFbo);
  }

  /**
   * Binds a volume target's 3D texture to a texture unit (null unbinds the unit's 3D texture). A unit holds a 2D, a
   * 3D and a cube texture side by side; a program must not read two kinds from one unit, so give the `sampler3D` a
   * unit of its own (`fixSampler`).
   */
  volumeTexture(unit: number, t: VolumeTarget | null): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    this.activeUnit = unit;
    gl.bindTexture(gl.TEXTURE_3D, t ? t.texture : null);
    this.noteBind(1, t ? t.texture : null);
  }

  /** Binds a cube target's texture to a texture unit (null unbinds the unit's cube map); see `volumeTexture`. */
  cubeTexture(unit: number, t: CubeTarget | null): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    this.activeUnit = unit;
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, t ? t.texture : null);
    this.noteBind(2, t ? t.texture : null);
  }

  /** A 1 × 1 RGBA8 texture. */
  pixelTexture(rgba: readonly [number, number, number, number]): Texture {
    const gl = this.gl;
    const make = (): WebGLTexture => createTexture(gl, { internalFormat: gl.RGBA8, format: gl.RGBA, type: gl.UNSIGNED_BYTE, width: 1, height: 1, data: new Uint8Array(rgba) });
    const t = this.newTexture(make);
    this.track(t, 'textures', 4);
    return t;
  }

  /**
   * A texture made by `make`. With `retainUploads` the call is kept so the texture can be made again; while the
   * context is lost the caller gets a handle with nothing behind it yet.
   */
  private newTexture(make: () => WebGLTexture): Texture {
    if (!this.retainUploads) return this.landed(make());
    let t: Texture;
    if (this.gl.isContextLost()) {
      t = {} as Texture;
      this.liveTexture.set(t, null);
    } else t = this.landed(make());
    this.textureRecipes.set(t, make);
    return t;
  }

  /** A texture just made by `createTexture` of gl.ts, which leaves it bound on the selected unit. */
  private landed(t: WebGLTexture): WebGLTexture {
    this.noteBind(0, t);
    return t;
  }

  /**
   * Draws into a depth target, or into the main target with `null`: the canvas, or in the reversed and logarithmic
   * depth modes the offscreen target that `present` copies to the canvas. Also switches the depth convention (clip
   * range, comparison, polygon offset sign, clear value) to that of the target, see the top of this file.
   */
  target(t: DepthTarget | null): void {
    const gl = this.gl;
    this.boundFbo = t ? (t as DepthTargetImpl).fbo : this.offscreen() ? this.sceneTarget().fbo : null;
    // Drawing into the main target again: `present` resolves its samples anew.
    if (t === null) this.sceneResolved = false;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.boundFbo);
    this.convention(t === null);
  }

  /**
   * Copies the depth of the square `0…size` (pixels from the lower left corner) of one depth target into the same
   * square of another of the same size. Nothing else of `to` changes. Afterwards the target bound before is bound again.
   */
  copyDepth(from: DepthTarget, to: DepthTarget, size: number): void {
    const a = (from as DepthTargetImpl).fbo;
    const b = (to as DepthTargetImpl).fbo;
    if (!a || !b || size <= 0) return;
    const gl = this.gl;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, a);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, b);
    gl.blitFramebuffer(0, 0, size, size, 0, 0, size, size, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.boundFbo);
  }

  /** Copies a rectangle of one depth target into the same place of another of the same size (`copyDepth` for a part). */
  copyDepthRect(from: DepthTarget, to: DepthTarget, x: number, y: number, w: number, h: number): void {
    const a = (from as DepthTargetImpl).fbo;
    const b = (to as DepthTargetImpl).fbo;
    if (!a || !b || w <= 0 || h <= 0) return;
    const gl = this.gl;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, a);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, b);
    gl.blitFramebuffer(x, y, x + w, y + h, x, y, x + w, y + h, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.boundFbo);
  }

  viewport(x: number, y: number, w: number, h: number): void {
    this.gl.viewport(x, y, w, h);
  }

  /** Clears colour (when given) and depth (to the farthest value of the bound target: 1, or 0 with reversed depth). */
  clear(color: readonly [number, number, number] | null, depth: boolean): void {
    const gl = this.gl;
    let bits = 0;
    if (color) {
      gl.clearColor(color[0], color[1], color[2], 1);
      bits |= gl.COLOR_BUFFER_BIT;
    }
    if (depth) {
      gl.clearDepth(this.reversedNow ? 0 : 1);
      bits |= gl.DEPTH_BUFFER_BIT;
    }
    gl.clear(bits);
  }

  /**
   * Clears depth (to the farthest value of the bound target) inside one rectangle of the target, given in pixels
   * from its lower left corner. Everything outside the rectangle is kept.
   */
  clearDepthRect(x: number, y: number, w: number, h: number): void {
    const gl = this.gl;
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(x, y, w, h);
    gl.clearDepth(this.reversedNow ? 0 : 1);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.disable(gl.SCISSOR_TEST);
  }

  texture(unit: number, tex: Texture | null): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    this.activeUnit = unit;
    // After a context loss a handle may stand for a texture made again (`retainUploads`).
    if (tex && this.liveTexture.size > 0) {
      const live = this.liveTexture.get(tex);
      if (live !== undefined) {
        gl.bindTexture(gl.TEXTURE_2D, live);
        this.noteBind(0, live);
        return;
      }
    }
    gl.bindTexture(gl.TEXTURE_2D, tex);
    this.noteBind(0, tex);
  }

  /**
   * Binds `tex` on `unit` (as `texture`) and holds it there for the rest of the frame: the renderer then checks around
   * every layer's `prepare` and `draw` that the unit still holds it, and puts it back where a layer left another
   * texture (`RendererOptions.heldUnits`). For the engine's own held units (`TEXTURE_UNITS` of base: the shadow map,
   * the cloud shadow texture, the atmosphere's tables, the light horizon); the renderer forgets every hold at the start
   * of a frame and their holders hold them again.
   */
  holdTexture(unit: number, tex: Texture | null): void {
    if (!Number.isInteger(unit) || unit < 0 || unit > 31) throw new Error(`holdTexture: unit ${unit} is not one of 0–31`);
    this.texture(unit, tex);
    if (!this.heldList.includes(unit)) this.heldList.push(unit);
    this.heldTexture[unit] = this.unitBinds[unit * 3] as WebGLTexture | null;
  }

  /** Forgets the hold of one unit (`holdTexture`), or of every unit. Binds nothing. */
  releaseHeld(unit?: number): void {
    if (unit === undefined) this.heldList.length = 0;
    else {
      const i = this.heldList.indexOf(unit);
      if (i >= 0) this.heldList.splice(i, 1);
    }
  }

  /** The units held now (`holdTexture`), in ascending order. */
  heldUnits(): number[] {
    return [...this.heldList].sort((a, b) => a - b);
  }

  /**
   * Bit `u` set for every held unit `u` that holds what was held there, as far as the device knows: every bind goes
   * through it, and a texture made or uploaded lands on the selected unit, which it follows too. Binds made on the
   * context behind the device's back are not seen.
   */
  heldIntact(): number {
    let mask = 0;
    const list = this.heldList;
    for (let i = 0; i < list.length; i++) {
      const unit = list[i]!;
      if (this.unitBinds[unit * 3] === this.heldTexture[unit]) mask |= 1 << unit;
    }
    return mask;
  }

  /**
   * Binds the held texture again on every held unit whose bit is set in `mask`, then selects the spare unit
   * (`TEXTURE_UNITS.spare`), so that a texture made later does not land on a held unit.
   */
  restoreHeld(mask: number): void {
    const gl = this.gl;
    for (const unit of this.heldList) {
      if (!(mask & (1 << unit))) continue;
      const tex = this.heldTexture[unit] ?? null;
      gl.activeTexture(gl.TEXTURE0 + unit);
      this.activeUnit = unit;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      this.noteBind(0, tex);
    }
    this.texture(TEXTURE_UNITS.spare, null);
  }

  /** What the selected unit holds now, for the bind just made (`kind` 0 2D, 1 3D, 2 cube). */
  private noteBind(kind: 0 | 1 | 2, tex: WebGLTexture | null): void {
    this.unitBinds[this.activeUnit * 3 + kind] = tex;
  }

  /** A texture was deleted: no unit holds it any more, and a hold of it is forgotten. */
  private textureGone(tex: WebGLTexture | null | undefined): void {
    if (!tex) return;
    for (let i = 0; i < this.unitBinds.length; i++) if (this.unitBinds[i] === tex) this.unitBinds[i] = null;
    for (let i = this.heldList.length - 1; i >= 0; i--) if (this.heldTexture[this.heldList[i]!] === tex) this.heldList.splice(i, 1);
  }

  /**
   * Applies the given fields. `force` applies them even when the cache says they are set already: needed after code
   * outside the device (a texture bake) may have changed the context state.
   */
  setState(s: DrawState, force = false): void {
    const gl = this.gl;
    const c = this.state;
    if (force) {
      // Flip the cached copy of every given field, so each comparison below fails and the field is applied.
      if (s.depthTest !== undefined) c.depthTest = !s.depthTest;
      if (s.depthFunc !== undefined) c.depthFunc = s.depthFunc === 'less' ? 'lequal' : 'less';
      if (s.depthWrite !== undefined) c.depthWrite = !s.depthWrite;
      if (s.blend !== undefined) c.blend = s.blend ? null : { src: 'one', dst: 'one' };
      if (s.alphaToCoverage !== undefined) c.alphaToCoverage = !s.alphaToCoverage;
      if (s.polygonOffset !== undefined) c.polygonOffset = s.polygonOffset ? null : [0, 0];
    }
    if (s.depthTest !== undefined && s.depthTest !== c.depthTest) {
      if (s.depthTest) gl.enable(gl.DEPTH_TEST);
      else gl.disable(gl.DEPTH_TEST);
      c.depthTest = s.depthTest;
    }
    if (s.depthFunc !== undefined && s.depthFunc !== c.depthFunc) {
      c.depthFunc = s.depthFunc;
      gl.depthFunc(this.depthFunc(s.depthFunc));
    }
    if (s.depthWrite !== undefined && s.depthWrite !== c.depthWrite) {
      gl.depthMask(s.depthWrite);
      c.depthWrite = s.depthWrite;
    }
    // `cull` wins over `cullBack`; true culls the back faces, false nothing. The face is switched only on a change.
    const cull = s.cull ?? (s.cullBack === undefined ? undefined : s.cullBack ? 'back' : 'none');
    if (cull !== undefined) {
      const on = cull !== 'none';
      if (force || on !== (c.cull !== 'none')) {
        if (on) gl.enable(gl.CULL_FACE);
        else gl.disable(gl.CULL_FACE);
      }
      if (on && (force || cull !== this.cullSide)) {
        gl.cullFace(cull === 'front' ? gl.FRONT : gl.BACK);
        this.cullSide = cull;
      }
      c.cull = cull;
    }
    if (s.blend !== undefined && !sameBlend(s.blend, c.blend)) {
      if (s.blend) {
        gl.enable(gl.BLEND);
        const f = (b: BlendFactor): number => blendFactor(gl, b);
        gl.blendFuncSeparate(f(s.blend.src), f(s.blend.dst), f(s.blend.srcAlpha ?? s.blend.src), f(s.blend.dstAlpha ?? s.blend.dst));
      } else gl.disable(gl.BLEND);
      c.blend = s.blend;
    }
    if (s.alphaToCoverage !== undefined && s.alphaToCoverage !== c.alphaToCoverage) {
      if (s.alphaToCoverage) gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE);
      else gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
      c.alphaToCoverage = s.alphaToCoverage;
    }
    if (s.polygonOffset !== undefined && !samePair(s.polygonOffset, c.polygonOffset)) {
      c.polygonOffset = s.polygonOffset;
      this.applyPolygonOffset(s.polygonOffset);
    }
  }

  /**
   * Starts compiling and linking a program. `attribs` fixes attribute locations so one vertex array serves several
   * programs. The status is checked on first use; programs made together compile in parallel in the driver.
   */
  program(label: string, vs: string, fs: string, attribs: Record<string, number> = {}): Program {
    const p = new Program(this.gl, label, vs, fs, attribs, this.shareShaderStages, { vs: this.sourceOrigins.get(vs), fs: this.sourceOrigins.get(fs) });
    this.compilingPrograms.push(p);
    this.programs.push(p);
    return p;
  }

  /**
   * Notes where the lines of an expanded source came from (the renderer's include expansion calls it for every source
   * it expands). A program made later from exactly this text keeps the map, and its faults (`checkPrograms`, the
   * error of its first use) name the include and the include's own line of every line the driver's log names. The
   * device keeps the maps of the last `SOURCE_ORIGINS_KEPT` sources.
   */
  noteSourceOrigins(text: string, stretches: readonly SourceStretch[]): void {
    const kept = this.sourceOrigins;
    kept.delete(text);
    kept.set(text, stretches);
    while (kept.size > SOURCE_ORIGINS_KEPT) kept.delete(kept.keys().next().value!);
  }

  /**
   * Number of programs the driver is still compiling (`KHR_parallel_shader_compile`; 0 without it). A loading screen
   * can poll it between frames; nothing blocks.
   */
  compiling(): number {
    this.compilingPrograms = this.compilingPrograms.filter((p) => !p.isComplete());
    return this.compilingPrograms.length;
  }

  /**
   * Checks every program made so far (made again after a context restore as well) without throwing: waits for the
   * driver where it still compiles, reads the compile and link status with their logs and returns what failed, one
   * fault per program, in the order they were made. A program that failed is reported again by every call; its first
   * use still throws, as without the check. Empty while the context is lost. Programs a bake makes and deletes at
   * once are not among them (a broken bake throws where it runs).
   */
  checkPrograms(): ProgramFault[] {
    if (this.gl.isContextLost()) return [];
    const faults: ProgramFault[] = [];
    for (const p of this.programs) {
      const f = p.check();
      if (f) faults.push(f);
    }
    return faults;
  }

  /**
   * Deletes a program this device made (`program`) on the graphics card: it is no longer checked (`checkPrograms`),
   * counted (`compiling`) or made again after a context restore, and a use afterwards throws. For a layer that drops
   * its own programs in its `dispose`; a program a material shares (`Renderer.material`) is not the layer's to delete.
   */
  deleteProgram(p: Program): void {
    const i = this.programs.indexOf(p);
    if (i >= 0) this.programs.splice(i, 1);
    this.compilingPrograms = this.compilingPrograms.filter((q) => q !== p);
    if (this.current === p) {
      this.gl.useProgram(null);
      this.current = null;
    }
    if (this.presentProgram === p) this.presentProgram = null;
    if (this.gradeProgram === p) this.gradeProgram = null;
    p.delete();
  }

  /**
   * Deletes everything the device made on the graphics card: every program, uniform block, buffer, vertex array,
   * texture and target (the main offscreen target too), and forgets its restore listeners and what it kept for a
   * restore. The device is unusable afterwards; the context itself stays with the canvas. `Engine.dispose` does not
   * call it: call `engine.device.dispose()` after it when the canvas is dropped for good. Calling it again does nothing.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const gl = this.gl;
    this.dropScene();
    for (const t of [...this.colorTargets]) this.deleteColorTarget(t);
    for (const t of [...this.layeredTargets]) this.deleteLayeredTarget(t);
    for (const t of this.depthTargets) {
      if (t.fbo) gl.deleteFramebuffer(t.fbo);
      if (t.texture) gl.deleteTexture(t.texture);
    }
    this.depthTargets.clear();
    // What is left in the count: buffers (meshes, instances, uniform blocks) and textures (uploads, bakes, pixels).
    for (const [obj, a] of this.allocated) {
      if (a.kind === 'buffers') gl.deleteBuffer(obj as WebGLBuffer);
      else if (a.kind === 'textures') {
        const live = this.liveTexture.get(obj as Texture);
        gl.deleteTexture(live === undefined ? (obj as Texture) : live);
      }
    }
    this.allocated.clear();
    this.totals.buffers = 0;
    this.totals.textures = 0;
    this.totals.targets = 0;
    gl.bindVertexArray(null);
    for (const vao of this.vaos) gl.deleteVertexArray(vao);
    this.vaos.clear();
    gl.deleteVertexArray(this.emptyVao);
    gl.useProgram(null);
    this.current = null;
    for (const p of this.programs) p.delete();
    this.programs.length = 0;
    this.sourceOrigins.clear();
    this.compilingPrograms = [];
    this.presentProgram = null;
    this.gradeProgram = null;
    this.blocks.length = 0;
    this.restoredListeners.length = 0;
    this.meshRecipes.clear();
    this.vertexOwner.clear();
    this.instanceRecipes.clear();
    this.textureRecipes.clear();
    this.bakeOf.clear();
    this.liveTexture.clear();
    this.unitBinds.fill(UNKNOWN_BINDING);
    this.heldList.length = 0;
  }

  use(p: Program): void {
    p.use();
    this.current = p;
    if (this.hasFixedSamplers && !this.samplersSet.has(p)) {
      // A sampler uniform keeps its unit for the life of the program, so once is enough.
      this.samplersSet.add(p);
      for (const name in this.fixedSamplers) p.int(name, this.fixedSamplers[name]!);
    }
  }

  /**
   * Gives a sampler uniform a fixed texture unit in every program used from now on (set once per program, at its
   * first `use`; a program without the uniform ignores it). For a texture the renderer binds itself for every layer.
   */
  fixSampler(name: string, unit: number): void {
    this.fixedSamplers[name] = unit;
    this.hasFixedSamplers = true;
  }

  draw(m: Mesh): void {
    if (this.biasInProgram) this.syncDepthBias();
    drawMesh(this.gl, m);
  }

  /** One triangle covering the whole viewport, without vertex data: the vertex shader builds it from `gl_VertexID`. */
  drawFullscreen(): void {
    this.drawVertices(3);
  }

  /** `count` vertices as triangles without vertex data: the vertex shader builds every one from `gl_VertexID`. */
  drawVertices(count: number): void {
    if (count <= 0) return;
    if (this.biasInProgram) this.syncDepthBias();
    this.gl.bindVertexArray(this.emptyVao);
    this.gl.drawArrays(this.gl.TRIANGLES, 0, count);
  }

  /**
   * Overwrites an array buffer with `count` elements of `data` (floats, or bytes for a byte array), starting at the
   * start of the buffer or `offsetBytes` into it. `srcOffset` skips that many elements of `data` first (default 0).
   */
  writeBuffer(buffer: GpuBuffer, data: Float32Array | Uint8Array, count: number, offsetBytes = 0, srcOffset = 0): void {
    // A length of 0 would mean "everything from the offset on" to WebGL.
    if (count <= 0) return;
    const gl = this.gl;
    if (this.retainUploads) {
      // A write into a mesh's vertices is kept, so a restore after a context loss ends with the same bytes.
      const owner = this.vertexOwner.get(buffer);
      const recipe = owner ? this.meshRecipes.get(owner) : undefined;
      if (recipe) {
        // Taken out first, so the write goes to the end of the list: a restore replays the writes in their order,
        // which matters where two of them overlap.
        const patches = (recipe.patches ??= new Map());
        patches.delete(offsetBytes);
        patches.set(offsetBytes, new Uint8Array(data.buffer, data.byteOffset + srcOffset * data.BYTES_PER_ELEMENT, count * data.BYTES_PER_ELEMENT).slice());
      }
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, offsetBytes, data, srcOffset, count);
  }

  /** Unbinds the vertex array, so later buffer uploads cannot change a mesh by accident. */
  unbindMesh(): void {
    this.gl.bindVertexArray(null);
  }

  /** Uploads a mesh. `locations` are the attribute locations of the material it is drawn with. */
  createMesh(data: MeshData, locations: Readonly<Record<string, number>>, instances?: InstanceBuffer): Mesh {
    if (!this.retainUploads) return this.buildMesh(data, locations, instances);
    const m = this.gl.isContextLost() ? this.emptyMesh(data, instances) : this.buildMesh(data, locations, instances);
    this.meshRecipes.set(m, { data, base: null, locations, instances, patches: null });
    const vb = m.buffers?.[0];
    if (vb) this.vertexOwner.set(vb, m);
    return m;
  }

  /** A mesh object with nothing behind it yet: what `createMesh` hands out while the context is lost. */
  private emptyMesh(data: MeshData, instances?: InstanceBuffer): Mesh {
    const gl = this.gl;
    const lines = data.primitive === 'lines';
    const indexType = data.indices ? (data.indices instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT) : null;
    const mode = lines ? { mode: gl.LINES } : {};
    const none = null as unknown as WebGLBuffer;
    return {
      vao: null as unknown as WebGLVertexArrayObject,
      count: data.count,
      indexType,
      triangles: lines ? 0 : data.count / 3,
      instances: instances ? (instances.floats * 4) / instances.layout.stride : 0,
      ...mode,
      buffers: [],
      bytes: data.vertices.byteLength + (data.indices?.byteLength ?? 0),
      source: { vertices: none, indices: null, layout: data.layout, indexType, count: data.count, ...mode },
    };
  }

  private buildMesh(data: MeshData, locations: Readonly<Record<string, number>>, instances?: InstanceBuffer): Mesh {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    if (!vao) throw new Error('Cannot create a VAO');
    gl.bindVertexArray(vao);
    const vb = createBuffer(gl, gl.ARRAY_BUFFER, data.vertices);
    this.track(vb, 'buffers', data.vertices.byteLength);
    bindAttribs(gl, vb, data.layout.stride, this.attribSpecs(data.layout, locations, 0));
    if (instances) bindAttribs(gl, instances.buffer, instances.layout.stride, this.attribSpecs(instances.layout, locations, 1));
    const buffers = [vb];
    let ib: WebGLBuffer | null = null;
    if (data.indices) {
      ib = createBuffer(gl, gl.ELEMENT_ARRAY_BUFFER, data.indices);
      this.track(ib, 'buffers', data.indices.byteLength);
      buffers.push(ib);
    }
    gl.bindVertexArray(null);
    this.vaos.add(vao);
    const lines = data.primitive === 'lines';
    const indexType = data.indices ? (data.indices instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT) : null;
    const mode = lines ? { mode: gl.LINES } : {};
    return {
      vao,
      count: data.count,
      indexType,
      triangles: lines ? 0 : data.count / 3,
      instances: instances ? (instances.floats * 4) / instances.layout.stride : 0,
      ...mode,
      buffers,
      bytes: data.vertices.byteLength + (data.indices?.byteLength ?? 0),
      source: { vertices: vb, indices: ib, layout: data.layout, indexType, count: data.count, ...mode },
    };
  }

  /**
   * A mesh that draws the vertex and index buffers of `base` (no new upload, `bytes` 0), with its own attribute
   * locations and optionally its own instance buffer. Deleting it leaves `base`'s buffers alone; delete `base` last.
   */
  shareMesh(base: Mesh, locations: Readonly<Record<string, number>>, instances?: InstanceBuffer): Mesh {
    const m = this.buildShared(base, locations, instances);
    if (this.retainUploads) this.meshRecipes.set(m, { data: null, base, locations, instances, patches: null });
    return m;
  }

  private buildShared(base: Mesh, locations: Readonly<Record<string, number>>, instances?: InstanceBuffer): Mesh {
    const src = base.source;
    if (!src) throw new Error('shareMesh: the base mesh has no source buffers');
    const gl = this.gl;
    const vao = gl.createVertexArray();
    if (!vao && !(this.retainUploads && gl.isContextLost())) throw new Error('Cannot create a VAO');
    gl.bindVertexArray(vao);
    bindAttribs(gl, src.vertices, src.layout.stride, this.attribSpecs(src.layout, locations, 0));
    if (instances) bindAttribs(gl, instances.buffer, instances.layout.stride, this.attribSpecs(instances.layout, locations, 1));
    if (src.indices) gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, src.indices);
    gl.bindVertexArray(null);
    if (vao) this.vaos.add(vao);
    return {
      vao: vao as WebGLVertexArrayObject,
      count: src.count,
      indexType: src.indexType,
      triangles: src.mode !== undefined ? 0 : src.count / 3,
      instances: instances ? (instances.floats * 4) / instances.layout.stride : 0,
      ...(src.mode !== undefined ? { mode: src.mode } : {}),
      buffers: [],
      bytes: 0,
      source: src,
    };
  }

  /** Uploads a per-instance stream that is rewritten often (culling). */
  createInstances(data: InstanceData): InstanceBuffer {
    const gl = this.gl;
    if (this.retainUploads && gl.isContextLost()) {
      const waiting: InstanceBuffer = { buffer: null as unknown as GpuBuffer, layout: data.layout, floats: data.data.length };
      this.instanceRecipes.set(waiting, data);
      return waiting;
    }
    const buffer = createBuffer(gl, gl.ARRAY_BUFFER, data.data, gl.DYNAMIC_DRAW);
    this.track(buffer, 'buffers', data.data.byteLength);
    const b: InstanceBuffer = { buffer, layout: data.layout, floats: data.data.length };
    if (this.retainUploads) this.instanceRecipes.set(b, data);
    return b;
  }

  deleteMesh(m: Mesh): void {
    this.vaos.delete(m.vao);
    this.gl.deleteVertexArray(m.vao);
    for (const b of m.buffers ?? []) {
      this.untrack(b);
      this.vertexOwner.delete(b);
      this.gl.deleteBuffer(b);
    }
    this.meshRecipes.delete(m);
  }

  deleteInstances(b: InstanceBuffer): void {
    this.untrack(b.buffer);
    this.instanceRecipes.delete(b);
    this.gl.deleteBuffer(b.buffer);
  }

  /** Uploads a texture. */
  createTexture(data: TextureData): Texture {
    const gl = this.gl;
    const make = (): WebGLTexture => {
      const f = textureFormat(gl, data.format);
      const made = createTexture(gl, { ...f, width: data.width, height: data.height, data: data.data, ...sampling(gl, data) });
      if (data.filter === 'mipmap') this.finishMipmaps(made, data);
      return made;
    };
    const t = this.newTexture(make);
    if (data.format === 'rgba8' && data.filter !== 'mipmap') {
      this.rgba8Atlases.set(t, { width: data.width, height: data.height, retained: this.retainUploads ? data.data : undefined });
    }
    this.track(t, 'textures', textureBytes(data.width, data.height, texelBytes(data.format), data.filter === 'mipmap'));
    return t;
  }

  /** Uploads a changed rectangle from the RGBA8 atlas supplied to createTexture (without mipmaps).
   * Mutate the backing bytes first: context restoration will then rebuild the same atlas. */
  updateRgba8Region(texture: Texture, source: Uint8Array, rowPixels: number, x: number, y: number, width: number, height: number): void {
    const atlas = this.rgba8Atlases.get(texture);
    if (!atlas || rowPixels !== atlas.width || (atlas.retained && atlas.retained !== source))
      throw new TypeError('Expected the backing atlas of an RGBA8 texture without mipmaps');
    if (![x, y, width, height].every(Number.isSafeInteger) || width < 1 || height < 1 || x < 0 || y < 0 ||
        x + width > atlas.width || y + height > atlas.height || source.length < 4 * ((y + height - 1) * rowPixels + x + width))
      throw new RangeError('Invalid RGBA8 upload rectangle');
    const gl = this.gl;
    if (gl.isContextLost()) return;
    const unit = TEXTURE_UNITS.spare;
    const previousUnit = this.activeUnit;
    const previous = this.unitBinds[unit * 3];
    this.texture(unit, texture);
    try {
      gl.pixelStorei(gl.UNPACK_ROW_LENGTH, rowPixels);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, width, height, gl.RGBA, gl.UNSIGNED_BYTE, source, 4 * (y * rowPixels + x));
    } finally {
      gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
      const restore = previous === UNKNOWN_BINDING ? null : previous ?? null;
      gl.bindTexture(gl.TEXTURE_2D, restore);
      this.noteBind(0, restore);
      if (previousUnit !== unit) {
        gl.activeTexture(gl.TEXTURE0 + previousUnit);
        this.activeUnit = previousUnit;
      }
    }
  }

  deleteTexture(t: Texture): void {
    this.rgba8Atlases.delete(t);
    this.untrack(t);
    this.textureRecipes.delete(t);
    const bake = this.bakeOf.get(t);
    if (bake) {
      this.bakeOf.delete(t);
      bake.alive--;
    }
    const live = this.liveTexture.get(t);
    if (live !== undefined) {
      this.liveTexture.delete(t);
      this.gl.deleteTexture(live);
      this.textureGone(live);
    } else {
      this.gl.deleteTexture(t);
      this.textureGone(t);
    }
  }

  /**
   * Runs `fs` once over a full-screen triangle of `width × height` into new RGBA8 targets and returns them.
   * Inputs are uploaded, bound to the units 0, 1, … and deleted afterwards.
   */
  bake(label: string, fs: string, width: number, height: number, inputs: readonly BakeInput[], uniforms: Uniforms, targets: readonly TextureSampling[]): Texture[] {
    const run = (): WebGLTexture[] => this.runBake(label, fs, width, height, inputs, uniforms, targets);
    const lost = this.retainUploads && this.gl.isContextLost();
    // While the context is lost the caller gets handles with nothing behind them; the bake runs on restore.
    const outs: Texture[] = lost ? targets.map(() => ({}) as Texture) : run();
    outs.forEach((t, i) => this.track(t, 'textures', textureBytes(width, height, 4, targets[i]!.filter === 'mipmap')));
    if (this.retainUploads) {
      const recipe: BakeRecipe = { keys: outs.slice(), alive: outs.length, run };
      for (const t of outs) {
        this.bakeOf.set(t, recipe);
        if (lost) this.liveTexture.set(t, null);
      }
    }
    return outs;
  }

  private runBake(label: string, fs: string, width: number, height: number, inputs: readonly BakeInput[], uniforms: Uniforms, targets: readonly TextureSampling[]): WebGLTexture[] {
    const gl = this.gl;
    const inputTextures = inputs.map((i) => this.createTexture(i.texture));
    const outs = targets.map((t) => createTexture(gl, { ...textureFormat(gl, 'rgba8'), width, height, ...sampling(gl, t) }));
    if (outs.length > 0) this.noteBind(0, outs[outs.length - 1]!);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    outs.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0));
    gl.drawBuffers(outs.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error(`Bake target of ${label} is incomplete`);

    const prog = new Program(gl, label, FULLSCREEN_VS, fs, {}, false, { fs: this.sourceOrigins.get(fs) });
    prog.use();
    // The bake program is used behind the device's back and deleted below.
    this.current = null;
    gl.viewport(0, 0, width, height);
    this.setState({ depthTest: false, cullBack: false, blend: null, alphaToCoverage: false, polygonOffset: null });
    inputs.forEach((input, unit) => {
      this.texture(unit, inputTextures[unit]!);
      prog.int(input.sampler, unit);
    });
    for (const [name, v] of Object.entries(uniforms)) prog.set(name, v);
    this.drawFullscreen();
    gl.bindVertexArray(null);

    // Back to the canvas, as ever. With an offscreen main target: back to whatever `target` bound, so a bake in the
    // middle of a pass does not send the rest of the pass to the canvas.
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.offscreen() ? this.boundFbo : null);
    gl.deleteFramebuffer(fbo);
    for (const t of inputTextures) this.deleteTexture(t);
    gl.deleteProgram(prog.handle);
    outs.forEach((t, i) => {
      if (targets[i]!.filter === 'mipmap') this.finishMipmaps(t, targets[i]!);
    });
    return outs;
  }

  private finishMipmaps(t: Texture, s: TextureSampling): void {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, t);
    this.noteBind(0, t);
    gl.generateMipmap(gl.TEXTURE_2D);
    const aniso = s.anisotropy ? gl.getExtension('EXT_texture_filter_anisotropic') : null;
    if (aniso && s.anisotropy) {
      const max = gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number;
      gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(s.anisotropy, max));
    }
  }

  private attribSpecs(layout: VertexLayout, locations: Readonly<Record<string, number>>, divisor: number): AttribSpec[] {
    const specs: AttribSpec[] = [];
    for (const a of layout.attribs) {
      const loc = locations[a.name];
      if (loc === undefined) continue;
      specs.push({ loc, size: a.size, type: scalarType(this.gl, a.type), normalized: a.normalized ?? false, integer: a.integer ?? false, offset: a.offset, divisor });
    }
    return specs;
  }

  /** Hands the queued commands to the graphics card without waiting for them. */
  flush(): void {
    this.gl.flush();
  }

  /**
   * Samples per pixel of the main target: the offscreen target's in the reversed and logarithmic depth modes (as
   * allocated, so 0 after a fallback without samples; before the first frame the count it would ask for), the
   * canvas's otherwise (0 without antialiasing). Queries the context; meant for statistics, not for every frame.
   */
  mainSamples(): number {
    const gl = this.gl;
    if (this.offscreen()) return this.scene ? this.scene.samples : this.sceneFormat !== 'rgba8' ? this.floatSamples(this.sceneFormat) : Math.min(this.sceneSamples, gl.getParameter(gl.MAX_SAMPLES) as number);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const samples = gl.getParameter(gl.SAMPLES) as number;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.boundFbo);
    return samples;
  }

  /**
   * Waits until the graphics card has finished all work (by reading one pixel). A read into a client array has to
   * return the pixel, so the call blocks until every command before it that the bound target depends on is done.
   */
  finish(): void {
    const px = new Uint8Array(4);
    this.gl.readPixels(0, 0, 1, 1, this.gl.RGBA, this.gl.UNSIGNED_BYTE, px);
  }
}

/** Bytes of a 2D texture; a full mipmap chain adds a third. */
function textureBytes(width: number, height: number, texel: number, mipmaps: boolean): number {
  const base = width * height * texel;
  return mipmaps ? Math.round((base * 4) / 3) : base;
}

/** Bytes of a texel of a colour target. */
const targetTexel = (f: ColorTargetFormat): number => (f === 'rgba16f' ? 8 : 4);

/** What WebGL calls a colour format. */
function storage(gl: WebGL2RenderingContext, f: ColorTargetFormat): { internalFormat: number; format: number; type: number } {
  if (f === 'rgba16f') return { internalFormat: gl.RGBA16F, format: gl.RGBA, type: gl.HALF_FLOAT };
  if (f === 'rg11b10f') return { internalFormat: gl.R11F_G11F_B10F, format: gl.RGB, type: gl.HALF_FLOAT };
  return { internalFormat: gl.RGBA8, format: gl.RGBA, type: gl.UNSIGNED_BYTE };
}

/** True where the context can draw into the format; asking for the extension is what switches it on. */
function drawable(gl: WebGL2RenderingContext, f: ColorTargetFormat): boolean {
  if (f === 'rgba8') return true;
  return gl.getExtension('EXT_color_buffer_float') !== null || (f === 'rgba16f' && gl.getExtension('EXT_color_buffer_half_float') !== null);
}

/** Bytes of the textures of a colour target. */
function colorTargetBytes(t: ColorTarget): number {
  return t.width * t.height * t.textures.length * targetTexel(t.format);
}

/** Bytes of a volume or cube target. */
function layeredBytes(t: VolumeTarget | CubeTarget): number {
  if (t.kind === 'cube') return 6 * t.size * t.size * targetTexel(t.format);
  return t.width * t.height * t.depth * (t.format === 'r8' ? 1 : 4);
}

function blendFactor(gl: GL, b: BlendFactor): number {
  switch (b) {
    case 'zero':
      return gl.ZERO;
    case 'one':
      return gl.ONE;
    case 'src-alpha':
      return gl.SRC_ALPHA;
    case 'one-minus-src-alpha':
      return gl.ONE_MINUS_SRC_ALPHA;
  }
}

function sameBlend(a: BlendSpec | null, b: BlendSpec | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.src === b.src && a.dst === b.dst && (a.srcAlpha ?? a.src) === (b.srcAlpha ?? b.src) && (a.dstAlpha ?? a.dst) === (b.dstAlpha ?? b.dst);
}

function samePair(a: readonly [number, number] | null, b: readonly [number, number] | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a[0] === b[0] && a[1] === b[1];
}

function scalarType(gl: GL, t: ScalarType): number {
  switch (t) {
    case 'f32':
      return gl.FLOAT;
    case 'i8':
      return gl.BYTE;
    case 'u8':
      return gl.UNSIGNED_BYTE;
    case 'i16':
      return gl.SHORT;
    case 'u16':
      return gl.UNSIGNED_SHORT;
    case 'i32':
      return gl.INT;
    case 'u32':
      return gl.UNSIGNED_INT;
  }
}

function textureFormat(gl: GL, f: TextureFormat): { internalFormat: number; format: number; type: number } {
  switch (f) {
    case 'r8':
      return { internalFormat: gl.R8, format: gl.RED, type: gl.UNSIGNED_BYTE };
    case 'r8ui':
      return { internalFormat: gl.R8UI, format: gl.RED_INTEGER, type: gl.UNSIGNED_BYTE };
    case 'rg8':
      return { internalFormat: gl.RG8, format: gl.RG, type: gl.UNSIGNED_BYTE };
    case 'rgba8':
      return { internalFormat: gl.RGBA8, format: gl.RGBA, type: gl.UNSIGNED_BYTE };
  }
}

function sampling(gl: GL, s: TextureSampling): { minFilter: number; magFilter: number; wrap?: number } {
  const wrap = s.wrap === 'repeat' ? { wrap: gl.REPEAT } : {};
  if (s.filter === 'mipmap') return { minFilter: gl.LINEAR_MIPMAP_LINEAR, magFilter: gl.LINEAR, ...wrap };
  if (s.filter === 'linear') return { minFilter: gl.LINEAR, magFilter: gl.LINEAR, ...wrap };
  return { minFilter: gl.NEAREST, magFilter: gl.NEAREST, ...wrap };
}
