import assert from 'node:assert/strict';
import { AdaptiveLod, selectLodCover } from '../../packages/wallhammer-web/src/core/adaptive-lod.ts';

import { streamingProjectionScale } from '../../packages/wallhammer-web/src/world/streaming-projection.ts';

assert.equal(streamingProjectionScale({ viewportHeightPx: 100, fovYRad: Math.PI / 2, minSplitEdges: 20, maxErrorPx: 4, errorPerEdge: 0.25 }), 320);
assert.ok(Math.abs(streamingProjectionScale({ viewportHeightPx: 1000, fovYRad: Math.PI / 2, minSplitEdges: 20, maxErrorPx: 4, errorPerEdge: 0.25 }) - 500) < 1e-8);
const group = new AdaptiveLod(100, 80);
const view = (height: number, ready: boolean, fov = Math.PI / 2) => group.update({ radiusM: 1, distanceM: 10, viewportHeightPx: height, fovYRad: fov, childrenReady: ready });
assert.equal(view(900, true), false);
assert.equal(view(1100, false), false);
assert.equal(group.wantsDetail, true);
assert.equal(view(1100, true), true);
assert.equal(view(900, true), true);
assert.equal(view(900, false), false);
assert.equal(view(900, true), true);
assert.equal(view(700, true), false);
assert.equal(view(700, true, Math.PI / 4), true);
assert.equal(view(700, false), false);
assert.equal(group.wantsDetail, false);
assert.equal(selectLodCover(false, false, true), 'children');
assert.equal(selectLodCover(true, false, false), 'missing');
assert.equal(selectLodCover(true, true, false), 'parent');
assert.throws(() => new AdaptiveLod(8, 10), RangeError);
// An invalid view is refused: degrees for the field of view, a viewport that is not a number. Height 0 keeps the level.
assert.throws(() => view(900, true, 50), /fovYRad/);
assert.throws(() => view(900, true, 0), RangeError);
assert.throws(() => view(NaN, true), /viewportHeightPx/);
assert.throws(() => view(-1, true), RangeError);
assert.equal(group.wantsDetail, false);
assert.equal(view(0, true), false);
// A stationary group gains a final child, reverses and loses a child again.
const ready = [true, true, false, true];
const grove = new AdaptiveLod(100, 80);
const drawFine = (height: number) => grove.update({ radiusM: 1, distanceM: 10, viewportHeightPx: height, fovYRad: Math.PI / 2, childrenReady: ready.every(Boolean) });
assert.equal(drawFine(1100), false);
assert.equal(grove.wantsDetail, true);
ready[2] = true;
assert.equal(drawFine(1100), true);
assert.equal(drawFine(900), true);
ready[3] = false;
assert.equal(drawFine(900), false);
assert.equal(drawFine(700), false);
ready[3] = true;
assert.equal(drawFine(900), false);
assert.equal(selectLodCover(false, true, true), 'parent');
assert.equal(selectLodCover(true, false, true), 'children');
console.log('adaptive LOD: projection, hysteresis, readiness, eviction, reverse cover and refused views passed');
