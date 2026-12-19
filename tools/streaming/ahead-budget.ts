// Run the real planner and upload path. Device counters include a movable non-cell reservation.
import assert from 'node:assert/strict';
import type { MeshData } from '../../packages/wallhammer-web/src/base/data.ts';
import type { CellId } from '../../packages/wallhammer-web/src/gen-core/index.ts';
import { cellKey } from '../../packages/wallhammer-web/src/gen-core/index.ts';
import type { Material } from '../../packages/wallhammer-web/src/render/index.ts';
import { StreamedWorld } from '../../packages/wallhammer-web/src/runtime/streaming.ts';
import type { Ticket } from '../../packages/wallhammer-web/src/world/index.ts';
import { EMPTY, FLAT_CONFIG, fakeRenderer } from './fakes.ts';

const tile: MeshData = {
  layout: { stride: 4, attribs: [] }, vertices: new Float32Array(3), indices: new Uint16Array([0, 1, 2]), count: 3,
};
const bytes = 18;
const camera = (x: number): Ticket => ({ id: 'eye', kind: 'camera', center: [2048 + x * 4096, 0, 2048], base: 0 });
const route = (x: number): Ticket => ({ ...camera(x), id: 'path', kind: 'predict', preload: true, base: 0.2 });

export async function aheadBudget(screen: boolean) {
  const renderer = fakeRenderer();
  let allocated = 0, peak = 0, uploads = 0, reserve = 100, activity = 0;
  const device = renderer.device;
  Object.assign(device, {
    memory: () => ({ total: reserve + allocated }),
    deleteMesh: (mesh: { bytes: number }) => { allocated -= mesh.bytes; },
  });
  Object.assign(renderer, { createMesh(data: MeshData) {
    const n = data.vertices.byteLength + (data.indices?.byteLength ?? 0);
    allocated += n;
    peak = Math.max(peak, allocated + reserve);
    uploads++;
    return { bytes: n };
  } });
  const live = new Set<string>();
  const ceiling = reserve + 8 * bytes;
  const provider = { name: 'tile', blocking: false, request: async (cell: CellId) => ({
    content: { ...EMPTY(cell), meshes: [{ material: 'rock', mesh: tile }] }, bytes: null, origin: 'generated' as const,
  }) };
  const world = new StreamedWorld({
    renderer, provider, materials: { rock: {} as Material }, now: () => 0,
    config: {
      ...FLAT_CONFIG, rootRange: 0.3, leafLevel: 1, splitLevel: 0.1, prefetch: 0.15, hysteresis: 0,
      ...(screen ? { screenError: { errorPerEdge: 1 / 400, pixelsPerRadian: 100, maxErrorPx: 1 }, preloadBudgetBytes: 4096 } : {}),
    },
    uploadAhead: true, uploadAheadBudgetBytes: 3 * bytes, gpuCeilingBytes: ceiling,
    onActivity: () => { activity++; },
    onResident: c => { assert(!live.has(cellKey(c))); live.add(cellKey(c)); },
    onReleased: c => { assert(live.delete(cellKey(c))); },
  });
  const advance = async (x: number, path: number, retained = 0) => {
    world.setTickets([camera(x), route(path)]);
    for (let i = 0; i < 14; i++) {
      world.step();
      await Promise.resolve();
      if (live.size >= 6) {
        assert.equal(world.stats().holes, 0);
        for (const c of world.manager.drawn()) assert(live.has(cellKey(c)));
      }
    }
    assert(world.settled);
    // A previous viewer still covered by a prediction stays manager-owned until released.
    assert.equal(world.manager.ahead().length, 4 - retained);
    assert.equal(live.size, 6 + retained);
    assert.equal(world.stats().gpuBytes, (6 + retained) * bytes);
    assert.equal(world.manager.drawn().filter(c => c.level === 1).length, 4);
  };
  try {
    await advance(0, 8);
    assert(peak <= ceiling, 'predicted buffers exceeded the device ceiling');
    assert.equal(allocated, 8 * bytes);
    assert.equal(world.stats().aheadDeferred, 2);
    assert(world.preloaded);
    const idle = [activity, uploads];
    await advance(0, 8);
    assert.deepEqual([activity, uploads], idle, 'blocked ahead uploads spun while idle');
    // An additional live root must displace a speculative copy *before* allocation.
    world.setTickets([camera(0), route(8), { ...camera(-4), id: 'second', base: 0.29 }]);
    for (let i = 0; i < 8; ++i) {
      world.step();
      await Promise.resolve();
    }
    assert.equal(live.size, 7);
    assert.equal(world.stats().aheadGpuBytes, bytes);
    assert(peak <= ceiling, 'live upload overlapped an evictable ahead copy');
    await advance(0, 8);
    reserve += 2 * bytes;
    await advance(0, 8);
    assert.equal(allocated, 6 * bytes);
    assert.equal(world.stats().aheadGpuBytes, 0);
    reserve = 0;
    await advance(0, -8);
    assert.equal(world.stats().aheadGpuBytes, 3 * bytes);
    assert.equal(world.stats().aheadDeferred, 1);
    const before = uploads;
    await advance(-8, 0, 4);
    assert(live.has('7/1/-16/0'));
    assert.equal(uploads - before, 1, 'only the fourth child needed an upload');
    await advance(0, -8, 4);
    assert.equal(uploads - before, 1, 'retained cells were uploaded again');
    assert(live.has('7/1/0/0'));
    return { ok: true, detail: '6 live, 2 ahead, 0 under pressure, 3 after reversal, promotion and return' };
  } finally {
    world.dispose();
    assert.equal(allocated, 0);
    assert.equal(live.size, 0);
  }
}

