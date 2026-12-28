// Camera rig without perspective: 4 rotations by 90°, a table of fixed zoom levels, panning over a reference plane.
// It receives the angles and the zoom table from outside and holds no numbers itself. Implements `View` for the renderer.
//
// On top of the steps it can stand at any scale (`zoomAt`) and it owns the camera's motion: a gliding quarter turn
// (`turnBy`), a flight (`flyTo`), following (`follow`) and a run-out after a flick (`fling`). One owner, so two of them
// never pull at the view at once. Nothing moves by itself: the caller passes the seconds to `advance`.

import { DEG, clamp, crossInto, dot, orthoMatrix } from '../base/math.ts';
import type { OrthoFrame, Vec3 } from '../base/math.ts';
import type { CullVolume, Ray, View } from '../base/view.ts';
import { EASES } from '../core/ease.ts';

export interface CameraSetup {
  /** Rotation around the vertical axis at rotation 0, in degrees. 0 = we look from the south to the north. */
  yawDeg: number;
  /** Elevation above the horizon for each zoom level, in degrees. */
  pitchDegByZoom: readonly number[];
  /** Scale for each level: CSS pixels per metre in the horizontal direction that the camera does not foreshorten. */
  pxPerMeterByZoom: readonly number[];
}

export interface ViewState {
  rotation: number;
  zoom: number;
  center: { x: number; z: number };
  /** CSS pixels per metre where the view stands off the zoom table (`zoomAt`); left out on a level of the table. */
  pxPerMeter?: number;
}

/** CSS pixels at each edge of the canvas that something else covers (panels, a tray, a notch). */
export interface ViewCover {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Options of `SteppedOrthoRig.lookAt`; `flyTo` and `follow` take them too. */
export interface LookOptions {
  /** CSS pixels per metre to arrive at (kept in `zoomRange`). Default: the scale stays. */
  pxPerMeter?: number;
}

/** Options of `SteppedOrthoRig.flyTo` and `follow`. */
export interface FlyOptions extends LookOptions {
  /**
   * How fast the view closes in, per second: after `1 / rate` seconds 63 % of the way is done, after `4 / rate` 98 %.
   * Default 6.
   */
  rate?: number;
}

/** Options of `SteppedOrthoRig.fitPoints`. */
export interface FitOptions {
  /** Free space kept at each side of the free part of the canvas, CSS pixels. Default 0. */
  marginPx?: number;
  /** Metres kept around the points on every side of the picture. Default 0. */
  marginM?: number;
}

/** Options of `SteppedOrthoRig`. */
export interface SteppedOrthoOptions {
  /** The view to start at (`setState`). */
  state?: Partial<ViewState>;
  /**
   * Smallest and largest scale `zoomAt` and `flyTo` reach, CSS pixels per metre. Default: the first and the last level
   * of the table (whichever is smaller first).
   */
  zoomRange?: readonly [number, number];
}

/** Turn and flight end when less than this is left: degrees, and physical pixels on the screen. */
const TURN_END_DEG = 0.02;
const GLIDE_END_PX = 0.4;
/** A run-out slows by this rate per second and ends below this speed (CSS pixels per second). */
const FLING_RATE = 6;
const FLING_END = 20;

/** What the view closes in on: a place, or one asked for on every `advance`. */
interface Aim {
  at: Vec3;
  source: (() => Vec3) | null;
  rate: number;
  pxPerMeter: number | null;
}

export class SteppedOrthoRig implements View {
  private _setup: CameraSetup;
  rotation = 0;
  zoom = 0;
  centerX = 0;
  centerZ = 0;
  /** Height of the plane along which the view centre moves. */
  refHeight = 0;
  /** Canvas size in physical pixels. */
  width = 1;
  height = 1;
  /** Physical pixels per one CSS pixel. */
  dpr = 1;
  /** Limits of the view centre in the world. */
  bounds = { minX: 0, maxX: 1, minZ: 0, maxZ: 1 };
  /** Scratch of the methods that take `out`, so they allocate nothing themselves. */
  private readonly scratch: OrthoFrame = { right: [0, 0, 0], up: [0, 0, 0], forward: [0, 0, 0] };
  private readonly scratchC: Vec3 = [0, 0, 0];
  /** The numbers the last `key` was made from (NaN: none yet) and that key. */
  private readonly keyOf = new Float64Array(10).fill(NaN);
  private keyText = '';
  /** What covers the canvas at its edges, CSS pixels. `lookAt`, `flyTo` and `follow` aim at the middle of what is left. */
  cover: ViewCover = { left: 0, top: 0, right: 0, bottom: 0 };
  private range: readonly [number, number] | null;
  /** Scale off the table, CSS pixels per metre; null on a level. */
  private free: number | null = null;
  /** The tables were replaced (`setSetup`): the key names the angles and the scale from then on. */
  private replaced = false;
  /** Degrees the view still stands away from `rotation` (a gliding turn), where it began, and its clock. */
  private turnDeg = 0;
  private turnFrom = 0;
  private turnTime = 0;
  private turnSeconds = 0;
  /** The world point that keeps its place on the screen during the turn, and that place (physical pixels). */
  private pivot: Vec3 = [0, 0, 0];
  private pivotPx: [number, number] = [0, 0];
  private aim: Aim | null = null;
  /** See `lookedAt`; its height is that of the middle for turns and zooms, `refHeight` without it. */
  private look: Vec3 | null = null;
  /** Speed of the run-out, physical pixels per second. */
  private flingX = 0;
  private flingY = 0;

