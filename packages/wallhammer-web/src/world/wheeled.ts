// Wheeled body: one rigid body (a box of mass with a box inertia) carried on wheel rays over a collision world, in
// fixed steps. Each step casts one ray per wheel down the body's own down axis (`CollisionWorld.raycast`: the base
// surface and the tops of solids that block sight), pushes with a spring and a damper along the ground's normal at the
// contact, and then solves the tyres' forces in the contact plane: a drive force, a friction that opposes rolling
// (brake, rolling resistance, engine braking) and a lateral grip bounded by a saturating curve of the slip angle, all
// inside a friction circle of grip × load. The hull is a set of spheres along the box plus one at each wheel's bump
// stop (`CollisionWorld.sphereContacts`): it is pushed out of the base surface and the solids with a restitution and a
// friction, with the angular response, in sub-steps; each sphere is queried larger by what it can travel in the
// sub-step, so a gap that would close is found before it does and no wall is passed through, however thin. A solid with
// a stated velocity (`CollisionWorld.setSolidVelocity`) gives it to the wheels and the hull that touch it: the tyres,
// the dampers and the hull's contacts work against the surface's motion, so a moving solid carries and pushes the
// body. A body that
// has stood still for a while sleeps (no drift, no jitter) until the intent or the ground under its wheels changes.
// Other wheeled bodies are met through sphere-pair impulses (`collideWheeledBodies`, `WheeledGroup`); walkers meet a
// box kept round the hull (`syncObstacle`). The body may carry loads, masses at points of its frame (`setLoad`): a
// step then runs about the centre of mass of the body and its loads together, while `position` and `velocity` stay
// those of the frame's origin, the centre of mass of the body alone. A force at a point and a torque may be asked for
// a step (`applyForce`, `applyTorque`).
//
// Only + − × ÷, Math.sqrt and the reproducible detAtan2 and detSinCos run in a step, so the same inputs give the same
// bits; a step allocates nothing.
//
// Frames: the body's frame has its origin at the centre of mass, +x to the right, +y up and −z forward (yaw 0 faces
// −z, as for a view and the walker). Scope: a flat world with +y up; gravity is along −y. A curved world would wrap this
// in a moving chart the way `ChartWalker` wraps `Walker` (see the guide); the places where a local up would replace y
// are marked "UP:" below.

import type { Mat34, Vec3Out } from '../base/mat34.ts';
import { detAtan2, detSinCos } from '../base/trig.ts';
import { FixedSteps } from '../core/fixed-steps.ts';
import { bodySimState } from './body.ts';
import type { BodySimState, StepHooks } from './body.ts';
import { newRayHit, newSphereContacts } from './collide.ts';
import type { BoxShape, CollisionWorld } from './collide.ts';

/** One wheel: a ray from a mount point down the body's down axis, a spring and damper, and a tyre at the contact. */
export interface WheelSpec {
  /** Mount point in the body's frame (origin the centre of mass, +x right, +y up, −z forward), metres. */
  x: number;
  y: number;
  z: number;
  /** Radius of the wheel, metres. */
  radiusM: number;
  /** Spring length with no load: the wheel's centre this far below the mount at full droop, metres. */
  restLengthM: number;
  /** How far the spring compresses from `restLengthM` before the bump stop, metres. */
  travelM: number;
  /** Spring stiffness, N/m. */
  stiffness: number;
  /** Damping of the spring, N·s/m. */
  damping: number;
  /** Turned by the steering. */
  steers: boolean;
  /** Takes a share of the drive force (the force is split evenly among the driven wheels). */
  driven: boolean;
  /** Locked by the handbrake. */
  handbrake: boolean;
  /** Factor on the body's `grip` for this wheel (less on the steered wheels than on the others makes the body turn wider than steered as the tyres saturate). */
  grip: number;
}

export interface WheeledBodySetup {
  /** Mass, kg. */
  mass: number;
  /** Half the width, height and length of the hull box, metres (the box also gives the inertia). */
  halfWidthM: number;
  halfHeightM: number;
  halfLengthM: number;
  /** Height of the hull box's centre above the centre of mass, metres. */
  hullY: number;
  /** Radius of the hull's spheres, metres; 0 (default): 0.75 × the smaller of `halfWidthM` and `halfHeightM`. */
  hullRadiusM: number;
  /** Factor on the box inertia (above 1: slower to turn and to roll). */
  inertiaScale: number;
  /** The wheels; `fourWheels(options)` makes a usual set. */
  wheels: readonly WheelSpec[];
  /** Downward acceleration, m/s². */
  gravity: number;
  /** Fixed steps per second. */
  stepHz: number;
  /** Most fixed steps one `advance` takes; the rest of a longer pause is dropped. */
  maxStepsPerAdvance: number;
  /** Drive force at a standstill, N, split among the driven wheels; it falls as 1 − (speed / topSpeedMps)². */
  driveForce: number;
  /** Speed at which the drive force has fallen to 0, m/s (drag and rolling keep the real top speed a little lower). */
  topSpeedMps: number;
  /** Drive force backward at a standstill, N. */
  reverseForce: number;
  /** Speed backward at which the reverse force has fallen to 0, m/s. */
  reverseSpeedMps: number;
  /** Brake force of all wheels together at `brake` 1, N (each wheel's share is limited by its grip). */
  brakeForce: number;
  /** Force of the engine against rolling while there is no throttle, N, on the driven wheels. */
  engineBrake: number;
  /** Rolling resistance, a share of each wheel's load. */
  rollingResistance: number;
  /** Air drag, N per (m/s)² (the force is drag × speed²). */
  drag: number;
  /** Friction coefficient of the tyres at the peak of their curve. */
  grip: number;
  /** Slip angle at which the lateral grip peaks, radians. */
  peakSlipRad: number;
  /** Share of the peak grip left when sliding (at 3 × `peakSlipRad` and beyond); below 1, a slide holds less than the peak. */
  slideGrip: number;
  /** Share of the grip a wheel locked by the handbrake keeps sideways (it keeps the whole grip along its rolling). */
  handbrakeGrip: number;
  /** How much the grip falls per extra share of load: μ × (1 − this × (load / static load − 1)). */
  loadSensitivity: number;
  /** Below this speed at a wheel, m/s, its lateral grip blends into a full static hold (no creeping, no slip-angle noise). */
  lowSpeedMps: number;
  /** Steer angle at full steer at a standstill, radians. */
  maxSteerRad: number;
  /** Fastest change of the steer angle, radians per second. */
  steerRadPerS: number;
  /** Speed at which the steer angle at full steer is halved, m/s (it is maxSteerRad / (1 + (speed / this)²)); 0: never reduced. */
  steerFallSpeedMps: number;
  /** Restitution of the hull against solids and the ground (0–1), for impacts faster than `bounceSpeedMps`. */
  restitution: number;
  /** Impacts of the hull slower than this do not bounce, m/s (between two bodies the larger of their two). Default 1. */
  bounceSpeedMps: number;
  /** Friction coefficient of the hull against solids and the ground. */
  hullFriction: number;
  /** Stiffness of the bump stop past a spring's `travelM`, as a multiple of the spring's stiffness. Default 10. */
  bumpStopFactor: number;
  /** Radius of the hull sphere at each wheel's bump stop, as a share of the wheel's radius. Default 0.8. */
  wheelSphereShare: number;
  /**
   * Forward speed below which a throttle against the motion reverses (or drives forward again) rather than brakes,
   * m/s. Default 1.
   */
  reverseEngageSpeedMps: number;
  /** Height above the centre of mass that `setUpright` looks down for the ground from, metres. Default 1. */
  uprightProbeHeightM: number;
  /** Below this speed (m/s and rad/s) for `sleepS` without throttle, the body sleeps. */
  sleepSpeed: number;
  sleepS: number;
  /**
   * Tag of the solids this body's hull does not touch: its own obstacle box (`syncObstacle`) and those of other
   * wheeled bodies with the same tag (they meet through `collideWheeledBodies` or a `WheeledGroup` instead).
   */
  obstacleTag: number;
}

/** The numbers of a setup that may change while a body lives (`WheeledBody.retune`). */
export type WheeledTuning = Pick<WheeledBodySetup, 'driveForce' | 'topSpeedMps' | 'reverseForce' | 'reverseSpeedMps' | 'brakeForce' | 'engineBrake' | 'rollingResistance' | 'drag' | 'grip' | 'peakSlipRad' | 'slideGrip' | 'handbrakeGrip' | 'loadSensitivity' | 'lowSpeedMps' | 'maxSteerRad' | 'steerRadPerS' | 'steerFallSpeedMps' | 'restitution' | 'hullFriction'>;

/** The fields of `WheeledTuning`. */
export const WHEELED_TUNING_KEYS: readonly (keyof WheeledTuning)[] = ['driveForce', 'topSpeedMps', 'reverseForce', 'reverseSpeedMps', 'brakeForce', 'engineBrake', 'rollingResistance', 'drag', 'grip', 'peakSlipRad', 'slideGrip', 'handbrakeGrip', 'loadSensitivity', 'lowSpeedMps', 'maxSteerRad', 'steerRadPerS', 'steerFallSpeedMps', 'restitution', 'hullFriction'];

/** Default `obstacleTag`: the tag of the obstacle boxes of wheeled bodies. */
export const WHEELED_OBSTACLE_TAG = -7;

export interface FourWheelsOptions {
  /** Half the distance between the left and the right wheel, metres. */
  halfTrackM: number;
  /** Mount z of the front and the rear axle in the body's frame (front negative), metres. */
  frontZ: number;
  rearZ: number;
  /** Mount height in the body's frame, metres. */
  mountY: number;
  radiusM: number;
  restLengthM: number;
  travelM: number;
  stiffness: number;
  damping: number;
  /** Grip factors of the front and the rear wheels. */
  frontGrip: number;
  rearGrip: number;
  /** Which axle is driven. */
  drive: 'front' | 'rear' | 'all';
  /**
   * The body the wheels carry (its `mass`, kg). Given, the springs and dampers left out are scaled from the defaults
   * (sized for 1,200 kg) by mass / 1,200, so a lighter or heavier body sits and settles the same way: the same
   * frequency and damping ratio of the suspension. Left out: the defaults as they are.
   */
  body?: { readonly mass: number };
}

/** The mass the springs and dampers of `DEFAULT_FOUR_WHEELS` are sized for, kg. */
const FOUR_WHEELS_MASS_KG = 1200;

/**
 * The options of `fourWheels` left out: a body 1.56 m across the wheels, axles 1.3 m before and behind the middle,
 * wheels of 0.33 m on springs of 30,000 N/m and dampers of 2,200 N·s/m (for 1,200 kg), rear drive.
 */
export const DEFAULT_FOUR_WHEELS: Readonly<FourWheelsOptions> = Object.freeze({
  halfTrackM: 0.78,
  frontZ: -1.3,
  rearZ: 1.3,
  mountY: 0.03,
  radiusM: 0.33,
  restLengthM: 0.35,
  travelM: 0.22,
  stiffness: 30000,
  damping: 2200,
  frontGrip: 1,
  rearGrip: 1.05,
  drive: 'rear',
});

/**
 * Four wheels on two axles: front left, front right, rear left, rear right. The front wheels steer, the rear ones
 * hold the handbrake; `drive` picks the driven axle. Options left out take `DEFAULT_FOUR_WHEELS` (with `body`, the
 * springs and dampers scaled to its mass).
 */
export function fourWheels(options: Partial<FourWheelsOptions> = {}): WheelSpec[] {
  const o = { ...DEFAULT_FOUR_WHEELS, ...options };
  if (options.body) {
    const k = options.body.mass / FOUR_WHEELS_MASS_KG;
    if (!(k > 0)) throw new Error('fourWheels: body.mass must be positive');
    if (options.stiffness === undefined) o.stiffness = DEFAULT_FOUR_WHEELS.stiffness * k;
    if (options.damping === undefined) o.damping = DEFAULT_FOUR_WHEELS.damping * k;
  }
  const out: WheelSpec[] = [];
  for (let k = 0; k < 4; k++) {
    const front = k < 2;
    const left = k % 2 === 0;
    out.push({
      x: left ? -o.halfTrackM : o.halfTrackM,
      y: o.mountY,
      z: front ? o.frontZ : o.rearZ,
      radiusM: o.radiusM,
      restLengthM: o.restLengthM,
      travelM: o.travelM,
      stiffness: o.stiffness,
      damping: o.damping,
      steers: front,
      driven: o.drive === 'all' || (o.drive === 'front') === front,
      handbrake: !front,
      grip: front ? o.frontGrip : o.rearGrip,
    });
  }
  return out;
}

export const DEFAULT_WHEELED_BODY: Readonly<WheeledBodySetup> = Object.freeze({
  mass: 1200,
  halfWidthM: 0.9,
  halfHeightM: 0.6,
  halfLengthM: 2.1,
  hullY: 0.3,
  hullRadiusM: 0,
  inertiaScale: 1,
  wheels: Object.freeze(fourWheels().map((w) => Object.freeze(w))),
  gravity: 9.81,
  stepHz: 60,
  maxStepsPerAdvance: 15,
  driveForce: 4600,
  topSpeedMps: 52,
  reverseForce: 3000,
  reverseSpeedMps: 9,
  brakeForce: 11000,
  engineBrake: 500,
  rollingResistance: 0.015,
  drag: 0.42,
  grip: 1,
  peakSlipRad: 0.15,
  slideGrip: 0.8,
  handbrakeGrip: 0.4,
  loadSensitivity: 0.1,
  lowSpeedMps: 2,
  maxSteerRad: 0.45,
  steerRadPerS: 2.5,
  steerFallSpeedMps: 14,
  restitution: 0.2,
  bounceSpeedMps: 1,
  hullFriction: 0.4,
  bumpStopFactor: 10,
  wheelSphereShare: 0.8,
  reverseEngageSpeedMps: 1,
  uprightProbeHeightM: 1,
  sleepSpeed: 0.03,
  sleepS: 0.5,
  obstacleTag: WHEELED_OBSTACLE_TAG,
});

/** What the driver asks for in a step. */
export interface WheeledIntent {
  /**
   * −1..1. Forward: drives forward; while rolling backward faster than `reverseEngageSpeedMps` it brakes instead.
   * Backward: brakes while rolling forward faster than `reverseEngageSpeedMps`, otherwise drives backward.
   */
  throttle: number;
  /** 0..1, the share of `brakeForce`. */
  brake: number;
  /** −1..1, positive turns right. The angle eases at `steerRadPerS` and is reduced with speed. */
  steer: number;
  /** Locks the wheels marked `handbrake`. */
  handbrake: boolean;
}

/** A fresh, idle `WheeledIntent` (allocate once, reuse). */
export function newWheeledIntent(): WheeledIntent {
  return { throttle: 0, brake: 0, steer: 0, handbrake: false };
}

/** The state of one wheel after the last step, for drawing, marks and sound. Read only. */
export class WheelState {
  readonly spec: WheelSpec;
  /** The ray found ground within the spring's reach. */
  grounded = false;
  /** How far the spring is compressed from `restLengthM`, metres (above `travelM`: on the bump stop). */
  compression = 0;
  /** Distance from the mount down to the wheel's centre, metres. */
  length: number;
  /** Contact point and the ground's unit normal there (world), valid while `grounded`. */
  readonly contact = new Float64Array(3);
  readonly normal = new Float64Array([0, 1, 0]);
  /** Normal force at the contact, N. */
  load = 0;
  /** Speed of sliding at the contact, m/s: sideways, plus along the rolling for a locked wheel. */
  slip = 0;
  /** Angle rolled, radians; grows while rolling forward. */
  spin = 0;
  /** Steer angle, radians; positive turns right. */
  steer = 0;
  /** What the ray hit: −1 the base surface, a solid's id, −2 nothing. */
  surface = -2;
  /** Surface tag of what the ray hit (the solid's tag, or the base surface's `baseTagAt`), −1 when nothing. */
  surfaceTag = -1;
  /**
   * Velocity of the surface under the wheel, m/s (world): what `CollisionWorld.setSolidVelocity` states for the solid
   * it stands on; zeros on the base surface, on a solid at rest and in the air. The tyre and the spring's damper work
   * against it.
   */
  readonly surfaceVelocity = new Float64Array(3);
  /** The wheel came to the ground in the last step (on the ground now, in the air the step before). */
  touchedDown = false;
  /**
   * Speed at which the wheel met the ground when it `touchedDown`, m/s: the approach of its mount along the ground's
   * normal, against the surface's own velocity, before the spring answered. 0 in every other step.
   */
  impactSpeed = 0;
  /**
   * The suspension went through its whole travel in the last step: the hull's sphere at this wheel's bump stop was
   * pushed from below (a contact normal within 60° of the body's up axis). True in every step it stays so; false
   * while the body sleeps. The same sphere struck from the side or from above counts as the hull only.
   */
  bottomedOut = false;

