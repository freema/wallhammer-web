// Thin layer over WebGL2: programs, buffers, textures. No fallback paths for older browsers.

import type { VertexLayout } from '../base/data.ts';
import type { UniformValue } from '../base/material.ts';
import type { DepthMode } from '../base/view.ts';

export type GL = WebGL2RenderingContext;
/** Opaque GPU objects, so modules above gpu can hold them without naming WebGL. */
export type Texture = WebGLTexture;
export type GpuBuffer = WebGLBuffer;

/** A surface that can hand out a WebGL2 context: an on-screen or offscreen canvas. */
export interface ContextSource {
  getContext(contextId: 'webgl2', options?: WebGLContextAttributes): WebGL2RenderingContext | null;
}

/** Samples per pixel of the main target that can be asked for (`Device.setMainSamples`). */
export type MainSamples = 0 | 2 | 4;

/**
 * Creates the WebGL2 context. `depth` is the depth mode the device will be asked for (`Device.setDepthMode`): in the
 * reversed and logarithmic modes the device draws into its own multisampled target with a 32-bit float depth buffer
 * and copies the result to the canvas, so the canvas itself is created without antialiasing and without depth.
 * `samples` is what the device will be asked for with `Device.setMainSamples`. Unset: the canvas's own antialiasing
 * (standard mode) or 4 samples (the other modes), as before. In the standard mode 0 makes the canvas without
 * antialiasing, 4 with it (the browser's usual count) and 2 makes it plain, as the device then draws offscreen.
 * `readableDepth` is what the device will be asked for with `Device.setReadableDepth`: true makes the canvas plain in
 * the standard mode too, as the device then draws offscreen.
 */
export function createContext(canvas: ContextSource, depth: DepthMode = 'standard', samples?: MainSamples, readableDepth = false): GL {
  const own = depth === 'standard' && samples !== 2 && !readableDepth;
  const gl = canvas.getContext('webgl2', {
    antialias: own && samples !== 0,
    alpha: false,
    depth: own,
    stencil: false,
    powerPreference: 'high-performance',
    preserveDrawingBuffer: false,
  });
  if (!gl) throw new Error('This browser does not support WebGL2.');
  return gl;
}

/** Name of the graphics device as reported by the browser. */
export function rendererName(gl: GL): string {
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  return String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
}

interface ShaderStage {
  handle: WebGLShader;
  owners: number;
}

// Keep stages only while links that use them are pending. Uniform values
// and bindings belong to each linked program and are never shared.
const linkingStages = new WeakMap<GL, Map<number, Map<string, ShaderStage>>>();

function acquireShader(gl: GL, type: number, src: string, share: boolean): WebGLShader {
  let stages = linkingStages.get(gl);
  if (share && !stages) linkingStages.set(gl, stages = new Map());
  let sources = share ? stages?.get(type) : undefined;
  if (share && stages && !sources) stages.set(type, sources = new Map());
  const stage = sources?.get(src);
  if (stage) {
    stage.owners++;
    return stage.handle;
  }
  const handle = gl.createShader(type);
  if (!handle) throw new Error('Cannot create a shader');
  try {
    gl.shaderSource(handle, src);
    gl.compileShader(handle);
  } catch (error) {
    gl.deleteShader(handle);
    throw error;
  }
  sources?.set(src, { handle, owners: 1 });
  return handle;
}

function releaseShader(gl: GL, type: number, src: string, handle: WebGLShader): void {
  const sources = linkingStages.get(gl)?.get(type);
  const stage = sources?.get(src);
  if (stage?.handle === handle) {
    if (--stage.owners > 0) return;
    sources!.delete(src);
  }
  gl.deleteShader(handle);
}