  constructor(setup: CameraSetup, options: SteppedOrthoOptions = {}) {
    this._setup = SteppedOrthoRig.checked(setup);
    this.range = options.zoomRange ?? null;
    if (this.range && !(this.range[0] > 0 && this.range[1] >= this.range[0])) throw new Error('zoomRange: the smallest scale first, both above 0');
    if (options.state) this.setState(options.state);
  }

  private static checked(setup: CameraSetup): CameraSetup {
    if (setup.pitchDegByZoom.length !== setup.pxPerMeterByZoom.length) {
      throw new Error('The pitch table and the scale table must have the same number of levels');
    }
    return setup;
  }

  get setup(): CameraSetup {
    return this._setup;
  }

  /** Replaces the angle and zoom tables at run time. The zoom level is clamped to the new table. */
  setSetup(setup: CameraSetup): void {
    this._setup = SteppedOrthoRig.checked(setup);
    this.zoom = Math.max(0, Math.min(this.zoomLevels - 1, this.zoom));
    if (this.free !== null) this.setPxPerMeter(this.free);
    this.replaced = true;
  }

  get zoomLevels(): number {
    return this.setup.pxPerMeterByZoom.length;
  }

  /**
   * Rotation around the vertical axis in radians: `yawDeg` of the setup plus the quarter turns of `rotation`, and on the
   * way there while a turn glides.
   */
  get yawRad(): number {
    return (this.setup.yawDeg + 90 * this.rotation + this.turnDeg) * DEG;
  }

  /** Elevation above the horizon at the current zoom level, in radians; between two levels between their angles. */
  get pitchRad(): number {
    return this.free === null ? this.setup.pitchDegByZoom[this.zoom]! * DEG : this.pitchAt(this.free);
  }

  /** The elevation at a scale, radians. */
  private pitchAt(at: number): number {
    const pitch = this.setup.pitchDegByZoom;
    const px = this.setup.pxPerMeterByZoom;
    // The two levels around the scale, by the ratio of the scales; beyond the table the angle of its end.
    let lo = -1;
    let hi = -1;
    for (let i = 0; i < px.length; i++) {
      if (px[i]! <= at && (lo < 0 || px[i]! > px[lo]!)) lo = i;
      if (px[i]! >= at && (hi < 0 || px[i]! < px[hi]!)) hi = i;
    }
    if (lo < 0) return pitch[hi]! * DEG;
    if (hi < 0 || px[hi]! === px[lo]!) return pitch[lo]! * DEG;
    const t = Math.log(at / px[lo]!) / Math.log(px[hi]! / px[lo]!);
    return (pitch[lo]! + (pitch[hi]! - pitch[lo]!) * t) * DEG;
  }

  /** CSS pixels per metre: the level's, or the scale `zoomAt` left the view at. */
  get pxPerMeter(): number {
    return this.free ?? this.setup.pxPerMeterByZoom[this.zoom]!;
  }