  constructor(spec: WheelSpec) {
    this.spec = spec;
    this.length = spec.restLengthM;
  }
}

/** Contacts of the hull solved in one sub-step at most; more are dropped. */
const MAX_CONTACTS = 64;
/** Numbers of one hull contact in `cs` (see `gatherHull` and `solveHull`). */
const CS = 21;
/** Contacts read per hull sphere at most. */
const PER_SPHERE = 4;
/** Velocity iterations of the hull contacts and of the tyres. */
const CONTACT_ITERATIONS = 6;
const POSITION_ITERATIONS = 3;
const TYRE_ITERATIONS = 4;
/** Penetration left alone, and the share of the rest pushed out per sub-step. */
const SLOP = 0.005;
const PUSH_SHARE = 0.4;
/** Fastest push out of a penetration, m/s (applied to the position only). */
const MAX_PUSH = 4;
/** Most hull sub-steps per step; a sub-step moves at most half a sphere's radius. */
const MAX_SUBSTEPS = 8;
/** Speed at which a wheel in the air drops to full droop, m/s (for drawing). */
const DROOP_SPEED = 2;
/** Below this, a ray's normal counts as a side and the strut's axis is used instead. */
const MIN_NORMAL_UP = 0.3;
/** Change of a sleeping wheel's compression that wakes the body, metres. */
const WAKE_COMPRESSION = 0.01;
/** Spare of the box round the hull that `gatherHull` tests, per metre of its place: above any rounding of a distance. */
const HULL_BOX_SPARE = 1e-9;
/** Solids near the hull whose bounds a sub-step lists; with more, every hull sphere asks the world itself. */
const MAX_NEAR = 12;
/** Most wheels of one body. */
const MAX_WHEELS = 64;
/**
 * Version 1 had no loads: the header and the wheels only. Version 2 added the loads. Version 3 has a longer header
 * (what the last step met, the ground's velocity) and more numbers a wheel (its touch-down, its surface's velocity).
 */
const STATE_VERSION = 3;
const HEADER = 40;
const PER_WHEEL = 24;
/** The header and the numbers of a wheel of versions 1 and 2. */
const OLD_HEADER = 30;
const OLD_PER_WHEEL = 20;
/** Numbers of one load: mass, then its point in the body's frame. */
const PER_LOAD = 4;
const GROUP_STATE_VERSION = 1;
/** Numbers before the bodies in a group's state: version, number of bodies, leftover time. */
const GROUP_HEADER = 3;

/** Loads one body may carry (`WheeledBody.setLoad`). */
export const WHEELED_LOAD_SLOTS = 8;

/**
 * A rigid body carried on wheel rays over a `CollisionWorld` (see the file comment). `position` is the centre of mass,
 * `orientation` a unit quaternion [x, y, z, w]. Call `advance(dt, intent)` once per frame (or `step` from a script)
 * and draw at `renderMatrix` / `wheelMatrix`.
 */
export class WheeledBody {
  readonly setup: Readonly<WheeledBodySetup>;
  readonly world: CollisionWorld;
  /** Centre of mass, metres. */
  readonly position = new Float64Array(3);
  /** Unit quaternion [x, y, z, w] from the body's frame to the world. */
  readonly orientation = new Float64Array([0, 0, 0, 1]);
  readonly velocity = new Float64Array(3);
  /** Angular velocity in the world, rad/s. */
  readonly angularVelocity = new Float64Array(3);
  /** The body's axes in the world, column by column: +x (right), +y (up), +z (back). Updated in each step. */
  readonly rotation = new Float64Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  readonly wheels: readonly WheelState[];
  /**
   * The hull as spheres in the body's frame, four numbers each (x, y, z, radius): a grid along the box with
   * `hullRadiusM`, then one per wheel at the wheel's highest place (the bump stop) with 0.8 of its radius, which the
   * ground meets only when a spring is through its travel or the body lies on its side.
   */
  readonly hullSpheres: Float64Array;
  /** Radius of the box's spheres, metres. */
  readonly hullRadius: number;
  /** Steer angle of a steering wheel, radians; positive turns right. */
  steerAngle = 0;
  /** True while sleeping (still, not integrated). */
  asleep = false;
  /** Fixed steps since construction or the last `teleport`. */
  steps = 0;
  /** Wheels on the ground and hull contacts in the last step. */
  groundedWheels = 0;
  hullContacts = 0;
  /**
   * Mean velocity of the surfaces under the wheels on the ground in the last step, m/s (world): zeros unless a wheel
   * stands on a solid with a stated velocity (`WheelState.surfaceVelocity`). The throttle, the brake and the steering
   * read the body's forward speed against the ground's velocity.
   */
  readonly groundVelocity = new Float64Array(3);
  /**
   * Nothing carried or met the body in the last step: no wheel on the ground, and the hull touched neither the base
   * surface nor a solid. True from a `teleport` to the first step. Another wheeled body is not counted (`collide`).
   */
  airborne = true;
  /**
   * The hull touched the base surface or a solid in the last step: it rests on it, slides along it, or hit it and
   * bounced off within the step (which `hullContacts` can miss). With no wheel on the ground (`groundedWheels` 0) the
   * body lies on its hull: on its side, or upside down when its up axis points down (`rotation[4]` below 0).
   */
  hullTouching = false;
  /**
   * Speed of the hardest approach of the hull to what it touched in the last step, m/s: the speed along the contact's
   * normal at which the hull first met it, against the surface's own velocity. 0 when the hull touched nothing; a hull
   * at rest reads about gravity × the step (0.16 m/s at 60 Hz), a fall or a wall its closing speed.
   */
  hullImpactSpeed = 0;
  /** What that approach met: −1 the base surface, a solid's id, −2 nothing. */
  hullImpactSolid = -2;
  /**
   * Which part of the hull made that approach: the index of the wheel whose bump stop sphere it was, or −1 for the
   * hull's own shape (and when the hull touched nothing). With a wheel's index and the normal up the suspension
   * bottomed out; with −1 the body itself was hit.
   */
  hullImpactWheel = -1;
  /**
   * Unit normal of that contact, pointing out of what was met (world): up for a landing, level for a wall, down for a
   * ceiling. Valid while `hullImpactSpeed` is above 0.
   */
  readonly hullImpactNormal = new Float64Array([0, 1, 0]);
  /** The largest `impactSpeed` of the wheels that touched down in the last step, m/s (0: none did). */
  wheelImpactSpeed = 0;

  private readonly dt: number;
  /** Inverse of the total mass (the body's and its loads'). */
  private invMass: number;
  /** Inverse of the inertia about the body's axes through the centre of mass of the body and its loads (point masses). */
  private readonly invI = new Float64Array(3);
  /** Inertia of the body alone about its axes. */
  private readonly ownI = new Float64Array(3);
  /** Loads, `PER_LOAD` numbers a slot: mass (0: empty), x, y, z in the body's frame. */
  private readonly loads = new Float64Array(WHEELED_LOAD_SLOTS * PER_LOAD);
  private loadSum = 0;
  /** One past the last slot in use; 0: no loads, and nothing below differs from a body that never had one. */
  private loadEnd = 0;
  /** Centre of mass of the body and its loads in the body's frame, and its distance from the origin. */
  private readonly com = new Float64Array(3);
  private comReach = 0;
  /**
   * The point of the body's frame that `position` and `velocity` stand for right now: the origin, except inside a step
   * (and an impulse or a meeting of two bodies) of a body with loads, where it is `com` (`toCom`, `toOrigin`).
   */
  private readonly at = new Float64Array(3);
  /** `com` in the world's axes, as `toCom` left it. */
  private readonly comWorld = new Float64Array(3);
  /** Force and torque about the centre of mass waiting for the next step (`applyForce`). */
  private readonly due = new Float64Array(6);
  private forced = false;
  private readonly hullReach: number;
  /** A box round every hull sphere in the body's frame: its centre and its half extents (`gatherHull`). */
  private readonly hullMid = new Float64Array(3);
  private readonly hullHalf = new Float64Array(3);
  private readonly sleepSteps: number;
  private readonly nDriven: number;
  private readonly prevP = new Float64Array(3);
  private readonly prevQ = new Float64Array([0, 0, 0, 1]);
  private readonly fixed: FixedSteps;
  /** The intent and hooks of the steps `advance` runs, and the number of the next step of that call. */
  private dueIntent: WheeledIntent | null = null;
  private dueHooks: StepHooks<WheeledIntent> | null = null;
  private dueIndex = 0;
  /** The obstacle's box, reused by `syncObstacle`. */
  private readonly obstacleBox: BoxShape = { x: 0, z: 0, halfX: 1, halfZ: 1, yawRad: 0, minY: 0, maxY: 1 };
  private sleepCount = 0;
  private heldAsleep = false;
  /** A wheel or a hull contact of this step is on a solid with a stated velocity. */
  private carried = false;
  /** Velocity of a solid, as the world states it. */
  private readonly sv: [number, number, number] = [0, 0, 0];
  private obstacle = -1;
  private readonly hit = newRayHit();
  private readonly touch = newSphereContacts(PER_SPHERE);
  /** Bounds of the solids near the hull in a sub-step (`CollisionWorld.solidBoundsIn`). */
  private readonly near = new Float64Array(6 * MAX_NEAR);
  // Per wheel: the previous step for drawing, the spin rate, the compression when falling asleep, tyre scratch.
  private readonly prevLen: Float64Array;
  private readonly prevSpin: Float64Array;
  private readonly prevSteerW: Float64Array;
  private readonly spinRate: Float64Array;
  private readonly sleepComp: Float64Array;
  private readonly tw: Float64Array; // 16 numbers per wheel, see solveTyres
  // Hull contacts of a sub-step.
  private readonly cs = new Float64Array(MAX_CONTACTS * CS);
  private nc = 0;
  private readonly pv = new Float64Array(3);
  private readonly pw = new Float64Array(3);
  // Scratch of the small vector helpers.
  private ox = 0;
  private oy = 0;
  private oz = 0;
  private readonly sc: [number, number] = [0, 0];
  private readonly stateScratch: Float64Array;
  private readonly stateView: Uint8Array;
  /** World centres of the hull's spheres (for `collideWheeledBodies`). */
  private readonly worldSpheres: Float64Array;

  constructor(world: CollisionWorld, setup?: Partial<WheeledBodySetup>) {
    this.world = world;
    this.setup = { ...DEFAULT_WHEELED_BODY, ...setup };
    const s = this.setup;
    if (!(s.stepHz > 0)) throw new Error('WheeledBody: stepHz must be positive');
    if (!(s.mass > 0)) throw new Error('WheeledBody: mass must be positive');
    if (!(s.halfWidthM > 0) || !(s.halfHeightM > 0) || !(s.halfLengthM > 0)) throw new Error('WheeledBody: the hull needs positive half extents');
    if (s.wheels.length === 0 || s.wheels.length > MAX_WHEELS) throw new Error(`WheeledBody: 1 to ${MAX_WHEELS} wheels`);
    for (const w of s.wheels) {
      if (!(w.radiusM > 0) || !(w.restLengthM > 0) || !(w.travelM >= 0) || !(w.stiffness > 0) || !(w.damping >= 0)) {
        throw new Error('WheeledBody: a wheel needs a positive radius, rest length and stiffness');
      }
    }
    this.dt = 1 / s.stepHz;
    this.fixed = new FixedSteps(this.dt, s.maxStepsPerAdvance);
    this.invMass = 1 / s.mass;
    // Box inertia from the hull's full sizes.
    const w2 = 4 * s.halfWidthM * s.halfWidthM;
    const h2 = 4 * s.halfHeightM * s.halfHeightM;
    const l2 = 4 * s.halfLengthM * s.halfLengthM;
    const k = (s.mass / 12) * (s.inertiaScale > 0 ? s.inertiaScale : 1);
    this.ownI[0] = k * (h2 + l2);
    this.ownI[1] = k * (w2 + l2);
    this.ownI[2] = k * (w2 + h2);
    this.invI[0] = 1 / this.ownI[0];
    this.invI[1] = 1 / this.ownI[1];
    this.invI[2] = 1 / this.ownI[2];
    this.wheels = s.wheels.map((w) => new WheelState(w));
    const n = s.wheels.length;
    this.prevLen = new Float64Array(n);
    this.prevSpin = new Float64Array(n);
    this.prevSteerW = new Float64Array(n);
    this.spinRate = new Float64Array(n);
    this.sleepComp = new Float64Array(n);
    this.tw = new Float64Array(n * 16);
    for (let i = 0; i < n; i++) this.prevLen[i] = s.wheels[i]!.restLengthM;
    let nd = 0;
    for (const w of s.wheels) if (w.driven) nd++;
    this.nDriven = nd;
    this.sleepSteps = Math.max(1, Math.round(s.sleepS * s.stepHz));
    // Hull spheres: a grid of columns, rows and a line along the length, no farther apart than 1.5 radii.
    const r = s.hullRadiusM > 0 ? s.hullRadiusM : 0.75 * Math.min(s.halfWidthM, s.halfHeightM);
    this.hullRadius = r;
    const ex = s.halfWidthM - r;
    const ey = s.halfHeightM - r;
    const ez = s.halfLengthM - r;
    const nx = ex > 1e-6 ? 2 : 1;
    const ny = ey > 1e-6 ? 2 : 1;
    const nz = ez > 1e-6 ? Math.max(2, Math.ceil((2 * ez) / (1.5 * r)) + 1) : 1;
    const nWheels = s.wheels.length;
    const spheres = new Float64Array((nx * ny * nz + nWheels) * 4);
    let reach = 0;
    let at = 0;
    for (let iz = 0; iz < nz; iz++) {
      for (let iy = 0; iy < ny; iy++) {
        for (let ix = 0; ix < nx; ix++) {
          const x = nx === 1 ? 0 : ix === 0 ? -ex : ex;
          const y = s.hullY + (ny === 1 ? 0 : iy === 0 ? -ey : ey);
          const z = nz === 1 ? 0 : -ez + (2 * ez * iz) / (nz - 1);
          spheres[at++] = x;
          spheres[at++] = y;
          spheres[at++] = z;
          spheres[at++] = r;
          const d = Math.sqrt(x * x + y * y + z * z) + r;
          if (d > reach) reach = d;
        }
      }
    }
    for (const w of s.wheels) {
      const y = w.y - (w.restLengthM - w.travelM);
      const wr = s.wheelSphereShare * w.radiusM;
      spheres[at++] = w.x;
      spheres[at++] = y;
      spheres[at++] = w.z;
      spheres[at++] = wr;
      const d = Math.sqrt(w.x * w.x + y * y + w.z * w.z) + wr;
      if (d > reach) reach = d;
    }
    this.hullSpheres = spheres;
    this.hullReach = reach;
    for (let a = 0; a < 3; a++) {
      let lo = Infinity;
      let hi = -Infinity;
      for (let i = 0; i < spheres.length; i += 4) {
        lo = Math.min(lo, spheres[i + a]! - spheres[i + 3]!);
        hi = Math.max(hi, spheres[i + a]! + spheres[i + 3]!);
      }
      this.hullMid[a] = (lo + hi) / 2;
      this.hullHalf[a] = (hi - lo) / 2;
    }
    this.worldSpheres = new Float64Array(spheres.length);
    this.stateScratch = new Float64Array(HEADER + PER_WHEEL * n + PER_LOAD * WHEELED_LOAD_SLOTS);
    this.stateView = new Uint8Array(this.stateScratch.buffer);
  }

