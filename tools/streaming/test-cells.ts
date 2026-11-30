// The generator of this check: small cells whose bytes depend on a shared value per region (a costly pure function
// of its key), read with `sharedValue`. Also the builder of those values, and the region keys of a cell.

import { hashInts, unit } from '../../packages/wallhammer-web/src/gen-core/index.ts';
import type { CellContent, CellId } from '../../packages/wallhammer-web/src/gen-core/index.ts';
import { sharedValue } from '../../packages/wallhammer-web/src/platform/share-thread.ts';
import type { VertexLayout } from '../../packages/wallhammer-web/src/base/index.ts';

const LAYOUT: VertexLayout = { stride: 16, attribs: [{ name: 'i_p', size: 4, type: 'f32', offset: 0 }] };

/**
 * The key of a cell's region (4 × 4 cells of the cell's own level). The seed also names how costly a build is: its
 * thousands are the work units of the builder (0: a default of 20,000), so a run picks the cost by its seed.
 */
export function regionKey(seed: number, cell: CellId): string {
  return `test-region/${seed % 1000}/${cell.level}/${cell.x >> 2}/${cell.y >> 2}#${Math.floor(seed / 1000) || 20_000}`;
}

export function regionKeys(seed: number, cell: CellId): string[] {
  return [regionKey(seed, cell)];
}

/** Work units of one build: the number after `#` in the key. */
function unitsOf(key: string): number {
  const m = /#(\d+)!?$/.exec(key);
  return m ? Number(m[1]) : 20_000;
}

/** The costly pure builder: a key in, 64 floats out (a long chain of hashes). A key ending in `!` throws. */
export function buildRegion(key: string): Float32Array {
  if (key.endsWith('!')) throw new Error(`region ${key} cannot be built`);
  let h = 0;
  for (let i = 0; i < key.length; i++) h = hashInts(h, key.charCodeAt(i));
  const out = new Float32Array(64);
  const n = unitsOf(key);
  for (let k = 0; k < n; k++) {
    h = hashInts(h, k);
    out[k & 63] = (out[k & 63]! + unit(h)) % 1;
  }
  return out;
}

/** A cell made from its region's shared value: one instance batch whose floats depend on it and on the cell. */
export function testCell(seed: number, cell: CellId): CellContent {
  const region = sharedValue<Float32Array>(regionKey(seed, cell));
  const data = new Float32Array(16);
  for (let i = 0; i < 16; i++) data[i] = region[(i * 4 + cell.x + cell.y) & 63]! + unit(hashInts(seed, cell.x, cell.y, i));
  return {
    cell,
    domainVersion: 1,
    bounds: { min: [0, 0, 0], max: [1, 1, 1] },
    meshes: [],
    instances: [{ archetype: 'dot', data: { layout: LAYOUT, data }, ids: Uint32Array.from([hashInts(seed, cell.x, cell.y)]) }],
  };
}
