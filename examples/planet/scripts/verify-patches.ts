// Checks of the planet's opt-in stone fields, groups round the eye, level sheets and the soundness of its shapes, for
// scripts/verify.ts. Every part counts what it saw and fails on zero.
//   - patches (`patches=1`, world.ts `PATCH_RULES`): cells round the start and over the planet with the rules' gates and
//     with every anchor asked (`ignoreGates`) have the same bytes; the ground heights asked for anchors are counted
//     both ways; some cells are gated off and some hold stones; each stone stands in its patch and is bedded by the
//     rule's own sink (a third of its height) below the ground; without `patches` the cells are the plain ones.
//   - groups (`groups=1`, groups.ts): along a walk from the start every member within reach is in a group returned,
//     against the groups of every square within a wide reach; each member stands on the drawn ground and faces along
//     it; the cache stays within its capacity; a group strays no farther than `GROUP_SPREAD_M`.
//   - level sheets: hollows of the ground near the start (local lows above the sea), their spill level, and a sheet at
//     four fifths of the way up that does not spill, is one sound open surface, and holds every grid point under it.
//   - shapes (shapes.ts): `meshSoundness` of every shape's fine and coarse mesh: closed, outward, in budget.

import { cubeCellBall, cubeDirection, cubeGrid, hashInts, levelSheet, levelSheetSpillM, nearGroupMember, patchMaskShare, placeInReach, sphereGroundPlace, unit } from 'wallhammer-web/gen-core';
import type { CellContent, CellId } from 'wallhammer-web/gen-core';
import { meshSoundness } from 'wallhammer-web/tools';
import { encodeCell } from 'wallhammer-web/world';
import { GROUP_REACH_M, GROUP_SPREAD_M, groupSpreadM, planetGroup, planetGroups } from '../src/groups.ts';
import { broadleafMesh, flatCrownMesh, rockMesh, shrubMesh, treeMesh } from '../src/shapes.ts';
import { drawnGroundRadius } from '../src/walk.ts';
import { OBJECT_LEVEL, PLAIN_CELLS, RADIUS_M, SHAPE, STONE_FIELD_MASK, buildPlanetCell, generatePlanetCell, groundHeight } from '../src/world.ts';

type V3 = [number, number, number];
const eq = (a: Uint8Array, b: Uint8Array): boolean => a.byteLength === b.byteLength && a.every((v, i) => v === b[i]);