  /** Physical pixels per metre. */
  get scale(): number {
    return this.pxPerMeter * this.dpr;
  }

  /** The scales `zoomAt` and `flyTo` stay within, CSS pixels per metre (`SteppedOrthoOptions.zoomRange`). */
  get zoomRange(): readonly [number, number] {
    if (this.range) return this.range;
    const px = this.setup.pxPerMeterByZoom;
    return [Math.min(...px), Math.max(...px)];
  }

  /** View: rotation around the vertical axis in radians. */
  get heading(): number {
    return this.yawRad;
  }

  /** View: metres per physical pixel; constant over the image since there is no perspective. */
  get metresPerPixel(): number {
    return 1 / this.scale;
  }

  /** View: no perspective, the pixel size does not change with depth. */
  readonly pixelGrowth = 0;
  readonly refDepth = 0;

  axes(out?: OrthoFrame): OrthoFrame {
    return this.frame(out);
  }

  /** View: rays through the image corners, starting in the camera plane through the unsnapped view centre. */
  cornerRays(out?: Ray[]): Ray[] {
    const cam = this.frame(out ? this.scratch : undefined);
    const hw = this.width / (2 * this.scale);
    const hh = this.height / (2 * this.scale);
    const c0 = this.centerX;
    const c1 = this.refHeight;
    const c2 = this.centerZ;
    const rays: Ray[] = out ?? [];
    let i = 0;
    for (let a = 0; a < 2; a++) {
      const sx = a === 0 ? -1 : 1;
      for (let b = 0; b < 2; b++) {
        const sy = b === 0 ? -1 : 1;
        // right[1] is always 0 for this rig, so it is left out of the height.
        const x = c0 + cam.right[0] * hw * sx + cam.up[0] * hh * sy;
        const y = c1 + cam.up[1] * hh * sy;
        const z = c2 + cam.right[2] * hw * sx + cam.up[2] * hh * sy;
        if (out) {
          const r = out[i]!;
          r.origin[0] = x;
          r.origin[1] = y;
          r.origin[2] = z;
          r.dir[0] = cam.forward[0];
          r.dir[1] = cam.forward[1];
          r.dir[2] = cam.forward[2];
        } else rays.push({ origin: [x, y, z], dir: cam.forward });
        i++;
      }
    }
    return rays;
  }

  /** View: the visible rectangle in the camera plane. */
  cullVolume(): CullVolume {
    const cam = this.frame();
    const s = this.scale;
    const c: Vec3 = [this.centerX, this.refHeight, this.centerZ];
    return { kind: 'box', axes: cam, cx: dot(cam.right, c), cy: dot(cam.up, c), halfW: this.width / (2 * s), halfH: this.height / (2 * s) };
  }

  /**
   * View: changes whenever the image of a static scene would. On a level of the zoom table it names the rotation, the
   * level, the centre and the size; whatever else turns or scales the view (a gliding turn, a scale off the table,
   * replaced tables, `refHeight`, a pixel ratio other than 1) adds the angles, the scale and the height.
   */
  key(): string {
    // The string is made again only when a number in it changed, so a still view allocates nothing.
    const k = this.keyOf;
    const yaw = this.yawRad;
    const pitch = this.pitchRad;
    const scale = this.scale;
    if (k[0] === this.rotation && k[1] === this.zoom && k[2] === this.centerX && k[3] === this.centerZ && k[4] === this.width && k[5] === this.height && k[6] === yaw && k[7] === pitch && k[8] === scale && k[9] === this.refHeight) return this.keyText;
    k[0] = this.rotation;
    k[1] = this.zoom;
    k[2] = this.centerX;
    k[3] = this.centerZ;
    k[4] = this.width;
    k[5] = this.height;
    k[6] = yaw;
    k[7] = pitch;
    k[8] = scale;
    k[9] = this.refHeight;
    const more = this.turnDeg !== 0 || this.free !== null || this.replaced || this.refHeight !== 0 || this.dpr !== 1;
    this.keyText = `${this.rotation}|${this.zoom}|${this.centerX.toFixed(3)}|${this.centerZ.toFixed(3)}|${this.width}x${this.height}${more ? `|${yaw.toFixed(5)}|${pitch.toFixed(5)}|${scale.toPrecision(7)}|${this.refHeight.toFixed(3)}` : ''}`;
    return this.keyText;
  }

