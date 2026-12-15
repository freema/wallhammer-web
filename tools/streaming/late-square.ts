import assert from 'node:assert/strict';
import type { NearSquare } from '../../packages/wallhammer-web/src/gen-core/near-squares.ts';
import { NearDetailStream, type NearDetailStreamOptions } from '../../packages/wallhammer-web/src/runtime/near-details.ts';

// Two neighbours are already drawn when a third square enters the view.
// One main-thread job starts per frame. Its result is incorporated after the gain decision.
function run(arrivalFadeS?: number, attribs: Record<string, number> = {i_arrival:5}) {
  let time = 1000;
  let wanted = [0, 1];
  let stride = 0;
  let upload: number[] = [];
  const options = {
    renderer: {
      device: {
        createInstances({ layout }: { layout: { stride: number } }) { stride = layout.stride; return {buffer:{}}; },
        createMesh: () => ({bytes:0}), deleteMesh() {}, deleteInstances() {},
        writeBuffer(_: unknown, data: Float32Array, count: number) { upload = [...data.slice(0,count)]; },
      },
      material: () => ({attribs}), addBefore() {}, remove() {},
    },
    material: {}, kinds: [{ mesh: {}, maxInstances: 8, fade: {reachM:64,band:0.6,softM:4}, bendM:0 }],
    groups: [{mask:1,kinds:[0],reachM:64}], offM:128, rise:1, arrivalFadeS, now: () => time,
    grid: {
      key: (s: NearSquare) => String(s.i),
      near: () => wanted.map(i => ({face:0,i,j:0})),
      distanceM: (_:unknown,s:NearSquare) => wanted.includes(s.i) ? 0 : 1000,
    },
    generate: ({i}: NearSquare) => ({
      anchor:[i,0,0], radiusM:1, start:Uint32Array.of(0,1), data:Float32Array.of(0,0,0,1,1,2,3,4,5,6,7,8),
    }),
  };
  const stream = new NearDetailStream(options as unknown as NearDetailStreamOptions);
  function step() {
    stream.frame({eye:[0,0,0],dir:[0,1,0],heightM:0,timeS:0,windDir:[1,0,0],windStrength:0});
    return stream.stats().drawn;
  }
  step();
  step();
  time = 2000;
  assert.equal(step(), 2);
  const previous = upload.slice();
  wanted = [0,1,2];
  const arriving = step();
  const current = upload.slice();
  time = 2500;
  assert.equal(step(), 3);
  wanted = [];
  assert.equal(step(), 0);
  wanted = [0,1];
  time = 3000;
  step();
  step();
  assert.equal(step(), 2);
  const returned = upload.slice();
  stream.dispose();
  return { stride, previous, current, arriving, returned };
}

export async function lateSquare() {
  const off = run(0);
  assert.deepEqual(run(), off);
  assert.deepEqual(run(0, {}), off);
  assert.throws(() => run(0.45, {}), /i_arrival/);
  assert.throws(() => run(0.45, { i_shape: 3, i_arrival: 3 }), /i_arrival/);
  assert.equal(off.stride, 48);
  assert.equal(off.arriving, 0, 'negative control must expose the group-wide drop');
  const on = run(0.45);
  console.log('resident neighbours before 2, during arrival: disabled', off.arriving, 'enabled total', on.arriving);
  assert.equal(on.arriving, 3, 'late square must keep both neighbours drawn');
  assert.equal(on.stride, 52);
  assert.deepEqual(on.current.slice(0, 26), on.previous);
  assert.equal(on.current[12], 1);
  assert.equal(on.current[25], 1);
  assert.equal(on.current[38], 2);
  assert.equal(on.returned[12], 3);
  return {ok:true,detail:'late square, stable neighbours, re-entry, zero duration and legacy layout'};
}
