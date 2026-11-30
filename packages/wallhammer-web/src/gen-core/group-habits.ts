// Habits of the members of a group as plain data, and the place of a member as a pure function of the time.
//
// A place is metres along the two horizon axes of the group's home and a facing (radians from the first axis toward
// the second), the input of `sphereGroundPlace`. Three habits:
// - `stand`: at one place, the facing swaying by an amplitude over a period;
// - `loop`: round a closed path at a speed (below 0: the other way round), starting `offsetM` along it;
// - `file`: along a path at a speed, `behindM` behind the head of the file (members of one file share the path and the
//   speed and differ in `behindM`); a closed path is walked round, an open one there and back, every member on the
//   very route the head took, so a file keeps its order and its gaps along the path.
// The time is any number of seconds (negative too); the same time gives the same place, bit for bit, on any thread.
// Pure: arithmetic, Math.floor / sqrt / atan2 / sin.

/** A point of a path: metres along the home's first and second horizon axis. */
export type HabitPoint = readonly [number, number];

/** A member standing at one place, its facing swaying. */
export interface StandHabit {
  kind: 'stand';
  at: HabitPoint;
  facing: number;
  /** The facing sways by ± `amplitude` radians over `periodS` seconds, from `phase` (0–1) of the period. */
  sway?: { amplitude: number; periodS: number; phase?: number };
}

/** A member walking round a closed path. */
export interface LoopHabit {
  kind: 'loop';
  /** At least two points; the last joins the first. */
  path: readonly HabitPoint[];
  /** Metres per second along the path; below 0 the member walks the other way (and faces it). */
  speedMps: number;
  /** Metres along the path at time 0. Default 0. */
  offsetM?: number;
}

/** A member of a file along a path. */
export interface FileHabit {
  kind: 'file';
  /** At least two points. */
  path: readonly HabitPoint[];
  /** The path is a loop (default false: there and back). */
  closed?: boolean;
  speedMps: number;
  /** Metres behind the head of the file, along the route. The head has 0. */
  behindM: number;
}

export type GroupHabit = StandHabit | LoopHabit | FileHabit;

/** The place of a member at a time: metres along the two axes, the facing, and whether it walks. */
export interface HabitPlace {
  alongAM: number;
  alongBM: number;
  facing: number;
  moving: boolean;
}

/** A fresh place to write into. */
export function newHabitPlace(): HabitPlace {
  return { alongAM: 0, alongBM: 0, facing: 0, moving: false };
}

/** Length of a path in metres, the closing segment included when `closed`. */
export function habitPathLength(path: readonly HabitPoint[], closed: boolean): number {
  let L = 0;
  const n = path.length;
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const p = path[i]!;
    const q = path[(i + 1) % n]!;
    L += Math.hypot(q[0] - p[0], q[1] - p[1]);
  }
  return L;
}

/** x mod m in [0, m). */
const wrap = (x: number, m: number): number => x - Math.floor(x / m) * m;

/**
 * The point `s` metres along a path (wrapped round a closed one; on an open one there and back, so `s` beyond the
 * length walks back), with the facing of the way it goes there as `s` grows (`speed` below 0: as it falls). Writes
 * into `out`.
 */
function along(path: readonly HabitPoint[], closed: boolean, s: number, speed: number, out: HabitPlace): void {
  const n = path.length;
  if (n < 2) throw new Error(`group habit: a path needs at least two points (got ${n})`);
  const L = habitPathLength(path, closed);
  if (!(L > 0)) {
    out.alongAM = path[0]![0];
    out.alongBM = path[0]![1];
    out.facing = 0;
    return;
  }
  let d: number;
  let back = false;
  if (closed) d = wrap(s, L);
  else {
    const u = wrap(s, 2 * L);
    back = u > L;
    d = back ? 2 * L - u : u;
  }
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const p = path[i]!;
    const q = path[(i + 1) % n]!;
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (d <= len || i === segs - 1) {
      const t = len > 0 ? Math.min(1, d / len) : 0;
      out.alongAM = p[0] + (q[0] - p[0]) * t;
      out.alongBM = p[1] + (q[1] - p[1]) * t;
      out.facing = back !== speed < 0 ? Math.atan2(p[1] - q[1], p[0] - q[0]) : Math.atan2(q[1] - p[1], q[0] - p[0]);
      return;
    }
    d -= len;
  }
}

/** The place of a member with this habit at `timeS`, written into `out` (a fresh one without it) and returned. */
export function habitPlace(h: GroupHabit, timeS: number, out: HabitPlace = newHabitPlace()): HabitPlace {
  if (h.kind === 'stand') {
    out.alongAM = h.at[0];
    out.alongBM = h.at[1];
    const sw = h.sway;
    out.facing = sw && sw.periodS > 0 ? h.facing + sw.amplitude * Math.sin(2 * Math.PI * (wrap(timeS / sw.periodS, 1) + (sw.phase ?? 0))) : h.facing;
    out.moving = false;
    return out;
  }
  if (h.kind === 'loop') {
    along(h.path, true, (h.offsetM ?? 0) + h.speedMps * timeS, h.speedMps, out);
    out.moving = h.speedMps !== 0;
    return out;
  }
  along(h.path, h.closed ?? false, h.speedMps * timeS - h.behindM, h.speedMps, out);
  out.moving = h.speedMps !== 0;
  return out;
}

/** The farthest any place of the habit lies from the home, m (for a group's reach). */
export function habitSpreadM(h: GroupHabit): number {
  if (h.kind === 'stand') return Math.hypot(h.at[0], h.at[1]);
  let m = 0;
  for (const p of h.path) m = Math.max(m, Math.hypot(p[0], p[1]));
  return m;
}
