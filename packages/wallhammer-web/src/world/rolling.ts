// Rolling body: a sphere that rolls, flies and bounces over a collision world, in fixed steps. The state that counts is
// a point mass at the sphere's centre; the turning of the sphere is worked out from the way it rolled, for drawing
// only, and is neither saved nor read by a step.
//
// A step is cut into moves of at most half the radius. Every move starts from the contacts at the place: contacts the
// sphere runs into are solved first (a bounce above a threshold speed, otherwise the approach is taken away), then the
// sphere accelerates: freely in the air, along the surface on a support, against the rolling resistance. A solid or
// the base met on the way ends the move at the moment of the impact, so a bounce happens at the surface. On the base
// surface the sphere is kept on a crest as long as gravity could hold it there, and the slope is averaged over the
// move, so it neither gains nor loses height for free. What still overlaps is pushed out of the position alone.
//
// Base contacts are measured here along the base's normal: `CollisionWorld.sphereContacts` first compares the height
// over the base along y with the radius, so on a slope it reports a contact only once the sphere has sunk into it.
//
// Only + − × ÷, Math.sqrt, Math.ceil and the reproducible detSinCos run in a step, so the same inputs give the same
// bits (the functions of the caller, `heightAt`, `baseTagAt` and `resistanceAt`, must keep to that too); a step
// allocates nothing. Scope: a flat world with +y up, gravity along −y.

import type { Mat34 } from '../base/mat34.ts';
import { detSinCos } from '../base/trig.ts';
import { FixedSteps } from '../core/fixed-steps.ts';
import { bodySimState } from './body.ts';
import type { BodySimState, StepHooks } from './body.ts';
import { newSphereContacts } from './collide.ts';
import type { CollisionWorld } from './collide.ts';

export interface RollingBodySetup {
  /** Radius of the sphere, metres. */
  radiusM: number;
  /** Downward acceleration, m/s². */
  gravity: number;
  /** Fixed steps per second. */
  stepHz: number;
  /** Most fixed steps one `advance` takes; the rest of a longer pause is dropped. */
  maxStepsPerAdvance: number;
  /**
   * Moment of inertia as a share of mass × radius²: 0.4 a full sphere, 2/3 a thin shell, 0 none. A rolling sphere
   * gains 1 / (1 + this) of what a sliding one gains down a slope, since a part goes into its turning.
   */
  inertiaShare: number;
  /** Deceleration while rolling on level ground, m/s² (on a slope × the normal's y). */
  rollingResistanceMps2: number;
  /**
   * The same by the tag of the surface under the sphere: the tag of the solid it is on, or the base's `baseTagAt`.
   * Default null: `rollingResistanceMps2` everywhere. Must be a pure function.
   */
  resistanceAt: ((tag: number) => number) | null;
  /** Share of the normal speed given back by solids, 0–1. */
  restitution: number;
  /** Share of the normal speed given back by the base surface, 0–1. */
  baseRestitution: number;
  /** Slower impacts do not bounce, m/s; against a surface from above, one step of gravity is added to it. */
  bounceSpeedMps: number;
  /** Friction coefficient of an impact: takes speed along the surface, at most this × the change across it. */
  impactFriction: number;
  /** Below this speed the sphere comes to rest where the slope cannot move it, m/s. */
  restSpeedMps: number;
  /** Fastest speed, m/s (also at most 32 radii per step). */
  maxSpeedMps: number;
  /** Tag of the solids the sphere passes through; NaN: none. */
  skipTag: number;
}

/** The numbers of a setup that may change while a body lives (`RollingBody.retune`). */
export type RollingTuning = Pick<RollingBodySetup, 'rollingResistanceMps2' | 'resistanceAt' | 'restitution' | 'baseRestitution' | 'bounceSpeedMps' | 'impactFriction' | 'restSpeedMps' | 'maxSpeedMps' | 'skipTag'>;

/** The fields of `RollingTuning`. */
export const ROLLING_TUNING_KEYS: readonly (keyof RollingTuning)[] = ['rollingResistanceMps2', 'resistanceAt', 'restitution', 'baseRestitution', 'bounceSpeedMps', 'impactFriction', 'restSpeedMps', 'maxSpeedMps', 'skipTag'];

export const DEFAULT_ROLLING_BODY: Readonly<RollingBodySetup> = Object.freeze({
  radiusM: 0.1,
  gravity: 9.81,
  stepHz: 60,
  maxStepsPerAdvance: 15,
  inertiaShare: 0.4,
  rollingResistanceMps2: 0.6,
  resistanceAt: null,
  restitution: 0.6,
  baseRestitution: 0.3,
  bounceSpeedMps: 0.15,
  impactFriction: 0.1,
  restSpeedMps: 0.02,
  maxSpeedMps: 20,
  skipTag: Number.NaN,
});

