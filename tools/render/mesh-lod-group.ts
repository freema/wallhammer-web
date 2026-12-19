import assert from 'node:assert/strict';
import { AdaptiveLod } from '../../packages/wallhammer-web/src/core/adaptive-lod.ts';
import { MeshLayer, type Material } from '../../packages/wallhammer-web/src/render/renderer.ts';
import { MeshLodGroup } from '../../packages/wallhammer-web/src/render/mesh-lod-group.ts';
import { pass, type Result } from './result.ts';

export function meshLodGroup(): Result {
  let linked = false;
  function make(wait = false) {
    const material = {
      passes: ['color', 'shadow', 'data'],
      program: (p: string) => ({ isComplete: () => !wait || p !== 'data' || linked }),
    } as unknown as Material;
    return new MeshLayer({ material });
  }
  const parent = make(), a = make(), b = make(true);
  const mesh = {} as NonNullable<MeshLayer['mesh']>;
  const lod = new AdaptiveLod(60, 40);
  assert.throws(() => new MeshLodGroup(parent, [a], lod));
  parent.mesh = mesh;
  assert.throws(() => new MeshLodGroup(parent, [], lod));
  assert.throws(() => new MeshLodGroup(parent, [a, a], lod));
  assert.throws(() => new MeshLodGroup(parent, [parent], lod));
  const broken = make();
  broken.passes.delete('data');
  assert.throws(() => new MeshLodGroup(parent, [a, broken], lod));
  assert(a.passes.has('color'));
  const group = new MeshLodGroup(parent, [a, b], lod);
  function frame(expect: boolean, height = 800, fov = Math.PI / 2) {
    assert.equal(group.update({ radiusM: 1, distanceM: 10, viewportHeightPx: height, fovYRad: fov }), expect);
    for (const p of ['color', 'data'] as const) {
      assert.equal(parent.passes.has(p), !expect);
      assert.equal(a.passes.has(p), expect);
      assert.equal(b.passes.has(p), expect);
    }
    assert(parent.passes.has('shadow') && !a.passes.has('shadow') && !b.passes.has('shadow'));
  }
  a.mesh = mesh;
  frame(false);
  assert(lod.wantsDetail && group.readyCount === 1 && group.pendingPrograms === 0);
  b.mesh = mesh;
  frame(false);
  assert.equal(group.pendingPrograms, 1);
  frame(false, 300);
  linked = true;
  frame(false, 500);
  assert.equal(group.readyCount, 2);
  frame(true);
  frame(true, 500);
  b.mesh = null;
  frame(false, 500);
  b.mesh = mesh;
  frame(true, 500);
  frame(false, 500, Math.PI * 0.75);
  frame(true);
  assert.equal(group.pendingPrograms, 0);
  // A refused view (degrees for radians) throws before the group changes: counts and pass masks stay.
  b.mesh = null;
  assert.throws(() => group.update({ radiusM: 1, distanceM: 10, viewportHeightPx: 800, fovYRad: 50 }), RangeError);
  assert.equal(group.readyCount, 2);
  assert(a.passes.has('color') && b.passes.has('color') && !parent.passes.has('color'));
  b.mesh = mesh;
  frame(true);
  return pass('late mesh and data program, reversal, eviction, projection changes and one stable shadow caster and a refused view that changes nothing');
}