  /** The view's axes. With `out` its arrays are written and `out` is returned. */
  frame(out?: OrthoFrame): OrthoFrame {
    return this.frameAt(this.yawRad, this.pitchRad, out);
  }

  private frameAt(yaw: number, p: number, out?: OrthoFrame): OrthoFrame {
    const f = out ?? { right: [0, 0, 0], up: [0, 0, 0], forward: [0, 0, 0] };
    f.right[0] = Math.cos(yaw);
    f.right[1] = 0;
    f.right[2] = -Math.sin(yaw);
    f.forward[0] = -Math.sin(yaw) * Math.cos(p);
    f.forward[1] = -Math.sin(p);
    f.forward[2] = -Math.cos(yaw) * Math.cos(p);
    crossInto(f.right, f.forward, f.up);
    return f;
  }

  /** Horizontal direction "away from the viewer", along which the centre moves when dragging up and down. */
  private forwardOnGround(): Vec3 {
    const yaw = this.yawRad;
    return [-Math.sin(yaw), 0, -Math.cos(yaw)];
  }

  /**
   * World → clip space matrix. The centre is snapped to whole pixels, so the image moves
   * in whole pixels when panning and nothing shimmers. Depth is relative to the scene centre and does not depend on panning.
   */
  viewProj(sceneCenter: Vec3, depthHalfRange: number, out?: Float32Array): Float32Array {
    const f = this.frame(out ? this.scratch : undefined);
    const s = this.scale;
    const c = this.scratchC;
    c[0] = this.centerX;
    c[1] = this.refHeight;
    c[2] = this.centerZ;
    const cx = Math.round(dot(f.right, c) * s) / s;
    const cy = Math.round(dot(f.up, c) * s) / s;
    return orthoMatrix(f, cx, cy, dot(f.forward, sceneCenter), this.width / (2 * s), this.height / (2 * s), depthHalfRange, out);
  }

  /** View centre in the camera plane snapped to whole pixels, same as in `viewProj`. */
  private snappedCenter(f: OrthoFrame): { cx: number; cy: number } {
    const s = this.scale;
    const c: Vec3 = [this.centerX, this.refHeight, this.centerZ];
    return { cx: Math.round(dot(f.right, c) * s) / s, cy: Math.round(dot(f.up, c) * s) / s };
  }

  /**
   * Ray under a screen point. `px`, `py` are physical canvas pixels from the top-left corner
   * (pixel centre is +0.5). The origin lies in the camera plane through the view centre, the direction is
   * the view direction: the camera has no perspective, all rays are parallel.
   *
   * That plane passes through the centre at `refHeight`, so in the lower half of the picture, or where the ground is
   * higher than `refHeight`, the origin can lie under the ground. A search that only walks forward (`heightPick`) then
   * misses: `backM` starts the ray that many metres further back.
   */
  screenRay(px: number, py: number, backM = 0): { origin: Vec3; dir: Vec3 } {
    const f = this.frame();
    const s = this.scale;
    const { cx, cy } = this.snappedCenter(f);
    const a = cx + (px - this.width / 2) / s;
    const b = cy - (py - this.height / 2) / s;
    const d = dot(f.forward, [this.centerX, this.refHeight, this.centerZ]) - backM;
    return {
      origin: [f.right[0] * a + f.up[0] * b + f.forward[0] * d, f.right[1] * a + f.up[1] * b + f.forward[1] * d, f.right[2] * a + f.up[2] * b + f.forward[2] * d],
      dir: f.forward,
    };
  }

  /** Where a world point lands on the canvas: physical pixels from the top-left corner. Inverse of `screenRay`. */
  project(p: Vec3): [number, number] {
    const f = this.frame();
    const s = this.scale;
    const { cx, cy } = this.snappedCenter(f);
    return [(dot(f.right, p) - cx) * s + this.width / 2, this.height / 2 - (dot(f.up, p) - cy) * s];
  }

