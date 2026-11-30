// The scripted descent of the neon city (`#fly=1`): from where the whole planet is in view down to a street, as a
// pure function of the time since the start, so every run is the same and pictures along it can be repeated.
//
// The height falls as a power of the progress (every halving of the height takes the same time, so the streaming has
// the same work per second all the way); the point under the camera slides from the top's point to the street's; the
// view looks straight down from high up and turns toward the street's target in the last kilometres.

type V3 = readonly [number, number, number];

export interface DescentPlan {
  /** Unit directions from the centre: under the top, and under the street. */
  topDir: V3;
  streetDir: V3;
  /** Heights above the sphere at the top and at the end, metres. */
  topM: number;
  endM: number;
  /** Seconds of the way down. */
  seconds: number;
}

export interface DescentPose {
  progress: number;
  /** Unit direction of the point under the camera, and the height above it. */
  dir: [number, number, number];
  heightM: number;
  /** Share of the view turned from straight down toward the street's target (0 high up, 1 at the end). */
  look: number;
  done: boolean;
}

const ease = (x: number): number => x * x * x * (x * (6 * x - 15) + 10);
const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

/** Least height above a sphere from which all of it, with a shell `shellM` thick round it, fits a view `fovYDeg` high. */
export function wholeSphereHeight(radiusM: number, shellM: number, fovYDeg: number): number {
  return (radiusM + shellM) / Math.sin((fovYDeg * Math.PI) / 360) - radiusM;
}

/** The pose `t` seconds after the start of a descent. */
export function descentPose(plan: DescentPlan, t: number): DescentPose {
  const progress = ease(clamp01(t / plan.seconds));
  const heightM = plan.topM * Math.exp(Math.log(plan.endM / plan.topM) * progress);
  // The ground point moves while the camera is high (most of the way is covered above 5 km).
  const k = ease(clamp01((Math.log(plan.topM / heightM) / Math.log(plan.topM / 3000)) ** 1.5));
  const a = plan.topDir;
  const b = plan.streetDir;
  const m: [number, number, number] = [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
  const l = Math.hypot(m[0], m[1], m[2]);
  const look = 1 - clamp01(Math.log(heightM / 120) / Math.log(4000 / 120));
  return { progress, dir: [m[0] / l, m[1] / l, m[2] / l], heightM, look: ease(look), done: t >= plan.seconds };
}
