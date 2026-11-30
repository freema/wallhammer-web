// Cases of the groups round the eye for check:mesh (cases `groups-…`): the habits (group-habits.ts: a loop comes back
// after its period, members of a file keep their gaps along the head's route there and back, a standing member sways
// within its amplitude, no member moves faster than its speed), places on the ground of a sphere
// (sphere-ground-place.ts: on the ground, the metres walked, the facing in the horizon, a right-handed frame), the
// bounded cache (bounded-cache.ts) and the groups near the eye (near-groups.ts): every member in reach belongs to a
// group returned, against a brute force over a wide neighbourhood, the cache stays within its capacity while it
// evicts, and a small cache gives the same groups as a large one, in any order of times.

import { BoundedCache } from '../../packages/wallhammer-web/src/gen-core/bounded-cache.ts';
import { cubeDirection, cubeGrid, directionTangents } from '../../packages/wallhammer-web/src/gen-core/cube-sphere.ts';
import { habitPathLength, habitPlace, habitSpreadM } from '../../packages/wallhammer-web/src/gen-core/group-habits.ts';
import type { GroupHabit, HabitPoint } from '../../packages/wallhammer-web/src/gen-core/group-habits.ts';
import { hashInts, unit } from '../../packages/wallhammer-web/src/gen-core/hash.ts';
import { NearGroups, nearGroupMember, placeInReach, sphereChordM } from '../../packages/wallhammer-web/src/gen-core/near-groups.ts';
import type { NearGroup } from '../../packages/wallhammer-web/src/gen-core/near-groups.ts';
import { NearSquareGrid } from '../../packages/wallhammer-web/src/gen-core/near-squares.ts';
import type { NearSquare } from '../../packages/wallhammer-web/src/gen-core/near-squares.ts';
import { valueNoise3 } from '../../packages/wallhammer-web/src/gen-core/noise.ts';
import { sphereGroundMat34, sphereGroundPlace } from '../../packages/wallhammer-web/src/gen-core/sphere-ground-place.ts';
import { fail, pass, timed } from './timed.ts';
import type { Result } from './timed.ts';

const R = 100_000;
const rnd = (...k: number[]): number => unit(hashInts(0x9e0, ...k));
const heightAt = (x: number, y: number, z: number): number => 300 * valueNoise3(x, y, z, 4000, 3) + 20 * valueNoise3(x, y, z, 90, 4);

/** Distance from a point to a polyline. */
function toPath(p: readonly [number, number], path: readonly HabitPoint[], closed: boolean): number {
  let best = Infinity;
  const n = path.length;
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const a = path[i]!;
    const b = path[(i + 1) % n]!;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
    best = Math.min(best, Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t));
  }
  return best;
}

const PATH: HabitPoint[] = [[-12, -4], [6, -9], [14, 3], [2, 11], [-9, 7]];

/** A group of a square: in 45 % of squares, home jittered inside the square, two to six members of every habit. */
function makeGroup(grid: NearSquareGrid, s: NearSquare): NearGroup | null {
  const r = (q: number): number => rnd(s.face, s.i, s.j, q);
  if (r(0) > 0.45) return null;
  const n = grid.size;
  const home = cubeDirection(s.face, cubeGrid(2 * s.i + 0.2 + 1.6 * r(1), 2 * n), cubeGrid(2 * s.j + 0.2 + 1.6 * r(2), 2 * n));
  const members: GroupHabit[] = [];
  const count = 2 + Math.floor(r(3) * 5);
  for (let m = 0; m < count; m++) {
    const k = (m + Math.floor(r(4) * 3)) % 3;
    if (k === 0) members.push({ kind: 'stand', at: [20 * r(10 + m) - 10, 20 * r(20 + m) - 10], facing: 6.28 * r(30 + m), sway: { amplitude: 0.4, periodS: 7 + m } });
    else if (k === 1) members.push({ kind: 'loop', path: PATH, speedMps: 0.8 + r(40 + m), offsetM: 30 * r(50 + m) });
    else members.push({ kind: 'file', path: PATH.slice(0, 4), speedMps: 1.1, behindM: 2.5 * m });
  }
  return { home, members };
}
const SPREAD_M = Math.max(...PATH.map((p) => Math.hypot(p[0], p[1])), Math.hypot(10, 10));