  /** The world point of the level plane at `heightM` (default `refHeight`) under a screen point, physical pixels. */
  groundAt(px: number, py: number, heightM = this.refHeight): Vec3 {
    const f = this.frame();
    const g = this.forwardOnGround();
    const a = (px - this.width / 2) / this.scale;
    const b = (this.height / 2 - py) / this.scale;
    // Up on the screen is `sin(pitch)` along the ground and `cos(pitch)` in height.
    const along = (b - f.up[1] * (heightM - this.refHeight)) / Math.sin(this.pitchRad);
    return [this.centerX + f.right[0] * a + g[0] * along, heightM, this.centerZ + f.right[2] * a + g[2] * along];
  }

  /** Moves the centre so that a world point lies under a screen point (up to the snap to whole pixels). */
  private place(p: Vec3, px: number, py: number): void {
    const f = this.frame();
    const g = this.forwardOnGround();
    const a = (px - this.width / 2) / this.scale;
    const b = (this.height / 2 - py) / this.scale;
    const along = (b - f.up[1] * (p[1] - this.refHeight)) / Math.sin(this.pitchRad);
    this.centerX = p[0] - f.right[0] * a - g[0] * along;
    this.centerZ = p[2] - f.right[2] * a - g[2] * along;
    this.clampCenter();
  }

  /** The middle of what `cover` leaves free, physical pixels from the top-left corner. */
  freeCenter(): [number, number] {
    const c = this.cover;
    return [(this.width + (c.left - c.right) * this.dpr) / 2, (this.height + (c.top - c.bottom) * this.dpr) / 2];
  }

  /**
   * What `lookAt`, `flyTo` or `follow` puts in the middle of the free part, from the call until the view is moved by
   * hand (a pan, a zoom around another point, `setState`); null after that. Read it before `cover` changes, and fly
   * there again so that it stays in the middle of what is then free.
   */
  get lookedAt(): Vec3 | null {
    return this.look && [this.look[0], this.look[1], this.look[2]];
  }

  /** Pan by screen pixels: the content follows the cursor. Ends a flight, following and a run-out. */
  panPixels(dx: number, dy: number): void {
    this.hold();
    this.look = null;
    this.shift(dx, dy);
  }

  private shift(dx: number, dy: number): void {
    const f = this.frame();
    const g = this.forwardOnGround();
    const s = this.scale;
    const along = dy / (s * Math.sin(this.pitchRad));
    const mx = (-f.right[0] * dx) / s + g[0] * along;
    const mz = (-f.right[2] * dx) / s + g[2] * along;
    this.centerX += mx;
    this.centerZ += mz;
    this.clampCenter();
    // A turn under way goes on around the point now under its place on the screen.
    if (this.turnDeg !== 0) this.pivot = this.groundAt(this.pivotPx[0], this.pivotPx[1], this.pivot[1]);
  }

  /**
   * Stands at a level of the zoom table. With `px`, `py` (physical pixels) the ground under that point stays there,
   * otherwise the view centre does.
   */
  setZoom(z: number, px?: number, py?: number): void {
    const level = clamp(Math.round(z), 0, this.zoomLevels - 1);
    const held = px !== undefined && py !== undefined ? this.groundAt(px, py) : null;
    this.zoom = level;
    this.free = null;
    if (held) this.place(held, px!, py!);
    if (this.aim) this.aim.pxPerMeter = null;
  }

  private setPxPerMeter(v: number): void {
    const [min, max] = this.zoomRange;
    const at = clamp(v, min, max);
    // `zoom` names the nearest level, so whatever reads it goes on working.
    const px = this.setup.pxPerMeterByZoom;
    let best = 0;
    for (let i = 1; i < px.length; i++) if (Math.abs(Math.log(px[i]! / at)) < Math.abs(Math.log(px[best]! / at))) best = i;
    this.zoom = best;
    this.free = px[best] === at ? null : at;
  }