function linkStages(gl: GL, program: WebGLProgram, vs: string, fs: string, attribs: Record<string, number>, share: boolean) {
  let v: WebGLShader | undefined, f: WebGLShader | undefined;
  try {
    v = acquireShader(gl, gl.VERTEX_SHADER, vs, share);
    f = acquireShader(gl, gl.FRAGMENT_SHADER, fs, share);
    gl.attachShader(program, v);
    gl.attachShader(program, f);
    for (const [name, location] of Object.entries(attribs)) gl.bindAttribLocation(program, location, name);
    gl.linkProgram(program);
    return { v, f };
  } catch (error) {
    if (v) releaseShader(gl, gl.VERTEX_SHADER, vs, v);
    if (f) releaseShader(gl, gl.FRAGMENT_SHADER, fs, f);
    gl.deleteProgram(program);
    throw error;
  }
}

/**
 * Where a stretch of an expanded shader source came from: from line `at` of the expanded text on (1-based), the lines
 * of the include `include` (null: the program's own text) from its line `line` on. A source's stretches are in the
 * order of `at`; the renderer's include expansion makes them (`Device.noteSourceOrigins`).
 */
export interface SourceStretch {
  at: number;
  include: string | null;
  line: number;
}

/** A line a compile log names: its number in the expanded source (`at`) and where it came from. */
export interface FaultSpot {
  at: number;
  /** The include the line came from; null for the program's own text or a source without a line map. */
  include: string | null;
  /** The line within that include (or own text); equals `at` without a line map. */
  line: number;
}

/**
 * What is wrong with a program that failed: the stage that failed (`'link'` when both stages compiled), the driver's
 * log, the lines the log names (`spots`, each with the include it came from) and the source lines around them
 * (`lines`: numbered, the named ones marked with `>`, each with its origin `<include>:line` or `own:line` when the
 * source came through the renderer's includes; empty for a link failure or a log that names no line).
 */
export interface ProgramFault {
  label: string;
  stage: 'vertex' | 'fragment' | 'link';
  log: string;
  lines: string[];
  spots: FaultSpot[];
}

/** Lines of source shown before and after a line a compile log names. */
const FAULT_CONTEXT = 3;
/** Most lines a fault quotes around (the first ones the log names). */
const FAULT_LINES_NAMED = 5;