/** Contacts read at one place at most (the base and solids). */
const MAX_CONTACTS = 17;
/** A gap up to this counts as touching, metres. */
const TOUCH = 1e-6;
/** A surface within this share of the radius under the sphere still counts as carrying it after a step (`grounded`). */
const NEAR_SHARE = 0.02;
/** A contact whose normal points up less than this carries nothing. */
const MIN_UP = 0.05;
/** Most moves of one step; time left after them is dropped (the sphere stands still for it). */
const MAX_MOVES = 160;
/** Fastest speed in half radii per step. */
const MAX_HALF_RADII = 64;
/** Passes over the contacts of one place: velocities, and the push out of an overlap. */
const VELOCITY_PASSES = 16;
const PUSH_PASSES = 8;
/** Passes that lay the sphere onto the base after a move along it. */
const LAY_PASSES = 5;
/** Refinements of the moment of an impact at most (a flat side takes one, an edge three or four). */
const IMPACT_PASSES = 24;
/** On the base, an approach below this share of the speed is the surface bending, not an impact. */
const SMOOTH_SHARE = 0.2;
/** Steps with less than `STILL` metres of motion after which a held sphere rests. */
const STILL_STEPS = 15;
const STILL = 1e-6;
/** An overlap that wakes a resting sphere, metres. */
const WAKE_DEPTH = 1e-5;

const STATE_VERSION = 1;
const STATE_NUMBERS = 24;
/** Bytes of one saved state of a `RollingBody`. */
export const ROLLING_BODY_STATE_BYTES = STATE_NUMBERS * 8;

/** Contacts of the sphere at one place; `gap` is negative in an overlap, the velocity is the solid's. */
class Contacts {
  n = 0;
  readonly gap = new Float64Array(MAX_CONTACTS);
  readonly nx = new Float64Array(MAX_CONTACTS);
  readonly ny = new Float64Array(MAX_CONTACTS);
  readonly nz = new Float64Array(MAX_CONTACTS);
  readonly vx = new Float64Array(MAX_CONTACTS);
  readonly vy = new Float64Array(MAX_CONTACTS);
  readonly vz = new Float64Array(MAX_CONTACTS);
  readonly solid = new Int32Array(MAX_CONTACTS);
}

/**
 * A sphere rolling over a `CollisionWorld` (see the file comment). `position` is its centre. Give it a speed with
 * `launch`, call `advance(dt)` once per frame (or `step` from a script) and draw at `renderMatrix`.
 */
export class RollingBody {
  readonly setup: Readonly<RollingBodySetup>;
  readonly world: CollisionWorld;
  /** Centre of the sphere, metres. */
  readonly position = new Float64Array(3);
  readonly velocity = new Float64Array(3);
  /** On a surface that carries it after the last step. */
  grounded = false;
  /** At rest: not integrated until something wakes it (`launch`, a solid moved into it, its support gone). */
  resting = false;
  /** What carries it: −1 the base surface, a solid's id, −2 nothing. */
  groundSolid = -2;
  /** Surface tag of what carries it (the solid's tag, or the base's `baseTagAt`); −1 in the air. */
  groundTag = -1;
  /** Unit normal of what carries it; valid while `grounded`. */
  readonly groundNormal = new Float64Array([0, 1, 0]);
  /** Speed across the surface of the strongest impact of the last step, m/s (0: none), and what it hit (−1 the base, a solid's id, −2 nothing). */
  impactSpeed = 0;
  impactSolid = -2;
  /** Fixed steps since construction or the last `teleport`. */
  steps = 0;
  /** Unit quaternion [x, y, z, w] of the sphere's turning, for drawing only: not saved and not read by a step. */
  readonly orientation = new Float64Array([0, 0, 0, 1]);

  private readonly dt: number;
  private readonly fixed: FixedSteps;
  private readonly prevP = new Float64Array(3);
  private readonly prevQ = new Float64Array([0, 0, 0, 1]);
  /** Turning per step, radians about each axis (drawing only). */
  private readonly spin = new Float64Array(3);
  private stillSteps = 0;
  /** Contacts near the sphere when it came to rest: one fewer wakes it. */
  private restContacts = 0;
  private dueHooks: StepHooks<RollingBody> | null = null;
  private dueIndex = 0;

  private readonly touch = newSphereContacts(MAX_CONTACTS);
  private readonly here = new Contacts();
  private readonly there = new Contacts();
  private readonly slope: [number, number] = [0, 0];
  private readonly sv: [number, number, number] = [0, 0, 0];
  private readonly sc: [number, number] = [0, 0];
  // Result of `accelerate`: the way of a move and the velocity after it.
  private readonly way = new Float64Array(3);
  private readonly after = new Float64Array(3);
  private readonly stateScratch = new Float64Array(STATE_NUMBERS);
  private readonly stateView = new Uint8Array(this.stateScratch.buffer);

  constructor(world: CollisionWorld, setup?: Partial<RollingBodySetup>) {
    this.world = world;
    this.setup = { ...DEFAULT_ROLLING_BODY, ...setup };
    const s = this.setup;
    if (!(s.radiusM > 0)) throw new Error('RollingBody: radiusM must be positive');
    if (!(s.stepHz > 0)) throw new Error('RollingBody: stepHz must be positive');
    if (!(s.gravity >= 0) || !(s.inertiaShare >= 0)) throw new Error('RollingBody: gravity and inertiaShare must not be negative');
    this.dt = 1 / s.stepHz;
    this.fixed = new FixedSteps(this.dt, s.maxStepsPerAdvance);
  }

  /** Seconds of one fixed step. */
  get stepSeconds(): number {
    return this.dt;
  }

  /** Share of the way from the last step to the next one, 0–1. */
  get alpha(): number {
    return this.fixed.alpha;
  }

  /** Length of the velocity, m/s. */
  get speed(): number {
    const v = this.velocity;
    return Math.sqrt(v[0]! * v[0]! + v[1]! * v[1]! + v[2]! * v[2]!);
  }

  /** Bytes of one saved state. */
  get stateBytes(): number {
    return ROLLING_BODY_STATE_BYTES;
  }