  /**
   * Zooms by a factor (above 1 closer), within `zoomRange` and not only to the levels of the table. The ground at
   * `refHeight` under `px`, `py` (physical pixels, default the middle of the free part) stays under it. While the view
   * follows something it zooms around the free middle instead and goes on following; a flight or a run-out ends.
   */
  zoomAt(factor: number, px?: number, py?: number): void {
    if (!(factor > 0) || !Number.isFinite(factor)) return;
    const following = this.aim?.source != null;
    if (!following) this.hold();
    else this.aim!.pxPerMeter = null;
    const mid = this.freeCenter();
    const x = following ? mid[0] : (px ?? mid[0]);
    const y = following ? mid[1] : (py ?? mid[1]);
    if (!following && px !== undefined) this.look = null;
    const held = this.groundAt(x, y, this.look?.[1] ?? this.refHeight);
    this.setPxPerMeter(this.pxPerMeter * factor);
    this.place(held, x, y);
    if (this.turnDeg !== 0) this.pivot = this.groundAt(this.pivotPx[0], this.pivotPx[1], this.pivot[1]);
  }

  /** Stands at a rotation (0–3) at once, around the view centre. */
  setRotation(r: number): void {
    this.rotation = ((Math.round(r) % 4) + 4) % 4;
    this.turnDeg = 0;
  }

  /**
   * Turns by quarter turns in a glide of `seconds` (`advance` moves it; 0 turns at once). `rotation` is the new one from
   * the start. The world point `about` keeps its place on the screen; default the middle of the
   * free part, at the height of what `lookAt`, `flyTo` or `follow` put there, or after a pan at `refHeight`. Over high
   * ground pass the place a pick finds there.
   */
  turnBy(steps: number, o: { seconds?: number; about?: Vec3 } = {}): void {
    const n = Math.round(steps);
    if (n === 0) return;
    const seconds = o.seconds ?? 0.35;
    const mid = this.freeCenter();
    if (o.about) {
      const at = o.about;
      this.pivot = [at[0], at[1], at[2]];
      const f = this.frame();
      const c: Vec3 = [this.centerX, this.refHeight, this.centerZ];
      // As `project`, without the snap: turns after one another do not creep.
      this.pivotPx = [this.width / 2 + (dot(f.right, at) - dot(f.right, c)) * this.scale, this.height / 2 - (dot(f.up, at) - dot(f.up, c)) * this.scale];
    } else {
      this.pivot = this.groundAt(mid[0], mid[1], this.look?.[1] ?? this.refHeight);
      this.pivotPx = mid;
    }
    this.rotation = (((this.rotation + n) % 4) + 4) % 4;
    this.turnFrom = this.turnDeg - 90 * n;
    this.turnDeg = seconds > 0 ? this.turnFrom : 0;
    this.turnTime = 0;
    this.turnSeconds = seconds;
    if (seconds <= 0) this.place(this.pivot, this.pivotPx[0], this.pivotPx[1]);
  }

  /** Puts a world point in the middle of the free part of the canvas (`cover`) at once. Ends every other motion. */
  lookAt(p: Vec3, o: LookOptions = {}): void {
    this.hold();
    this.look = [p[0], p[1], p[2]];
    if (o.pxPerMeter !== undefined) this.setPxPerMeter(o.pxPerMeter);
    const [x, y] = this.freeCenter();
    this.place(p, x, y);
  }

  /** Glides until a world point is in the middle of the free part of the canvas. `advance` moves it; `hold` ends it. */
  flyTo(p: Vec3, o: FlyOptions = {}): void {
    this.setOut(p, null, o);
  }

  private setOut(p: Vec3, source: Aim['source'], o: FlyOptions): void {
    this.hold();
    this.look = [p[0], p[1], p[2]];
    const [min, max] = this.zoomRange;
    this.aim = { at: [p[0], p[1], p[2]], source, rate: o.rate ?? 6, pxPerMeter: o.pxPerMeter === undefined ? null : clamp(o.pxPerMeter, min, max) };
  }

  /**
   * Keeps what `target` returns in the middle of the free part of the canvas; it is asked on every `advance`. A pan, a
   * flight, `lookAt` or `hold` ends it. At a steady speed the view trails by `speed / rate` metres. With `pxPerMeter` the
   * scale glides there on the way; a `zoomAt` ends that and not the following.
   */
  follow(target: () => Vec3, o: FlyOptions = {}): void {
    this.setOut(target(), target, o);
  }

  /** Lets the view run out after a flick, from this speed (physical pixels per second, as `panPixels` counts). */
  fling(vx: number, vy: number): void {
    if (this.aim) return;
    this.flingX = vx;
    this.flingY = vy;
  }

