import assert from 'node:assert/strict';
import { WorkerPool } from '../../packages/wallhammer-web/src/platform/worker.ts';
import { hashInts, unit } from '../../packages/wallhammer-web/src/gen-core/hash.ts';
import { nearCount, NEAR_FLOATS } from '../../packages/wallhammer-web/src/gen-core/near-scatter.ts';
import type { InstanceData } from '../../packages/wallhammer-web/src/base/data.ts';
import type { NearSquare } from '../../packages/wallhammer-web/src/gen-core/near-squares.ts';
import { NearDetailStream, type NearDetailReply, type NearDetailStreamOptions } from '../../packages/wallhammer-web/src/runtime/near-details.ts';

export async function nearDetailArrival(): Promise<{ok:boolean;detail:string}> {
  const requests: {id:number; finish: (r:NearDetailReply)=>void; fail:()=>void}[] = [];
  const cancelled: number[] = [];
  let redraws = 0;
  const orders = [1, .9, .7, .3, .15, .02];
  const standard = new Float32Array(orders.length * NEAR_FLOATS);
  const extended = new Float32Array(orders.length * (NEAR_FLOATS+1));
  orders.forEach((v,i) => {
    standard[i*NEAR_FLOATS+3] = extended[i*(NEAR_FLOATS+1)+3] = v;
    extended[i*(NEAR_FLOATS+1)+NEAR_FLOATS] = 123.5;
  });
  const fade = {reachM:64,band:0.6,softM:4};
  for (let dist=0; dist<80; dist++) for (let from=0; from<orders.length; from++) {
    assert.equal(nearCount(extended,from,orders.length,fade,.9,dist,NEAR_FLOATS+1),
      nearCount(standard,from,orders.length,fade,.9,dist));
  }
  let want = [0,1,2,3], upload = new Float32Array(0), stride = 0;
  let time = 0;
  const renderer = {
    device: {
      createInstances({layout}: InstanceData) { stride = layout.stride; return {buffer:{}}; },
      createMesh: () => ({bytes:0}), deleteMesh() {}, deleteInstances() {},
      writeBuffer(_:unknown, data:Float32Array, count:number) { upload = data.slice(0,count); },
    },
    material: () => ({attribs:{i_arrival:5}}), addBefore() {}, remove() {},
  };
  const options = {
    renderer, now: () => time, material:{}, kinds:[{mesh:{},maxInstances:8,fade:{reachM:64,band:0.6,softM:4},bendM:0}],
    groups:[{mask:1,kinds:[0],reachM:64}], offM:128, arrivalFadeS:0.5,
    inFlight:2, invalidate:()=>redraws++,
    grid:{
      key:(s:NearSquare)=>String(s.i),
      near:()=>want.map(i=>({face:0,i,j:0})),
      distanceM:(_:unknown,s:NearSquare)=>want.includes(s.i)?0:1000,
    },
    pool:{
      run({i}:{i:number}) {
        const promise=new Promise<NearDetailReply>((finish,fail)=>requests.push({id:i,finish,fail}));
        return {promise,cancel(){ cancelled.push(i); }};
      },
    },
  };
  const stream = new NearDetailStream(options as unknown as NearDetailStreamOptions);
  const frame = () => stream.frame({eye:[0,0,0],dir:[0,1,0],heightM:0,timeS:0,windDir:[1,0,0],windStrength:0});
  async function arrive(index:number):Promise<void> {
    const r = requests[index]!;
    r.finish({anchor:[r.id,0,0],radiusM:1,start:Uint32Array.of(0,1),data:Float32Array.of(0,0,0,1,1,2,3,4,5,6,7,8)});
    await Promise.resolve();
  }
  frame();
  assert.equal(stride,52);
  assert.deepEqual(requests.map(r=>r.id),[0,1]);
  await arrive(0);
  assert.equal(requests.length,2);
  frame();
  assert.deepEqual(requests.map(r=>r.id),[0,1,2]);
  assert.deepEqual([...upload.slice(0,12)],[0,0,0,1,1,2,3,4,5,6,7,8]);
  const firstBirth=upload[12]!;
  assert.equal(firstBirth,0);
  assert.equal(stream.stats().gains[0],1);
  await arrive(1);
  requests[2]!.fail();
  await Promise.resolve();
  frame();
  assert.equal(requests.length,4);
  await arrive(3);
  frame();
  assert.equal(stream.stats().drawn,3);
  assert.equal(stream.stats().failed,1);
  assert.equal(stream.settled(),false);
  const before = redraws;
  time = 250;
  frame();
  assert.equal(redraws,before+1, 'stationary view still needs a frame while fading');
  time = 500;
  frame();
  assert.equal(redraws,before+1, 'redraws stop when settled');
  assert.equal(stream.settled(),true);
  assert.equal(upload[12],firstBirth);
  assert.equal(upload[13],1);
  assert.equal(upload[26],3);
  want=[4,5,6,7];
  frame();
  want=[8,9,10,11];
  frame();
  assert.deepEqual(cancelled,[4,5]);
  assert.deepEqual(requests.slice(-2).map(r=>r.id),[8,9]);
  const total=requests.length;
  await arrive(total-4);
  assert.equal(requests.length,total);
  stream.dispose();
  assert.deepEqual(cancelled,[4,5,8,9]);
  await arrive(total-1);
  assert.equal(requests.length,total);
  // Real pool and threads. No await between departure and return: the first reply cannot have been handled.
  const url = new URL('./near-square-worker.ts', import.meta.url);
  const pool = new WorkerPool(url, 2);
  let active = true;
  const job = (s: NearSquare) => ({ i: s.i, seed: 37 });
  let wake: (() => void) | undefined;
  const nextReply = () => new Promise<void>(resolve => { wake = resolve; });
  const live = new NearDetailStream({ ...options, job, pool, inFlight: 1, invalidate: () => wake?.(),
    refillBetweenFrames: () => active } as unknown as NearDetailStreamOptions);
  const pose: Parameters<NearDetailStream['frame']>[0] = {
    eye: [0,0,0], dir: [0,1,0], heightM: 0, timeS: 0, windDir: [1,0,0], windStrength: 0,
  };
  const step = (...ids: number[]) => { want = ids; live.frame(pose); };
  try {
    step(2, 3);
    assert.equal(pool.busy, 1);
    step();
    step(2, 4);
    assert.equal(pool.busy, 1, 'a discarded but posted job still occupies its slot');
    assert.equal(live.stats().jobs, 1);
    await nextReply();
    assert.equal(live.stats().squares, 0, 'late reply cannot fill a new entry at the same key');
    assert.equal(live.stats().jobs, 2, 'latest view refills the released slot without a frame');
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
    try {
      Object.defineProperty(globalThis, 'document', { configurable: true, value: { hidden: true } });
      await nextReply();
      assert.equal(live.stats().jobs, 2, 'a hidden page must not refill');
    } finally {
      if (previous) Object.defineProperty(globalThis, 'document', previous);
      else Reflect.deleteProperty(globalThis, 'document');
    }
    active = false;
    step(2, 4);
    assert.equal(live.stats().jobs, 2, 'a host may also pause while visible');
    active = true;
    step(2, 4);
    assert.equal(live.stats().jobs, 3, 'visible frame resumes work');
    await nextReply();
    step(2, 4);
    assert.equal(live.stats().squares, 2);
    assert.equal(live.stats().failed, 0);
    assert.equal(upload[4], Math.fround(unit(hashInts(37, 2))));
    assert.equal(upload[13 + 4], Math.fround(unit(hashInts(37, 4))));
    step(5, 6);
    live.dispose();
    await pool.broadcast(null);
    assert.equal(live.stats().jobs, 4, 'no refill after disposal');
  } finally {
    pool.dispose();
  }

  const single = new WorkerPool(url, 1);
  const queued = new NearDetailStream({ ...options, job, pool: single } as unknown as NearDetailStreamOptions);
  try {
    want = [7, 8];
    queued.frame(pose);
    assert.equal(single.queued, 1);
    want = [];
    queued.frame(pose);
    assert.equal(single.queued, 0);
    await single.broadcast(null);
    assert.equal(single.timing.jobs, 1, 'the stale queued square never reached the worker');
    assert.equal(queued.stats().squares, 0);
  } finally {
    queued.dispose();
    single.dispose();
  }
  return {ok:true,detail:'arrival, posted and queued cancellation, same-key return, refill, pause and disposal'};
}
