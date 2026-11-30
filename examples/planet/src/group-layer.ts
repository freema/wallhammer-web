// The groups round the eye on the page (`groups=1`, groups.ts): one marker per member in reach, a faceted post with a
// head and a nose toward where the member faces, coloured by its role (standing: ochre, walking a loop: blue, in a
// file: red). One instance set of the walk's figure material (walk.ts, lit as the planet's objects), rewritten every
// frame from the time: the places are pure functions of the time, so nothing is stepped or kept but the cache of the
// groups. The markers stand in for figures; they show where the members are and which way they face.

import type { MeshData } from 'wallhammer-web/base';
import { nearGroupMember, newSphereGroundPlace, placeInReach, sphereGroundMat34 } from 'wallhammer-web/gen-core';
import type { NearGroupHit, NearGroups, SphereGroundPlace } from 'wallhammer-web/gen-core';
import { InstanceSetLayer, instanceSet, writeInstance } from 'wallhammer-web/render';
import type { InstanceSet, Renderer } from 'wallhammer-web/render';
import { FIGURE_LAYOUT, MAT } from '../../shared/src/figures/mesh.ts';
import { GROUP_REACH_M, GROUP_ROLE, planetGroups } from './groups.ts';
import type { PlanetGroup } from './groups.ts';
import { FIGURE_MATERIAL } from './walk.ts';
import { RADIUS_M, SHAPE } from './world.ts';

/** Members drawn at most. */
const MAX_MEMBERS = 512;

/** Tints of the roles (the marker's body takes the instance's tint). */
const ROLE_TINT: Record<number, readonly [number, number, number]> = {
  [GROUP_ROLE.stand]: [0.78, 0.6, 0.28],
  [GROUP_ROLE.loop]: [0.3, 0.45, 0.78],
  [GROUP_ROLE.file]: [0.75, 0.28, 0.24],
};

type P = readonly [number, number, number];

/**
 * The marker: a hexagonal post 1.3 m high (tinted), a hexagonal head (plain, pale) and a nose toward +z, in the
 * figure's frame (+y up, +z forward, the origin on the ground). Closed, flat-shaded triangles.
 */
export function groupMarkerMesh(): MeshData {
  const v: number[] = [];
  const tri = (a: P, b: P, c: P, color: P, mat: number): void => {
    const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!];
    const l = Math.hypot(n[0]!, n[1]!, n[2]!) || 1;
    for (const p of [a, b, c]) v.push(p[0], p[1], p[2], n[0]! / l, n[1]! / l, n[2]! / l, color[0], color[1], color[2], mat);
  };
  /** A closed hexagonal prism from y0 to y1, radii r0 and r1, outward. */
  const prism = (y0: number, y1: number, r0: number, r1: number, color: P, mat: number): void => {
    const ring = (y: number, r: number): P[] => Array.from({ length: 6 }, (_, k) => [r * Math.cos((k * Math.PI) / 3), y, r * Math.sin((k * Math.PI) / 3)] as const);
    const a = ring(y0, r0);
    const b = ring(y1, r1);
    for (let k = 0; k < 6; k++) {
      const k1 = (k + 1) % 6;
      tri(a[k]!, b[k]!, a[k1]!, color, mat);
      tri(a[k1]!, b[k]!, b[k1]!, color, mat);
      tri([0, y0, 0], a[k]!, a[k1]!, color, mat);
      tri([0, y1, 0], b[k1]!, b[k]!, color, mat);
    }
  };
  const white: P = [1, 1, 1];
  prism(0, 1.3, 0.24, 0.2, white, MAT.tint);
  prism(1.32, 1.62, 0.15, 0.13, [0.86, 0.8, 0.7], MAT.flat);
  // The nose: a closed pyramid on the head's front, pointing to +z.
  const tip: P = [0, 1.47, 0.34];
  const q: P[] = [[-0.06, 1.41, 0.1], [0.06, 1.41, 0.1], [0.06, 1.53, 0.1], [-0.06, 1.53, 0.1]];
  const nose: P = [0.3, 0.26, 0.22];
  for (let k = 0; k < 4; k++) tri(q[k]!, q[(k + 1) % 4]!, tip, nose, MAT.flat);
  tri(q[0]!, q[2]!, q[1]!, nose, MAT.flat);
  tri(q[0]!, q[3]!, q[2]!, nose, MAT.flat);
  return { layout: FIGURE_LAYOUT, vertices: Float32Array.from(v), indices: null, count: v.length / 10 };
}

/** The markers of the members in reach, as one instance set. */
export class GroupLayer {
  readonly layer: InstanceSetLayer;
  readonly groups: NearGroups<PlanetGroup>;
  /** Members drawn in the last frame, and of them those moving. */
  drawn = 0;
  moving = 0;
  private readonly set: InstanceSet;
  private readonly hits: NearGroupHit<PlanetGroup>[] = [];
  private readonly place: SphereGroundPlace = newSphereGroundPlace();
  private readonly m = new Float64Array(12);

  private readonly heightAt: (x: number, y: number, z: number) => number;

  constructor(renderer: Renderer, seed: number, heightAt: (x: number, y: number, z: number) => number) {
    this.heightAt = heightAt;
    this.groups = planetGroups(seed);
    this.layer = new InstanceSetLayer(renderer, { name: 'groups', material: renderer.material(FIGURE_MATERIAL) });
    this.set = instanceSet(groupMarkerMesh(), MAX_MEMBERS, { name: 'group members' });
    this.layer.add(this.set);
    renderer.add(this.layer);
  }

  /** Places the members in reach of the world point `eye` at `timeS` for the render origin `origin`. */
  draw(eye: readonly number[], timeS: number, origin: readonly [number, number, number]): void {
    const c = SHAPE.centerM;
    const d = [eye[0]! - c[0], eye[1]! - c[1], eye[2]! - c[2]];
    const l = Math.hypot(d[0]!, d[1]!, d[2]!);
    const dir = [d[0]! / l, d[1]! / l, d[2]! / l] as const;
    // The origin relative to the planet's centre: the places are in metres from it.
    const o: [number, number, number] = [origin[0] - c[0], origin[1] - c[1], origin[2] - c[2]];
    let n = 0;
    let moving = 0;
    for (const h of this.groups.near(dir, GROUP_REACH_M, this.hits)) {
      const g = h.group;
      for (let k = 0; k < g.members.length && n < MAX_MEMBERS; k++) {
        const p = nearGroupMember(g, k, timeS, RADIUS_M, this.heightAt, this.place);
        if (!placeInReach(RADIUS_M, dir, p.position, GROUP_REACH_M)) continue;
        sphereGroundMat34(p, o, this.m);
        const t = ROLE_TINT[g.roles[k]!]!;
        writeInstance(this.set, n++, this.m, t[0], t[1], t[2], 0);
        if (g.members[k]!.kind !== 'stand') moving++;
      }
    }
    this.set.count = n;
    this.set.dirty = true;
    this.drawn = n;
    this.moving = moving;
  }
}