export function verifyPatches(seed: number, at: V3, fail: (m: string) => void): void {
  // --- Patches and their gate --------------------------------------------------------------------------------------
  {
    const t0 = performance.now();
    const options = { ...PLAIN_CELLS, patches: true };
    const mask = { ...STONE_FIELD_MASK, seed: hashInts(seed, STONE_FIELD_MASK.seed) };
    const cells: CellId[] = [SHAPE.cellAt(at, OBJECT_LEVEL), ...SHAPE.neighbours(SHAPE.cellAt(at, OBJECT_LEVEL))];
    // Cells of land over the planet, at the object level and a level above and below.
    for (let k = 0; cells.length < 60 && k < 4000; k++) {
      const face = k % 6;
      const level = OBJECT_LEVEL + (k % 3) - 1;
      const n = 2 ** level;
      const c: CellId = { face, level, x: Math.floor(unit(hashInts(0x9a7c, k, 1)) * n), y: Math.floor(unit(hashInts(0x9a7c, k, 2)) * n) };
      const ball = cubeCellBall(c.face, c.level, c.x, c.y, RADIUS_M);
      const l = Math.hypot(...ball.centre);
      const h = groundHeight(seed, (ball.centre[0] / l) * RADIUS_M, (ball.centre[1] / l) * RADIUS_M, (ball.centre[2] / l) * RADIUS_M);
      if (h >= 5) cells.push(c);
    }
    let gated = 0;
    let withStones = 0;
    let stones = 0;
    let callsGate = 0;
    let callsAll = 0;
    let differ = 0;
    let plainDiffer = 0;
    let outOfPatch = 0;
    let shallow = 0;
    let worstSink = 0;
    for (const c of cells) {
      let a = 0;
      let b = 0;
      // Ground heights of the stone rule's anchors (id 3), with its gate and without.
      const withGate = buildPlanetCell(seed, c, { onAnchorHeight: (id) => void (id === 3 && a++) }, options);
      const every = buildPlanetCell(seed, c, { onAnchorHeight: (id) => void (id === 3 && b++), ignoreGates: true }, options);
      callsGate += a;
      callsAll += b;
      if (!eq(encodeCell(withGate), encodeCell(every))) differ++;
      const plain = generatePlanetCell(seed, c);
      if (!eq(encodeCell(buildPlanetCell(seed, c, null, { ...options, patches: false })), encodeCell(plain))) plainDiffer++;
      // The stones: the 'rock' set after the plain cell's own.
      const plainRocks = plain.instances.filter((s) => s.archetype === 'rock').length;
      const rocks = withGate.instances.filter((s) => s.archetype === 'rock');
      const set = rocks.length > plainRocks ? rocks[rocks.length - 1]! : null;
      if (a < b) gated++;
      if (!set) continue;
      withStones++;
      const d = set.data.data;
      const s = set.data.layout.stride / 4;
      const o = origin(withGate);
      for (let k = 0; k < d.length; k += s) {
        stones++;
        const p: V3 = [d[k]! + o[0], d[k + 1]! + o[1], d[k + 2]! + o[2]];
        const r = Math.hypot(...p);
        const u: V3 = [(p[0] / r) * RADIUS_M, (p[1] / r) * RADIUS_M, (p[2] / r) * RADIUS_M];
        if (patchMaskShare(mask, u[0], u[1], u[2]) <= 0) outOfPatch++;
        // Bedded a third of its height (record: base 0–2, reach 3, height 4) below the ground, the drawn mesh lower still.
        const depth = RADIUS_M + groundHeight(seed, u[0], u[1], u[2]) - r;
        const want = d[k + 4]! / 3;
        worstSink = Math.max(worstSink, want - depth);
        if (depth < want - 0.01) shallow++;
      }
    }
    const ms = performance.now() - t0;
    console.log(
      `patches: ${cells.length} cells (levels ${OBJECT_LEVEL - 1}–${OBJECT_LEVEL + 1}), ${gated} gated off for the stones, ${withStones} with ${stones} stones; ground heights of the stones' anchors ${callsGate} with the gate, ${callsAll} without (${((100 * (callsAll - callsGate)) / Math.max(1, callsAll)).toFixed(0)} % saved); ${differ} cells differ between the two, ${plainDiffer} differ from the plain cells without patches; ${outOfPatch} stones off their patch, ${shallow} bedded less than a third of their height (worst short by ${worstSink.toFixed(3)} m) in ${ms.toFixed(0)} ms`,
    );
    if (cells.length < 20) fail(`patches: only ${cells.length} cells to check`);
    if (gated === 0 || withStones === 0 || stones === 0) fail(`patches: vacuous (${gated} cells gated off, ${withStones} with stones)`);
    if (differ > 0) fail(`patches: ${differ} cells differ with and without the gates`);
    if (plainDiffer > 0) fail(`patches: ${plainDiffer} cells without patches differ from the plain cells`);
    if (outOfPatch > 0) fail(`patches: ${outOfPatch} stones lie outside their patch`);
    if (shallow > 0) fail(`patches: ${shallow} stones are bedded less than their rule's sink`);
    if (callsGate >= callsAll) fail('patches: the gates saved no ground height');
  }

  // --- Groups round the eye ----------------------------------------------------------------------------------------
  {
    const t0 = performance.now();
    const groups = planetGroups(seed);
    const wide = planetGroups(seed);
    const ground = drawnGroundRadius((x, y, z) => groundHeight(seed, x, y, z)).radiusAt;
    const heightAt = (x: number, y: number, z: number): number => ground(x / RADIUS_M, y / RADIUS_M, z / RADIUS_M) - RADIUS_M;
    const l = Math.hypot(...at);
    const home: V3 = [at[0] / l, at[1] / l, at[2] / l];
    let steps = 0;
    let inReach = 0;
    let missed = 0;
    let offGround = 0;
    let tilted = 0;
    let overSpread = 0;
    let seen = 0;
    let over = 0;
    const keys = new Set<string>();
    // A walk of 6 km from the start, 60 m a step, one second a step.
    for (let k = 0; k <= 100; k++) {
      const eye = sphereGroundPlace({ home, alongAM: 60 * k, alongBM: 20 * Math.sin(k / 7), facing: 0, radiusM: RADIUS_M, heightAt: () => 0 }).up;
      const t = k;
      const got = new Set(groups.near(eye, GROUP_REACH_M).map((h) => h.key));
      if (groups.cache.size > groups.cache.capacity) over++;
      steps++;
      for (const h of wide.near(eye, GROUP_REACH_M + 1500)) {
        const g = h.group;
        if (!keys.has(h.key)) {
          keys.add(h.key);
          seen++;
          if (groupSpreadM(g) > GROUP_SPREAD_M) overSpread++;
        }
        for (let m = 0; m < g.members.length; m++) {
          const p = nearGroupMember(g, m, t, RADIUS_M, heightAt);
          if (!placeInReach(RADIUS_M, eye, p.position, GROUP_REACH_M)) continue;
          inReach++;
          if (!got.has(h.key)) missed++;
          if (Math.abs(Math.hypot(...p.position) - ground(p.up[0], p.up[1], p.up[2])) > 1e-6) offGround++;
          if (Math.abs(p.forward[0] * p.up[0] + p.forward[1] * p.up[1] + p.forward[2] * p.up[2]) > 1e-9) tilted++;
        }
      }
    }
    // The same group from the same square, made twice.
    const sq = [...keys][0];
    let again = true;
    if (sq) {
      const [face, i, j] = sq.split(':').map(Number) as [number, number, number];
      again = JSON.stringify(planetGroup(seed, { face, i, j })) === JSON.stringify(planetGroup(seed, { face, i, j }));
    }
    console.log(
      `groups: ${steps} steps of a walk from the start, ${seen} groups within ${GROUP_REACH_M + 1500} m, ${inReach} members in reach of ${GROUP_REACH_M} m, ${missed} of them in a group not returned, ${offGround} off the drawn ground, ${tilted} facing out of the horizon; ${overSpread} groups straying beyond ${GROUP_SPREAD_M} m; cache ${groups.cache.size}/${groups.cache.capacity} (made ${groups.cache.made}, evicted ${groups.cache.evicted}, over capacity in ${over} steps); made twice the same ${again} in ${(performance.now() - t0).toFixed(0)} ms`,
    );
    if (inReach === 0 || seen === 0) fail(`groups: vacuous (${seen} groups, ${inReach} members in reach)`);
    if (missed + offGround + tilted + overSpread + over > 0 || !again) fail('groups: see the line above');
  }

  // --- Level sheets in hollows of the ground ------------------------------------------------------------------------
  {
    const t0 = performance.now();
    const heightAt = (x: number, y: number, z: number): number => groundHeight(seed, x, y, z);
    const l = Math.hypot(...at);
    const home: V3 = [at[0] / l, at[1] / l, at[2] / l];
    // Local lows on a grid of 40 m over 8 km round the start, above the sea.
    const lows: V3[] = [];
    const N = 100;
    const S = 40;
    const hAt = (i: number, j: number): { h: number; d: V3 } => {
      const p = sphereGroundPlace({ home, alongAM: (i - N) * S, alongBM: (j - N) * S, facing: 0, radiusM: RADIUS_M, heightAt });
      return { h: p.groundM, d: [p.up[0], p.up[1], p.up[2]] };
    };
    const grid: { h: number; d: V3 }[][] = [];
    for (let j = 0; j <= 2 * N; j++) {
      const row: { h: number; d: V3 }[] = [];
      for (let i = 0; i <= 2 * N; i++) row.push(hAt(i, j));
      grid.push(row);
    }
    for (let j = 1; j < 2 * N; j++) {
      for (let i = 1; i < 2 * N; i++) {
        const c = grid[j]![i]!;
        if (c.h < 3) continue;
        let low = true;
        for (let dj = -1; dj <= 1 && low; dj++) for (let di = -1; di <= 1; di++) if ((di || dj) && grid[j + dj]![i + di]!.h <= c.h) low = false;
        if (low) lows.push(c.d);
      }
    }
    let hollows = 0;
    let sheets = 0;
    let bad = 0;
    let first = '';
    let deepest = 0;
    let largest = 0;
    for (const d of lows.slice(0, 40)) {
      const g = { home: d, radiusM: RADIUS_M, extentM: 120, quads: 48, heightAt };
      const floor = heightAt(d[0] * RADIUS_M, d[1] * RADIUS_M, d[2] * RADIUS_M);
      const spill = levelSheetSpillM(g);
      if (!(spill - floor > 0.3)) continue;
      hollows++;
      const level = floor + 0.8 * (spill - floor);
      const s = levelSheet({ ...g, levelM: level });
      if (!s) {
        bad++;
        first ||= `no sheet at ${level.toFixed(2)} m over a floor of ${floor.toFixed(2)} m`;
        continue;
      }
      sheets++;
      const sound = meshSoundness(s.mesh.vertices as Float32Array, s.mesh.indices, { stride: 7, closed: false });
      const faults = sound.findings.filter((f) => f.kind !== 'open-edge');
      if (s.spills || s.wetPoints === 0 || sound.parts !== 1 || faults.length > 0) {
        bad++;
        first ||= `sheet at ${level.toFixed(2)} m: spills ${s.spills}, ${s.wetPoints} wet points, ${sound.parts} parts, ${faults.map((f) => f.detail).join('; ')}`;
      }
      deepest = Math.max(deepest, s.maxDepthM);
      largest = Math.max(largest, s.wetPoints);
    }
    console.log(`level sheets: ${lows.length} lows over the sea in 8 km round the start, ${hollows} hold water deeper than 0.3 m within 120 m, ${sheets} sheets at four fifths of their spill level, ${bad} unsound or spilling; deepest ${deepest.toFixed(2)} m, largest ${largest} wet points of 49² in ${(performance.now() - t0).toFixed(0)} ms`);
    if (sheets === 0) fail(`level sheets: vacuous (${lows.length} lows, ${hollows} hollows)`);
    if (bad > 0) fail(`level sheets: ${bad} bad: ${first}`);
  }

  // --- The soundness of the shapes ----------------------------------------------------------------------------------
  {
    // The fine trees and the coarse flat crown have trunks left open where the crown hides them: each has its count of
    // open edges pinned, the rest (winding, fins, slivers, budget, no triangle, a cut index record) is held to the same
    // rule as the closed shapes. The rule is tried on two broken copies too: one triangle fewer, no triangle.
    const OPEN: Readonly<Record<string, number>> = { 'conifer fine': 10, 'broadleaf fine': 10, 'flat-crown fine': 10, 'flat-crown coarse': 3 };
    type Mesh = ReturnType<typeof treeMesh>;
    const faultsOf = (label: string, m: Mesh): string[] => {
      const s = meshSoundness(m.vertices as Float32Array, m.indices, { label, stride: m.layout.stride / 4, weld: 1e-4, maxTriangles: 4000 });
      const pinned = OPEN[label] ?? 0;
      const opened = s.findings.filter((f) => f.kind === 'open-edge').reduce((a, f) => a + f.count, 0);
      const out = s.findings.filter((f) => f.kind !== 'open-edge').map((f) => f.detail);
      if (opened !== pinned) out.push(`${label}: ${opened} open edges, ${pinned} pinned`);
      return out;
    };
    const lines: string[] = [];
    let unsound = 0;
    let count = 0;
    for (const [name, make] of [['conifer', treeMesh], ['broadleaf', broadleafMesh], ['flat-crown', flatCrownMesh], ['shrub', shrubMesh], ['rock', rockMesh]] as const) {
      for (const fine of [true, false]) {
        const label = `${name} ${fine ? 'fine' : 'coarse'}`;
        const faults = faultsOf(label, make(fine));
        count++;
        if (faults.length > 0) {
          unsound++;
          lines.push(...faults);
        }
      }
    }
    const tree = treeMesh(true);
    // Its indices (a soup reads its vertices in order), one triangle fewer and none.
    const all = tree.indices ?? Uint32Array.from({ length: tree.vertices.byteLength / tree.layout.stride }, (_, k) => k);
    const fewer = { ...tree, indices: all.slice(0, all.length - 3) } as Mesh;
    const none = { ...tree, indices: all.slice(0, 0) } as Mesh;
    const caught = [faultsOf('conifer fine', fewer).length > 0, faultsOf('conifer fine', none).length > 0];
    console.log(`shapes: ${count} meshes, ${unsound} with findings beyond their pinned open trunks${lines.length ? `: ${lines.join(' | ')}` : ''}; pinned open edges ${Object.entries(OPEN).map(([k, v]) => `${k} ${v}`).join(', ')}; a copy with one triangle fewer ${caught[0] ? 'caught' : 'NOT caught'}, one with none ${caught[1] ? 'caught' : 'NOT caught'}`);
    if (count === 0) fail('shapes: no mesh checked');
    if (unsound > 0) fail(`shapes: ${unsound} meshes with findings`);
    if (!caught[0] || !caught[1]) fail('shapes: the rule lets a broken copy pass');
  }
}

/** The origin of a cell's meshes and instances: the middle of the cell on the base sphere (gen-core sphere-patch.ts). */
function origin(c: CellContent): V3 {
  const n = 2 * 2 ** c.cell.level;
  const d = cubeDirection(c.cell.face, cubeGrid(2 * c.cell.x + 1, n), cubeGrid(2 * c.cell.y + 1, n));
  return [d[0] * RADIUS_M, d[1] * RADIUS_M, d[2] * RADIUS_M];
}