  /** Seconds of one fixed step. */
  get stepSeconds(): number {
    return this.dt;
  }

  /**
   * Share of the way from the last step to the next one, 0–1: of the body's own steps, or of its `WheeledGroup`'s
   * when it is in one (whose steps it takes).
   */
  get alpha(): number {
    const g = GROUP_OF.get(this);
    return g ? g.alpha : this.fixed.alpha;
  }

  /** Speed along the body's forward axis, m/s (negative backward). */
  get forwardSpeed(): number {
    const R = this.rotation;
    const v = this.velocity;
    return -(v[0]! * R[6]! + v[1]! * R[7]! + v[2]! * R[8]!);
  }

  /** Length of the velocity, m/s. */
  get speed(): number {
    const v = this.velocity;
    return Math.sqrt(v[0]! * v[0]! + v[1]! * v[1]! + v[2]! * v[2]!);
  }

  /** Heading of the body's forward axis in the horizontal plane, radians (yaw 0 faces −z, as a view's yaw). */
  get yaw(): number {
    const R = this.rotation;
    return detAtan2(R[6]!, R[8]!);
  }

  /** Mass of the loads the body carries (`setLoad`), kg. */
  get loadMass(): number {
    return this.loadSum;
  }

  /** Mass of the body and its loads, kg. */
  get totalMass(): number {
    return this.setup.mass + this.loadSum;
  }

  /** Kinetic energy (linear and angular) of the body and its loads, J. */
  get kineticEnergy(): number {
    const v = this.velocity;
    const w = this.angularVelocity;
    const R = this.rotation;
    let vx = v[0]!;
    let vy = v[1]!;
    let vz = v[2]!;
    if (this.loadEnd > 0) {
      // The velocity of the centre of mass of the body and its loads.
      const c = this.com;
      this.local(c[0]!, c[1]!, c[2]!);
      vx += w[1]! * this.oz - w[2]! * this.oy;
      vy += w[2]! * this.ox - w[0]! * this.oz;
      vz += w[0]! * this.oy - w[1]! * this.ox;
    }
    let e = 0.5 * (this.setup.mass + this.loadSum) * (vx * vx + vy * vy + vz * vz);
    for (let k = 0; k < 3; k++) {
      const b = w[0]! * R[k * 3]! + w[1]! * R[k * 3 + 1]! + w[2]! * R[k * 3 + 2]!;
      e += (0.5 * b * b) / this.invI[k]!;
    }
    return e;
  }

  /**
   * Height of the centre of mass above flat ground when the body rests on its wheels, metres (for `teleport`); with
   * loads, as if their weight were shared evenly by the wheels.
   */
  get restHeight(): number {
    const s = this.setup;
    const load = ((s.mass + this.loadSum) * s.gravity) / s.wheels.length;
    let sum = 0;
    for (const w of s.wheels) {
      let c = load / w.stiffness;
      if (c > w.travelM) c = w.travelM;
      sum += w.radiusM + w.restLengthM - c - w.y;
    }
    return sum / s.wheels.length;
  }

  /** Solid id of the obstacle box kept by `syncObstacle`, or −1. */
  get obstacleId(): number {
    return this.obstacle;
  }

  /** Changes the forces, grip and steering of the setup from the next step on; a field left out keeps its value. */
  retune(o: Partial<WheeledTuning>): void {
    const s = this.setup as WheeledBodySetup;
    for (const k of WHEELED_TUNING_KEYS) {
      const v = o[k];
      if (v !== undefined) s[k] = v;
    }
  }

  /**
   * Puts the centre of mass at a point, upright and turned to `yaw` (view convention; left out, the heading it has),
   * with no velocity; the wheels hang at full droop and the body settles on them in the next steps. `y` = ground +
   * `restHeight` sets it down at rest (`setDown`). As `Walker.teleport`.
   */
  teleport(x: number, y: number, z: number, yaw?: number): void {
    if (yaw === undefined) yaw = this.yaw;
    const p = this.position;
    p[0] = x;
    p[1] = y;
    p[2] = z;
    const sc = detSinCos(yaw * 0.5, this.sc);
    const q = this.orientation;
    q[0] = 0;
    q[1] = sc[0];
    q[2] = 0;
    q[3] = sc[1];
    this.prevP.set(p);
    this.prevQ.set(q);
    this.velocity.fill(0);
    this.angularVelocity.fill(0);
    this.due.fill(0);
    this.forced = false;
    this.fixed.reset();
    this.steps = 0;
    this.steerAngle = 0;
    this.asleep = false;
    this.sleepCount = 0;
    this.heldAsleep = false;
    this.groundedWheels = 0;
    this.hullContacts = 0;
    this.groundVelocity.fill(0);
    this.carried = false;
    this.airborne = true;
    this.hullTouching = false;
    this.hullImpactSpeed = 0;
    this.hullImpactSolid = -2;
    this.hullImpactWheel = -1;
    this.wheelImpactSpeed = 0;
    for (let i = 0; i < this.wheels.length; i++) {
      const w = this.wheels[i]!;
      w.bottomedOut = false;
      w.grounded = false;
      w.compression = 0;
      w.length = w.spec.restLengthM;
      w.load = 0;
      w.slip = 0;
      w.steer = 0;
      w.surface = -2;
      w.surfaceTag = -1;
      w.surfaceVelocity.fill(0);
      w.touchedDown = false;
      w.impactSpeed = 0;
      this.prevLen[i] = w.length;
      this.prevSpin[i] = w.spin;
      this.prevSteerW[i] = 0;
      this.spinRate[i] = 0;
    }
    this.updateRotation();
  }

  /**
   * Puts the body upright at rest on the ground at the column (x, z), as `teleport` does: its centre of mass
   * `restHeight` over the highest surface there (`topAt`), turned to `yaw` (left out: the heading it has).
   */
  setDown(x: number, z: number, yaw?: number): void {
    this.teleport(x, this.world.topAt(x, z) + this.restHeight, z, yaw);
  }

  /**
   * Sets the body upright on its wheels where it is, keeping its heading (after a roll onto the side or upside down): the
   * ground under the centre of mass (`groundBelow` from `uprightProbeHeightM` above it) plus `restHeight`.
   */
  setUpright(): void {
    const p = this.position;
    const g = this.world.groundBelow(p[0]!, p[1]! + this.setup.uprightProbeHeightM, p[2]!, 0);
    this.teleport(p[0]!, g + this.restHeight, p[2]!);
  }

  /** Ends sleep: the next step integrates again. */
  wake(): void {
    this.asleep = false;
    this.sleepCount = 0;
  }

  /** Adds an impulse (N·s, world) at a world point: a push, a blow, an explosion. Wakes the body. Its angular twin: `applyAngularImpulse`. */
  applyImpulse(px: number, py: number, pz: number, jx: number, jy: number, jz: number): void {
    this.wake();
    const p = this.position;
    const loaded = this.loadEnd > 0;
    if (loaded) {
      this.updateRotation();
      this.toCom();
    }
    this.push(this.velocity, this.angularVelocity, px - p[0]!, py - p[1]!, pz - p[2]!, jx, jy, jz);
    if (loaded) this.toOrigin();
  }

  /**
   * Adds a force (N, world) at a world point to the body's next step, and only to that one: call it before every step
   * the force lasts (from the `afterStep` hook of `advance`, which runs before the next step). Forces of several calls add up.
   * Wakes the body, so a force that never ends keeps it awake; a weight carried along is a load (`setLoad`) instead.
   * A turning without a push is a torque (`applyTorque`).
   */
  applyForce(px: number, py: number, pz: number, fx: number, fy: number, fz: number): void {
    this.wake();
    const p = this.position;
    let rx = px - p[0]!;
    let ry = py - p[1]!;
    let rz = pz - p[2]!;
    if (this.loadEnd > 0) {
      // The arm from the centre of mass of the body and its loads.
      const c = this.com;
      this.updateRotation();
      this.local(c[0]!, c[1]!, c[2]!);
      rx -= this.ox;
      ry -= this.oy;
      rz -= this.oz;
    }
    const d = this.due;
    d[0] = d[0]! + fx;
    d[1] = d[1]! + fy;
    d[2] = d[2]! + fz;
    d[3] = d[3]! + (ry * fz - rz * fy);
    d[4] = d[4]! + (rz * fx - rx * fz);
    d[5] = d[5]! + (rx * fy - ry * fx);
    this.forced = true;
  }

  /**
   * Adds a torque (N·m, about the world's axes, by the right-hand rule) to the body's next step, and only to that one,
   * as `applyForce` adds a force: call it before every step the torque lasts. Torques of several calls and the moments
   * of the forces add up. Wakes the body. About the body's own axes: `applyLocalTorque`.
   */
  applyTorque(tx: number, ty: number, tz: number): void {
    this.wake();
    const d = this.due;
    d[3] = d[3]! + tx;
    d[4] = d[4]! + ty;
    d[5] = d[5]! + tz;
    this.forced = true;
  }

  /**
   * `applyTorque` with the torque given about the body's own axes as they are now: `tx` about +x (right) lifts the
   * nose, `ty` about +y (up) turns the nose to the left, `tz` about +z (back) lifts the right side.
   */
  applyLocalTorque(tx: number, ty: number, tz: number): void {
    this.updateRotation();
    this.local(tx, ty, tz);
    this.applyTorque(this.ox, this.oy, this.oz);
  }

  /**
   * Adds an angular impulse (N·m·s, about the world's axes) at once, as `applyImpulse` adds a linear one: the turning
   * changes and the centre of mass keeps its velocity. Wakes the body. About the body's own axes:
   * `applyLocalAngularImpulse`.
   */
  applyAngularImpulse(lx: number, ly: number, lz: number): void {
    this.wake();
    this.updateRotation();
    const loaded = this.loadEnd > 0;
    if (loaded) this.toCom();
    this.worldInvI(lx, ly, lz);
    const w = this.angularVelocity;
    w[0] = w[0]! + this.ox;
    w[1] = w[1]! + this.oy;
    w[2] = w[2]! + this.oz;
    if (loaded) this.toOrigin();
  }

  /** `applyAngularImpulse` with the impulse given about the body's own axes as they are now (signs as `applyLocalTorque`). */
  applyLocalAngularImpulse(lx: number, ly: number, lz: number): void {
    this.updateRotation();
    this.local(lx, ly, lz);
    this.applyAngularImpulse(this.ox, this.oy, this.oz);
  }

  /**
   * The angular velocity about the body's own axes, rad/s, into `out`: x (about right) positive while the nose rises,
   * y (about up) positive while the nose turns left, z (about back) positive while the right side rises.
   */
  localAngularVelocity<O extends Vec3Out>(out: O): O {
    const R = this.rotation;
    const w = this.angularVelocity;
    out[0] = w[0]! * R[0]! + w[1]! * R[1]! + w[2]! * R[2]!;
    out[1] = w[0]! * R[3]! + w[1]! * R[4]! + w[2]! * R[5]!;
    out[2] = w[0]! * R[6]! + w[1]! * R[7]! + w[2]! * R[8]!;
    return out;
  }

  /**
   * Sets the load of a slot (0 to `WHEELED_LOAD_SLOTS` − 1): `mass` kg carried at a point of the body's frame (origin
   * the centre of mass of the body alone, +x right, +y up, −z forward); mass 0 empties the slot. The loads are point
   * masses fixed to the body: the steps run about the centre of mass of the body and its loads together, with their
   * mass and inertia, so the springs sink under a load, the body leans to it, and a load high up leans the body out
   * of a turn and back under drive. The body's frame stays where it is: `position` and `velocity` are still those of
   * the centre of mass of the body alone, and the wheels and the hull do not move in it. Wakes the body when the slot
   * changes; the loads are part of the saved state.
   */
  setLoad(slot: number, mass: number, x = 0, y = 0, z = 0): void {
    if (!Number.isInteger(slot) || slot < 0 || slot >= WHEELED_LOAD_SLOTS) throw new Error(`WheeledBody.setLoad: slot 0 to ${WHEELED_LOAD_SLOTS - 1}`);
    if (!(mass >= 0) || !Number.isFinite(mass) || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) throw new Error('WheeledBody.setLoad: a finite mass of 0 or more at a finite point');
    const L = this.loads;
    const b = slot * PER_LOAD;
    if (mass === 0) x = y = z = 0;
    if (L[b] === mass && L[b + 1] === x && L[b + 2] === y && L[b + 3] === z) return;
    L[b] = mass;
    L[b + 1] = x;
    L[b + 2] = y;
    L[b + 3] = z;
    this.sumLoads();
    this.wake();
  }

  /** Empties every load slot (wakes the body when there was a load). */
  clearLoads(): void {
    if (this.loadEnd === 0) return;
    this.loads.fill(0);
    this.sumLoads();
    this.wake();
  }

  /**
   * Advances by real seconds in fixed steps; returns the number of steps taken. Leftover time carries to the next call,
   * so one call of 1/30 s and two of 1/60 s end in the same place. `hooks.beforeStep` may change `intent` before every
   * step; `hooks.afterStep` follows every step: the place for what has to follow each step (a force for the next one,
   * an obstacle in the collision world, a timeline).
   */
  advance(dt: number, intent: WheeledIntent, hooks?: StepHooks<WheeledIntent>): number {
    if (GROUP_OF.has(this)) throw new Error('WheeledBody.advance: the body is in a WheeledGroup; advance the group');
    if (!(dt > 0)) return 0;
    this.dueIntent = intent;
    this.dueHooks = hooks ?? null;
    this.dueIndex = 0;
    const n = this.fixed.advance(dt, this.stepDue, this.setup.maxStepsPerAdvance);
    this.dueIntent = null;
    this.dueHooks = null;
    return n;
  }

  /** One step due in `advance`, between its hooks. */
  private readonly stepDue = (): void => {
    const it = this.dueIntent!;
    const hooks = this.dueHooks;
    const i = this.dueIndex++;
    if (hooks?.beforeStep) hooks.beforeStep(it, i);
    this.step(it);
    if (hooks?.afterStep) hooks.afterStep(i);
  };