// A cold base is shared by all speculative instances, released with the last, or adopted on first live use.
export async function aheadShared() {
  const renderer = fakeRenderer();
  let buffers = 0, bases = 0, baseBuilds = 0;
  Object.assign(renderer, {
    createMesh() { bases++; baseBuilds++; return { bytes }; },
    createInstances() { buffers++; return {}; },
  });
  Object.assign(renderer.device, {
    deleteMesh(m: { bytes: number }) { if (m.bytes) bases--; },
    shareMesh: () => ({ bytes: 0 }),
    deleteInstances() { buffers--; },
  });
  const provider = { name: 'instances', blocking: false, request: async (cell: CellId) => ({
    content: { ...EMPTY(cell), instances: cell.level && cell.x >= 16 ? [{
      archetype: 'pillar', data: { layout: tile.layout, data: new Float32Array(1) }, ids: new Uint32Array([1]),
    }] : [] }, bytes: null, origin: 'generated' as const,
  }) };
  const options = {
    renderer, provider, materials: { rock: {} as Material }, now: () => 0,
    config: { ...FLAT_CONFIG, rootRange: 0.3, leafLevel: 1, splitLevel: 0.1, prefetch: 0.15, hysteresis: 0 },
    archetypes: { pillar: { material: 'rock', lods: [{ mesh: tile, maxDistanceM: Infinity }] } },
    uploadAhead: true,
  };
  for (const bad of [-1, NaN, Infinity]) assert.throws(() => new StreamedWorld({ ...options, uploadAheadBudgetBytes: bad }), RangeError);
  for (const cap of [0, bytes + 8, undefined]) {
    const world = new StreamedWorld({ ...options, ...(cap === undefined ? {} : { uploadAheadBudgetBytes: cap }) });
    const run = async (...tickets: Ticket[]) => {
      world.setTickets(tickets);
      for (let i = 0; i < 10; i++) {
        world.step();
        await Promise.resolve();
      }
      assert(world.preloaded);
    };
    try {
      await run(camera(0), route(8));
      if (cap === undefined) {
        assert.equal(buffers, 4);
        assert.equal(world.stats().aheadGpuBytes, undefined);
        continue;
      }
      assert.equal(world.stats().aheadGpuBytes, cap);
      assert.equal(buffers, cap ? 2 : 0);
      assert.equal(bases, cap ? 1 : 0);
      await run(camera(0));
      assert.deepEqual([bases, buffers], [0, 0]);
      await run(camera(0), route(8));
      const before = baseBuilds;
      await run(camera(8));
      assert.equal(baseBuilds - before, cap ? 0 : 1);
      assert.equal(world.stats().aheadGpuBytes, 0);
      assert.deepEqual([bases, buffers], [1, 4]);
    } finally {
      world.dispose();
      assert.deepEqual([bases, buffers], [0, 0]);
    }
  }
  return { ok: true, detail: 'zero, bounded and legacy budgets, shared base disposal and adoption' };
}
