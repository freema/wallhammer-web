// The CPU copies of uploaded cells given up (`StreamingConfig.releaseUploaded`): the same view and budget with and
// without the option through the real planner and upload path. What the world holds is counted here from the
// contents themselves, not read from the manager's own sums.
import assert from 'node:assert/strict';
import type { MeshData } from '../../packages/wallhammer-web/src/base/data.ts';
import { cellContentBytes, cellKey } from '../../packages/wallhammer-web/src/gen-core/index.ts';
import type { CellContent, CellId } from '../../packages/wallhammer-web/src/gen-core/index.ts';
import type { Material } from '../../packages/wallhammer-web/src/render/index.ts';
import { StreamedWorld } from '../../packages/wallhammer-web/src/runtime/streaming.ts';
import type { StreamingConfig, Ticket } from '../../packages/wallhammer-web/src/world/index.ts';
import { EMPTY, FLAT_CONFIG, fakeRenderer } from './fakes.ts';

/** A cell of 1,000 bytes as a worker hands it over: one buffer, the mesh and one instance as views into it. */
const CELL = 1000;
const KEPT = 20;
function tile(cell: CellId): CellContent {
  const buffer = new ArrayBuffer(CELL);
  const mesh: MeshData = { layout: { stride: 4, attribs: [] }, vertices: new Float32Array(buffer, 0, 245), indices: null, count: 245 };
  const data = new Float32Array(buffer, 980, 4).fill(cell.level + 1);
  return { ...EMPTY(cell), meshes: [{ material: 'rock', mesh }], instances: [{ archetype: 'post', data: { layout: { stride: 16, attribs: [] }, data }, ids: new Uint32Array(buffer, 996, 1).fill(7) }] };
}
const POST: MeshData = { layout: { stride: 4, attribs: [] }, vertices: new Float32Array(0), indices: null, count: 0 };
const eye = (x: number): Ticket => ({ id: 'eye', kind: 'camera', center: [x, 0, 2048], base: 0 });

/** Bytes a content keeps alive: whole buffers, each once, whatever part of them its views show. */
function heldBytes(c: CellContent): number {
  const buffers = new Set<ArrayBufferLike>();
  for (const m of c.meshes) buffers.add(m.mesh.vertices.buffer);
  for (const i of c.instances) buffers.add(i.data.data.buffer).add(i.ids.buffer);
  return [...buffers].reduce((n, b) => n + b.byteLength, 0);
}

interface Rig {
  world: StreamedWorld;
  requests: Map<string, number>;
  residents: Map<string, CellContent>;
  gpu: () => number;
  /** Bytes something else than the cells takes on the GPU. */
  reserve: (bytes: number) => void;
  /** Bytes of the buffers the world still refers to: of all cells, and of those on the GPU. */
  cpu: () => number;
  copies: () => number;
  run: (...tickets: Ticket[]) => Promise<void>;
}

