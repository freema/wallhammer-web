import assert from 'node:assert/strict';
import type { MeshData } from '../../packages/wallhammer-web/src/base/data.ts';
import { compareMeshSilhouettes as compare } from '../../packages/wallhammer-web/src/tools/mesh-silhouette.ts';
import type { SilhouetteView } from '../../packages/wallhammer-web/src/tools/mesh-silhouette.ts';
import { pass, timed } from './timed.ts';

const view: SilhouetteView = { width: 8, height: 8, project: (x, y) => [x, y] };
function square(x: number, width = 4, z = 0): MeshData {
  // A slice of a larger buffer, with a payload before each position and spare indices after the draw.
  const vertices = new Float32Array([23, 0, x, 0, z, 0, x + width, 0, z, 0, x + width, 4, z, 0, x, 4, z]).subarray(1);
  return {
    layout: { stride: 16, attribs: [{ name: 'a_pos', size: 3, type: 'f32', offset: 4 }] },
    vertices, indices: new Uint16Array([0, 1, 2, 0, 2, 3, 99]), count: 6,
  };
}

export const SILHOUETTE_CASES = [
  timed('silhouette-topology', 500, () => {
    const soup: MeshData = {
      layout: { stride: 12, attribs: [{ name: 'a_pos', size: 3, type: 'f32', offset: 0 }] },
      vertices: new Float32Array([0, 0, 0, 0, 4, 0, 4, 0, 0, 4, 0, 0, 0, 4, 0, 4, 4, 0]),
      indices: null, count: 6,
    };
    assert.deepEqual(compare(square(0), soup, view), { reference: 16, candidate: 16, missing: 0, added: 0, mismatch: 0 });
    assert.equal(compare(square(0), { ...soup, count: 3 }, view).missing, 6);
    return pass('same coverage across winding, vertex layout and diagonal, missing triangle detected');
  }),
  timed('silhouette-shift', 500, () => {
    const a = square(0), b = square(0, 4, 1);
    assert.equal(compare(a, b, view).mismatch, 0);
    assert.deepEqual(compare(a, b, { ...view, project: (x, y, z) => [x + z, y] }),
      { reference: 16, candidate: 16, missing: 4, added: 4, mismatch: 8 / 20 });
    assert.deepEqual(compare(a, square(0, 2), view), { reference: 16, candidate: 8, missing: 8, added: 0, mismatch: 0.5 });
    return pass('shared projection catches displacement and lost extent');
  }),
  timed('silhouette-empty', 500, () => {
    const empty = { ...square(0), count: 0 };
    assert.equal(compare(empty, square(0, 0), view).mismatch, null);
    assert.equal(compare(empty, square(0, 0.1), view).mismatch, null);
    assert.equal(compare(square(0), empty, view).mismatch, 1);
    return pass('empty, edge-on and subpixel samples are inconclusive');
  }),
  timed('silhouette-invalid', 500, () => {
    const a = square(0);
    for (const mesh of [square(5), square(NaN), { ...a, count: 5 }, { ...a, indices: new Uint16Array([0, 1, 4]), count: 3 }]) {
      assert.throws(() => compare(a, mesh, view), RangeError);
    }
    for (const width of [NaN, 0, 1.5, 4097]) assert.throws(() => compare(a, a, { ...view, width }), RangeError);
    assert.throws(() => compare(a, a, { ...view, position: 'missing' }), RangeError);
    return pass('reject clipping, malformed geometry and invalid views');
  }),
];
