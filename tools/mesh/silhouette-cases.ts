import assert from 'node:assert/strict';
import type { MeshData } from '../../packages/wallhammer-web/src/base/data.ts';
import { compareMeshSilhouettes as compare } from '../../packages/wallhammer-web/src/tools/mesh-silhouette.ts';
import type { SilhouetteView } from '../../packages/wallhammer-web/src/tools/mesh-silhouette.ts';
import { buildTreeBatch, TREE_SPECIES, treeBatchUniforms } from '../../packages/wallhammer-web/src/gen-vegetation/index.ts';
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
  timed('silhouette-generated-trees', 3000, () => {
    const material = { deep: 0, mid: 1, leaf: 2, leafAlt: 3, trunk: 4 };
    let worst = 0, label = '', pairs = 0;
    for (const seed of [0, 7]) for (const species of TREE_SPECIES) {
      const build = () => buildTreeBatch(species, seed, new Float32Array(), material);
      const batch = build();
      // Rebuilding after another seed must not change the mesh or its index order.
      buildTreeBatch(species, seed + 1, new Float32Array(), material);
      assert.deepEqual(build().lods, batch.lods);
      const reach = treeBatchUniforms(batch, 1).u_trunkReach;
      assert.ok(reach && typeof reach === 'object' && 'float' in reach);
      const trunk = reach.float;
      // Match treeHeightFraction for one fully leafed instance. a_shade.y
      // distinguishes trunk vertices. The generator's buffers stay untouched.
      const meshes = batch.lods.map(mesh => {
        assert.ok(mesh.vertices instanceof Float32Array);
        const v = mesh.vertices.slice();
        const stride = mesh.layout.stride / 4;
        const shade = mesh.layout.attribs.find(a => a.name === 'a_shade')!.offset / 4;
        const base = 0.3;
        for (let i = 0; i < v.length; i += stride) {
          const y = v[i + 1]!;
          v[i + 1] = v[i + shade + 1] ? y * (base + trunk * (1 - base)) : base + y * (1 - base);
        }
        return { ...mesh, vertices: v };
      });
      assert.ok(meshes.length >= 2);
      for (let i = 1; i < meshes.length; i++) for (const pixels of [32, 96]) for (const yaw of [0, 30, 60, 90]) {
        const angle = yaw * Math.PI / 180;
        const camera: SilhouetteView = {
          width: 160, height: 160,
          project: (x, y, z) => [80 + pixels * 0.35 * (x * Math.cos(angle) - z * Math.sin(angle)), 80 + pixels * (0.5 - y)],
        };
        const fine = meshes[i]!, coarse = meshes[i - 1]!;
        const d = compare(fine, coarse, camera);
        assert.ok(d.reference && d.candidate && d.mismatch !== null);
        const lost = compare(fine, { ...coarse, count: 0 }, camera);
        assert.equal(lost.mismatch, 1);
        if (d.mismatch > worst) {
          worst = d.mismatch;
          label = `${species} seed ${seed}, ${pixels}px, ${yaw} degrees`;
        }
        pairs++;
      }
    }
    return pass(`${pairs} generated pairs, largest opaque mismatch ${(100 * worst).toFixed(2)}% (${label})`);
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