  /** One fixed step (for scripts, tests and `WheeledGroup`). */
  step(intent: WheeledIntent): void {
    const s = this.setup;
    const h = this.dt;
    const p = this.position;
    const v = this.velocity;
    const w = this.angularVelocity;
    const R = this.rotation;
    const nw = this.wheels.length;
    this.prevP.set(p);
    this.prevQ.set(this.orientation);
    for (let i = 0; i < nw; i++) {
      const ws = this.wheels[i]!;
      this.prevLen[i] = ws.length;
      this.prevSpin[i] = ws.spin;
      this.prevSteerW[i] = ws.steer;
      this.wasGrounded[i] = ws.grounded ? 1 : 0;
      ws.touchedDown = false;
      ws.impactSpeed = 0;
      ws.bottomedOut = false;
    }
    this.steps++;
    // What this step meets; a sleeping body meets nothing new and keeps `airborne` and `hullTouching` as they were.
    this.hullImpactSpeed = 0;
    this.hullImpactSolid = -2;
    this.hullImpactWheel = -1;
    this.wheelImpactSpeed = 0;

    const throttle = clampTo(intent.throttle, -1, 1);
    const brake = clampTo(intent.brake, 0, 1);
    const steer = clampTo(intent.steer, -1, 1);
    const hand = intent.handbrake === true;

    // The steer angle eases toward the wanted one, which shrinks with speed.
    this.updateRotation();
    let fwdSpeed = this.forwardSpeed;
    // On moving surfaces the forward speed that counts is the one against them: the mean of what the solids under
    // the wheels (as the last step found them) state now.
    let gx = 0;
    let gy = 0;
    let gz = 0;
    let onGround = 0;
    let carried = false;
    for (let i = 0; i < nw; i++) {
      const ws = this.wheels[i]!;
      if (!ws.grounded) continue;
      onGround++;
      if (ws.surface < 0) continue;
      const sv = this.world.solidVelocity(ws.surface, this.sv);
      if (sv[0] !== 0 || sv[1] !== 0 || sv[2] !== 0) {
        gx += sv[0];
        gy += sv[1];
        gz += sv[2];
        carried = true;
      }
    }
    if (carried) fwdSpeed += (gx * R[6]! + gy * R[7]! + gz * R[8]!) / onGround;
    const absFwd = fwdSpeed < 0 ? -fwdSpeed : fwdSpeed;
    const fall = s.steerFallSpeedMps > 0 ? absFwd / s.steerFallSpeedMps : 0;
    const want = (steer * s.maxSteerRad) / (1 + fall * fall);
    const lim = s.steerRadPerS * h;
    const ds = want - this.steerAngle;
    this.steerAngle += ds > lim ? lim : ds < -lim ? -lim : ds;
    for (const ws of this.wheels) ws.steer = ws.spec.steers ? this.steerAngle : 0;

    if (this.asleep) {
      const held = brake > 0 || hand;
      if (throttle !== 0 || (this.heldAsleep && !held)) this.wake();
      else {
        this.castWheels(h);
        for (let i = 0; i < nw; i++) {
          const ws = this.wheels[i]!;
          const d = ws.compression - this.sleepComp[i]!;
          if (!ws.grounded && this.sleepComp[i]! > 0) this.wake();
          else if (d > WAKE_COMPRESSION || d < -WAKE_COMPRESSION) this.wake();
        }
        // The surface under a wheel began to move.
        if (this.carried) this.wake();
        if (this.asleep) {
          for (let i = 0; i < nw; i++) {
            const ws = this.wheels[i]!;
            ws.length = this.prevLen[i]!;
            ws.compression = this.sleepComp[i]!;
          }
          return;
        }
      }
    }

    // Drive and brake from the throttle (see `WheeledIntent.throttle`).
    let drive = 0;
    let brakeIn = brake;
    if (throttle > 0) {
      if (fwdSpeed < -s.reverseEngageSpeedMps) brakeIn = brakeIn > throttle ? brakeIn : throttle;
      else drive = throttle * driveCurve(fwdSpeed > 0 ? fwdSpeed : 0, s.driveForce, s.topSpeedMps);
    } else if (throttle < 0) {
      if (fwdSpeed > s.reverseEngageSpeedMps) brakeIn = brakeIn > -throttle ? brakeIn : -throttle;
      else drive = throttle * driveCurve(fwdSpeed < 0 ? -fwdSpeed : 0, s.reverseForce, s.reverseSpeedMps);
    }

    // Phase A: gravity, drag, the springs and a force asked for this step, as forces over the step.
    const loaded = this.loadEnd > 0;
    if (loaded) this.toCom();
    this.castWheels(h);
    let fx = 0;
    let fy = -s.gravity * (s.mass + this.loadSum); // UP: gravity would be along the local down.
    let fz = 0;
    let tx = 0;
    let ty = 0;
    let tz = 0;
    if (this.forced) {
      const d = this.due;
      fx += d[0]!;
      fy += d[1]!;
      fz += d[2]!;
      tx += d[3]!;
      ty += d[4]!;
      tz += d[5]!;
      d.fill(0);
      this.forced = false;
    }
    if (s.drag > 0) {
      const sp = Math.sqrt(v[0]! * v[0]! + v[1]! * v[1]! + v[2]! * v[2]!);
      fx -= s.drag * sp * v[0]!;
      fy -= s.drag * sp * v[1]!;
      fz -= s.drag * sp * v[2]!;
    }
    let grounded = 0;
    for (let i = 0; i < nw; i++) {
      const ws = this.wheels[i]!;
      if (!ws.grounded) continue;
      grounded++;
      const sp = ws.spec;
      const n = ws.normal;
      // Velocity of the mount; the rate of compression is its approach to the ground along the ray.
      this.point(sp.x, sp.y, sp.z);
      const ax = this.ox;
      const ay = this.oy;
      const az = this.oz;
      let vmx = v[0]! + w[1]! * az - w[2]! * ay;
      let vmy = v[1]! + w[2]! * ax - w[0]! * az;
      let vmz = v[2]! + w[0]! * ay - w[1]! * ax;
      if (this.wheelCarried[i] === 1) {
        // Against a moving surface: the damper feels the approach to it.
        const u = ws.surfaceVelocity;
        vmx -= u[0]!;
        vmy -= u[1]!;
        vmz -= u[2]!;
      }
      if (this.wasGrounded[i] === 0) {
        // Touch-down: how fast the mount came at the ground along its normal.
        const a = -(vmx * n[0]! + vmy * n[1]! + vmz * n[2]!);
        ws.touchedDown = true;
        ws.impactSpeed = a > 0 ? a : 0;
        if (a > this.wheelImpactSpeed) this.wheelImpactSpeed = a;
      }
      const dn = -(R[3]! * n[0]! + R[4]! * n[1]! + R[5]! * n[2]!);
      const rate = dn < -0.1 ? (vmx * n[0]! + vmy * n[1]! + vmz * n[2]!) / dn : 0;
      const c = ws.compression;
      let force = sp.stiffness * (c < sp.travelM ? c : sp.travelM) + sp.damping * rate;
      if (c > sp.travelM) force += s.bumpStopFactor * sp.stiffness * (c - sp.travelM);
      if (force < 0) force = 0;
      ws.load = force;
      const rx = ws.contact[0]! - p[0]!;
      const ry = ws.contact[1]! - p[1]!;
      const rz = ws.contact[2]! - p[2]!;
      const nfx = force * n[0]!;
      const nfy = force * n[1]!;
      const nfz = force * n[2]!;
      fx += nfx;
      fy += nfy;
      fz += nfz;
      tx += ry * nfz - rz * nfy;
      ty += rz * nfx - rx * nfz;
      tz += rx * nfy - ry * nfx;
    }
    this.groundedWheels = grounded;
    v[0] = v[0]! + fx * this.invMass * h;
    v[1] = v[1]! + fy * this.invMass * h;
    v[2] = v[2]! + fz * this.invMass * h;
    this.worldInvI(tx, ty, tz);
    w[0] = w[0]! + this.ox * h;
    w[1] = w[1]! + this.oy * h;
    w[2] = w[2]! + this.oz * h;

    // Phase B: the tyres, as impulses that hold or slide.
    if (grounded > 0) this.solveTyres(h, drive, brakeIn, hand);

    // Phase C: the hull against the world, and the motion, in sub-steps.
    const ws2 = w[0]! * w[0]! + w[1]! * w[1]! + w[2]! * w[2]!;
    const reachSpeed = Math.sqrt(v[0]! * v[0]! + v[1]! * v[1]! + v[2]! * v[2]!) + Math.sqrt(ws2) * (this.hullReach + this.comReach);
    let subs = Math.ceil((reachSpeed * h) / (0.5 * this.hullRadius));
    if (!(subs >= 1)) subs = 1;
    if (subs > MAX_SUBSTEPS) subs = MAX_SUBSTEPS;
    const hs = h / subs;
    let contacts = 0;
    let met = false;
    const firstStop = this.hullSpheres.length / 4 - this.wheels.length;
    for (let k = 0; k < subs; k++) {
      if (k > 0) this.updateRotation();
      this.gatherHull(reachSpeed * hs);
      if (this.nc > 0) {
        let touching = 0;
        for (let q = 0; q < this.nc; q++) if (this.cs[q * CS + 6]! >= 0) touching++;
        if (touching > contacts) contacts = touching;
        this.solveHull(hs);
        // What the hull met in this sub-step: the contacts that had to push, and how fast it came at them.
        const c = this.cs;
        for (let q = 0; q < this.nc; q++) {
          const b = q * CS;
          if (!(c[b + 8]! > 0)) continue;
          met = true;
          // The spheres at the wheels' bump stops come after the hull's own.
          const wheel = c[b + 20]! - firstStop;
          if (wheel >= 0 && c[b + 3]! * R[3]! + c[b + 4]! * R[4]! + c[b + 5]! * R[5]! > 0.5) this.wheels[wheel]!.bottomedOut = true;
          const a = -c[b + 18]!;
          if (a > this.hullImpactSpeed) {
            this.hullImpactSpeed = a;
            this.hullImpactSolid = c[b + 19]!;
            this.hullImpactWheel = wheel >= 0 ? wheel : -1;
            const hn = this.hullImpactNormal;
            hn[0] = c[b + 3]!;
            hn[1] = c[b + 4]!;
            hn[2] = c[b + 5]!;
          }
        }
      } else {
        this.pv.fill(0);
        this.pw.fill(0);
      }
      this.integrate(hs);
    }
    this.hullContacts = contacts;
    this.hullTouching = met || contacts > 0;
    this.airborne = grounded === 0 && !this.hullTouching;
    this.updateRotation();
    if (loaded) this.toOrigin();

    // Wheels: spin and droop.
    for (let i = 0; i < nw; i++) {
      const ws = this.wheels[i]!;
      if (!ws.grounded) {
        // A known constant of the step: 1 % of the spin lost per step, so the decay per second depends on `stepHz`.
        this.spinRate[i] = this.spinRate[i]! * 0.99;
        ws.slip = 0;
        ws.load = 0;
      }
      ws.spin += this.spinRate[i]! * h;
    }

    // Sleep after standing still for a while without throttle.
    const ss = s.sleepSpeed;
    const lin2 = v[0]! * v[0]! + v[1]! * v[1]! + v[2]! * v[2]!;
    const ang2 = w[0]! * w[0]! + w[1]! * w[1]! + w[2]! * w[2]!;
    // A body on a moving surface does not sleep: it would stay behind.
    if (lin2 < ss * ss && ang2 < ss * ss && throttle === 0 && (grounded > 0 || contacts > 0) && !this.carried) this.sleepCount++;
    else this.sleepCount = 0;
    if (this.sleepCount >= this.sleepSteps) {
      this.asleep = true;
      this.heldAsleep = brake > 0 || hand;
      v.fill(0);
      w.fill(0);
      for (let i = 0; i < nw; i++) {
        this.sleepComp[i] = this.wheels[i]!.grounded ? this.wheels[i]!.compression : 0;
        this.spinRate[i] = 0;
      }
    }
  }

  /**
   * Pose between the last two steps for drawing: position (x, y, z) then the orientation quaternion (x, y, z, w), 7
   * numbers into `out`. `alpha` as for the walker: default the body's own (from `advance`).
   */
  renderTransform(out: Float64Array | number[], alpha?: number): void {
    const a = this.alphaOf(alpha);
    const p = this.position;
    const q = this.prevP;
    out[0] = q[0]! + (p[0]! - q[0]!) * a;
    out[1] = q[1]! + (p[1]! - q[1]!) * a;
    out[2] = q[2]! + (p[2]! - q[2]!) * a;
    this.lerpQuat(a);
    out[3] = this.qx;
    out[4] = this.qy;
    out[5] = this.qz;
    out[6] = this.qw;
  }

  /** Pose between the last two steps for drawing as a 3 × 4 matrix (body frame to world; origin the centre of mass). */
  renderMatrix(out: Mat34, alpha?: number): Mat34 {
    const a = this.alphaOf(alpha);
    const p = this.position;
    const q = this.prevP;
    this.lerpQuat(a);
    quatColumns(this.qx, this.qy, this.qz, this.qw, out);
    out[9] = q[0]! + (p[0]! - q[0]!) * a;
    out[10] = q[1]! + (p[1]! - q[1]!) * a;
    out[11] = q[2]! + (p[2]! - q[2]!) * a;
    return out;
  }

  /**
   * Wheel `i` for drawing as a 3 × 4 matrix: at its centre (the mount moved down its spring), turned by its steer
   * and rolled by its spin about its axle (the wheel's local +x); a wheel modelled round its centre with the axle
   * along x is drawn with it.
   */
  wheelMatrix(i: number, out: Mat34, alpha?: number): Mat34 {
    const ws = this.wheels[i];
    if (!ws) throw new Error('WheeledBody.wheelMatrix: no such wheel');
    const a = this.alphaOf(alpha);
    const sp = ws.spec;
    this.renderMatrix(out, a);
    const len = this.prevLen[i]! + (ws.length - this.prevLen[i]!) * a;
    const steer = this.prevSteerW[i]! + (ws.steer - this.prevSteerW[i]!) * a;
    const spin = this.prevSpin[i]! + (ws.spin - this.prevSpin[i]!) * a;
    // Centre in the body frame, then to the world.
    const lx = sp.x;
    const ly = sp.y - len;
    const lz = sp.z;
    const cx = out[0]! * lx + out[3]! * ly + out[6]! * lz + out[9]!;
    const cy = out[1]! * lx + out[4]! * ly + out[7]! * lz + out[10]!;
    const cz = out[2]! * lx + out[5]! * ly + out[8]! * lz + out[11]!;
    // Local rotation: about y by −steer (a right turn), then about x by −spin (rolling forward toward −z).
    const st = detSinCos(-steer, this.sc);
    const sy = st[0];
    const cyw = st[1];
    const sr = detSinCos(-spin, this.sc);
    const sx = sr[0];
    const cxs = sr[1];
    // M = Ry · Rx, columns.
    const m0 = cyw, m1 = 0, m2 = -sy;
    const m3 = sy * sx, m4 = cxs, m5 = cyw * sx;
    const m6 = sy * cxs, m7 = -sx, m8 = cyw * cxs;
    const b0 = out[0]!, b1 = out[1]!, b2 = out[2]!, b3 = out[3]!, b4 = out[4]!, b5 = out[5]!, b6 = out[6]!, b7 = out[7]!, b8 = out[8]!;
    out[0] = b0 * m0 + b3 * m1 + b6 * m2;
    out[1] = b1 * m0 + b4 * m1 + b7 * m2;
    out[2] = b2 * m0 + b5 * m1 + b8 * m2;
    out[3] = b0 * m3 + b3 * m4 + b6 * m5;
    out[4] = b1 * m3 + b4 * m4 + b7 * m5;
    out[5] = b2 * m3 + b5 * m4 + b8 * m5;
    out[6] = b0 * m6 + b3 * m7 + b6 * m8;
    out[7] = b1 * m6 + b4 * m7 + b7 * m8;
    out[8] = b2 * m6 + b5 * m7 + b8 * m8;
    out[9] = cx;
    out[10] = cy;
    out[11] = cz;
    return out;
  }

  /** Heading between the last two steps for drawing (a follow camera's yaw), radians. */
  renderYaw(alpha?: number): number {
    const a = this.alphaOf(alpha);
    this.lerpQuat(a);
    // Column 2 (+z) of the interpolated rotation; the heading faces −z.
    const x = this.qx, y = this.qy, z = this.qz, w = this.qw;
    return detAtan2(2 * (x * z + w * y), 1 - 2 * (x * x + y * y));
  }

  /**
   * Keeps an obstacle box of the hull in the world, for walkers and rays of other movers: an upright box round the
   * hull, turned with the heading, `standable: false`, `blocksSight: false`, tagged `obstacleTag` (this body's hull
   * does not touch it). Added on the first call and moved in place (`CollisionWorld.setBox`) on the next ones; call it
   * after the steps of a frame, or once when the body is parked. Returns the solid's id.
   */
  syncObstacle(): number {
    const s = this.setup;
    const R = this.rotation;
    const p = this.position;
    const cx = p[0]! + R[3]! * s.hullY;
    const cy = p[1]! + R[4]! * s.hullY;
    const cz = p[2]! + R[5]! * s.hullY;
    const yaw = this.yaw;
    const sc = detSinCos(yaw, this.sc);
    // Horizontal axes of the box: right (cos, −sin) and back (sin, cos) in x, z.
    const rx = sc[1], rz = -sc[0];
    const bx = sc[0], bz = sc[1];
    const hw = s.halfWidthM, hh = s.halfHeightM, hl = s.halfLengthM;
    const halfX = abs(R[0]! * rx + R[2]! * rz) * hw + abs(R[3]! * rx + R[5]! * rz) * hh + abs(R[6]! * rx + R[8]! * rz) * hl;
    const halfZ = abs(R[0]! * bx + R[2]! * bz) * hw + abs(R[3]! * bx + R[5]! * bz) * hh + abs(R[6]! * bx + R[8]! * bz) * hl;
    const halfY = abs(R[1]!) * hw + abs(R[4]!) * hh + abs(R[7]!) * hl;
    const box = this.obstacleBox;
    box.x = cx;
    box.z = cz;
    box.halfX = halfX;
    box.halfZ = halfZ;
    box.yawRad = yaw;
    box.minY = cy - halfY;
    box.maxY = cy + halfY;
    if (this.obstacle >= 0 && this.world.has(this.obstacle)) {
      this.world.setBox(this.obstacle, box);
    } else {
      this.obstacle = this.world.addBox({ ...box, standable: false, blocksSight: false, tag: s.obstacleTag });
    }
    return this.obstacle;
  }

