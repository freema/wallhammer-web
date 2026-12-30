// The art is authored as geometry. Test its CPU side without a browser or a WebGL context.
import assert from 'node:assert/strict';
import { island } from '../src/island.ts';
import { Brush } from '../src/mesh.ts';

const first = island(),
  second = island();
const brushes = new Set<number>();
for (const name of ['land', 'motion', 'distance'] as const) {
  const mesh = first[name];
  assert(mesh.vertices instanceof Float32Array && mesh.indices instanceof Uint32Array);
  assert(mesh.count > 0 && mesh.count === mesh.indices.length && mesh.count % 3 === 0);
  assert.deepEqual(mesh.vertices, second[name].vertices, name + ' vertex drift');
  assert.deepEqual(mesh.indices, second[name].indices, name + ' index drift');
  const data = mesh.vertices,
    stride = mesh.layout.stride / 4;
  assert.equal(data.length % stride, 0);
  assert(data.every(Number.isFinite), name + ' non-finite vertex');
  assert(
    mesh.indices.every((i) => i < data.length / stride),
    name + ' index out of bounds',
  );
  for (let i = 0; i < data.length; i += stride) {
    const length = Math.hypot(data[i + 3]!, data[i + 4]!, data[i + 5]!);
    assert(length > 0.8 && length < 1.2, name + ' invalid normal');
    const brush = data[i + 9]!;
    if (name === 'distance') assert.equal(brush, Brush.far);
    if (name === 'motion') assert([Brush.blades, Brush.gull, Brush.sail].some((b) => b === brush));
    brushes.add(brush);
  }
  console.log(name, mesh.count / 3, 'triangles');
}
assert.deepEqual(brushes, new Set(Object.values(Brush)));
console.log('bellhaven: finite, indexed, repeatable meshes and all brush types present');