  /** Changes the tuning from the next step on; a field left out keeps its value. Wakes the body. */
  retune(o: Partial<RollingTuning>): void {
    const s = this.setup as RollingBodySetup;
    for (const k of ROLLING_TUNING_KEYS) if (o[k] !== undefined) (s as unknown as Record<string, unknown>)[k] = o[k];
    this.wake();
  }

  /** Puts the centre at a point, without speed. */
  teleport(x: number, y: number, z: number): void {
    const p = this.position;
    p[0] = x;
    p[1] = y;
    p[2] = z;
    this.prevP.set(p);
    this.prevQ.set(this.orientation);
    this.velocity.fill(0);
    this.spin.fill(0);
    this.fixed.reset();
    this.steps = 0;
    this.airborne();
    this.impactSpeed = 0;
    this.impactSolid = -2;
    this.wake();
  }

  /** Puts the sphere without speed on the highest surface at the column (x, z) (`topAt`); it rests from the next step on if it can. */
  setDown(x: number, z: number): void {
    const w = this.world;
    const r = this.setup.radiusM;
    const top = w.topAt(x, z);
    const s = w.baseSlopeAt(x, z, this.slope);
    const onBase = w.baseHeightAt(x, z) + r * Math.sqrt(1 + s * s);
    this.teleport(x, top + r > onBase ? top + r : onBase, z);
  }

  /** Ends rest: the next step integrates again. */
  wake(): void {
    this.resting = false;
    this.stillSteps = 0;
  }

  /** Sets the velocity, m/s, and wakes the body. */
  launch(vx: number, vy: number, vz: number): void {
    if (!Number.isFinite(vx) || !Number.isFinite(vy) || !Number.isFinite(vz)) throw new Error('RollingBody.launch: the velocity must be finite');
    const v = this.velocity;
    v[0] = vx;
    v[1] = vy;
    v[2] = vz;
    this.wake();
  }

  /** Adds to the velocity, m/s (an impulse over the mass), and wakes the body. */
  addVelocity(dvx: number, dvy: number, dvz: number): void {
    const v = this.velocity;
    this.launch(v[0]! + dvx, v[1]! + dvy, v[2]! + dvz);
  }

  /**
   * Advances by real seconds in fixed steps; returns the number of steps taken. Leftover time carries to the next call.
   * The hooks get this body in place of an intent; `beforeStep` is the place to move the solids of the next step.
   */
  advance(dt: number, hooks?: StepHooks<RollingBody>): number {
    if (!(dt > 0)) return 0;
    this.dueHooks = hooks ?? null;
    this.dueIndex = 0;
    const n = this.fixed.advance(dt, this.stepDue, this.setup.maxStepsPerAdvance);
    this.dueHooks = null;
    return n;
  }

  private readonly stepDue = (): void => {
    const hooks = this.dueHooks;
    const i = this.dueIndex++;
    if (hooks?.beforeStep) hooks.beforeStep(this, i);
    this.step();
    if (hooks?.afterStep) hooks.afterStep(i);
  };

  /** One fixed step. Solids that move are moved before it (`CollisionWorld.setBox`, `setSolidVelocity`). */
  step(): void {
    const s = this.setup;
    const p = this.position;
    const v = this.velocity;
    this.prevP.set(p);
    this.prevQ.set(this.orientation);
    this.steps++;
    this.impactSpeed = 0;
    this.impactSolid = -2;
    if (this.resting) {
      if (this.undisturbed()) {
        this.spin.fill(0);
        return;
      }
      this.wake();
    }

    const h = this.dt;
    const g = s.gravity;
    const half = 0.5 * s.radiusM;
    const c = this.here;
    const way = this.way;
    const after = this.after;
    // Out of whatever a moved solid was put into.
    this.pushOut();
    let rem = h;
    for (let move = 0; move < MAX_MOVES && rem > 0; move++) {
      // A little past `TOUCH`: the world leaves out contacts closer than 1e-7 m to the edge of the query.
      this.gather(p[0]!, p[1]!, p[2]!, 2 * TOUCH, c);
      this.solveTouching(c);
      const sp = this.limitSpeed();
      // At most half a radius in one move.
      const parts = Math.ceil((sp * rem + 0.5 * g * rem * rem) / half);
      let t = parts > 1 ? rem / parts : rem;

      // What carries the sphere: the contact that points up most and is not left by more than gravity takes back.
      const k = this.support(c, TOUCH, t);
      if (k >= 0) this.layOn(c, k);
      const res = k >= 0 ? this.resistance(c.solid[k]!) * c.ny[k]! : 0;
      this.accelerate(c, k, res, t);
      let hit = this.firstImpact(c);
      if (hit >= 0) {
        // Up to the impact only. A graze that is no approach at that moment is none: the whole way, then pushed out.
        const part = t * this.impactAt;
        this.accelerate(c, k, res, part);
        if (this.leaving(this.there, hit, after) < 0) t = part;
        else {
          hit = -1;
          this.accelerate(c, k, res, t);
        }
      }
      if (hit >= 0) {
        p[0] = p[0]! + way[0]!;
        p[1] = p[1]! + way[1]!;
        p[2] = p[2]! + way[2]!;
        v.set(after);
        this.bounce(this.there, hit, true);
      } else {
        p[0] = p[0]! + way[0]!;
        p[1] = p[1]! + way[1]!;
        p[2] = p[2]! + way[2]!;
        v.set(after);
        if (k >= 0 && c.solid[k]! === -1) this.followBase(c, k, t);
      }
      this.pushOut();
      rem -= t;
    }
    this.limitSpeed();
    this.settle();
    this.turn();
  }