  /** Takes the obstacle box of `syncObstacle` out of the world. */
  removeObstacle(): void {
    if (this.obstacle >= 0) this.world.remove(this.obstacle);
    this.obstacle = -1;
  }

  /** Bytes of one saved state of this body (it depends on the number of wheels). */
  get stateBytes(): number {
    return this.stateScratch.byteLength;
  }

  /**
   * Bytes that a state written by `saveState` of a body like this one takes in `bytes` from `offset`, whatever its
   * format (an earlier version is shorter than `stateBytes`). Throws when it is not such a state.
   */
  savedStateBytes(bytes: Uint8Array, offset = 0): number {
    if (bytes.length < offset + 8) throw new Error('WheeledBody.savedStateBytes: too few bytes');
    const f = this.stateScratch;
    this.stateView.set(bytes.subarray(offset, offset + 8));
    const version = f[0]!;
    if (version === STATE_VERSION) return this.stateBytes;
    if (version !== 2 && version !== 1) throw new Error('WheeledBody.savedStateBytes: not a state of this body');
    return (OLD_HEADER + this.wheels.length * OLD_PER_WHEEL + (version === 2 ? PER_LOAD * WHEELED_LOAD_SLOTS : 0)) * 8;
  }

  /**
   * Writes the whole moving state (pose, velocities, the previous pose for drawing, leftover time, steering, sleep,
   * what the last step met, every wheel's outputs, the loads) into `out` (at least `stateBytes` from `offset`; default a new array) and
   * returns it. A force or torque waiting for the next step (`applyForce`, `applyTorque`) is an input and not part of it.
   */
  saveState(out?: Uint8Array, offset = 0): Uint8Array {
    const f = this.stateScratch;
    f[0] = STATE_VERSION;
    f.set(this.position, 1);
    f.set(this.orientation, 4);
    f.set(this.velocity, 8);
    f.set(this.angularVelocity, 11);
    f.set(this.prevP, 14);
    f.set(this.prevQ, 17);
    f[21] = this.fixed.leftover;
    f[22] = this.steerAngle;
    f[23] = (this.asleep ? 1 : 0) + (this.heldAsleep ? 2 : 0);
    f[24] = this.sleepCount;
    f[25] = this.steps;
    f[26] = this.wheels.length;
    f[27] = this.groundedWheels;
    f[28] = this.hullContacts;
    f[29] = (this.airborne ? 1 : 0) + (this.hullTouching ? 2 : 0);
    f[30] = this.hullImpactSpeed;
    f[31] = this.hullImpactSolid;
    f.set(this.hullImpactNormal, 32);
    f[35] = this.wheelImpactSpeed;
    f.set(this.groundVelocity, 36);
    f[39] = this.hullImpactWheel + 1;
    for (let i = 0; i < this.wheels.length; i++) {
      const ws = this.wheels[i]!;
      const b = HEADER + i * PER_WHEEL;
      f[b] = (ws.grounded ? 1 : 0) + (ws.touchedDown ? 2 : 0) + (ws.bottomedOut ? 4 : 0);
      f[b + 1] = ws.compression;
      f[b + 2] = ws.length;
      f[b + 3] = this.prevLen[i]!;
      f.set(ws.contact, b + 4);
      f.set(ws.normal, b + 7);
      f[b + 10] = ws.load;
      f[b + 11] = ws.slip;
      f[b + 12] = ws.spin;
      f[b + 13] = this.prevSpin[i]!;
      f[b + 14] = ws.steer;
      f[b + 15] = this.prevSteerW[i]!;
      f[b + 16] = this.spinRate[i]!;
      f[b + 17] = this.sleepComp[i]!;
      f[b + 18] = ws.surface;
      f[b + 19] = ws.surfaceTag;
      f[b + 20] = ws.impactSpeed;
      f.set(ws.surfaceVelocity, b + 21);
    }
    f.set(this.loads, HEADER + this.wheels.length * PER_WHEEL);
    const o = out ?? new Uint8Array(this.stateBytes);
    if (o.length < offset + this.stateBytes) throw new Error('WheeledBody.saveState: the output is too short');
    o.set(this.stateView, offset);
    return o;
  }

  /**
   * Restores a state written by `saveState` of a body with the same setup: everything a step reads and everything the
   * body reports, so the steps that follow give the same bits as they did after the save (with the same world and the
   * same inputs). Sleep is part of it: a state saved asleep leaves the body asleep, one saved awake leaves it awake,
   * whatever it was before; loading wakes nothing. A force or torque waiting for the next step is dropped (it is an
   * input: ask it again). The states of the earlier formats are read too: the one before loads leaves the body without
   * loads, and those before version 3 leave the touch-downs, the impact speeds and the surface velocities at zero until
   * the next step.
   */
  loadState(bytes: Uint8Array, offset = 0): void {
    const f = this.stateScratch;
    if (bytes.length < offset + 8) throw new Error('WheeledBody.loadState: too few bytes');
    this.stateView.set(bytes.subarray(offset, offset + 8));
    const version = f[0]!;
    if (version !== STATE_VERSION && version !== 2 && version !== 1) throw new Error('WheeledBody.loadState: not a state of this body');
    const old = version !== STATE_VERSION;
    const header = old ? OLD_HEADER : HEADER;
    const perWheel = old ? OLD_PER_WHEEL : PER_WHEEL;
    const loadsAt = header + this.wheels.length * perWheel;
    const nb = (version === 1 ? loadsAt : loadsAt + PER_LOAD * WHEELED_LOAD_SLOTS) * 8;
    if (bytes.length < offset + nb) throw new Error('WheeledBody.loadState: too few bytes');
    this.stateView.set(bytes.subarray(offset, offset + nb));
    if (f[26] !== this.wheels.length) throw new Error('WheeledBody.loadState: not a state of this body');
    if (version === 1) this.loads.fill(0);
    else this.loads.set(f.subarray(loadsAt, loadsAt + PER_LOAD * WHEELED_LOAD_SLOTS));
    this.sumLoads();
    this.due.fill(0);
    this.forced = false;
    this.position.set(f.subarray(1, 4));
    this.orientation.set(f.subarray(4, 8));
    this.velocity.set(f.subarray(8, 11));
    this.angularVelocity.set(f.subarray(11, 14));
    this.prevP.set(f.subarray(14, 17));
    this.prevQ.set(f.subarray(17, 21));
    this.fixed.leftover = f[21]!;
    this.steerAngle = f[22]!;
    const flags = f[23]!;
    this.asleep = (flags & 1) !== 0;
    this.heldAsleep = (flags & 2) !== 0;
    this.sleepCount = f[24]!;
    this.steps = f[25]!;
    this.groundedWheels = f[27]!;
    this.hullContacts = f[28]!;
    if (old) {
      this.hullTouching = this.hullContacts > 0;
      this.airborne = this.groundedWheels === 0 && !this.hullTouching;
      this.hullImpactSpeed = 0;
      this.hullImpactSolid = -2;
      this.hullImpactWheel = -1;
      this.wheelImpactSpeed = 0;
      this.groundVelocity.fill(0);
    } else {
      this.airborne = (f[29]! & 1) !== 0;
      this.hullTouching = (f[29]! & 2) !== 0;
      this.hullImpactSpeed = f[30]!;
      this.hullImpactSolid = f[31]!;
      this.hullImpactWheel = f[39]! - 1;
      this.hullImpactNormal.set(f.subarray(32, 35));
      this.wheelImpactSpeed = f[35]!;
      this.groundVelocity.set(f.subarray(36, 39));
    }
    let carried = false;
    for (let i = 0; i < this.wheels.length; i++) {
      const ws = this.wheels[i]!;
      const b = header + i * perWheel;
      ws.grounded = (f[b]! & 1) !== 0;
      ws.touchedDown = (f[b]! & 2) !== 0;
      ws.bottomedOut = (f[b]! & 4) !== 0;
      ws.compression = f[b + 1]!;
      ws.length = f[b + 2]!;
      this.prevLen[i] = f[b + 3]!;
      ws.contact.set(f.subarray(b + 4, b + 7));
      ws.normal.set(f.subarray(b + 7, b + 10));
      ws.load = f[b + 10]!;
      ws.slip = f[b + 11]!;
      ws.spin = f[b + 12]!;
      this.prevSpin[i] = f[b + 13]!;
      ws.steer = f[b + 14]!;
      this.prevSteerW[i] = f[b + 15]!;
      this.spinRate[i] = f[b + 16]!;
      this.sleepComp[i] = f[b + 17]!;
      ws.surface = f[b + 18]!;
      ws.surfaceTag = f[b + 19]!;
      const u = ws.surfaceVelocity;
      if (old) {
        ws.impactSpeed = 0;
        u.fill(0);
      } else {
        ws.impactSpeed = f[b + 20]!;
        u.set(f.subarray(b + 21, b + 24));
      }
      const moving = u[0] !== 0 || u[1] !== 0 || u[2] !== 0;
      this.wheelCarried[i] = moving ? 1 : 0;
      if (moving) carried = true;
    }
    this.carried = carried;
    this.updateRotation();
  }

  /** This body as a part of a simulation's state (`Simulation.addState`), like `Walker.simState`: throws unless `sim.hz` equals `stepHz`. */
  simState(name: string, sim: { readonly hz: number }): BodySimState {
    return bodySimState('WheeledBody', name, sim, this.setup.stepHz, this.stateBytes, (out) => this.saveState(out), (b) => this.loadState(b));
  }

  /**
   * Pushes this body and `other` apart where their hulls' spheres overlap: equal and opposite impulses with the
   * restitution and the hull friction (the smaller of the two bodies' values), and the overlap taken out of their
   * positions in the ratio of their inverse masses (the lighter body moves farther). Call it after both took the same
   * step (`collideWheeledBodies`, `WheeledGroup`). Returns whether they touched; wakes both when they did.
   */
  collide(other: WheeledBody): boolean {
    if (other === this) return false;
    const pa = this.position;
    const pb = other.position;
    const dx = pb[0]! - pa[0]!;
    const dy = pb[1]! - pa[1]!;
    const dz = pb[2]! - pa[2]!;
    const reach = this.hullReach + other.hullReach;
    if (dx * dx + dy * dy + dz * dz >= reach * reach) return false;
    this.updateRotation();
    other.updateRotation();
    this.placeSpheres();
    other.placeSpheres();
    const A = this.worldSpheres;
    const B = other.worldSpheres;
    const c = PAIR;
    let n = 0;
    let deepest = 0;
    let dnx = 0, dny = 0, dnz = 0;
    for (let i = 0; i < A.length && n < PAIR_MAX; i += 4) {
      const ra = A[i + 3]!;
      for (let j = 0; j < B.length && n < PAIR_MAX; j += 4) {
        const rb = B[j + 3]!;
        const rr = ra + rb;
        const ex = A[i]! - B[j]!;
        const ey = A[i + 1]! - B[j + 1]!;
        const ez = A[i + 2]! - B[j + 2]!;
        const d2 = ex * ex + ey * ey + ez * ez;
        if (d2 >= rr * rr || d2 === 0) continue;
        const d = Math.sqrt(d2);
        const nx = ex / d, ny = ey / d, nz = ez / d;
        const depth = rr - d;
        // The contact point halfway between the two surfaces.
        const mx = (A[i]! - nx * ra + B[j]! + nx * rb) * 0.5;
        const my = (A[i + 1]! - ny * ra + B[j + 1]! + ny * rb) * 0.5;
        const mz = (A[i + 2]! - nz * ra + B[j + 2]! + nz * rb) * 0.5;
        const b = n * 12;
        c[b] = mx - pa[0]!;
        c[b + 1] = my - pa[1]!;
        c[b + 2] = mz - pa[2]!;
        c[b + 3] = mx - pb[0]!;
        c[b + 4] = my - pb[1]!;
        c[b + 5] = mz - pb[2]!;
        c[b + 6] = nx;
        c[b + 7] = ny;
        c[b + 8] = nz;
        c[b + 9] = 0; // normal impulse
        c[b + 10] = 0; // approach speed at the start
        c[b + 11] = 0;
        if (depth > deepest) {
          deepest = depth;
          dnx = nx;
          dny = ny;
          dnz = nz;
        }
        n++;
      }
    }
    if (n === 0) return false;
    this.wake();
    other.wake();
    // Bodies with loads meet about the centres of mass of the body and its loads: the arms move there with them.
    const la = this.loadEnd > 0;
    const lb = other.loadEnd > 0;
    if (la) {
      this.toCom();
      const o = this.comWorld;
      for (let k = 0; k < n; k++) {
        const b = k * 12;
        c[b] = c[b]! - o[0]!;
        c[b + 1] = c[b + 1]! - o[1]!;
        c[b + 2] = c[b + 2]! - o[2]!;
      }
    }
    if (lb) {
      other.toCom();
      const o = other.comWorld;
      for (let k = 0; k < n; k++) {
        const b = k * 12;
        c[b + 3] = c[b + 3]! - o[0]!;
        c[b + 4] = c[b + 4]! - o[1]!;
        c[b + 5] = c[b + 5]! - o[2]!;
      }
    }
    const e = this.setup.restitution < other.setup.restitution ? this.setup.restitution : other.setup.restitution;
    const mu = this.setup.hullFriction < other.setup.hullFriction ? this.setup.hullFriction : other.setup.hullFriction;
    const bounceMin = this.setup.bounceSpeedMps > other.setup.bounceSpeedMps ? this.setup.bounceSpeedMps : other.setup.bounceSpeedMps;
    for (let k = 0; k < n; k++) {
      const b = k * 12;
      c[b + 10] = this.relNormal(other, c, b);
    }
    for (let it = 0; it < CONTACT_ITERATIONS; it++) {
      for (let k = 0; k < n; k++) {
        const b = k * 12;
        const nx = c[b + 6]!, ny = c[b + 7]!, nz = c[b + 8]!;
        const vn = this.relNormal(other, c, b);
        const v0 = c[b + 10]!;
        const target = v0 < -bounceMin ? -e * v0 : 0;
        const kn = this.pairMass(other, c, b, nx, ny, nz);
        const old = c[b + 9]!;
        let j = old + (target - vn) / kn;
        if (j < 0) j = 0;
        c[b + 9] = j;
        const dj = j - old;
        this.push(this.velocity, this.angularVelocity, c[b]!, c[b + 1]!, c[b + 2]!, nx * dj, ny * dj, nz * dj);
        other.push(other.velocity, other.angularVelocity, c[b + 3]!, c[b + 4]!, c[b + 5]!, -nx * dj, -ny * dj, -nz * dj);
        // Friction: the sliding velocity at the point taken away, at most mu × the normal impulse of this iteration.
        this.relVelocity(other, c, b);
        let tx = this.ox, ty = this.oy, tz = this.oz;
        const un = tx * nx + ty * ny + tz * nz;
        tx -= un * nx;
        ty -= un * ny;
        tz -= un * nz;
        const tl = Math.sqrt(tx * tx + ty * ty + tz * tz);
        if (tl > 1e-9 && dj > 0) {
          tx /= tl;
          ty /= tl;
          tz /= tl;
          const kt = this.pairMass(other, c, b, tx, ty, tz);
          let jt = tl / kt;
          const cap = mu * dj;
          if (jt > cap) jt = cap;
          this.push(this.velocity, this.angularVelocity, c[b]!, c[b + 1]!, c[b + 2]!, -tx * jt, -ty * jt, -tz * jt);
          other.push(other.velocity, other.angularVelocity, c[b + 3]!, c[b + 4]!, c[b + 5]!, tx * jt, ty * jt, tz * jt);
        }
      }
    }
    // The deepest overlap out of the positions, shared by the inverse masses.
    const out = deepest - SLOP;
    if (out > 0) {
      const ia = this.invMass;
      const ib = other.invMass;
      const sa = (out * ia) / (ia + ib);
      const sb = (out * ib) / (ia + ib);
      pa[0] = pa[0]! + dnx * sa;
      pa[1] = pa[1]! + dny * sa;
      pa[2] = pa[2]! + dnz * sa;
      pb[0] = pb[0]! - dnx * sb;
      pb[1] = pb[1]! - dny * sb;
      pb[2] = pb[2]! - dnz * sb;
    }
    if (la) this.toOrigin();
    if (lb) other.toOrigin();
    return true;
  }