/** The source line numbers a compile log names: `ERROR: 0:12: …` (most drivers) or `0:12(5): error: …` (Mesa). */
function namedLines(log: string): number[] {
  const out = new Set<number>();
  for (const m of log.matchAll(/(?:^|\s)\d+:(\d+)(?=[:(])/gm)) out.add(Number(m[1]));
  return [...out].sort((a, b) => a - b).slice(0, FAULT_LINES_NAMED);
}

/** Where line `n` of an expanded source came from (the last stretch that starts at or before it). */
function originOf(n: number, stretches: readonly SourceStretch[] | null): FaultSpot {
  if (!stretches) return { at: n, include: null, line: n };
  let found: SourceStretch | null = null;
  for (const s of stretches) {
    if (s.at > n) break;
    found = s;
  }
  return found ? { at: n, include: found.include, line: found.line + (n - found.at) } : { at: n, include: null, line: n };
}

/** The origin of a line as text: `<include>:line`, or `own:line` for the program's own text. */
const originText = (o: FaultSpot): string => (o.include === null ? `own:${o.line}` : `<${o.include}>:${o.line}`);

/** One numbered line of source, marked with `>` when the log names it; with a line map, its origin after the number. */
const numberedLine = (n: number, text: string, named: boolean, stretches: readonly SourceStretch[] | null): string =>
  `${named ? '>' : ' '}${String(n).padStart(4)}${stretches ? ` ${originText(originOf(n, stretches))}` : ''}: ${text}`;

/** The source lines around the lines a compile log names, `...` between stretches that do not touch. */
function faultLines(src: string, log: string, stretches: readonly SourceStretch[] | null): string[] {
  const named = namedLines(log);
  if (named.length === 0) return [];
  const source = src.split('\n');
  const out: string[] = [];
  let last = 0;
  for (const at of named) {
    const from = Math.max(last + 1, at - FAULT_CONTEXT, 1);
    const to = Math.min(source.length, at + FAULT_CONTEXT);
    if (from > to) continue;
    if (last > 0 && from > last + 1) out.push('  ...');
    for (let n = from; n <= to; n++) out.push(numberedLine(n, source[n - 1]!, named.includes(n), stretches));
    last = to;
  }
  return out;
}

/** The fault of a stage that did not compile, from its log, source and line map. */
function stageFault(gl: GL, sh: WebGLShader, src: string, label: string, stage: 'vertex' | 'fragment', stretches: readonly SourceStretch[] | null): ProgramFault {
  const log = gl.getShaderInfoLog(sh) ?? '';
  return { label, stage, log, lines: faultLines(src, log, stretches), spots: namedLines(log).map((n) => originOf(n, stretches)) };
}

/**
 * The error a program's first use throws for its fault: the log, where the named lines came from and, for a stage,
 * its whole source numbered (with each line's origin when there is a line map).
 */
function faultError(f: ProgramFault, src: string, stretches: readonly SourceStretch[] | null): Error {
  if (f.stage === 'link') return new Error(`Program ${f.label} failed to link: ${f.log}`);
  const named = namedLines(f.log);
  const numbered = src
    .split('\n')
    .map((l, i) => numberedLine(i + 1, l, named.includes(i + 1), stretches))
    .join('\n');
  const where = stretches ? f.spots.map((s) => `line ${s.at} is ${s.include === null ? `line ${s.line} of the program's own text` : `line ${s.line} of <${s.include}>`}\n`).join('') : '';
  return new Error(`Shader ${f.label} (${f.stage}) failed to compile:\n${f.log}\n${where}${numbered}`);
}

/** The line maps of a program's two sources, where known. */
export interface ProgramOrigins {
  vs?: readonly SourceStretch[] | undefined;
  fs?: readonly SourceStretch[] | undefined;
}

/** Uniform blocks shared by all programs and their fixed binding points. */
export const UBO_BINDING = { Frame: 0, Palette: 1, PointLights: 2 } as const;

/** `KHR_parallel_shader_compile` of a context, looked up once (null without the extension). */
const parallelCompile = new WeakMap<GL, { COMPLETION_STATUS_KHR: number } | null>();
function parallelExt(gl: GL): { COMPLETION_STATUS_KHR: number } | null {
  let e = parallelCompile.get(gl);
  if (e === undefined) {
    e = gl.getExtension('KHR_parallel_shader_compile') as { COMPLETION_STATUS_KHR: number } | null;
    parallelCompile.set(gl, e);
  }
  return e;
}

/** Forgets the extension objects looked up for a context: after a context loss they belong to the old context. */
export function forgetContextExtensions(gl: GL): void {
  parallelCompile.delete(gl);
  linkingStages.delete(gl);
}

/**
 * A shader program. Compiling and linking are only started here; the result is checked on first use (or by
 * `settle()`), so a batch of programs made together compiles in parallel in the driver instead of one after another.
 * With `KHR_parallel_shader_compile`, `isComplete()` tells without blocking whether the driver is done. `check()`
 * reads the result without throwing (`Device.checkPrograms`); a program that failed still throws on its first use.
 */
export class Program {
  /** The WebGL program. Replaced by `restore` after a context loss, so read it when it is needed. */
  handle: WebGLProgram;
  /** What the program was made from, kept so it can be made again (`restore`), with the line maps of its sources. */
  private readonly made: { label: string; vs: string; fs: string; attribs: Record<string, number>; share: boolean; origins: ProgramOrigins };
  private readonly gl: GL;
  private readonly locations = new Map<string, WebGLUniformLocation | null>();
  private pending: { label: string; vs: string; fs: string; v: WebGLShader; f: WebGLShader } | null;
  /** What the check found wrong (null: nothing, or not checked yet) and whether a use has thrown it already. */
  private fault: ProgramFault | null = null;
  private faultThrown = false;
  /** Last value of `u_whDepthBias` set on this program (a uniform starts at 0). */
  private biasFactor = 0;
  private biasUnits = 0;
  /** Set by `delete`: every use afterwards throws. */
  private deleted = false;

  /**
   * `attribs` assigns fixed numbers to attribute names so one VAO can be shared between programs. `origins` are the
   * line maps of the two sources (`SourceStretch`), for faults that name the include a line came from.
   */
  constructor(gl: GL, label: string, vs: string, fs: string, attribs: Record<string, number> = {}, share = false, origins: ProgramOrigins = {}) {
    this.gl = gl;
    this.made = { label, vs, fs, attribs, share, origins };
    // A program made while the context is lost has nothing behind it until `restore`.
    if (gl.isContextLost()) {
      this.handle = null as unknown as WebGLProgram;
      this.pending = null;
      return;
    }
    const p = gl.createProgram();
    if (!p) throw new Error('Cannot create a program');
    const { v, f } = linkStages(gl, p, vs, fs, attribs, share);
    this.handle = p;
    this.pending = { label, vs, fs, v, f };
  }

  /**
   * Makes the program again in a fresh context (after a context loss): compiles and links the same sources and
   * forgets every uniform location and value of the old one. As after construction, the status is checked on first use.
   */
  restore(): void {
    const gl = this.gl;
    const { label, vs, fs, attribs, share } = this.made;
    this.locations.clear();
    this.biasFactor = 0;
    this.biasUnits = 0;
    this.fault = null;
    this.faultThrown = false;
    const p = gl.createProgram();
    if (!p) {
      this.pending = null;
      return;
    }
    const { v, f } = linkStages(gl, p, vs, fs, attribs, share);
    this.handle = p;
    this.pending = { label, vs, fs, v, f };
  }

  /** True when the program is checked, or the driver reports it finished (always true without the extension). */
  isComplete(): boolean {
    if (!this.pending) return true;
    const ext = parallelExt(this.gl);
    return !ext || this.gl.getProgramParameter(this.handle, ext.COMPLETION_STATUS_KHR) === true;
  }

  /**
   * Waits for the driver if needed, checks compile and link status and binds uniform blocks. A program that failed
   * throws its fault (with the log and the numbered source) here once: on the first call after the check.
   */
  settle(): void {
    if (this.deleted) throw new Error(`Shader ${this.made.label}: the program is used after its delete (Device.deleteProgram)`);
    this.inspect();
    if (!this.fault || this.faultThrown) return;
    this.faultThrown = true;
    const vertex = this.fault.stage === 'vertex';
    throw faultError(this.fault, vertex ? this.made.vs : this.made.fs, (vertex ? this.made.origins.vs : this.made.origins.fs) ?? null);
  }

  /**
   * Settles the program as `settle` does, without throwing: what is wrong with it, or null when it compiled and
   * linked (and while the context is lost, when nothing can be read). A failed program is reported by every call.
   */
  check(): ProgramFault | null {
    if (this.pending && this.gl.isContextLost()) return null;
    this.inspect();
    return this.fault;
  }

  /** Reads the status of a pending compile and link once: keeps the fault, releases the stages, binds the blocks. */
  private inspect(): void {
    const q = this.pending;
    if (!q) return;
    this.pending = null;
    const gl = this.gl;
    const p = this.handle;
    try {
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
        const origins = this.made.origins;
        if (!gl.getShaderParameter(q.v, gl.COMPILE_STATUS)) this.fault = stageFault(gl, q.v, q.vs, q.label, 'vertex', origins.vs ?? null);
        else if (!gl.getShaderParameter(q.f, gl.COMPILE_STATUS)) this.fault = stageFault(gl, q.f, q.fs, q.label, 'fragment', origins.fs ?? null);
        else this.fault = { label: q.label, stage: 'link', log: gl.getProgramInfoLog(p) ?? '', lines: [], spots: [] };
      }
    } finally {
      releaseShader(gl, gl.VERTEX_SHADER, q.vs, q.v);
      releaseShader(gl, gl.FRAGMENT_SHADER, q.fs, q.f);
    }
    if (this.fault) return;
    for (const [name, binding] of Object.entries(UBO_BINDING)) {
      const idx = gl.getUniformBlockIndex(p, name);
      if (idx !== gl.INVALID_INDEX) gl.uniformBlockBinding(p, idx, binding);
    }
  }

  /** Whether `settle` has something left to do: a pending compile, or a fault not thrown yet (or the program is deleted). */
  private get unsettled(): boolean {
    return this.pending !== null || (this.fault !== null && !this.faultThrown) || this.deleted;
  }

  /**
   * Deletes the program on the graphics card and releases its stages; a use afterwards throws. Call it through
   * `Device.deleteProgram`, which also forgets the program (no check, no restore). Calling it again does nothing.
   */
  delete(): void {
    if (this.deleted) return;
    this.deleted = true;
    const gl = this.gl;
    const q = this.pending;
    this.pending = null;
    if (q) {
      releaseShader(gl, gl.VERTEX_SHADER, q.vs, q.v);
      releaseShader(gl, gl.FRAGMENT_SHADER, q.fs, q.f);
    }
    if (this.handle) gl.deleteProgram(this.handle);
    this.locations.clear();
  }

  use(): void {
    if (this.unsettled) this.settle();
    this.gl.useProgram(this.handle);
  }

  loc(name: string): WebGLUniformLocation | null {
    let l = this.locations.get(name);
    if (l === undefined) {
      if (this.unsettled) this.settle();
      l = this.gl.getUniformLocation(this.handle, name);
      this.locations.set(name, l);
    }
    return l;
  }

  // Uniform setters for the program in use. A name the shader does not use is ignored, as in WebGL.
  int(name: string, v: number): void {
    this.gl.uniform1i(this.loc(name), v);
  }
  ivec4(name: string, x: number, y: number, z: number, w: number): void {
    this.gl.uniform4i(this.loc(name), x, y, z, w);
  }
  float(name: string, v: number): void {
    this.gl.uniform1f(this.loc(name), v);
  }
  vec2(name: string, x: number, y: number): void {
    this.gl.uniform2f(this.loc(name), x, y);
  }
  vec3(name: string, x: number, y: number, z: number): void {
    this.gl.uniform3f(this.loc(name), x, y, z);
  }
  vec3v(name: string, v: ArrayLike<number>): void {
    this.gl.uniform3fv(this.loc(name), v as Float32List);
  }
  /** A `vec4` array uniform (`uniform vec4 name[n]`): `v` holds 4 floats per element, as many elements as it fills. */
  vec4v(name: string, v: ArrayLike<number>): void {
    this.gl.uniform4fv(this.loc(name), v as Float32List);
  }
  mat4(name: string, m: Float32Array): void {
    this.gl.uniformMatrix4fv(this.loc(name), false, m);
  }

  /**
   * Depth offset `[factor, units]` for a program that writes its own depth (logarithmic depth mode) and so gets no
   * polygon offset from the pipeline: sets `u_whDepthBias` of the program in use, only when the value changes.
   * The device calls it before a draw.
   */
  depthBias(factor: number, units: number): void {
    if (factor === this.biasFactor && units === this.biasUnits) return;
    this.biasFactor = factor;
    this.biasUnits = units;
    this.gl.uniform2f(this.loc('u_whDepthBias'), factor, units);
  }

  /** Sets a uniform from its tagged value. */
  set(name: string, v: UniformValue): void {
    const gl = this.gl;
    const l = this.loc(name);
    if (l === null) return;
    if ('int' in v) gl.uniform1i(l, v.int);
    else if ('float' in v) gl.uniform1f(l, v.float);
    else if ('vec2' in v) gl.uniform2f(l, v.vec2[0], v.vec2[1]);
    else if ('vec3' in v) gl.uniform3f(l, v.vec3[0], v.vec3[1], v.vec3[2]);
    else if ('vec4' in v) gl.uniform4f(l, v.vec4[0], v.vec4[1], v.vec4[2], v.vec4[3]);
    else if ('ivec4' in v) gl.uniform4i(l, v.ivec4[0], v.ivec4[1], v.ivec4[2], v.ivec4[3]);
    else gl.uniformMatrix4fv(l, false, v.mat4);
  }
}

export function createBuffer(gl: GL, target: number, data: ArrayBufferView, usage: number = gl.STATIC_DRAW): WebGLBuffer {
  const b = gl.createBuffer();
  if (!b) throw new Error('Cannot create a buffer');
  gl.bindBuffer(target, b);
  gl.bufferData(target, data, usage);
  return b;
}

/** Description of one attribute in an interleaved buffer. */
export interface AttribSpec {
  loc: number;
  size: number;
  type: number;
  normalized?: boolean;
  /** Integer attribute (ivec/uvec in the shader). */
  integer?: boolean;
  offset: number;
  /** 1 = one value per instance. */
  divisor?: number;
}

export function bindAttribs(gl: GL, buffer: WebGLBuffer, stride: number, specs: AttribSpec[]): void {
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  for (const s of specs) {
    gl.enableVertexAttribArray(s.loc);
    if (s.integer) gl.vertexAttribIPointer(s.loc, s.size, s.type, stride, s.offset);
    else gl.vertexAttribPointer(s.loc, s.size, s.type, s.normalized ?? false, stride, s.offset);
    if (s.divisor) gl.vertexAttribDivisor(s.loc, s.divisor);
  }
}

export interface TextureOptions {
  internalFormat: number;
  format: number;
  type: number;
  width: number;
  height: number;
  data?: ArrayBufferView | null;
  minFilter?: number;
  magFilter?: number;
  wrap?: number;
  mipmaps?: boolean;
}

export function createTexture(gl: GL, o: TextureOptions): WebGLTexture {
  const t = tryCreateTexture(gl, o);
  if (!t) throw new Error('Cannot create a texture');
  return t;
}

/** `createTexture`, or null where the context hands out no texture (for callers that fall back or give up quietly). */
export function tryCreateTexture(gl: GL, o: TextureOptions): WebGLTexture | null {
  const t = gl.createTexture();
  if (!t) return null;
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, o.internalFormat, o.width, o.height, 0, o.format, o.type, o.data ?? null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, o.minFilter ?? gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, o.magFilter ?? gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, o.wrap ?? gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, o.wrap ?? gl.CLAMP_TO_EDGE);
  if (o.mipmaps) gl.generateMipmap(gl.TEXTURE_2D);
  return t;
}