  /** Ends a flight, following and a run-out where the view stands. A turn goes on to its end. */
  hold(): void {
    this.aim = null;
    this.flingX = 0;
    this.flingY = 0;
  }

  /** Whether `advance` has something to do: a turn, a flight, following or a run-out. */
  get moving(): boolean {
    return this.turnDeg !== 0 || this.aim !== null || this.flingX !== 0 || this.flingY !== 0;
  }

  /** Whether the view follows something (`follow`). */
  get following(): boolean {
    return this.aim?.source != null;
  }

  /** Moves the turn, the flight, the following or the run-out on by `seconds`. Returns whether the view changed. */
  advance(seconds: number): boolean {
    if (!(seconds > 0) || !this.moving) return false;
    const x0 = this.centerX;
    const z0 = this.centerZ;
    const yaw0 = this.turnDeg;
    const px0 = this.pxPerMeter;
    const mid = this.freeCenter();
    const aim = this.aim;
    if (aim?.source) {
      const p = aim.source();
      aim.at[0] = p[0];
      aim.at[1] = p[1];
      aim.at[2] = p[2];
      this.look = [p[0], p[1], p[2]];
    }
    // What is in the middle now, before the turn and the scale change.
    const now = aim ? this.groundAt(mid[0], mid[1], aim.at[1]) : null;
    if (this.turnDeg !== 0) {
      this.turnTime += seconds;
      this.turnDeg = this.turnFrom * (1 - EASES.inOutQuad(Math.min(1, this.turnTime / this.turnSeconds)));
      if (Math.abs(this.turnDeg) < TURN_END_DEG) this.turnDeg = 0;
      if (!aim) this.place(this.pivot, this.pivotPx[0], this.pivotPx[1]);
    }
    if (aim && now) {
      const k = 1 - Math.exp(-seconds * aim.rate);
      if (aim.pxPerMeter !== null) {
        const left = Math.log(aim.pxPerMeter / this.pxPerMeter);
        const there = Math.abs(left) < 0.001;
        this.setPxPerMeter(there ? aim.pxPerMeter : this.pxPerMeter * Math.exp(left * k));
        if (there) aim.pxPerMeter = null;
      }
      now[0] += (aim.at[0] - now[0]) * k;
      now[2] += (aim.at[2] - now[2]) * k;
      const cx = this.centerX;
      const cz = this.centerZ;
      const near = Math.hypot(aim.at[0] - now[0], aim.at[2] - now[2]) * this.scale < GLIDE_END_PX;
      this.place(near ? aim.at : now, mid[0], mid[1]);
      // It ends where it wanted to be, or where the bounds hold it.
      const stuck = Math.hypot(this.centerX - cx, this.centerZ - cz) * this.scale < GLIDE_END_PX / 1000;
      if (!aim.source && aim.pxPerMeter === null && this.turnDeg === 0 && (near || stuck)) this.aim = null;
    }
    if (this.flingX !== 0 || this.flingY !== 0) {
      const rest = Math.exp(-seconds * FLING_RATE);
      const way = (1 - rest) / FLING_RATE;
      this.shift(this.flingX * way, this.flingY * way);
      this.flingX *= rest;
      this.flingY *= rest;
      if (Math.hypot(this.flingX, this.flingY) < FLING_END * this.dpr) this.flingX = this.flingY = 0;
    }
    return this.centerX !== x0 || this.centerZ !== z0 || this.turnDeg !== yaw0 || this.pxPerMeter !== px0;
  }

  /** Keeps the view centre in `bounds`; with a `cover`, the ground in the middle of the free part instead. */
  clampCenter(): void {
    const b = this.bounds;
    const c = this.cover;
    if (c.left === c.right && c.top === c.bottom) {
      this.centerX = clamp(this.centerX, b.minX, b.maxX);
      this.centerZ = clamp(this.centerZ, b.minZ, b.maxZ);
      return;
    }
    const [x, y] = this.freeCenter();
    const p = this.groundAt(x, y);
    this.centerX += clamp(p[0], b.minX, b.maxX) - p[0];
    this.centerZ += clamp(p[2], b.minZ, b.maxZ) - p[2];
  }