  /**
   * Pose between the last two steps for drawing: position (x, y, z) then the orientation quaternion (x, y, z, w), 7
   * numbers into `out`, as `WheeledBody.renderTransform`. `alpha` defaults to the body's own (from `advance`).
   */
  renderTransform(out: Float64Array | number[], alpha?: number): void {
    const a = this.alphaOf(alpha);
    const p = this.position;
    const q = this.prevP;
    out[0] = q[0]! + (p[0]! - q[0]!) * a;
    out[1] = q[1]! + (p[1]! - q[1]!) * a;
    out[2] = q[2]! + (p[2]! - q[2]!) * a;
    const u = this.prevQ;
    const w = this.orientation;
    const sign = u[0]! * w[0]! + u[1]! * w[1]! + u[2]! * w[2]! + u[3]! * w[3]! < 0 ? -1 : 1;
    const x = u[0]! + (sign * w[0]! - u[0]!) * a;
    const y = u[1]! + (sign * w[1]! - u[1]!) * a;
    const z = u[2]! + (sign * w[2]! - u[2]!) * a;
    const e = u[3]! + (sign * w[3]! - u[3]!) * a;
    const l = Math.sqrt(x * x + y * y + z * z + e * e);
    out[3] = x / l;
    out[4] = y / l;
    out[5] = z / l;
    out[6] = e / l;
  }

  /** The same pose as a 3 × 4 matrix (the sphere's frame to the world, without its radius). */
  renderMatrix(out: Mat34, alpha?: number): Mat34 {
    const d = this.drawn;
    this.renderTransform(d, alpha);
    const x = d[3]!, y = d[4]!, z = d[5]!, w = d[6]!;
    out[0] = 1 - 2 * (y * y + z * z);
    out[1] = 2 * (x * y + w * z);
    out[2] = 2 * (x * z - w * y);
    out[3] = 2 * (x * y - w * z);
    out[4] = 1 - 2 * (x * x + z * z);
    out[5] = 2 * (y * z + w * x);
    out[6] = 2 * (x * z + w * y);
    out[7] = 2 * (y * z - w * x);
    out[8] = 1 - 2 * (x * x + y * y);
    out[9] = d[0]!;
    out[10] = d[1]!;
    out[11] = d[2]!;
    return out;
  }

  /**
   * Writes the whole moving state into `out` (at least `ROLLING_BODY_STATE_BYTES` from `offset`; default a new array)
   * and returns it. The turning for drawing is not part of it.
   */
  saveState(out?: Uint8Array, offset = 0): Uint8Array {
    const f = this.stateScratch;
    f[0] = STATE_VERSION;
    f.set(this.position, 1);
    f.set(this.velocity, 4);
    f.set(this.prevP, 7);
    f.set(this.groundNormal, 10);
    f[13] = this.fixed.leftover;
    f[14] = this.steps;
    f[15] = (this.grounded ? 1 : 0) + (this.resting ? 2 : 0);
    f[16] = this.groundSolid;
    f[17] = this.groundTag;
    f[18] = this.stillSteps;
    f[19] = this.restContacts;
    f[20] = this.impactSpeed;
    f[21] = this.impactSolid;
    f[22] = 0;
    f[23] = 0;
    const o = out ?? new Uint8Array(ROLLING_BODY_STATE_BYTES);
    if (o.length < offset + ROLLING_BODY_STATE_BYTES) throw new Error('RollingBody.saveState: the output is too short');
    o.set(this.stateView, offset);
    return o;
  }

  /** Restores a state written by `saveState` of a body with the same setup. The drawn turning stays as it is. */
  loadState(bytes: Uint8Array, offset = 0): void {
    if (bytes.length < offset + ROLLING_BODY_STATE_BYTES) throw new Error('RollingBody.loadState: too few bytes');
    const f = this.stateScratch;
    this.stateView.set(bytes.subarray(offset, offset + ROLLING_BODY_STATE_BYTES));
    if (f[0] !== STATE_VERSION) throw new Error('RollingBody.loadState: not a state of this body');
    for (let i = 0; i < 3; i++) {
      this.position[i] = f[1 + i]!;
      this.velocity[i] = f[4 + i]!;
      this.prevP[i] = f[7 + i]!;
      this.groundNormal[i] = f[10 + i]!;
    }
    this.fixed.leftover = f[13]!;
    this.steps = f[14]!;
    this.grounded = (f[15]! & 1) !== 0;
    this.resting = (f[15]! & 2) !== 0;
    this.groundSolid = f[16]!;
    this.groundTag = f[17]!;
    this.stillSteps = f[18]!;
    this.restContacts = f[19]!;
    this.impactSpeed = f[20]!;
    this.impactSolid = f[21]!;
    this.prevQ.set(this.orientation);
    this.spin.fill(0);
  }

  /** This body as a part of a simulation's state (`Simulation.addState`): throws unless `sim.hz` equals `stepHz`. */
  simState(name: string, sim: { readonly hz: number }): BodySimState {
    return bodySimState('RollingBody', name, sim, this.setup.stepHz, ROLLING_BODY_STATE_BYTES, (out) => this.saveState(out), (b) => this.loadState(b));
  }

  // --- internals ------------------------------------------------------------------------------------------------------

