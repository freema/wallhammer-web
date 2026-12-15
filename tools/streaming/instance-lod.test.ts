import assert from 'node:assert/strict';
import { instanceDistances } from '../../packages/wallhammer-web/src/runtime/instance-lod.ts';

const forms = [100, 250, 800].map(maxDistance => ({ maxDistance }));
assert.deepEqual(instanceDistances(forms, 600), [100, 250, 800]);
assert.deepEqual(instanceDistances(forms, 600, 1200), [50, 125, 800]);
assert.deepEqual(instanceDistances(forms, 2400, 1200), [200, 500, 800]);
assert.deepEqual(instanceDistances(forms, 12000, 1200), [210, 525, 800]);
assert.deepEqual(instanceDistances(forms, 600, 1200, 1), [800]);
assert.throws(() => instanceDistances(forms, 600, 1200, 3), RangeError);
console.log('instance levels: distance, projection, cap and manual override passed');