  state(): ViewState {
    const s: ViewState = { rotation: this.rotation, zoom: this.zoom, center: { x: this.centerX, z: this.centerZ } };
    if (this.free !== null) s.pxPerMeter = this.free;
    return s;
  }

  /**
   * Puts the view at a state; left-out parts keep their values. Rotation and zoom are rounded and kept in range, a
   * `pxPerMeter` (kept in `zoomRange`) wins over `zoom`. Ends every motion.
   */
  setState(s: Partial<ViewState>): void {
    this.hold();
    this.look = null;
    this.turnDeg = 0;
    if (s.rotation !== undefined) this.setRotation(s.rotation);
    if (s.zoom !== undefined) this.setZoom(s.zoom);
    if (s.pxPerMeter !== undefined) this.setPxPerMeter(s.pxPerMeter);
    if (s.center) {
      this.centerX = s.center.x;
      this.centerZ = s.center.z;
    }
  }

  /**
   * The nearest view that shows all of the points in the free part of the canvas (`cover`): the point to look at and the
   * scale, within `zoomRange`, for `lookAt` or `flyTo` (`const to = view.fitPoints(places); view.flyTo(to.at, to)`).
   * While a turn glides, for the view at its end.
   */
  fitPoints(points: readonly Vec3[], o: FitOptions = {}): { at: Vec3; pxPerMeter: number } {
    if (points.length === 0) throw new Error('fitPoints: no points');
    const c = this.cover;
    const side = o.marginPx ?? 0;
    const free: [number, number] = [Math.max(1, this.width / this.dpr - c.left - c.right - 2 * side), Math.max(1, this.height / this.dpr - c.top - c.bottom - 2 * side)];
    const around = 2 * (o.marginM ?? 0);
    const yaw = (this.setup.yawDeg + 90 * this.rotation) * DEG;
    const extent = (axis: Vec3): [number, number] => {
      let lo = Infinity;
      let hi = -Infinity;
      for (const p of points) {
        const v = dot(axis, p);
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      return [lo, hi];
    };
    // The elevation may change with the scale, so the scale is searched for, not computed.
    const fits = (px: number): boolean => {
      const f = this.frameAt(yaw, this.pitchAt(px));
      const [r0, r1] = extent(f.right);
      const [u0, u1] = extent(f.up);
      return (r1 - r0 + around) * px <= free[0] && (u1 - u0 + around) * px <= free[1];
    };
    let [px, over] = this.zoomRange;
    if (fits(over)) px = over;
    else if (fits(px)) {
      for (let i = 0; i < 40; i++) {
        const mid = Math.sqrt(px * over);
        if (fits(mid)) px = mid;
        else over = mid;
      }
    }
    const pitch = this.pitchAt(px);
    const f = this.frameAt(yaw, pitch);
    const [r0, r1] = extent(f.right);
    const [u0, u1] = extent(f.up);
    const [y0, y1] = extent([0, 1, 0]);
    const y = (y0 + y1) / 2;
    const a = (r0 + r1) / 2;
    const along = ((u0 + u1) / 2 - f.up[1] * y) / Math.sin(pitch);
    return { at: [f.right[0] * a - Math.sin(yaw) * along, y, f.right[2] * a - Math.cos(yaw) * along], pxPerMeter: px };
  }

  /** Largest zoom level at which the world rectangle sizeX × sizeZ still fits entirely on the canvas. */
  fitZoom(sizeX: number, sizeZ: number, heightSpan: number): number {
    const keepZoom = this.zoom;
    const keepFree = this.free;
    this.free = null;
    let best = 0;
    for (let z = 0; z < this.zoomLevels; z++) {
      this.zoom = z;
      const f = this.frame();
      const s = this.scale;
      const w = (Math.abs(f.right[0]) * sizeX + Math.abs(f.right[2]) * sizeZ) * s;
      const h = (Math.abs(f.up[0]) * sizeX + Math.abs(f.up[2]) * sizeZ + f.up[1] * heightSpan) * s;
      if (w <= this.width && h <= this.height) best = z;
    }
    this.zoom = keepZoom;
    this.free = keepFree;
    return best;
  }
}