  private readonly drawn = new Float64Array(7);
  /** Share of the move at which `firstImpact` found the impact. */
  private impactAt = 1;

  private alphaOf(alpha: number | undefined): number {
    return alpha === undefined ? this.fixed.alpha : alpha < 0 ? 0 : alpha > 1 ? 1 : alpha;
  }

  private airborne(): void {
    this.grounded = false;
    this.groundSolid = -2;
    this.groundTag = -1;
  }

  /** Rolling resistance on what a contact belongs to, m/s² on level ground. */
  private resistance(solid: number): number {
    const at = this.setup.resistanceAt;
    const a = at ? at(this.tagAt(solid)) : this.setup.rollingResistanceMps2;
    return a > 0 ? a : 0;
  }

  private tagAt(solid: number): number {
    return solid >= 0 ? this.world.solidTag(solid) : this.world.baseTagAt(this.position[0]!, this.position[2]!);
  }

  /** Every contact at a place whose gap is at most `margin`, into `c`: the base first, then the solids. */
  private gather(x: number, y: number, z: number, margin: number, c: Contacts): void {
    const w = this.world;
    const r = this.setup.radiusM;
    let n = 0;
    const sl = this.slope;
    const steep = w.baseSlopeAt(x, z, sl);
    const len = Math.sqrt(1 + steep * steep);
    const gap = (y - w.baseHeightAt(x, z)) / len - r;
    if (gap <= margin) {
      c.gap[0] = gap;
      c.nx[0] = -sl[0] / len;
      c.ny[0] = 1 / len;
      c.nz[0] = -sl[1] / len;
      c.vx[0] = 0;
      c.vy[0] = 0;
      c.vz[0] = 0;
      c.solid[0] = -1;
      n = 1;
    }
    const tc = this.touch;
    const m = w.sphereContacts(x, y, z, r + margin, tc, this.setup.skipTag);
    const sv = this.sv;
    for (let k = 0; k < m && n < MAX_CONTACTS; k++) {
      const id = tc.solid[k]!;
      if (id < 0) continue;
      w.solidVelocity(id, sv);
      // The centre inside a moving solid: it went over a pinched sphere. Pushing it out the shortest way could put it
      // through the standing solid that held it, so the moving one is left out until the centre is free of it.
      if (tc.depth[k]! - margin >= r && (sv[0] !== 0 || sv[1] !== 0 || sv[2] !== 0)) continue;
      c.gap[n] = margin - tc.depth[k]!;
      c.nx[n] = tc.nx[k]!;
      c.ny[n] = tc.ny[k]!;
      c.nz[n] = tc.nz[k]!;
      c.vx[n] = sv[0];
      c.vy[n] = sv[1];
      c.vz[n] = sv[2];
      c.solid[n] = id;
      n++;
    }
    c.n = n;
  }

  /** Speed of `u` away from contact k, relative to its surface. */
  private leaving(c: Contacts, k: number, u: Float64Array): number {
    return (u[0]! - c.vx[k]!) * c.nx[k]! + (u[1]! - c.vy[k]!) * c.ny[k]! + (u[2]! - c.vz[k]!) * c.nz[k]!;
  }

  /** Takes the approach of the velocity to contact k away; fast ones give a share back when `mayBounce`. */
  private bounce(c: Contacts, k: number, mayBounce: boolean): void {
    const s = this.setup;
    const v = this.velocity;
    const vn = this.leaving(c, k, v);
    if (vn >= 0) return;
    const nx = c.nx[k]!, ny = c.ny[k]!, nz = c.nz[k]!;
    const into = -vn;
    const bounces = mayBounce && into > s.bounceSpeedMps + (ny > 0 ? s.gravity * this.dt * ny : 0);
    let change = into;
    if (bounces) change += into * (c.solid[k]! < 0 ? s.baseRestitution : s.restitution);
    let tx = 0, ty = 0, tz = 0;
    if (mayBounce && (bounces || ny < MIN_UP)) {
      // Friction: at most what makes the sphere roll along the surface instead of sliding.
      tx = v[0]! - c.vx[k]! - vn * nx;
      ty = v[1]! - c.vy[k]! - vn * ny;
      tz = v[2]! - c.vz[k]! - vn * nz;
      const tl = Math.sqrt(tx * tx + ty * ty + tz * tz);
      const most = (tl * s.inertiaShare) / (1 + s.inertiaShare);
      const cut = s.impactFriction * change;
      const q = tl > 0 ? (cut < most ? cut : most) / tl : 0;
      tx *= q;
      ty *= q;
      tz *= q;
    }
    v[0] = v[0]! + nx * change - tx;
    v[1] = v[1]! + ny * change - ty;
    v[2] = v[2]! + nz * change - tz;
    if (mayBounce && into > this.impactSpeed) {
      this.impactSpeed = into;
      this.impactSolid = c.solid[k]!;
    }
  }

  /** The velocity against every contact in touch: impacts first, then no approach to any of them. */
  private solveTouching(c: Contacts): void {
    const v = this.velocity;
    for (let k = 0; k < c.n; k++) if (c.gap[k]! <= TOUCH) this.bounce(c, k, true);
    for (let pass = 0; pass < VELOCITY_PASSES; pass++) {
      let worst = 0;
      for (let k = 0; k < c.n; k++) {
        if (c.gap[k]! > TOUCH) continue;
        const vn = this.leaving(c, k, v);
        if (-vn > worst) worst = -vn;
        this.bounce(c, k, false);
      }
      if (worst <= 1e-9) return;
    }
    // Wedged between surfaces that leave no way out.
    for (let k = 0; k < c.n; k++) if (c.gap[k]! <= TOUCH && this.leaving(c, k, v) < -1e-6) v.fill(0);
  }