export const NEAR_GROUP_CASES: [string, () => Result][] = [
  timed('groups-habit-loop', 1500, () => {
    const h: GroupHabit = { kind: 'loop', path: PATH, speedMps: 1.3, offsetM: 4 };
    const period = habitPathLength(PATH, true) / 1.3;
    let n = 0;
    let off = 0;
    let fast = 0;
    let back = 0;
    for (let k = 0; k < 4000; k++) {
      const t = -500 + 1000 * rnd(1, k);
      const a = habitPlace(h, t);
      const b = habitPlace(h, t + period);
      const c = habitPlace(h, t + 0.01);
      n++;
      if (toPath([a.alongAM, a.alongBM], PATH, true) > 1e-9) off++;
      if (Math.hypot(a.alongAM - b.alongAM, a.alongBM - b.alongBM) > 1e-6) back++;
      if (Math.hypot(a.alongAM - c.alongAM, a.alongBM - c.alongBM) > 1.3 * 0.01 + 1e-9) fast++;
    }
    const detail = `${n} times: ${off} off the path, ${back} not back after a period of ${period.toFixed(2)} s, ${fast} faster than the speed`;
    return n > 0 && off + back + fast === 0 ? pass(detail) : fail(detail);
  }),
  timed('groups-habit-file', 1500, () => {
    const open = PATH.slice(0, 4);
    const L = habitPathLength(open, false);
    const speed = 1.1;
    let n = 0;
    let bad = 0;
    let gaps = 0;
    let turned = 0;
    for (let k = 0; k < 3000; k++) {
      const t = 300 * rnd(2, k);
      for (let m = 1; m < 4; m++) {
        const head: GroupHabit = { kind: 'file', path: open, speedMps: speed, behindM: 0 };
        const member: GroupHabit = { kind: 'file', path: open, speedMps: speed, behindM: 2.5 * m };
        // A member is where the head was 2.5 m of walking earlier: the head's route, there and back.
        const a = habitPlace(member, t);
        const b = habitPlace(head, t - (2.5 * m) / speed);
        n++;
        if (Math.hypot(a.alongAM - b.alongAM, a.alongBM - b.alongBM) > 1e-9 || Math.abs(a.facing - b.facing) > 1e-12) bad++;
        if (toPath([a.alongAM, a.alongBM], open, false) > 1e-9) bad++;
        // Away from the turns, the straight gap is at most the walked gap.
        const h = habitPlace(head, t);
        if (Math.hypot(a.alongAM - h.alongAM, a.alongBM - h.alongBM) > 2.5 * m + 1e-9) gaps++;
      }
      const s = speed * t;
      if (Math.floor(s / L) % 2 === 1) turned++;
    }
    const detail = `${n} member places: ${bad} off the head's route or the path, ${gaps} gaps longer than walked; ${turned} times on the way back`;
    return n > 0 && turned > 0 && bad + gaps === 0 ? pass(detail) : fail(detail);
  }),
  timed('groups-habit-facing-follows-motion', 500, () => {
    // Over loops and files, closed and open, of both signs of speed: the facing points the way the member moves (the
    // step over 10 ms, away from corners and turning points).
    const path: HabitPoint[] = [[0, 0], [10, 0], [10, 10]];
    const habits: [string, GroupHabit][] = [];
    for (const v of [1.3, -1, -0.7]) {
      habits.push([`loop ${v}`, { kind: 'loop', path, speedMps: v, offsetM: 5 }]);
      habits.push([`open file ${v}`, { kind: 'file', path, speedMps: v, behindM: 2 }]);
      habits.push([`closed file ${v}`, { kind: 'file', path, closed: true, speedMps: v, behindM: 2 }]);
    }
    let tests = 0;
    const wrong: string[] = [];
    for (const [name, h] of habits) {
      for (let t = -40; t <= 40; t += 0.37) {
        const a = habitPlace(h, t);
        const b = habitPlace(h, t + 0.01);
        const dx = b.alongAM - a.alongAM;
        const dz = b.alongBM - a.alongBM;
        const step = Math.hypot(dx, dz);
        // A corner or a turn within the step bends it: only straight steps of the full length are judged.
        if (Math.abs(step - Math.abs(h.kind === 'stand' ? 0 : h.speedMps) * 0.01) > 1e-9) continue;
        tests++;
        const off = Math.abs(Math.atan2(Math.sin(Math.atan2(dz, dx) - a.facing), Math.cos(Math.atan2(dz, dx) - a.facing)));
        if (off > 1e-6) wrong.push(`${name} at ${t.toFixed(2)} s: moves toward ${Math.atan2(dz, dx).toFixed(3)}, faces ${a.facing.toFixed(3)}`);
      }
    }
    const detail = `${habits.length} habits, ${tests} straight steps: ${wrong.length} facing away from the motion${wrong.length ? ` (first: ${wrong[0]})` : ''}`;
    return tests > 0 && wrong.length === 0 ? pass(detail) : fail(detail);
  }),
  timed('groups-habit-stand', 500, () => {
    const h: GroupHabit = { kind: 'stand', at: [3, -2], facing: 1, sway: { amplitude: 0.3, periodS: 6, phase: 0.25 } };
    let n = 0;
    let bad = 0;
    let lo = Infinity;
    let hi = -Infinity;
    for (let k = 0; k < 2000; k++) {
      const t = -100 + 200 * rnd(3, k);
      const a = habitPlace(h, t);
      const b = habitPlace(h, t + 6);
      n++;
      lo = Math.min(lo, a.facing);
      hi = Math.max(hi, a.facing);
      if (a.alongAM !== 3 || a.alongBM !== -2 || a.moving || Math.abs(a.facing - b.facing) > 1e-9 || Math.abs(a.facing - 1) > 0.3 + 1e-12) bad++;
    }
    const detail = `${n} times: ${bad} moved, out of the sway or not periodic; facing ${lo.toFixed(3)} … ${hi.toFixed(3)}`;
    return n > 0 && bad === 0 && hi - lo > 0.5 ? pass(detail) : fail(detail);
  }),
  timed('groups-ground-place', 1500, () => {
    let n = 0;
    let worstGround = 0;
    let worstArc = 0;
    let worstFrame = 0;
    let worstHome = 0;
    for (let k = 0; k < 3000; k++) {
      const home = cubeDirection(k % 6, 2 * rnd(4, k, 1) - 1, 2 * rnd(4, k, 2) - 1);
      const a = 400 * rnd(4, k, 3) - 200;
      const b = 400 * rnd(4, k, 4) - 200;
      const f = 6.2832 * rnd(4, k, 5);
      const p = sphereGroundPlace({ home, alongAM: a, alongBM: b, facing: f, radiusM: R, heightAt });
      n++;
      const r = Math.hypot(...p.position);
      const u = p.up;
      worstGround = Math.max(worstGround, Math.abs(r - (R + heightAt(u[0] * R, u[1] * R, u[2] * R))));
      const arc = Math.acos(Math.min(1, u[0] * home[0] + u[1] * home[1] + u[2] * home[2])) * R;
      worstArc = Math.max(worstArc, Math.abs(arc - Math.hypot(a, b)));
      const fw = p.forward;
      const m = sphereGroundMat34(p, [0, 0, 0]);
      const det = m[0]! * (m[4]! * m[8]! - m[5]! * m[7]!) - m[3]! * (m[1]! * m[8]! - m[2]! * m[7]!) + m[6]! * (m[1]! * m[5]! - m[2]! * m[4]!);
      worstFrame = Math.max(worstFrame, Math.abs(fw[0] * u[0] + fw[1] * u[1] + fw[2] * u[2]), Math.abs(Math.hypot(...fw) - 1), Math.abs(det - 1), Math.abs(m[9]! - p.position[0]));
      // At the home itself the facing is the angle between the home's axes.
      const at = sphereGroundPlace({ home, alongAM: 0, alongBM: 0, facing: f, radiusM: R, heightAt });
      const t = directionTangents(home);
      for (let c = 0; c < 3; c++) worstHome = Math.max(worstHome, Math.abs(at.forward[c]! - (t.t1[c]! * Math.cos(f) + t.t2[c]! * Math.sin(f))));
    }
    const detail = `${n} places: ground off by ${worstGround.toExponential(2)} m, walked metres off by ${worstArc.toExponential(2)} m, frame off by ${worstFrame.toExponential(2)}, facing at home off by ${worstHome.toExponential(2)}`;
    return n > 0 && worstGround < 1e-6 && worstArc < 1e-4 && worstFrame < 1e-9 && worstHome < 1e-12 ? pass(detail) : fail(detail);
  }),
  timed('groups-cache-bounded', 500, () => {
    const c = new BoundedCache<number>(5);
    let made = 0;
    let over = 0;
    for (let k = 0; k < 400; k++) {
      const key = `k${Math.floor(rnd(5, k) * 12)}`;
      const v = c.get(key, () => (made++, key.length));
      if (v !== key.length || c.size > 5) over++;
    }
    let threw = false;
    try {
      new BoundedCache(0);
    } catch {
      threw = true;
    }
    const detail = `400 gets of 12 keys into 5 places: made ${made} (counted ${c.made}), evicted ${c.evicted}, ${over} wrong or over capacity; capacity 0 refused ${threw}`;
    return over === 0 && c.made === made && c.evicted === made - c.size && c.evicted > 0 && threw ? pass(detail) : fail(detail);
  }),
  timed('groups-near-complete', 6000, () => {
    const grid = new NearSquareGrid({ level: 10, radiusM: R, halfDiagM: (Math.PI / 2) * R / 2 ** 10 * 1.3, keepStart: true });
    const groups = new NearGroups({ grid, capacity: 64, spreadM: SPREAD_M, make: (s) => makeGroup(grid, s) });
    const wide = new NearGroups({ grid, capacity: 100_000, spreadM: SPREAD_M, make: (s) => makeGroup(grid, s) });
    let eyes = 0;
    let inReach = 0;
    let missed = 0;
    let extra = 0;
    let first = '';
    const reach = 250;
    for (let k = 0; k < 40; k++) {
      // Eyes over every face, near the faces' edges and corners too.
      const eye = cubeDirection(k % 6, (2 * rnd(6, k, 1) - 1) * (k % 3 === 0 ? 1 : 0.999), (2 * rnd(6, k, 2) - 1));
      const got = new Set(groups.near(eye, reach).map((h) => h.key));
      const t = 50 * rnd(6, k, 3);
      eyes++;
      for (const h of wide.near(eye, reach + 3000)) {
        const g = h.group;
        const mayReach = sphereChordM(R, eye, g.home) <= reach + SPREAD_M;
        if (mayReach !== got.has(h.key)) extra++;
        for (let m = 0; m < g.members.length; m++) {
          const p = nearGroupMember(g, m, t, R, heightAt);
          if (!placeInReach(R, eye, p.position, reach)) continue;
          inReach++;
          if (!got.has(h.key)) {
            missed++;
            first ||= `member ${m} of ${h.key} in reach but its group not returned`;
          }
        }
      }
    }
    const spreads = Math.max(...makeGroup(grid, { face: 0, i: 0, j: 0 })?.members.map(habitSpreadM) ?? [0]);
    const detail = `${eyes} eyes, reach ${reach} m: ${inReach} members in reach, ${missed} of them in a group not returned, ${extra} groups returned against the home test; spread ${SPREAD_M.toFixed(1)} m (a group's ${spreads.toFixed(1)} m); cache ${groups.cache.size}/${groups.cache.capacity}, evicted ${groups.cache.evicted}`;
    if (inReach === 0) return fail(`vacuous: ${detail}`);
    if (missed + extra > 0) return fail(`${detail}; ${first}`);
    return groups.cache.size <= groups.cache.capacity && groups.cache.evicted > 0 ? pass(detail) : fail(`the cache did not stay bounded while evicting: ${detail}`);
  }),
  timed('groups-pure-of-time', 3000, () => {
    const grid = new NearSquareGrid({ level: 10, radiusM: R, halfDiagM: (Math.PI / 2) * R / 2 ** 10 * 1.3, keepStart: true });
    const small = new NearGroups({ grid, capacity: 9, spreadM: SPREAD_M, make: (s) => makeGroup(grid, s) });
    const large = new NearGroups({ grid, capacity: 10_000, spreadM: SPREAD_M, make: (s) => makeGroup(grid, s) });
    const eye0 = cubeDirection(2, 0.31, -0.42);
    const { t1 } = directionTangents(eye0);
    // A walk of 4 km and back, at times in a shuffled order for the small cache.
    const steps = 200;
    const at = (k: number): [number, number, number] => {
      const s = (k < steps / 2 ? k : steps - k) * 40;
      const p = sphereGroundPlace({ home: eye0, alongAM: s, alongBM: 0, facing: 0, radiusM: R, heightAt, axes: { a: t1, b: directionTangents(eye0).t2 } });
      return p.up;
    };
    const text = (g: NearGroups<NearGroup>, k: number): string =>
      g.near(at(k), 300).map((h) => `${h.key}:${h.group.members.map((_, m) => nearGroupMember(h.group, m, k * 0.37, R, heightAt).position.join(',')).join(';')}`).join('|');
    const order = Array.from({ length: steps + 1 }, (_, k) => k).sort((a, b) => rnd(7, a) - rnd(7, b));
    const fromLarge = new Map<number, string>();
    for (let k = 0; k <= steps; k++) fromLarge.set(k, text(large, k));
    let differ = 0;
    let groupsSeen = 0;
    for (const k of order) {
      const s = text(small, k);
      if (s !== fromLarge.get(k)) differ++;
      groupsSeen += s ? s.split('|').length : 0;
    }
    const detail = `${steps + 1} steps of a walk, shuffled: ${differ} differ between caches of 9 and 10000; ${groupsSeen} groups seen; small cache evicted ${small.cache.evicted}, made ${small.cache.made}`;
    return groupsSeen > 0 && differ === 0 && small.cache.size <= 9 && small.cache.evicted > 0 ? pass(detail) : fail(detail);
  }),
];