/** A mesh ready to be drawn with a single call. */
export interface Mesh {
  vao: WebGLVertexArrayObject;
  /** Index count, or vertex count when the mesh has no indices. */
  count: number;
  indexType: number | null;
  triangles: number;
  /** Instance count, 0 = no instancing. */
  instances: number;
  /** Primitive kind, default is triangles (`gl.TRIANGLES`). Lines: `gl.LINES`. */
  mode?: number;
  /** Buffers owned by this mesh, deleted with it (a shared instance buffer is not among them). */
  buffers?: WebGLBuffer[];
  /** Bytes of the buffers this mesh owns (0 for a mesh that shares another mesh's buffers). */
  bytes: number;
  /** The vertex and index buffers it draws from and their layout, so another mesh can share them. */
  source?: MeshSource;
}

/** The buffers behind a mesh, for `Device.shareMesh`. */
export interface MeshSource {
  vertices: WebGLBuffer;
  indices: WebGLBuffer | null;
  layout: VertexLayout;
  indexType: number | null;
  count: number;
  mode?: number;
}

export function drawMesh(gl: GL, m: Mesh): void {
  const mode = m.mode ?? gl.TRIANGLES;
  gl.bindVertexArray(m.vao);
  if (m.instances > 0) {
    if (m.indexType !== null) gl.drawElementsInstanced(mode, m.count, m.indexType, 0, m.instances);
    else gl.drawArraysInstanced(mode, 0, m.count, m.instances);
  } else if (m.indexType !== null) gl.drawElements(mode, m.count, m.indexType, 0);
  else gl.drawArrays(mode, 0, m.count);
}