  /** Cuts the speed to the limit and returns it. */
  private limitSpeed(): number {
    const s = this.setup;
    const v = this.velocity;
    const most = 0.5 * MAX_HALF_RADII * s.radiusM * s.stepHz;
    const lim = s.maxSpeedMps < most ? s.maxSpeedMps : most;
    const sp = this.speed;
    if (!(sp > lim)) return sp;
    const q = lim / sp;
    v[0] = v[0]! * q;
    v[1] = v[1]! * q;
    v[2] = v[2]! * q;
    return lim;
  }

  /** The contact within `reach` that carries the sphere over the next `t` seconds, or −1. */
  private support(c: Contacts, reach: number, t: number): number {
    const g = this.setup.gravity;
    let best = -1;
    let up = MIN_UP;
    for (let k = 0; k < c.n; k++) {
      const ny = c.ny[k]!;
      if (ny <= up || c.gap[k]! > reach || this.leaving(c, k, this.velocity) > g * ny * t) continue;
      best = k;
      up = ny;
    }
    return best;
  }

  /** Lays the velocity along the surface of contact k (gravity takes back what little leaves it). */
  private layOn(c: Contacts, k: number): void {
    const v = this.velocity;
    const vn = this.leaving(c, k, v);
    if (!(vn > 0)) return;
    v[0] = v[0]! - vn * c.nx[k]!;
    v[1] = v[1]! - vn * c.ny[k]!;
    v[2] = v[2]! - vn * c.nz[k]!;
  }

  /**
   * The way of a move of `t` seconds and the velocity after it, into `way` and `after`: a free fall without a support
   * (k < 0); on contact k along its surface, against a deceleration of `res`; never into a surface the sphere already
   * touches.
   */
  private accelerate(c: Contacts, k: number, res: number, t: number): void {
    const s = this.setup;
    const v = this.velocity;
    const g = s.gravity;
    const d = this.way;
    const a = this.after;
    if (k < 0) {
      d[0] = v[0]! * t;
      d[1] = v[1]! * t - 0.5 * g * t * t;
      d[2] = v[2]! * t;
      a[0] = v[0]!;
      a[1] = v[1]! - g * t;
      a[2] = v[2]!;
    } else {
      const nx = c.nx[k]!, ny = c.ny[k]!, nz = c.nz[k]!;
      const sx = c.vx[k]!, sy = c.vy[k]!, sz = c.vz[k]!;
      const sn = sx * nx + sy * ny + sz * nz;
      // The velocity relative to the surface, along it and across it.
      const un = this.leaving(c, k, v);
      const ux = v[0]! - sx - un * nx;
      const uy = v[1]! - sy - un * ny;
      const uz = v[2]! - sz - un * nz;
      const roll = (g * t) / (1 + s.inertiaShare);
      let wx = ux + roll * ny * nx;
      let wy = uy + roll * (ny * ny - 1);
      let wz = uz + roll * ny * nz;
      // What presses it against other surfaces it touches is held by them, and does not use up the resistance.
      for (let pass = 0; c.n > 1 && pass < VELOCITY_PASSES; pass++) {
        let worst = 0;
        for (let j = 0; j < c.n; j++) {
          if (c.gap[j]! > TOUCH || j === k) continue;
          const mx = c.nx[j]!, my = c.ny[j]!, mz = c.nz[j]!;
          const wn = (wx + sx - c.vx[j]!) * mx + (wy + sy - c.vy[j]!) * my + (wz + sz - c.vz[j]!) * mz;
          if (!(wn < 0)) continue;
          if (-wn > worst) worst = -wn;
          wx -= wn * mx;
          wy -= wn * my;
          wz -= wn * mz;
        }
        if (worst <= 1e-9) break;
        const wk = wx * nx + wy * ny + wz * nz;
        wx -= wk * nx;
        wy -= wk * ny;
        wz -= wk * nz;
      }
      const wl = Math.sqrt(wx * wx + wy * wy + wz * wz);
      const drop = res * t;
      let q = 0.5 * t;
      if (wl <= drop) {
        // Stops within the move (or stands): only the part of the time it still rolls.
        q *= drop > 0 ? wl / drop : 0;
        wx = 0;
        wy = 0;
        wz = 0;
      } else {
        const keep = 1 - drop / wl;
        wx *= keep;
        wy *= keep;
        wz *= keep;
      }
      // Along with a moving surface, but not across it: the caller has moved that surface already.
      d[0] = (ux + wx) * q + (sx - sn * nx) * t;
      d[1] = (uy + wy) * q + (sy - sn * ny) * t;
      d[2] = (uz + wz) * q + (sz - sn * nz) * t;
      a[0] = sx + wx;
      a[1] = sy + wy;
      a[2] = sz + wz;
    }
    for (let pass = 0; pass < VELOCITY_PASSES; pass++) {
      let worst = 0;
      for (let j = 0; j < c.n; j++) {
        if (c.gap[j]! > TOUCH) continue;
        const nx = c.nx[j]!, ny = c.ny[j]!, nz = c.nz[j]!;
        const dn: number = d[0]! * nx + d[1]! * ny + d[2]! * nz;
        if (dn < 0) {
          if (-dn > worst) worst = -dn;
          d[0] = d[0]! - dn * nx;
          d[1] = d[1]! - dn * ny;
          d[2] = d[2]! - dn * nz;
        }
        const an: number = this.leaving(c, j, a);
        if (an < 0) {
          if (-an > worst) worst = -an;
          a[0] = a[0]! - an * nx;
          a[1] = a[1]! - an * ny;
          a[2] = a[2]! - an * nz;
        }
      }
      if (worst <= 1e-9) return;
    }
    // Held from several sides.
    d.fill(0);
    a.fill(0);
  }