function rig(config: Partial<StreamingConfig>, o: { retain?: boolean; gpuCeilingBytes?: number } = {}): Rig {
  const renderer = fakeRenderer();
  let gpu = 0;
  let other = 0;
  Object.assign(renderer.device, { retainUploads: o.retain ?? false, memory: () => ({ total: gpu + other }), deleteMesh: (m: { bytes: number }) => void (gpu -= m.bytes), shareMesh: () => ({ bytes: 0 }), deleteInstances: (i: { bytes: number }) => void (gpu -= i.bytes) });
  Object.assign(renderer, {
    createMesh: (m: MeshData) => {
      gpu += m.vertices.byteLength;
      return { bytes: m.vertices.byteLength };
    },
    createInstances: (d: { data: Float32Array }) => {
      gpu += d.data.byteLength;
      return { bytes: d.data.byteLength };
    },
  });
  const requests = new Map<string, number>();
  const residents = new Map<string, CellContent>();
  const world = new StreamedWorld({
    renderer,
    materials: { rock: {} as Material },
    archetypes: { post: { material: 'rock', lods: [{ mesh: POST, maxDistanceM: Infinity }] } },
    now: () => 0,
    provider: {
      name: 'tiles',
      blocking: false,
      request: async (cell: CellId) => {
        const k = cellKey(cell);
        requests.set(k, (requests.get(k) ?? 0) + 1);
        return { content: tile(cell), bytes: null, origin: 'generated' as const };
      },
    },
    config: { ...FLAT_CONFIG, leafLevel: 6, rootRange: 0.6, prefetch: 0, hysteresis: 0, maxInFlight: 64, screenError: { errorPerEdge: 1 / 100, pixelsPerRadian: 200, maxErrorPx: 1 }, ...config },
    ...(o.gpuCeilingBytes === undefined ? {} : { gpuCeilingBytes: o.gpuCeilingBytes }),
    onResident: (c, _m, content) => {
      assert(cellContentBytes(content) === CELL, 'a listener was handed content without its data');
      residents.set(cellKey(c), content);
    },
    onReleased: (c) => void residents.delete(cellKey(c)),
  });
  const kept = (world as unknown as { cpu: Map<string, CellContent> }).cpu;
  return {
    world,
    requests,
    residents,
    gpu: () => gpu,
    reserve: (bytes) => void (other = bytes),
    copies: () => [...kept].reduce((n, [k, c]) => n + (residents.has(k) ? heldBytes(c) : 0), 0),
    cpu: () => [...kept.values()].reduce((n, c) => n + heldBytes(c), 0),
    run: async (...tickets) => {
      world.setTickets(tickets);
      for (let i = 0; i < 60; i++) {
        world.step();
        await Promise.resolve();
        await Promise.resolve();
      }
      assert(world.settled, 'the view did not settle');
      assert.equal(world.stats().holes, 0);
    },
  };
}

/** The same budget: more cells and more detail with the option, and what is really held stays within it. */
async function releaseBudget() {
  const budget = 400 * CELL;
  const [plain, free] = [rig({ memoryBudgetBytes: budget }), rig({ memoryBudgetBytes: budget, releaseUploaded: true })];
  for (const r of [plain, free]) await r.run(eye(2048));
  const [a, b] = [plain.world.stats(), free.world.stats()];
  assert.equal(plain.copies(), plain.residents.size * CELL, 'without the option every cell on the GPU keeps its CPU data');
  assert.equal(free.copies(), free.residents.size * KEPT, 'more than the instances was kept after the upload');
  // What is left on the CPU are cells loaded for a finer plan that did not fit; they are counted.
  for (const [r, s] of [[plain, a], [free, b]] as const) assert.equal(s.cpuBytes, r.cpu());
  assert.equal(b.gpuBytes, free.gpu());
  for (const r of [plain, free]) assert(r.cpu() + r.gpu() <= budget, `${r.cpu() + r.gpu()} bytes held, budget ${budget}`);
  assert(a.detail < 1, 'the budget does not bind: the case compares nothing');
  assert(b.detail > a.detail && b.wanted >= 1.4 * a.wanted, `detail ${a.detail} -> ${b.detail}, cells ${a.wanted} -> ${b.wanted}`);
  for (const r of [plain, free]) r.world.dispose();
  return { ok: true, detail: `one budget of ${budget / CELL} cells' bytes: ${a.wanted} -> ${b.wanted} cells, detail ${a.detail.toFixed(2)} -> ${b.detail.toFixed(2)}, held ${a.cpuBytes + a.gpuBytes} -> ${b.cpuBytes + b.gpuBytes} bytes` };
}