  // --- internals ------------------------------------------------------------------------------------------------------

  private qx = 0;
  private qy = 0;
  private qz = 0;
  private qw = 1;

  private alphaOf(alpha: number | undefined): number {
    return alpha === undefined ? this.alpha : alpha < 0 ? 0 : alpha > 1 ? 1 : alpha;
  }

  /** Normalised blend of the previous and the current orientation into qx…qw. */
  private lerpQuat(a: number): void {
    const p = this.prevQ;
    const q = this.orientation;
    const sign = p[0]! * q[0]! + p[1]! * q[1]! + p[2]! * q[2]! + p[3]! * q[3]! < 0 ? -1 : 1;
    const x = p[0]! + (sign * q[0]! - p[0]!) * a;
    const y = p[1]! + (sign * q[1]! - p[1]!) * a;
    const z = p[2]! + (sign * q[2]! - p[2]!) * a;
    const w = p[3]! + (sign * q[3]! - p[3]!) * a;
    const l = Math.sqrt(x * x + y * y + z * z + w * w);
    this.qx = x / l;
    this.qy = y / l;
    this.qz = z / l;
    this.qw = w / l;
  }

  private updateRotation(): void {
    const q = this.orientation;
    quatColumns(q[0]!, q[1]!, q[2]!, q[3]!, this.rotation);
  }

  /** A body-frame vector in the world, into ox, oy, oz. */
  private local(x: number, y: number, z: number): void {
    const R = this.rotation;
    this.ox = R[0]! * x + R[3]! * y + R[6]! * z;
    this.oy = R[1]! * x + R[4]! * y + R[7]! * z;
    this.oz = R[2]! * x + R[5]! * y + R[8]! * z;
  }

  /** The world inverse inertia times a world vector, into ox, oy, oz. */
  private worldInvI(x: number, y: number, z: number): void {
    const R = this.rotation;
    const I = this.invI;
    const b0 = (R[0]! * x + R[1]! * y + R[2]! * z) * I[0]!;
    const b1 = (R[3]! * x + R[4]! * y + R[5]! * z) * I[1]!;
    const b2 = (R[6]! * x + R[7]! * y + R[8]! * z) * I[2]!;
    this.local(b0, b1, b2);
  }

  /** (r × u) · I⁻¹ (r × u): the angular part of the inverse mass at arm r along u. */
  private angularMass(rx: number, ry: number, rz: number, ux: number, uy: number, uz: number): number {
    const cx = ry * uz - rz * uy;
    const cy = rz * ux - rx * uz;
    const cz = rx * uy - ry * ux;
    const R = this.rotation;
    const I = this.invI;
    const b0 = R[0]! * cx + R[1]! * cy + R[2]! * cz;
    const b1 = R[3]! * cx + R[4]! * cy + R[5]! * cz;
    const b2 = R[6]! * cx + R[7]! * cy + R[8]! * cz;
    return b0 * b0 * I[0]! + b1 * b1 * I[1]! + b2 * b2 * I[2]!;
  }

  /** Effective mass at arm r along the unit u. */
  private effMass(rx: number, ry: number, rz: number, ux: number, uy: number, uz: number): number {
    return 1 / (this.invMass + this.angularMass(rx, ry, rz, ux, uy, uz));
  }

  /** An impulse j at arm r applied to the velocities (lin, ang). */
  private push(lin: Float64Array, ang: Float64Array, rx: number, ry: number, rz: number, jx: number, jy: number, jz: number): void {
    lin[0] = lin[0]! + jx * this.invMass;
    lin[1] = lin[1]! + jy * this.invMass;
    lin[2] = lin[2]! + jz * this.invMass;
    this.worldInvI(ry * jz - rz * jy, rz * jx - rx * jz, rx * jy - ry * jx);
    ang[0] = ang[0]! + this.ox;
    ang[1] = ang[1]! + this.oy;
    ang[2] = ang[2]! + this.oz;
  }

  /**
   * A point of the body's frame as an arm from what `position` stands for now (the origin, or the common centre of
   * mass inside a step of a body with loads), in the world's axes, into ox, oy, oz.
   */
  private point(x: number, y: number, z: number): void {
    const a = this.at;
    this.local(x - a[0]!, y - a[1]!, z - a[2]!);
  }

  /** The total mass, the common centre of mass and the inertia about it with the loads as they are now. */
  private sumLoads(): void {
    const L = this.loads;
    const c = this.com;
    const own = this.setup.mass;
    let sum = 0;
    let end = 0;
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (let k = 0; k < WHEELED_LOAD_SLOTS; k++) {
      const b = k * PER_LOAD;
      const m = L[b]!;
      if (!(m > 0)) continue;
      sum += m;
      cx += m * L[b + 1]!;
      cy += m * L[b + 2]!;
      cz += m * L[b + 3]!;
      end = k + 1;
    }
    this.loadSum = sum;
    this.loadEnd = end;
    this.invMass = 1 / (own + sum);
    if (end === 0) {
      c.fill(0);
      this.comReach = 0;
      this.invI[0] = 1 / this.ownI[0]!;
      this.invI[1] = 1 / this.ownI[1]!;
      this.invI[2] = 1 / this.ownI[2]!;
      return;
    }
    cx /= own + sum;
    cy /= own + sum;
    cz /= own + sum;
    c[0] = cx;
    c[1] = cy;
    c[2] = cz;
    this.comReach = Math.sqrt(cx * cx + cy * cy + cz * cz);
    // The body's own inertia moved to the common centre, plus every load as a point mass there (the diagonal only).
    let ix = own * (cy * cy + cz * cz);
    let iy = own * (cx * cx + cz * cz);
    let iz = own * (cx * cx + cy * cy);
    for (let k = 0; k < end; k++) {
      const b = k * PER_LOAD;
      const m = L[b]!;
      if (!(m > 0)) continue;
      const x = L[b + 1]! - cx;
      const y = L[b + 2]! - cy;
      const z = L[b + 3]! - cz;
      ix += m * (y * y + z * z);
      iy += m * (x * x + z * z);
      iz += m * (x * x + y * y);
    }
    this.invI[0] = 1 / (this.ownI[0]! + ix);
    this.invI[1] = 1 / (this.ownI[1]! + iy);
    this.invI[2] = 1 / (this.ownI[2]! + iz);
  }

  /**
   * `position` and `velocity` from the frame's origin to the centre of mass of the body and its loads (the rotation
   * must be current). Only for a body with loads; `toOrigin` takes them back.
   */
  private toCom(): void {
    const c = this.com;
    const p = this.position;
    const v = this.velocity;
    const w = this.angularVelocity;
    const o = this.comWorld;
    this.local(c[0]!, c[1]!, c[2]!);
    const rx = this.ox;
    const ry = this.oy;
    const rz = this.oz;
    o[0] = rx;
    o[1] = ry;
    o[2] = rz;
    p[0] = p[0]! + rx;
    p[1] = p[1]! + ry;
    p[2] = p[2]! + rz;
    v[0] = v[0]! + (w[1]! * rz - w[2]! * ry);
    v[1] = v[1]! + (w[2]! * rx - w[0]! * rz);
    v[2] = v[2]! + (w[0]! * ry - w[1]! * rx);
    this.at.set(c);
  }

  /** `position` and `velocity` back from the common centre of mass to the frame's origin (the rotation must be current). */
  private toOrigin(): void {
    const c = this.com;
    const p = this.position;
    const v = this.velocity;
    const w = this.angularVelocity;
    this.local(c[0]!, c[1]!, c[2]!);
    const rx = this.ox;
    const ry = this.oy;
    const rz = this.oz;
    p[0] = p[0]! - rx;
    p[1] = p[1]! - ry;
    p[2] = p[2]! - rz;
    v[0] = v[0]! - (w[1]! * rz - w[2]! * ry);
    v[1] = v[1]! - (w[2]! * rx - w[0]! * rz);
    v[2] = v[2]! - (w[0]! * ry - w[1]! * rx);
    this.at.fill(0);
  }

  /** Casts every wheel's ray and fills its contact, normal, compression and length. */
  private castWheels(h: number): void {
    const p = this.position;
    const R = this.rotation;
    const world = this.world;
    const hit = this.hit;
    // UP: the rays run down the body's own down axis, whatever the world's up.
    const dx = -R[3]!;
    const dy = -R[4]!;
    const dz = -R[5]!;
    const sv = this.sv;
    const gv = this.groundVelocity;
    let gx = 0;
    let gy = 0;
    let gz = 0;
    let onGround = 0;
    let carried = false;
    for (let i = 0; i < this.wheels.length; i++) {
      const ws = this.wheels[i]!;
      const sp = ws.spec;
      this.point(sp.x, sp.y, sp.z);
      const mx = p[0]! + this.ox;
      const my = p[1]! + this.oy;
      const mz = p[2]! + this.oz;
      const reach = sp.restLengthM + sp.radiusM;
      if (world.raycast(mx, my, mz, dx, dy, dz, reach, hit)) {
        let nx = hit.nx;
        let ny = hit.ny;
        let nz = hit.nz;
        if (-(nx * dx + ny * dy + nz * dz) < MIN_NORMAL_UP) {
          nx = -dx;
          ny = -dy;
          nz = -dz;
        }
        // What the surface's own motion gives the wheel (a solid with a stated velocity).
        let moving = 0;
        if (hit.solid >= 0) {
          world.solidVelocity(hit.solid, sv);
          if (sv[0] !== 0 || sv[1] !== 0 || sv[2] !== 0) moving = 1;
        }
        let len = hit.t - sp.radiusM;
        if (moving === 1) {
          // The solid was moved to where it is at the end of this step (`setSolidVelocity`), and the body is where it
          // is at the start: the spring is measured against the surface a step of its velocity back, so the body ends
          // the step at rest on the solid where it is drawn.
          len -= ((sv[0] * nx + sv[1] * ny + sv[2] * nz) * h) / (nx * dx + ny * dy + nz * dz);
          if (len > sp.restLengthM) len = sp.restLengthM;
        }
        ws.grounded = true;
        ws.compression = sp.restLengthM - len;
        const minLen = sp.restLengthM - sp.travelM;
        ws.length = len > minLen ? len : minLen;
        ws.contact[0] = hit.x;
        ws.contact[1] = hit.y;
        ws.contact[2] = hit.z;
        ws.normal[0] = nx;
        ws.normal[1] = ny;
        ws.normal[2] = nz;
        ws.surface = hit.solid;
        ws.surfaceTag = hit.tag;
        const u = ws.surfaceVelocity;
        if (moving === 1) {
          u[0] = sv[0];
          u[1] = sv[1];
          u[2] = sv[2];
          gx += sv[0];
          gy += sv[1];
          gz += sv[2];
          carried = true;
        } else {
          u[0] = 0;
          u[1] = 0;
          u[2] = 0;
        }
        this.wheelCarried[i] = moving;
        onGround++;
      } else {
        ws.grounded = false;
        const len = this.prevLen[i]! + DROOP_SPEED * h;
        ws.length = len < sp.restLengthM ? len : sp.restLengthM;
        ws.compression = 0;
        ws.surface = -2;
        ws.surfaceTag = -1;
        ws.surfaceVelocity.fill(0);
        this.wheelCarried[i] = 0;
      }
    }
    this.carried = carried;
    if (carried) {
      gv[0] = gx / onGround;
      gv[1] = gy / onGround;
      gv[2] = gz / onGround;
    } else {
      gv[0] = 0;
      gv[1] = 0;
      gv[2] = 0;
    }
  }

