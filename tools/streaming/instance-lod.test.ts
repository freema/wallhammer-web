import assert from 'node:assert/strict';
import { createHeadlessEngine } from '../../packages/wallhammer-web/src/runtime/engine.ts';
import { generateOak } from '../../examples/endless/src/shapes.ts';
import { instanceDistances } from '../../packages/wallhammer-web/src/runtime/instance-lod.ts';
import { StreamedWorld } from '../../packages/wallhammer-web/src/runtime/streaming.ts';
import type { View } from '../../packages/wallhammer-web/src/base/view.ts';
import { FLAT_CONFIG, FailingProvider, fakeRenderer } from './fakes.ts';

const forms = [100, 250, 800].map(maxDistanceM => ({ maxDistanceM }));
assert.deepEqual(instanceDistances(forms, 600), [100, 250, 800]);
assert.deepEqual(instanceDistances(forms, 600, 1200), [50, 125, 800]);
assert.deepEqual(instanceDistances(forms, 2400, 1200), [200, 500, 800]);
assert.deepEqual(instanceDistances(forms, 12000, 1200), [210, 525, 800]);
assert.deepEqual(instanceDistances(forms, 600, 1200, 1), [800]);
assert.throws(() => instanceDistances(forms, 600, 1200, 3), RangeError);
console.log('instance levels: distance, projection, cap and manual override passed');

const engine = createHeadlessEngine();
const extent = { radiusM: 8, heightM: 24 };
const recipe = { id: 'oak-tree', generate: generateOak, extent, preserveSilhouette: true, importance: 0.8 } as const;
const options = { seed: 7, material: 'prop', detailPixels: 32 };
engine.archetypes.register(recipe);
extent.heightM = 1; // Changing the source object must not change the registered extent.
const oak = engine.archetypes.archetype(recipe.id, options);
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
assert.throws(() => engine.archetypes.register(recipe), /duplicate/);
assert.throws(() => engine.archetypes.archetype('missing', options), /Unknown/);
assert.throws(() => engine.archetypes.archetype(recipe.id, { ...options, detailPixels: 0 }), RangeError);
// A duplicate must leave the original intact. Rebinding is explicit and independent of the previous seed.
const rebound = engine.archetypes.archetype(recipe.id, { ...options, seed: 8 });
assert.deepEqual(rebound.lods[1]!.mesh, generateOak(8, 1));
assert.deepEqual(engine.archetypes.archetype(recipe.id, options), oak);
assert.deepEqual(instanceDistances(forms, 1200), [100, 250, 800]);
assert.throws(() => engine.archetypes.register({ ...recipe, id: ' ' }), /Empty/);
assert.throws(() => engine.archetypes.archetype(recipe.id, { ...options, seed: Infinity }), RangeError);
for (const bad of [NaN, Infinity, 0, -1]) {
  assert.throws(() => engine.archetypes.register({ ...recipe, id: 'bad', importance: bad }), RangeError);
  assert.throws(() => engine.archetypes.register({ ...recipe, id: 'bad', extent: { radiusM: bad, heightM: 2 } }), RangeError);
  assert.throws(() => engine.archetypes.register({ id: 'bad', extent, generate: generateOak, maxDistanceM: bad }), RangeError);
}
assert.throws(() => engine.archetypes.register({ ...recipe, id: 'bad', importance: Number.MAX_VALUE }), RangeError);
// JavaScript callers can bypass the discriminated union.
// @ts-expect-error A finite cutoff and preservation are mutually exclusive.
assert.throws(() => engine.archetypes.register({ ...recipe, id: 'bad', maxDistanceM: 900 }), /maxDistanceM/);
engine.archetypes.register({ ...recipe, id: 'bad', generate: (seed, detail) => ({ ...generateOak(seed, detail), count: Infinity }) });
assert.throws(() => engine.archetypes.archetype('bad', options), /mesh/);
engine.archetypes.register({ id: 'limited', extent, generate: generateOak, maxDistanceM: 900 });
assert.deepEqual(engine.archetypes.archetype('limited', options).lods.map(l => l.maxDistanceM), [500, 900]);
assert.throws(() => engine.archetypes.archetype('limited', { ...options, detailPixels: 16 }), RangeError);
// The reference projection is an option: the split is written at it and scales with it.
const at500 = engine.archetypes.archetype('limited', { ...options, referencePixelsPerRadian: 500 });
assert.equal(at500.referencePixelsPerRadian, 500);
assert.deepEqual(at500.lods.map(l => l.maxDistanceM), [250, 900]);
const at1000 = engine.archetypes.archetype('limited', options);
// The same ranges at every live projection, also where the cap on the last split is active (from 1400 px/rad here):
// the cap is a distance of the recipe, half way from the split at 1000 px/rad to the limit, not of the reference.
for (const projection of [200, 800, 1399, 1400, 1600, 3000, 1e6]) {
  const a = instanceDistances(at500.lods, projection, at500.referencePixelsPerRadian, undefined, at500.lastSplitCapM);
  const b = instanceDistances(at1000.lods, projection, at1000.referencePixelsPerRadian, undefined, at1000.lastSplitCapM);
  assert.equal(a.length, 2);
  assert.ok(Math.abs(a[0]! - b[0]!) < 1e-9, `at ${projection} px/rad: ${a[0]} is not ${b[0]}`);
  assert.equal(a[1], 900);
  assert.ok(Math.abs(b[0]! - Math.min(projection / 2, 700)) < 1e-9, `at ${projection} px/rad: ${b[0]}`);
}
assert.equal(at1000.lastSplitCapM, 700);
assert.equal(at500.lastSplitCapM, 700);
assert.equal(oak.lastSplitCapM, Infinity);
// A cap of one's own on a hand-written chain; one inside the written split, or not a number, is refused.
assert.deepEqual(instanceDistances(forms, 12000, 1200, undefined, 400), [160, 400, 800]);
assert.deepEqual(instanceDistances(forms, 600, 1200, undefined, 400), [50, 125, 800]);
assert.throws(() => instanceDistances(forms, 600, 1200, undefined, 0), RangeError);
assert.throws(() => instanceDistances(forms, 600, 1200, undefined, NaN), RangeError);
assert.throws(() => engine.archetypes.archetype('limited', { ...options, referencePixelsPerRadian: 0 }), RangeError);
engine.dispose();

