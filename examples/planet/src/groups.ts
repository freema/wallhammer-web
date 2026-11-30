// Groups round the eye (`groups=1`): the engine's `NearGroups` over the squares of level 9 of the cube grid (about
// 300 m), each square with a chance of one group at a home on dry ground below the tree line. A group is a few members
// with habits as data (gen-core `group-habits.ts`): some stand about its home turning a little, one walks a loop round
// it, and a file of two to four follows a path out and back. Every member's place is a pure function of the seed, the
// square and the time (`nearGroupMember`), set on the ground by the height function the page passes (the triangles the
// cells draw). No DOM, no WebGL: group-layer.ts draws them, scripts/verify.ts checks them.

import { NearGroups, NearSquareGrid, cubeDirection, cubeGrid, habitSpreadM, hashInts, unit } from 'wallhammer-web/gen-core';
import type { GroupHabit, HabitPoint, NearGroup, NearSquare } from 'wallhammer-web/gen-core';
import { RADIUS_M, groundHeight } from './world.ts';

/** Level of the grid of the groups' squares: 2^9 squares along a face's edge, about 300 m. */
export const GROUP_LEVEL = 9;
/** Distance from the eye within which members are drawn, m. */
export const GROUP_REACH_M = 450;
/** Squares whose groups are kept. */
export const GROUP_CACHE = 48;
/** Share of the squares with a group, before the ground is asked. */
const GROUP_CHANCE = 0.4;

/** Roles of a member, for its colour. */
export const GROUP_ROLE = { stand: 0, loop: 1, file: 2 } as const;

/** A group of the page: the engine's group and each member's role. */
export interface PlanetGroup extends NearGroup {
  roles: readonly number[];
}

/** Edge of a square of the grid at the middle of a face, m; squares near the faces' edges are smaller. */
const SQUARE_M = ((Math.PI / 2) * RADIUS_M) / 2 ** GROUP_LEVEL;

/** A closed loop of `n` points round the home at about `radiusM`, a little irregular. */
function loopPath(r: (k: number) => number, radiusM: number, n: number): HabitPoint[] {
  const out: HabitPoint[] = [];
  for (let k = 0; k < n; k++) {
    const a = (k / n) * 2 * Math.PI;
    const l = radiusM * (0.75 + 0.5 * r(100 + k));
    out.push([l * Math.cos(a), l * Math.sin(a)]);
  }
  return out;
}

/** The farthest any member strays from its home, m: loops reach 1.25 · 22 m, paths 34 m, standing members 4.5 m. */
export const GROUP_SPREAD_M = 36;

/** The group living in a square, or null. Pure: (seed, square) → group. */
export function planetGroup(seed: number, s: NearSquare): PlanetGroup | null {
  const r = (k: number): number => unit(hashInts(seed, 0x6709, s.face, s.i, s.j, k));
  if (r(0) > GROUP_CHANCE) return null;
  const n = 2 ** GROUP_LEVEL;
  // The home in the middle part of the square.
  const home = cubeDirection(s.face, cubeGrid(2 * s.i + 0.3 + 1.4 * r(1), 2 * n), cubeGrid(2 * s.j + 0.3 + 1.4 * r(2), 2 * n));
  const h = groundHeight(seed, home[0] * RADIUS_M, home[1] * RADIUS_M, home[2] * RADIUS_M);
  if (h < 4 || h > 1400) return null;
  const members: GroupHabit[] = [];
  const roles: number[] = [];
  const standing = 1 + Math.floor(r(3) * 3);
  for (let m = 0; m < standing; m++) {
    const a = r(10 + m) * 2 * Math.PI;
    const l = 1.5 + 3 * r(20 + m);
    // Facing the home, turning a little.
    members.push({ kind: 'stand', at: [l * Math.cos(a), l * Math.sin(a)], facing: a + Math.PI, sway: { amplitude: 0.5, periodS: 6 + 5 * r(30 + m), phase: r(40 + m) } });
    roles.push(GROUP_ROLE.stand);
  }
  members.push({ kind: 'loop', path: loopPath(r, 14 + 8 * r(4), 7), speedMps: 1 + 0.4 * r(5), offsetM: 50 * r(6) });
  roles.push(GROUP_ROLE.loop);
  if (r(7) < 0.7) {
    // A path out from the home and back, its points no farther than 34 m.
    const a = r(8) * 2 * Math.PI;
    const path: HabitPoint[] = [[0, 0]];
    for (let k = 1; k <= 4; k++) {
      const b = a + 0.5 * (r(60 + k) - 0.5);
      const l = 8.5 * k;
      path.push([l * Math.cos(b), l * Math.sin(b)]);
    }
    const count = 2 + Math.floor(r(9) * 3);
    for (let m = 0; m < count; m++) {
      members.push({ kind: 'file', path, speedMps: 1.2, behindM: 1.8 * m });
      roles.push(GROUP_ROLE.file);
    }
  }
  return { home, members, roles };
}

/** The groups of a seed round the eye, with a bounded cache. */
export function planetGroups(seed: number): NearGroups<PlanetGroup> {
  const grid = new NearSquareGrid({ level: GROUP_LEVEL, radiusM: RADIUS_M, halfDiagM: 1.3 * SQUARE_M, keepStart: true });
  return new NearGroups<PlanetGroup>({ grid, capacity: GROUP_CACHE, spreadM: GROUP_SPREAD_M, make: (s) => planetGroup(seed, s) });
}

/** The largest spread of the habits of a group (for the check: never above `GROUP_SPREAD_M`). */
export function groupSpreadM(g: PlanetGroup): number {
  return Math.max(0, ...g.members.map(habitSpreadM));
}
