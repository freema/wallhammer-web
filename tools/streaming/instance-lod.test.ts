import assert from 'node:assert/strict';
import { createHeadlessEngine } from '../../packages/wallhammer-web/src/runtime/engine.ts';
import { generateOak } from '../../examples/endless/src/shapes.ts';
import { instanceDistances } from '../../packages/wallhammer-web/src/runtime/instance-lod.ts';

const forms = [100, 250, 800].map(maxDistance => ({ maxDistance }));
assert.deepEqual(instanceDistances(forms, 600), [100, 250, 800]);
assert.deepEqual(instanceDistances(forms, 600, 1200), [50, 125, 800]);
assert.deepEqual(instanceDistances(forms, 2400, 1200), [200, 500, 800]);
assert.deepEqual(instanceDistances(forms, 12000, 1200), [210, 525, 800]);
assert.deepEqual(instanceDistances(forms, 600, 1200, 1), [800]);
assert.throws(() => instanceDistances(forms, 600, 1200, 3), RangeError);
console.log('instance levels: distance, projection, cap and manual override passed');

const engine = createHeadlessEngine();
const bounds = { radius: 8, height: 24 };
const recipe = { id: 'oak-tree', generate: generateOak, bounds, preserveSilhouette: true, importance: 0.8 } as const;
const options = { seed: 7, material: 'prop', detailPixels: 32 };
engine.world.register(recipe);
bounds.height = 1; // Changing the source object must not change the registered extent.
const oak = engine.world.archetype(recipe.id, options);
assert.deepEqual(oak.lods[0]!.mesh, generateOak(7, 0));
assert.deepEqual(oak.lods[1]!.mesh, generateOak(7, 1));
assert.ok(oak.lods[0]!.mesh.count > oak.lods[1]!.mesh.count);
assert.notDeepEqual(oak.lods[1]!.mesh, generateOak(8, 1));
// The example keeps the top and outer spokes when simplifying its crown.
const crown = (detail: 0 | 1) => {
  const vertices = generateOak(7, detail).vertices as Float32Array;
  const points = new Set<string>();
  for (let i = 0; i < vertices.length; i += 6) {
    if (vertices[i + 1]! > 0.5) points.add(vertices.subarray(i, i + 3).join(','));
  }
  return points;
};
const fine = crown(0);
const coarse = crown(1);
assert.equal(coarse.size, 13); // Two hexagons and the apex.
for (const point of coarse) assert.ok(fine.has(point), point);
const ranges = (projection: number, forced?: number) =>
  instanceDistances(oak.lods, projection, oak.referencePixelsPerRadian, forced);
assert.ok(Math.abs(ranges(1000)[0]! - 600) < 1e-9);
assert.equal(ranges(500)[0], ranges(1000)[0]! / 2);
assert.equal(ranges(500)[1], Infinity);
assert.deepEqual(ranges(500, 1), [Infinity]);
assert.throws(() => engine.world.register(recipe), /duplicate/);
assert.throws(() => engine.world.archetype('missing', options), /Unknown/);
assert.throws(() => engine.world.archetype(recipe.id, { ...options, detailPixels: 0 }), RangeError);
// A duplicate must leave the original intact. Rebinding is explicit and independent of the previous seed.
const rebound = engine.world.archetype(recipe.id, { ...options, seed: 8 });
assert.deepEqual(rebound.lods[1]!.mesh, generateOak(8, 1));
assert.deepEqual(engine.world.archetype(recipe.id, options), oak);
assert.deepEqual(instanceDistances(forms, 1200), [100, 250, 800]);
assert.throws(() => engine.world.register({ ...recipe, id: ' ' }), /Empty/);
assert.throws(() => engine.world.archetype(recipe.id, { ...options, seed: Infinity }), RangeError);
for (const bad of [NaN, Infinity, 0, -1]) {
  assert.throws(() => engine.world.register({ ...recipe, id: 'bad', importance: bad }), RangeError);
  assert.throws(() => engine.world.register({ ...recipe, id: 'bad', bounds: { radius: bad, height: 2 } }), RangeError);
  assert.throws(() => engine.world.register({ id: 'bad', bounds, generate: generateOak, maxDistance: bad }), RangeError);
}
assert.throws(() => engine.world.register({ ...recipe, id: 'bad', importance: Number.MAX_VALUE }), RangeError);
// JavaScript callers can bypass the discriminated union.
// @ts-expect-error A finite cutoff and preservation are mutually exclusive.
assert.throws(() => engine.world.register({ ...recipe, id: 'bad', maxDistance: 900 }), /maxDistance/);
engine.world.register({ ...recipe, id: 'bad', generate: (seed, detail) => ({ ...generateOak(seed, detail), count: Infinity }) });
assert.throws(() => engine.world.archetype('bad', options), /mesh/);
engine.world.register({ id: 'limited', bounds, generate: generateOak, maxDistance: 900 });
assert.deepEqual(engine.world.archetype('limited', options).lods.map(l => l.maxDistance), [500, 900]);
assert.throws(() => engine.world.archetype('limited', { ...options, detailPixels: 16 }), RangeError);
engine.dispose();
console.log('world registration: seeded oak, stable extent, importance, range and overrides passed');