/** Leaving and coming back: requested again with the option, taken from the CPU without it. A view at rest asks nothing. */
async function releaseReturn() {
  const counts: number[] = [];
  for (const releaseUploaded of [false, true]) {
    const r = rig({ releaseUploaded });
    await r.run(eye(2048));
    const first = [...r.requests.values()].reduce((n, v) => n + v, 0);
    await r.run(eye(2048));
    assert.equal([...r.requests.values()].reduce((n, v) => n + v, 0), first, 'a view at rest requested cells again');
    const near = [...r.residents.keys()];
    await r.run(eye(2048 + 40 * 4096));
    await r.run(eye(2048));
    assert.deepEqual([...r.residents.keys()].sort(), near.sort(), 'the view did not come back whole');
    counts.push(near.filter((k) => r.requests.get(k)! > 1).length);
    if (releaseUploaded) assert.equal(counts[1], near.length);
    r.world.dispose();
    assert.equal(r.gpu(), 0);
    assert.equal(r.residents.size, 0);
  }
  assert.equal(counts[0], 0);
  return { ok: true, detail: `cells requested again after coming back: ${counts[0]} without, ${counts[1]} with the option` };
}

/** New content of a drawn cell, a lost context and a GPU ceiling: the cover returns, and no copy is left behind. */
async function releaseRefreshLoss() {
  const r = rig({ releaseUploaded: true });
  await r.run(eye(2048));
  const keys = [...r.residents.keys()].sort();
  const leaf = r.world.manager.drawn()[0]!;
  const before = r.residents.get(cellKey(leaf));
  r.world.refresh([leaf]);
  await r.run(eye(2048));
  assert.notEqual(r.residents.get(cellKey(leaf)), before, 'the refreshed content did not arrive');
  assert.equal(r.copies(), r.residents.size * KEPT, 'the swap kept the meshes');
  r.world.reupload();
  assert.equal(r.residents.size, 0);
  await r.run(eye(2048));
  assert.deepEqual([...r.residents.keys()].sort(), keys, 'the cover is not whole after a lost context');
  assert.equal(r.copies(), r.residents.size * KEPT);
  // A follower added late (`streamSolids`) still finds the instances of every cell.
  let late = 0;
  r.world.forEachResident((c, content) => {
    assert.equal(content.meshes.length, 0);
    assert.equal(content.instances[0]!.data.data[3], c.level + 1);
    assert.equal(content.instances[0]!.ids[0], 7);
    late++;
  });
  assert.equal(late, r.residents.size);
  r.world.dispose();

  const ceiling = 300 * CELL;
  const c = rig({ releaseUploaded: true }, { gpuCeilingBytes: ceiling });
  await c.run(eye(2048));
  const full = c.gpu();
  // Something else takes GPU memory: cells leave, the view settles coarser and nothing is asked for over and over.
  c.reserve(180 * CELL);
  await c.run(eye(2048));
  assert(c.gpu() < full && c.gpu() + 180 * CELL <= ceiling, `${full} -> ${c.gpu()} bytes beside 180 cells' worth`);
  const asked = [...c.requests.values()].reduce((n, v) => n + v, 0);
  await c.run(eye(2048));
  assert.equal([...c.requests.values()].reduce((n, v) => n + v, 0), asked, 'cells the ceiling released were requested over and over');
  c.world.dispose();

  // A device that keeps its uploads holds the arrays anyway: the option stays off and the sums stay true.
  const k = rig({ releaseUploaded: true }, { retain: true });
  await k.run(eye(2048));
  assert.equal(k.copies(), k.residents.size * CELL);
  assert.equal(k.world.stats().cpuBytes, k.cpu());
  k.world.dispose();
  return { ok: true, detail: `${keys.length} cells back after a lost context, a refresh swapped, a ceiling held without repeated jobs, off with kept uploads` };
}

export const RELEASE_CASES: [string, () => Promise<{ ok: boolean; detail: string }>, number][] = [
  ['release-uploaded-budget', releaseBudget, 30_000],
  ['release-uploaded-return', releaseReturn, 30_000],
  ['release-uploaded-refresh-loss', releaseRefreshLoss, 30_000],
];