  /**
   * The first impact on the way of the move with something the sphere does not touch yet: its index in `there` (with
   * the normal at the impact) and the share of the way in `impactAt`; −1 when the way is free.
   */
  private firstImpact(c: Contacts): number {
    const p = this.position;
    const d = this.way;
    const o = this.there;
    this.impactAt = 1;
    this.gather(p[0]! + d[0]!, p[1]! + d[1]!, p[2]! + d[2]!, 0, o);
    let solid = -2;
    let f = 1;
    for (let k = 0; k < o.n; k++) {
      const depth = -o.gap[k]!;
      if (depth <= TOUCH || this.touches(c, o.solid[k]!)) continue;
      const into = -(d[0]! * o.nx[k]! + d[1]! * o.ny[k]! + d[2]! * o.nz[k]!);
      if (!(into > 0)) continue;
      const at = depth < into ? 1 - depth / into : 0;
      if (at < f) {
        f = at;
        solid = o.solid[k]!;
      }
    }
    if (solid === -2) return -1;
    // The normal of an edge turns along the way: the moment of the touch between a free place and an overlap, by the
    // gap along the normal where that stays between the two, by halves where it does not.
    let hit = -1;
    let free = 0;
    let over = 1;
    for (let pass = 0; pass < IMPACT_PASSES; pass++) {
      if (!(f > free && f < over)) f = 0.5 * (free + over);
      this.gather(p[0]! + d[0]! * f, p[1]! + d[1]! * f, p[2]! + d[2]! * f, 0.5 * this.setup.radiusM, o);
      hit = -1;
      for (let k = 0; k < o.n; k++) if (o.solid[k]! === solid) hit = k;
      const gap = hit < 0 ? 1 : o.gap[hit]!;
      if (gap <= TOUCH && gap >= -TOUCH) break;
      if (gap > 0) free = f;
      else over = f;
      const into = hit < 0 ? 0 : -(d[0]! * o.nx[hit]! + d[1]! * o.ny[hit]! + d[2]! * o.nz[hit]!);
      f = into > 0 ? f + gap / into : 0;
    }
    if (hit < 0) return -1;
    this.impactAt = f;
    return hit;
  }

  private touches(c: Contacts, solid: number): boolean {
    for (let k = 0; k < c.n; k++) if (c.solid[k]! === solid) return c.gap[k]! <= TOUCH;
    return false;
  }

  /**
   * After a move of `t` seconds along the base (contact k at its start): the slope's pull averaged over the move, and
   * the sphere kept on a surface that bends, up or down, as long as gravity can hold it there. A sharp turn of the
   * surface is left to the next move, which meets it as an impact.
   */
  private followBase(c: Contacts, k: number, t: number): void {
    const s = this.setup;
    const p = this.position;
    const v = this.velocity;
    const sp = this.speed;
    if (sp === 0) return;
    const w = this.world;
    const sl = this.slope;
    const x0 = p[0]!, y0 = p[1]!, z0 = p[2]!;
    let nx = 0, ny = 1, nz = 0;
    for (let pass = 0; pass < LAY_PASSES; pass++) {
      const steep = w.baseSlopeAt(p[0]!, p[2]!, sl);
      const len = Math.sqrt(1 + steep * steep);
      nx = -sl[0] / len;
      ny = 1 / len;
      nz = -sl[1] / len;
      const gap = (p[1]! - w.baseHeightAt(p[0]!, p[2]!)) / len - s.radiusM;
      if (pass === 0) {
        if (gap > 0.5 * s.gravity * ny * t * t) return;
        if (v[0]! * nx + v[1]! * ny + v[2]! * nz < -SMOOTH_SHARE * sp) return;
      }
      // The base bends, so the way along its normal is not exact at once.
      if (gap <= 0.1 * TOUCH && gap >= -0.1 * TOUCH) break;
      p[0] = p[0]! - nx * gap;
      p[1] = p[1]! - ny * gap;
      p[2] = p[2]! - nz * gap;
    }
    const vn = v[0]! * nx + v[1]! * ny + v[2]! * nz;
    // The velocity turned onto the surface, its size kept.
    let tx = v[0]! - vn * nx;
    let ty = v[1]! - vn * ny;
    let tz = v[2]! - vn * nz;
    const tl = Math.sqrt(tx * tx + ty * ty + tz * tz);
    if (!(tl > 0)) {
      p[0] = x0;
      p[1] = y0;
      p[2] = z0;
      return;
    }
    const q = sp / tl;
    // Half the difference between the pull here and the pull at the start of the move.
    const pull = (0.5 * s.gravity * t) / (1 + s.inertiaShare);
    const ax = c.nx[k]!, ay = c.ny[k]!, az = c.nz[k]!;
    tx = tx * q + pull * (ny * nx - ay * ax);
    ty = ty * q + pull * (ny * ny - ay * ay);
    tz = tz * q + pull * (ny * nz - ay * az);
    const rest = tx * nx + ty * ny + tz * nz;
    v[0] = tx - rest * nx;
    v[1] = ty - rest * ny;
    v[2] = tz - rest * nz;
  }

