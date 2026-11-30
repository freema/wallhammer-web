// Groups round the eye on a sphere, every member placed from the time alone.
//
// The squares of one level of the cube-sphere grid (`NearSquareGrid`) near the eye are asked for the group that lives
// in each (the caller's `make`, a pure function of the square: a home inside the square and the members' habits as
// data, `group-habits.ts`). What a square holds is kept in a bounded cache (`BoundedCache`), so walking about makes
// each square's group once while it stays near and again only after it has left the cache. A group can reach the eye
// when its home lies within the reach plus `spreadM` (the farthest a member strays from its home); a member is in
// reach when its own place does. Distances are chords of the base sphere in metres, as those of `NearSquareGrid`: a
// chord is never longer than the way along the sphere, and the tests are conservative for that.
//
// The place of a member (`nearGroupMember`) is `habitPlace` at the time, set on the ground by `sphereGroundPlace`: no
// state, no step from the last frame, so any time can be shown at once and two threads agree. Pure apart from the
// cache, which changes how often a group is made, never what it is.

import type { Vec3 } from '../base/math.ts';
import { BoundedCache } from './bounded-cache.ts';
import { habitPlace, newHabitPlace } from './group-habits.ts';
import type { GroupHabit, HabitPlace } from './group-habits.ts';
import type { NearSquare, NearSquareGrid } from './near-squares.ts';
import { newSphereGroundPlace, sphereGroundPlace } from './sphere-ground-place.ts';
import type { SphereGroundPlace } from './sphere-ground-place.ts';

type V3 = readonly [number, number, number];

/** A group: its home (a unit direction inside its square) and its members' habits. A caller's type may add fields. */
export interface NearGroup {
  home: V3;
  members: readonly GroupHabit[];
}

export interface NearGroupsOptions<G extends NearGroup> {
  grid: NearSquareGrid;
  /** Squares whose groups are kept; at least the squares a reach touches, or groups are made again every call. */
  capacity: number;
  /** The farthest a member strays from its home, m (`habitSpreadM` of every habit the groups can have). */
  spreadM: number;
  /** The group living in a square, or null for none. Pure: the same square gives the same group. */
  make(square: NearSquare, key: string): G | null;
}

/** A group near the eye. */
export interface NearGroupHit<G> {
  square: NearSquare;
  key: string;
  group: G;
  /** Chord from the eye's direction to the home on the base sphere, m. */
  distanceM: number;
}

/** Chord between two unit directions on a sphere of `radiusM`, m. */
export function sphereChordM(radiusM: number, a: V3, b: V3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) * radiusM;
}

/** The groups round the eye, made per square and kept in a bounded cache. */
export class NearGroups<G extends NearGroup> {
  readonly grid: NearSquareGrid;
  readonly spreadM: number;
  readonly cache: BoundedCache<G | null>;
  private readonly make: (square: NearSquare, key: string) => G | null;
  private readonly squares: NearSquare[] = [];

  constructor(o: NearGroupsOptions<G>) {
    this.grid = o.grid;
    this.spreadM = o.spreadM;
    this.make = o.make;
    this.cache = new BoundedCache<G | null>(o.capacity);
  }

  /**
   * The groups whose members can be within `reachM` of the unit direction `dir`: their home within `reachM + spreadM`.
   * Nearest first, ties by key. Into `out`, which is returned.
   */
  near(dir: V3, reachM: number, out: NearGroupHit<G>[] = []): NearGroupHit<G>[] {
    out.length = 0;
    const grid = this.grid;
    const R = grid.radiusM;
    const reach = reachM + this.spreadM;
    for (const s of grid.near([dir[0], dir[1], dir[2]], reach, this.squares)) {
      const key = grid.key(s);
      const g = this.cache.get(key, () => this.make(s, key));
      if (!g) continue;
      const d = sphereChordM(R, dir, g.home);
      if (d <= reach) out.push({ square: { face: s.face, i: s.i, j: s.j }, key, group: g, distanceM: d });
    }
    out.sort((a, b) => a.distanceM - b.distanceM || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    return out;
  }
}

/** Scratch of `nearGroupMember`. */
const habitScratch: HabitPlace = newHabitPlace();

/**
 * The place of member `index` of a group at `timeS` on the ground (`heightAt`, height above the base sphere at a
 * point of it) of a sphere of `radiusM`, written into `out` (a fresh one without it) and returned.
 */
export function nearGroupMember(group: NearGroup, index: number, timeS: number, radiusM: number, heightAt: (x: number, y: number, z: number) => number, out: SphereGroundPlace = newSphereGroundPlace()): SphereGroundPlace {
  const habit = group.members[index];
  if (!habit) throw new Error(`near groups: no member ${index} (the group has ${group.members.length})`);
  const h = habitPlace(habit, timeS, habitScratch);
  return sphereGroundPlace({ home: group.home, alongAM: h.alongAM, alongBM: h.alongBM, facing: h.facing, radiusM, heightAt }, out);
}

/** Whether a place (a point from the sphere's centre) is within `reachM` of the unit direction `dir`, along the base sphere's chord. */
export function placeInReach(radiusM: number, dir: V3, position: V3, reachM: number): boolean {
  const l = Math.hypot(position[0], position[1], position[2]) || 1;
  const p: Vec3 = [position[0] / l, position[1] / l, position[2] / l];
  return sphereChordM(radiusM, dir, p) <= reachM;
}