  /**
   * The tyres' impulses over the step, solved a few times round the wheels: each wheel's impulse in its contact plane
   * is accumulated and clamped, so a wheel holds the body still where its grip allows and slides where it does not.
   * Along the rolling: the drive, plus a friction against rolling bounded by the brake, the rolling resistance and the
   * engine braking. Sideways: a hold bounded by the slip curve × grip (a full static hold below `lowSpeedMps`). Both
   * inside the circle of grip × load. A wheel locked by the handbrake holds along its rolling with its whole grip and
   * sideways with `handbrakeGrip` of it (an ellipse).
   */
  private solveTyres(h: number, drive: number, brakeIn: number, hand: boolean): void {
    const s = this.setup;
    const p = this.position;
    const v = this.velocity;
    const w = this.angularVelocity;
    const R = this.rotation;
    const t = this.tw;
    const nw = this.wheels.length;
    const carried = this.wheelCarried;
    const staticLoad = (s.mass * s.gravity) / nw;
    for (let i = 0; i < nw; i++) {
      const ws = this.wheels[i]!;
      if (!ws.grounded) continue;
      const sp = ws.spec;
      const n = ws.normal;
      const nx = n[0]!, ny = n[1]!, nz = n[2]!;
      // The wheel's forward in the world: the body's forward turned right by the steer, laid into the contact plane.
      const sc = detSinCos(ws.steer, this.sc);
      let fx = R[0]! * sc[0] - R[6]! * sc[1];
      let fy = R[1]! * sc[0] - R[7]! * sc[1];
      let fz = R[2]! * sc[0] - R[8]! * sc[1];
      const fn = fx * nx + fy * ny + fz * nz;
      fx -= fn * nx;
      fy -= fn * ny;
      fz -= fn * nz;
      const fl = Math.sqrt(fx * fx + fy * fy + fz * fz);
      if (!(fl > 1e-9)) {
        ws.grounded = false;
        continue;
      }
      fx /= fl;
      fy /= fl;
      fz /= fl;
      // Sideways (right) = forward × normal.
      const sx = fy * nz - fz * ny;
      const sy = fz * nx - fx * nz;
      const sz = fx * ny - fy * nx;
      const rx = ws.contact[0]! - p[0]!;
      const ry = ws.contact[1]! - p[1]!;
      const rz = ws.contact[2]! - p[2]!;
      // The contact's velocity against the surface under it.
      let ux = v[0]! + w[1]! * rz - w[2]! * ry;
      let uy = v[1]! + w[2]! * rx - w[0]! * rz;
      let uz = v[2]! + w[0]! * ry - w[1]! * rx;
      if (carried[i] === 1) {
        const g = ws.surfaceVelocity;
        ux -= g[0]!;
        uy -= g[1]!;
        uz -= g[2]!;
      }
      const vl = ux * fx + uy * fy + uz * fz;
      const vs = ux * sx + uy * sy + uz * sz;
      let lf = 1 - s.loadSensitivity * (ws.load / staticLoad - 1);
      lf = lf < 0.3 ? 0.3 : lf > 1.5 ? 1.5 : lf;
      const bmax = h * s.grip * sp.grip * ws.load * lf;
      // Sideways bound from the slip angle, blended into a full hold at low speed.
      const absL = vl < 0 ? -vl : vl;
      const absS = vs < 0 ? -vs : vs;
      const alpha = detAtan2(absS, absL > s.lowSpeedMps ? absL : s.lowSpeedMps);
      const x = s.peakSlipRad > 0 ? alpha / s.peakSlipRad : 1;
      let curve = x < 1 ? x * (2 - x) : 1 - (1 - s.slideGrip) * (x - 1 < 2 ? (x - 1) / 2 : 1);
      if (absL < s.lowSpeedMps && s.lowSpeedMps > 0) curve += (1 - curve) * (1 - absL / s.lowSpeedMps);
      const b = i * 16;
      t[b] = fx;
      t[b + 1] = fy;
      t[b + 2] = fz;
      t[b + 3] = sx;
      t[b + 4] = sy;
      t[b + 5] = sz;
      t[b + 6] = rx;
      t[b + 7] = ry;
      t[b + 8] = rz;
      t[b + 9] = this.effMass(rx, ry, rz, fx, fy, fz);
      t[b + 10] = this.effMass(rx, ry, rz, sx, sy, sz);
      t[b + 11] = h * (brakeIn * s.brakeForce / nw + s.rollingResistance * ws.load + (drive === 0 && sp.driven && this.nDriven > 0 ? s.engineBrake / this.nDriven : 0));
      t[b + 12] = bmax * curve;
      t[b + 13] = sp.driven && this.nDriven > 0 ? (h * drive) / this.nDriven : 0;
      t[b + 14] = 0; // accumulated along the rolling (drive + friction)
      t[b + 15] = 0; // accumulated sideways
      this.tyreBmax[i] = bmax;
      this.tyreLf[i] = 0;
      this.tyreLocked[i] = hand && sp.handbrake ? 1 : 0;
    }
    const hg = s.handbrakeGrip > 0 ? s.handbrakeGrip : 1e-6;
    const I = this.invI;
    const im = this.invMass;
    for (let it = 0; it < TYRE_ITERATIONS; it++) {
      for (let i = 0; i < nw; i++) {
        const ws = this.wheels[i]!;
        if (!ws.grounded) continue;
        const b = i * 16;
        const fx = t[b]!, fy = t[b + 1]!, fz = t[b + 2]!;
        const sx = t[b + 3]!, sy = t[b + 4]!, sz = t[b + 5]!;
        const rx = t[b + 6]!, ry = t[b + 7]!, rz = t[b + 8]!;
        let ux = v[0]! + w[1]! * rz - w[2]! * ry;
        let uy = v[1]! + w[2]! * rx - w[0]! * rz;
        let uz = v[2]! + w[0]! * ry - w[1]! * rx;
        if (carried[i] === 1) {
          const g = ws.surfaceVelocity;
          ux -= g[0]!;
          uy -= g[1]!;
          uz -= g[2]!;
        }
        const vl = ux * fx + uy * fy + uz * fz;
        const vs = ux * sx + uy * sy + uz * sz;
        const oldL = t[b + 14]!;
        const oldS = t[b + 15]!;
        const bmax = this.tyreBmax[i]!;
        let L: number;
        let S: number;
        if (this.tyreLocked[i] === 1) {
          L = oldL - vl * t[b + 9]!;
          S = oldS - vs * t[b + 10]!;
          // Inside the ellipse of the whole grip along and handbrakeGrip of it across.
          const ex = L / bmax;
          const ey = S / (bmax * hg);
          const e2 = ex * ex + ey * ey;
          if (e2 > 1) {
            const k = 1 / Math.sqrt(e2);
            L *= k;
            S *= k;
          }
        } else {
          const bl = t[b + 11]!;
          let lf = this.tyreLf[i]! - vl * t[b + 9]!;
          lf = lf > bl ? bl : lf < -bl ? -bl : lf;
          const d = t[b + 13]!;
          L = d + lf;
          const bs = t[b + 12]!;
          S = oldS - vs * t[b + 10]!;
          S = S > bs ? bs : S < -bs ? -bs : S;
          const m2 = L * L + S * S;
          if (m2 > bmax * bmax) {
            const k = bmax / Math.sqrt(m2);
            L *= k;
            S *= k;
          }
          this.tyreLf[i] = L - d;
        }
        t[b + 14] = L;
        t[b + 15] = S;
        const dL = L - oldL;
        const dS = S - oldS;
        if (dL !== 0 || dS !== 0) {
          // `push`, written out.
          const jx = fx * dL + sx * dS, jy = fy * dL + sy * dS, jz = fz * dL + sz * dS;
          v[0] = v[0]! + jx * im;
          v[1] = v[1]! + jy * im;
          v[2] = v[2]! + jz * im;
          const qx = ry * jz - rz * jy, qy = rz * jx - rx * jz, qz = rx * jy - ry * jx;
          const b0 = (R[0]! * qx + R[1]! * qy + R[2]! * qz) * I[0]!;
          const b1 = (R[3]! * qx + R[4]! * qy + R[5]! * qz) * I[1]!;
          const b2 = (R[6]! * qx + R[7]! * qy + R[8]! * qz) * I[2]!;
          w[0] = w[0]! + (R[0]! * b0 + R[3]! * b1 + R[6]! * b2);
          w[1] = w[1]! + (R[1]! * b0 + R[4]! * b1 + R[7]! * b2);
          w[2] = w[2]! + (R[2]! * b0 + R[5]! * b1 + R[8]! * b2);
        }
      }
    }
    // Outputs: the sliding speed and the spin rate after the solve.
    for (let i = 0; i < nw; i++) {
      const ws = this.wheels[i]!;
      if (!ws.grounded) continue;
      const b = i * 16;
      const rx = t[b + 6]!, ry = t[b + 7]!, rz = t[b + 8]!;
      let ux = v[0]! + w[1]! * rz - w[2]! * ry;
      let uy = v[1]! + w[2]! * rx - w[0]! * rz;
      let uz = v[2]! + w[0]! * ry - w[1]! * rx;
      if (carried[i] === 1) {
        const g = ws.surfaceVelocity;
        ux -= g[0]!;
        uy -= g[1]!;
        uz -= g[2]!;
      }
      const vl = ux * t[b]! + uy * t[b + 1]! + uz * t[b + 2]!;
      const vs = ux * t[b + 3]! + uy * t[b + 4]! + uz * t[b + 5]!;
      const locked = this.tyreLocked[i] === 1;
      ws.slip = locked ? Math.sqrt(vl * vl + vs * vs) : vs < 0 ? -vs : vs;
      this.spinRate[i] = locked ? 0 : vl / ws.spec.radiusM;
    }
  }

  private readonly tyreBmax = new Float64Array(MAX_WHEELS);
  private readonly tyreLf = new Float64Array(MAX_WHEELS);
  private readonly tyreLocked = new Uint8Array(MAX_WHEELS);
  /** 1 for a wheel that was on the ground before this step. */
  private readonly wasGrounded = new Uint8Array(MAX_WHEELS);
  /** 1 for a wheel on a solid with a stated velocity (`WheelState.surfaceVelocity` is not zero). */
  private readonly wheelCarried = new Uint8Array(MAX_WHEELS);

  /** World centres of the hull's spheres into `worldSpheres`. */
  private placeSpheres(): void {
    const S = this.hullSpheres;
    const o = this.worldSpheres;
    const p = this.position;
    for (let i = 0; i < S.length; i += 4) {
      this.point(S[i]!, S[i + 1]!, S[i + 2]!);
      o[i] = p[0]! + this.ox;
      o[i + 1] = p[1]! + this.oy;
      o[i + 2] = p[2]! + this.oz;
      o[i + 3] = S[i + 3]!;
    }
  }

  /**
   * The hull's contacts with the world at the current pose, into `cs` (16 numbers each). Each sphere is queried
   * `margin` larger (the most any point moves in the sub-step), so a gap that would close in the sub-step is found
   * before it does: its depth is negative, and the solver lets the body approach it only as fast as closes it.
   */
  private gatherHull(margin: number): void {
    const S = this.hullSpheres;
    const p = this.position;
    const tc = this.touch;
    const c = this.cs;
    const R = this.rotation;
    const world = this.world;
    const tag = this.setup.obstacleTag;
    const sv = this.sv;
    // A box round the whole hull, each sphere as large as it is queried, and a little more than any rounding: with no
    // solid in it no sphere can meet one, and with the whole base below it none can meet anything.
    const a = this.at;
    const mid = this.hullMid;
    const half = this.hullHalf;
    const mx = mid[0]! - a[0]!;
    const my = mid[1]! - a[1]!;
    const mz = mid[2]! - a[2]!;
    const bx = p[0]! + R[0]! * mx + R[3]! * my + R[6]! * mz;
    const by = p[1]! + R[1]! * mx + R[4]! * my + R[7]! * mz;
    const bz = p[2]! + R[2]! * mx + R[5]! * my + R[8]! * mz;
    const grow = margin + HULL_BOX_SPARE * (1 + abs(bx) + abs(by) + abs(bz));
    const hx = abs(R[0]!) * half[0]! + abs(R[3]!) * half[1]! + abs(R[6]!) * half[2]! + grow;
    const hy = abs(R[1]!) * half[0]! + abs(R[4]!) * half[1]! + abs(R[7]!) * half[2]! + grow;
    const hz = abs(R[2]!) * half[0]! + abs(R[5]!) * half[1]! + abs(R[8]!) * half[2]! + grow;
    const near = this.near;
    const nNear = world.solidBoundsIn(bx - hx, by - hy, bz - hz, bx + hx, by + hy, bz + hz, near, tag);
    if (nNear === 0 && world.baseBelow(by - hy)) {
      this.nc = 0;
      return;
    }
    const spare = grow - margin;
    let n = 0;
    for (let i = 0; i < S.length && n < MAX_CONTACTS; i += 4) {
      const r = S[i + 3]!;
      const lx = S[i]! - a[0]!;
      const ly = S[i + 1]! - a[1]!;
      const lz = S[i + 2]! - a[2]!;
      const ox = R[0]! * lx + R[3]! * ly + R[6]! * lz;
      const oy = R[1]! * lx + R[4]! * ly + R[7]! * lz;
      const oz = R[2]! * lx + R[5]! * ly + R[8]! * lz;
      const cx = p[0]! + ox;
      const cy = p[1]! + oy;
      const cz = p[2]! + oz;
      const rq = r + margin;
      // Clear of the bounds of every solid near the hull (all of them, when they were too many to list), the sphere
      // meets the base or nothing, and the base only from within its radius over it: the tests `sphereContacts` itself
      // makes, the sideways one with a spare above any rounding.
      let clear = nNear >= 0;
      for (let q = 0; clear && q < nNear; q++) {
        const e = q * 6;
        clear = cy - rq >= near[e + 4]! || cy + rq <= near[e + 1]! || cx + rq + spare < near[e]! || cx - rq - spare > near[e + 3]! || cz + rq + spare < near[e + 2]! || cz - rq - spare > near[e + 5]!;
      }
      if (clear && !(cy - world.baseHeightAt(cx, cz) < rq)) continue;
      const m = world.sphereContacts(cx, cy, cz, rq, tc, tag);
      for (let k = 0; k < m && n < MAX_CONTACTS; k++) {
        const nx = tc.nx[k]!, ny = tc.ny[k]!, nz = tc.nz[k]!;
        const b = n * CS;
        // The contact point on the sphere's surface, as an arm from the centre of mass.
        c[b] = cx - nx * r - p[0]!;
        c[b + 1] = cy - ny * r - p[1]!;
        c[b + 2] = cz - nz * r - p[2]!;
        c[b + 3] = nx;
        c[b + 4] = ny;
        c[b + 5] = nz;
        c[b + 6] = tc.depth[k]! - margin;
        // The velocity of what is touched (a solid with a stated one), and what it is.
        const id = tc.solid[k]!;
        let ux = 0;
        let uy = 0;
        let uz = 0;
        if (id >= 0) {
          world.solidVelocity(id, sv);
          if (sv[0] !== 0 || sv[1] !== 0 || sv[2] !== 0) {
            ux = sv[0];
            uy = sv[1];
            uz = sv[2];
            this.carried = true;
          }
        }
        c[b + 15] = ux;
        c[b + 16] = uy;
        c[b + 17] = uz;
        c[b + 19] = id;
        c[b + 20] = i / 4;
        n++;
      }
    }
    this.nc = n;
  }

  /**
   * Normal velocity of the body at a hull contact (b: its offset in `cs`) with velocities (lin, ang), not counting the
   * motion of what is touched.
   */
  private normalSpeed(lin: Float64Array, ang: Float64Array, b: number): number {
    const c = this.cs;
    const rx = c[b]!, ry = c[b + 1]!, rz = c[b + 2]!;
    const ux = lin[0]! + ang[1]! * rz - ang[2]! * ry;
    const uy = lin[1]! + ang[2]! * rx - ang[0]! * rz;
    const uz = lin[2]! + ang[0]! * ry - ang[1]! * rx;
    return ux * c[b + 3]! + uy * c[b + 4]! + uz * c[b + 5]!;
  }

