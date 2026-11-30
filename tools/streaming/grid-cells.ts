// A generator of this check with declared grids (format 3 of the cell file): a sphere patch of the cell with the
// shorter split and its grid declared, filtered to the quads on one side of a noise line in every other cell, with a
// small explicit sibling mesh and one instance. Pure; the same on the page thread and in a worker.

import { filterGridQuads, hashInts, spherePatchMesh, unit, valueNoise3 } from '../../packages/wallhammer-web/src/gen-core/index.ts';
import type { CellContent, CellId } from '../../packages/wallhammer-web/src/gen-core/index.ts';
import type { VertexLayout } from '../../packages/wallhammer-web/src/base/index.ts';

const R = 100_000;
const DOT: VertexLayout = { stride: 16, attribs: [{ name: 'i_p', size: 4, type: 'f32', offset: 0 }] };
const LINE: VertexLayout = { stride: 12, attribs: [{ name: 'a_pos', size: 3, type: 'f32', offset: 0 }] };

export function gridCell(seed: number, cell: CellId): CellContent {
  const heightAt = (x: number, y: number, z: number): number => 300 * valueNoise3(x, y, z, 4000, seed) + (valueNoise3(x, y, z, 600, seed + 1) > 0.5 ? 90 : 0);
  const p = spherePatchMesh({ radiusM: R, face: cell.face, level: cell.level, x: cell.x, y: cell.y, quads: 16, heightAt, skirtDepth: 10, split: 'shorter', declareGridTopology: true });
  const filtered = (cell.x + cell.y) % 2 === 1;
  const ground = filtered ? filterGridQuads(p.mesh, p.gridTopology!, (i, j) => i + j * unit(hashInts(seed, cell.x, cell.y)) < 12) : { mesh: p.mesh, gridTopology: p.gridTopology! };
  return {
    cell,
    domainVersion: 1,
    bounds: p.bounds,
    meshes: [
      { material: 'ground', mesh: ground.mesh, gridTopology: ground.gridTopology },
      { material: 'line', mesh: { layout: LINE, vertices: new Float32Array([0, 0, 0, 0, 10, 0]), indices: null, count: 2, primitive: 'lines' } },
    ],
    instances: [{ archetype: 'dot', data: { layout: DOT, data: Float32Array.of(cell.x, cell.y, 0, 1) }, ids: Uint32Array.of(hashInts(seed, cell.x), hashInts(seed, cell.y)) }],
    shapeHash: 0x51,
    error: Math.fround(p.error),
  };
}