  /**
   * Moves the centre out of what it overlaps, the shortest way. Pinched between a moving solid and a standing one it
   * is kept out of the standing one.
   */
  private pushOut(): void {
    if (this.pushPasses(false)) return;
    this.pushPasses(true);
  }

  private pushPasses(standingOnly: boolean): boolean {
    const p = this.position;
    const o = this.there;
    for (let pass = 0; pass < PUSH_PASSES; pass++) {
      this.gather(p[0]!, p[1]!, p[2]!, 0, o);
      let dx = 0, dy = 0, dz = 0;
      let moved = false;
      for (let k = 0; k < o.n; k++) {
        if (standingOnly && (o.vx[k] !== 0 || o.vy[k] !== 0 || o.vz[k] !== 0)) continue;
        const nx = o.nx[k]!, ny = o.ny[k]!, nz = o.nz[k]!;
        const left = -o.gap[k]! - (dx * nx + dy * ny + dz * nz);
        if (!(left > 0)) continue;
        dx += nx * left;
        dy += ny * left;
        dz += nz * left;
        if (left > TOUCH) moved = true;
      }
      p[0] = p[0]! + dx;
      p[1] = p[1]! + dy;
      p[2] = p[2]! + dz;
      if (!moved) return true;
    }
    return false;
  }

  /** Whether nothing changed round a resting sphere: the same contacts, none pushing, none moving. */
  private undisturbed(): boolean {
    const p = this.position;
    const c = this.here;
    this.gather(p[0]!, p[1]!, p[2]!, NEAR_SHARE * this.setup.radiusM, c);
    if (c.n !== this.restContacts) return false;
    for (let k = 0; k < c.n; k++) {
      if (c.gap[k]! < -WAKE_DEPTH) return false;
      if (c.vx[k] !== 0 || c.vy[k] !== 0 || c.vz[k] !== 0) return false;
    }
    return true;
  }

  /** After the moves: what carries the sphere now, and whether it comes to rest. */
  private settle(): void {
    const s = this.setup;
    const p = this.position;
    const q = this.prevP;
    const v = this.velocity;
    const c = this.here;
    this.gather(p[0]!, p[1]!, p[2]!, NEAR_SHARE * s.radiusM, c);
    const k = this.support(c, NEAR_SHARE * s.radiusM, this.dt);
    if (k < 0) {
      this.airborne();
      this.stillSteps = 0;
      return;
    }
    const solid = c.solid[k]!;
    const ny = c.ny[k]!;
    this.grounded = true;
    this.groundSolid = solid;
    this.groundTag = this.tagAt(solid);
    this.groundNormal[0] = c.nx[k]!;
    this.groundNormal[1] = ny;
    this.groundNormal[2] = c.nz[k]!;
    const dx = p[0]! - q[0]!, dy = p[1]! - q[1]!, dz = p[2]! - q[2]!;
    this.stillSteps = dx * dx + dy * dy + dz * dz < STILL * STILL ? this.stillSteps + 1 : 0;
    for (let j = 0; j < c.n; j++) if (c.vx[j] !== 0 || c.vy[j] !== 0 || c.vz[j] !== 0) return;
    if (!(this.speed < s.restSpeedMps) || c.gap[k]! > TOUCH) return;
    const across = 1 - ny * ny;
    const pull = (s.gravity * (across > 0 ? Math.sqrt(across) : 0)) / (1 + s.inertiaShare);
    if (pull > this.resistance(solid) * ny && this.stillSteps < STILL_STEPS) return;
    v.fill(0);
    this.resting = true;
    this.stillSteps = 0;
    this.restContacts = c.n;
  }

  /** Turns the drawn sphere by the way it rolled in the step; in the air it keeps turning as it did. */
  private turn(): void {
    const w = this.spin;
    if (this.grounded) {
      const p = this.position;
      const o = this.prevP;
      const n = this.groundNormal;
      const r = this.setup.radiusM;
      const dx = p[0]! - o[0]!, dy = p[1]! - o[1]!, dz = p[2]! - o[2]!;
      w[0] = (n[1]! * dz - n[2]! * dy) / r;
      w[1] = (n[2]! * dx - n[0]! * dz) / r;
      w[2] = (n[0]! * dy - n[1]! * dx) / r;
    }
    const angle = Math.sqrt(w[0]! * w[0]! + w[1]! * w[1]! + w[2]! * w[2]!);
    if (!(angle > 0)) return;
    const sc = detSinCos(0.5 * angle, this.sc);
    const k = sc[0] / angle;
    const ax = w[0]! * k, ay = w[1]! * k, az = w[2]! * k, aw = sc[1];
    const q = this.orientation;
    const x = q[0]!, y = q[1]!, z = q[2]!, e = q[3]!;
    const nx = aw * x + ax * e + ay * z - az * y;
    const ny = aw * y - ax * z + ay * e + az * x;
    const nz = aw * z + ax * y - ay * x + az * e;
    const nw = aw * e - ax * x - ay * y - az * z;
    const l = Math.sqrt(nx * nx + ny * ny + nz * nz + nw * nw);
    q[0] = nx / l;
    q[1] = ny / l;
    q[2] = nz / l;
    q[3] = nw / l;
  }
}