  /**
   * Hull contacts of a sub-step: velocity impulses (no approach, a bounce for fast impacts, friction up to
   * `hullFriction` × the normal impulse), then the overlap pushed out through a separate velocity that moves the
   * position only (it adds no energy).
   */
  private solveHull(hs: number): void {
    const s = this.setup;
    const c = this.cs;
    const v = this.velocity;
    const w = this.angularVelocity;
    const n = this.nc;
    const mu = s.hullFriction;
    let pushing = false;
    for (let k = 0; k < n; k++) {
      const b = k * CS;
      c[b + 7] = this.effMass(c[b]!, c[b + 1]!, c[b + 2]!, c[b + 3]!, c[b + 4]!, c[b + 5]!);
      c[b + 8] = 0; // normal impulse
      // The approach against what is touched: its own velocity taken off (zeros unless it is a moving solid).
      const r0x = c[b]!, r0y = c[b + 1]!, r0z = c[b + 2]!;
      const v0 = (v[0]! + w[1]! * r0z - w[2]! * r0y - c[b + 15]!) * c[b + 3]! + (v[1]! + w[2]! * r0x - w[0]! * r0z - c[b + 16]!) * c[b + 4]! + (v[2]! + w[0]! * r0y - w[1]! * r0x - c[b + 17]!) * c[b + 5]!;
      c[b + 18] = v0;
      // Target normal speed: a fast impact that touches within the sub-step bounces (across a gap of at most the
      // sub-step's travel); otherwise across a gap, at most closing it; in touch, none.
      const depth = c[b + 6]!;
      const bounce = v0 < -s.bounceSpeedMps && (depth >= 0 || v0 * hs < depth);
      c[b + 9] = bounce ? -s.restitution * v0 : depth < 0 ? depth / hs : 0;
      c[b + 10] = 0; // friction impulse x, y, z
      c[b + 11] = 0;
      c[b + 12] = 0;
      c[b + 13] = 0; // pseudo impulse
      let push = (PUSH_SHARE * (c[b + 6]! - SLOP)) / hs;
      if (push < 0) push = 0;
      if (push > MAX_PUSH) push = MAX_PUSH;
      c[b + 14] = push;
      if (push !== 0) pushing = true;
    }
    // The rounds below are `normalSpeed`, `effMass` and `push` written out (the same operations in the same order):
    // as calls they cost more than their arithmetic.
    const R = this.rotation;
    const I = this.invI;
    const R0 = R[0]!, R1 = R[1]!, R2 = R[2]!, R3 = R[3]!, R4 = R[4]!, R5 = R[5]!, R6 = R[6]!, R7 = R[7]!, R8 = R[8]!;
    const I0 = I[0]!, I1 = I[1]!, I2 = I[2]!;
    const im = this.invMass;
    for (let it = 0; it < CONTACT_ITERATIONS; it++) {
      // A round that changed no velocity leaves every later round the same numbers to work on: they would change
      // nothing either (contacts across a gap the body does not close, mostly).
      let changed = false;
      for (let k = 0; k < n; k++) {
        const b = k * CS;
        const rx = c[b]!, ry = c[b + 1]!, rz = c[b + 2]!;
        const nx = c[b + 3]!, ny = c[b + 4]!, nz = c[b + 5]!;
        const sx = c[b + 15]!, sy = c[b + 16]!, sz = c[b + 17]!;
        const vx0 = v[0]! + w[1]! * rz - w[2]! * ry - sx;
        const vy0 = v[1]! + w[2]! * rx - w[0]! * rz - sy;
        const vz0 = v[2]! + w[0]! * ry - w[1]! * rx - sz;
        const vn = vx0 * nx + vy0 * ny + vz0 * nz;
        const old = c[b + 8]!;
        let j = old + (c[b + 9]! - vn) * c[b + 7]!;
        if (j < 0) j = 0;
        c[b + 8] = j;
        const dj = j - old;
        if (dj !== 0) {
          const jx = nx * dj, jy = ny * dj, jz = nz * dj;
          v[0] = v[0]! + jx * im;
          v[1] = v[1]! + jy * im;
          v[2] = v[2]! + jz * im;
          const qx = ry * jz - rz * jy, qy = rz * jx - rx * jz, qz = rx * jy - ry * jx;
          const b0 = (R0 * qx + R1 * qy + R2 * qz) * I0;
          const b1 = (R3 * qx + R4 * qy + R5 * qz) * I1;
          const b2 = (R6 * qx + R7 * qy + R8 * qz) * I2;
          w[0] = w[0]! + (R0 * b0 + R3 * b1 + R6 * b2);
          w[1] = w[1]! + (R1 * b0 + R4 * b1 + R7 * b2);
          w[2] = w[2]! + (R2 * b0 + R5 * b1 + R8 * b2);
          changed = true;
        }
        // Friction against the sliding at the point, the accumulated vector within mu × j.
        const ux = v[0]! + w[1]! * rz - w[2]! * ry - sx;
        const uy = v[1]! + w[2]! * rx - w[0]! * rz - sy;
        const uz = v[2]! + w[0]! * ry - w[1]! * rx - sz;
        const un = ux * nx + uy * ny + uz * nz;
        let tx = ux - un * nx;
        let ty = uy - un * ny;
        let tz = uz - un * nz;
        const tl = Math.sqrt(tx * tx + ty * ty + tz * tz);
        const ox = c[b + 10]!, oy = c[b + 11]!, oz = c[b + 12]!;
        let ax = ox, ay = oy, az = oz;
        if (tl > 1e-9) {
          tx /= tl;
          ty /= tl;
          tz /= tl;
          const gx = ry * tz - rz * ty;
          const gy = rz * tx - rx * tz;
          const gz = rx * ty - ry * tx;
          const e0 = R0 * gx + R1 * gy + R2 * gz;
          const e1 = R3 * gx + R4 * gy + R5 * gz;
          const e2 = R6 * gx + R7 * gy + R8 * gz;
          const mt = 1 / (im + (e0 * e0 * I0 + e1 * e1 * I1 + e2 * e2 * I2));
          ax -= tx * tl * mt;
          ay -= ty * tl * mt;
          az -= tz * tl * mt;
        }
        const cap = mu * j;
        const al = Math.sqrt(ax * ax + ay * ay + az * az);
        if (al > cap) {
          const k2 = al > 0 ? cap / al : 0;
          ax *= k2;
          ay *= k2;
          az *= k2;
        }
        c[b + 10] = ax;
        c[b + 11] = ay;
        c[b + 12] = az;
        const fx = ax - ox, fy = ay - oy, fz = az - oz;
        if (fx !== 0 || fy !== 0 || fz !== 0) {
          v[0] = v[0]! + fx * im;
          v[1] = v[1]! + fy * im;
          v[2] = v[2]! + fz * im;
          const qx = ry * fz - rz * fy, qy = rz * fx - rx * fz, qz = rx * fy - ry * fx;
          const b0 = (R0 * qx + R1 * qy + R2 * qz) * I0;
          const b1 = (R3 * qx + R4 * qy + R5 * qz) * I1;
          const b2 = (R6 * qx + R7 * qy + R8 * qz) * I2;
          w[0] = w[0]! + (R0 * b0 + R3 * b1 + R6 * b2);
          w[1] = w[1]! + (R1 * b0 + R4 * b1 + R7 * b2);
          w[2] = w[2]! + (R2 * b0 + R5 * b1 + R8 * b2);
          changed = true;
        }
      }
      if (!changed) break;
    }
    // Push out of the overlap through a velocity of the position only.
    const pv = this.pv;
    const pw = this.pw;
    pv.fill(0);
    pw.fill(0);
    // No contact deeper than the slop: nothing to push, and the rounds below would leave the zeros as they are.
    if (!pushing) return;
    for (let it = 0; it < POSITION_ITERATIONS; it++) {
      for (let k = 0; k < n; k++) {
        const b = k * CS;
        const vn = this.normalSpeed(pv, pw, b);
        const old = c[b + 13]!;
        let j = old + (c[b + 14]! - vn) * c[b + 7]!;
        if (j < 0) j = 0;
        c[b + 13] = j;
        const dj = j - old;
        if (dj !== 0) this.push(pv, pw, c[b]!, c[b + 1]!, c[b + 2]!, c[b + 3]! * dj, c[b + 4]! * dj, c[b + 5]! * dj);
      }
    }
  }

  /** Position and orientation forward by `hs` with the velocities plus the push-out velocities. */
  private integrate(hs: number): void {
    const p = this.position;
    const v = this.velocity;
    const w = this.angularVelocity;
    const pv = this.pv;
    const pw = this.pw;
    p[0] = p[0]! + (v[0]! + pv[0]!) * hs;
    p[1] = p[1]! + (v[1]! + pv[1]!) * hs;
    p[2] = p[2]! + (v[2]! + pv[2]!) * hs;
    const wx = w[0]! + pw[0]!;
    const wy = w[1]! + pw[1]!;
    const wz = w[2]! + pw[2]!;
    const q = this.orientation;
    const qx = q[0]!, qy = q[1]!, qz = q[2]!, qw = q[3]!;
    const k = 0.5 * hs;
    let nx = qx + k * (wx * qw + wy * qz - wz * qy);
    let ny = qy + k * (-wx * qz + wy * qw + wz * qx);
    let nz = qz + k * (wx * qy - wy * qx + wz * qw);
    let nw = qw + k * (-wx * qx - wy * qy - wz * qz);
    const l = Math.sqrt(nx * nx + ny * ny + nz * nz + nw * nw);
    nx /= l;
    ny /= l;
    nz /= l;
    nw /= l;
    q[0] = nx;
    q[1] = ny;
    q[2] = nz;
    q[3] = nw;
  }

  /** Relative velocity of this body against `o` at a pair contact (b: offset in PAIR), into ox, oy, oz. */
  private relVelocity(o: WheeledBody, c: Float64Array, b: number): void {
    const va = this.velocity, wa = this.angularVelocity, vb = o.velocity, wb = o.angularVelocity;
    const ax = c[b]!, ay = c[b + 1]!, az = c[b + 2]!;
    const bx = c[b + 3]!, by = c[b + 4]!, bz = c[b + 5]!;
    this.ox = va[0]! + wa[1]! * az - wa[2]! * ay - (vb[0]! + wb[1]! * bz - wb[2]! * by);
    this.oy = va[1]! + wa[2]! * ax - wa[0]! * az - (vb[1]! + wb[2]! * bx - wb[0]! * bz);
    this.oz = va[2]! + wa[0]! * ay - wa[1]! * ax - (vb[2]! + wb[0]! * by - wb[1]! * bx);
  }

  private relNormal(o: WheeledBody, c: Float64Array, b: number): number {
    this.relVelocity(o, c, b);
    return this.ox * c[b + 6]! + this.oy * c[b + 7]! + this.oz * c[b + 8]!;
  }

  /** Inverse effective mass of the pair along the unit u at a contact. */
  private pairMass(o: WheeledBody, c: Float64Array, b: number, ux: number, uy: number, uz: number): number {
    return this.invMass + o.invMass + this.angularMass(c[b]!, c[b + 1]!, c[b + 2]!, ux, uy, uz) + o.angularMass(c[b + 3]!, c[b + 4]!, c[b + 5]!, ux, uy, uz);
  }
}

/** The group a body was given to (`WheeledGroup`): its steps and its `alpha` are the group's. */
const GROUP_OF = new WeakMap<WheeledBody, WheeledGroup>();

/** Pair contacts at most, and their scratch (shared: one pair is solved at a time). */
const PAIR_MAX = 32;
const PAIR = new Float64Array(PAIR_MAX * 12);

/**
 * Pushes two wheeled bodies apart where their hulls overlap (`WheeledBody.collide`): equal and opposite impulses,
 * the overlap shared by mass. Call it after both took the same fixed step; `WheeledGroup` does it for a set.
 */
export function collideWheeledBodies(a: WheeledBody, b: WheeledBody): boolean {
  return a.collide(b);
}

/**
 * Several wheeled bodies stepped together: each fixed step steps every body in order, then pushes apart every pair
 * that touches, in the order (0, 1), (0, 2), …, (1, 2), …, so the result does not depend on anything but the inputs.
 * The bodies must share `stepHz`, and a body belongs to one group: its own `advance` throws from then on, and its
 * `alpha` (the default of its `render*` calls) is the group's.
 */
export class WheeledGroup {
  readonly bodies: readonly WheeledBody[];
  /** The group's fixed steps (one clock for all its bodies). */
  readonly fixed: FixedSteps;
  private readonly idle = newWheeledIntent();
  private readonly head = new Float64Array(GROUP_HEADER);
  private readonly headView = new Uint8Array(this.head.buffer);
  private dueIntents: readonly (WheeledIntent | null | undefined)[] = [];
  private dueHooks: StepHooks<readonly (WheeledIntent | null | undefined)[]> | null = null;
  private dueIndex = 0;
  /** Pairs of bodies that touched in the last step. */
  touching = 0;

  constructor(bodies: readonly WheeledBody[]) {
    if (bodies.length === 0) throw new Error('WheeledGroup: at least one body');
    const hz = bodies[0]!.setup.stepHz;
    for (const b of bodies) if (b.setup.stepHz !== hz) throw new Error('WheeledGroup: the bodies must share stepHz');
    for (const b of bodies) if (GROUP_OF.has(b) || bodies.indexOf(b) !== bodies.lastIndexOf(b)) throw new Error('WheeledGroup: a body is already in a group');
    this.bodies = bodies;
    for (const b of bodies) GROUP_OF.set(b, this);
    this.fixed = new FixedSteps(1 / hz, bodies[0]!.setup.maxStepsPerAdvance);
  }

  /** Seconds of one fixed step. */
  get stepSeconds(): number {
    return this.fixed.stepSeconds;
  }

  /** Share of the way from the last step to the next one, 0–1 (also each body's `alpha`). */
  get alpha(): number {
    return this.fixed.alpha;
  }

  /**
   * Runs the fixed steps due in `dt` real seconds (as `WheeledBody.advance`); `intents[i]` drives body i (null: idle).
   * `hooks.beforeStep` may change `intents` (the array the caller owns) before every step; `hooks.afterStep` follows
   * every step: the place for obstacles in the collision world, timelines, marks on the ground (`touching` counts the
   * pairs that touched in it).
   */
  advance(dt: number, intents: readonly (WheeledIntent | null | undefined)[], hooks?: StepHooks<readonly (WheeledIntent | null | undefined)[]>): number {
    if (!(dt > 0)) return 0;
    this.dueIntents = intents;
    this.dueHooks = hooks ?? null;
    this.dueIndex = 0;
    const n = this.fixed.advance(dt, this.stepDue);
    this.dueIntents = [];
    this.dueHooks = null;
    return n;
  }

  /** One step due in `advance`, between its hooks. */
  private readonly stepDue = (): void => {
    const hooks = this.dueHooks;
    const i = this.dueIndex++;
    if (hooks?.beforeStep) hooks.beforeStep(this.dueIntents, i);
    this.step(this.dueIntents);
    if (hooks?.afterStep) hooks.afterStep(i);
  };

  /** One fixed step of every body, then the pairs. Returns the number of touching pairs (also kept in `touching`). */
  step(intents: readonly (WheeledIntent | null | undefined)[]): number {
    const bs = this.bodies;
    for (let i = 0; i < bs.length; i++) bs[i]!.step(intents[i] ?? this.idle);
    let touching = 0;
    for (let i = 0; i < bs.length; i++) {
      for (let j = i + 1; j < bs.length; j++) if (bs[i]!.collide(bs[j]!)) touching++;
    }
    this.touching = touching;
    return touching;
  }

  /** Bytes of one saved state of the group: its own leftover time and every body's state. */
  get stateBytes(): number {
    let n = GROUP_HEADER * 8;
    for (const b of this.bodies) n += b.stateBytes;
    return n;
  }

  /**
   * Writes the group's leftover time and every body's whole state, in the order of `bodies`, into `out` (at least
   * `stateBytes` from `offset`; default a new array) and returns it.
   */
  saveState(out?: Uint8Array, offset = 0): Uint8Array {
    const o = out ?? new Uint8Array(this.stateBytes);
    if (o.length < offset + this.stateBytes) throw new Error('WheeledGroup.saveState: the output is too short');
    const h = this.head;
    h[0] = GROUP_STATE_VERSION;
    h[1] = this.bodies.length;
    h[2] = this.fixed.leftover;
    o.set(this.headView, offset);
    let at = offset + GROUP_HEADER * 8;
    for (const b of this.bodies) {
      b.saveState(o, at);
      at += b.stateBytes;
    }
    return o;
  }

  /**
   * Restores a state written by `saveState` of a group of bodies with the same setups in the same order (also one
   * whose bodies were saved in an earlier format of theirs). Sleep and a waiting force as `WheeledBody.loadState`.
   */
  loadState(bytes: Uint8Array, offset = 0): void {
    if (bytes.length < offset + GROUP_HEADER * 8) throw new Error('WheeledGroup.loadState: too few bytes');
    const h = this.head;
    this.headView.set(bytes.subarray(offset, offset + GROUP_HEADER * 8));
    if (h[0] !== GROUP_STATE_VERSION || h[1] !== this.bodies.length) throw new Error('WheeledGroup.loadState: not a state of this group');
    const leftover = h[2]!;
    // Every body's part is checked before any body changes.
    let at = offset + GROUP_HEADER * 8;
    for (const b of this.bodies) {
      const n = b.savedStateBytes(bytes, at);
      if (bytes.length < at + n) throw new Error('WheeledGroup.loadState: too few bytes');
      at += n;
    }
    at = offset + GROUP_HEADER * 8;
    for (const b of this.bodies) {
      const n = b.savedStateBytes(bytes, at);
      b.loadState(bytes, at);
      at += n;
    }
    this.fixed.leftover = leftover;
  }

  /** This group as a part of a simulation's state (`Simulation.addState`), like `WheeledBody.simState`: throws unless `sim.hz` equals the bodies' `stepHz`. */
  simState(name: string, sim: { readonly hz: number }): BodySimState {
    return bodySimState('WheeledGroup', name, sim, this.bodies[0]!.setup.stepHz, this.stateBytes, (out) => this.saveState(out), (b) => this.loadState(b));
  }
}

function driveCurve(speed: number, force: number, top: number): number {
  if (!(top > 0) || speed >= top) return 0;
  const r = speed / top;
  return force * (1 - r * r);
}

function clampTo(x: number, lo: number, hi: number): number {
  if (!(x === x)) return 0;
  return x < lo ? lo : x > hi ? hi : x;
}

function abs(x: number): number {
  return x < 0 ? -x : x;
}

/** The rotation of a unit quaternion as three columns into out[0..8]. */
function quatColumns(x: number, y: number, z: number, w: number, out: Mat34 | Float64Array): void {
  out[0] = 1 - 2 * (y * y + z * z);
  out[1] = 2 * (x * y + w * z);
  out[2] = 2 * (x * z - w * y);
  out[3] = 2 * (x * y - w * z);
  out[4] = 1 - 2 * (x * x + z * z);
  out[5] = 2 * (y * z + w * x);
  out[6] = 2 * (x * z + w * y);
  out[7] = 2 * (y * z - w * x);
  out[8] = 1 - 2 * (x * x + y * y);
}