// The streamed world takes the live projection from the frame's view, pixels per radian = 1 / pixelGrowth: the split
// written at 1000 px/rad (600 m) scales with it. The same projection, an orthographic view (no field of view) and a
// step without a view keep the ranges; the world's own before-frame hook hands the frame's view to `step`.
{
  const renderer = fakeRenderer();
  let invalidations = 0;
  renderer.invalidateShadows = () => void invalidations++;
  const world = new StreamedWorld({ renderer, config: FLAT_CONFIG, provider: new FailingProvider(), materials: { prop: {} as never }, archetypes: { oak } });
  const view = (pixelGrowth: number) => ({ pixelGrowth }) as View;
  const split = () => world.instanceRanges('oak')[0]!;
  const after = (v?: View) => {
    invalidations = 0;
    world.step(v);
    return invalidations;
  };
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
  world.step(); // The first step sets the scene up and invalidates on its own.
  near(split(), 600);
  assert.equal(after(), 0);
  assert.equal(after(view(1 / 800)), 1);
  near(split(), 480);
  assert.equal(after(view(1 / 800)), 0);
  assert.equal(after(view(0)), 0); // orthographic: skipped
  near(split(), 480);
  assert.equal(after(), 0);
  near(split(), 480);
  assert.equal(after(view(1 / 1600)), 1);
  near(split(), 960);
  assert.equal(world.instanceRanges('oak')[1], Infinity);
  assert.throws(() => world.instanceRanges('missing'), /Unknown/);
  const hooks = (renderer as unknown as { frameHooks: ((v: View) => void)[] }).frameHooks;
  assert.equal(hooks.length, 1);
  hooks[0]!(view(1 / 2000));
  near(split(), 1200);
  world.dispose();
  assert.equal(hooks.length, 0);
}
console.log('world registration: seeded oak, stable extent, importance, range and overrides passed');
