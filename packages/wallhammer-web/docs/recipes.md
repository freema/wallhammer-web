# Recipes

Short samples for common extensions of the engine. Each says where the code belongs. The TypeScript samples are type-checked, except the two marked as fragments of other files; GLSL inside them is compiled only in a browser (`shader-check` in [Tools](tools.md)). After any of them, run the checks in [Tools](tools.md). Building a game with the engine is the [Cookbook](cookbook.md).

## Add a layer

Most layers are a `MeshLayer` or an `InstancedLayer` ([Rendering](rendering.md#layers)). Write your own `Layer` when the draw needs logic: several meshes, a uniform per draw, a pass-specific mesh.

Where: the app or example that needs it. A generic layer may go into `render` (no use-case words).

<!-- check: wrap -->
```ts
import type { MeshData } from 'wallhammer-web/base';
import type { Mesh } from 'wallhammer-web/gpu';
import { SHADOW_MAP_UNIT } from 'wallhammer-web/render';
import type { DrawContext, Layer, Material, Renderer } from 'wallhammer-web/render';
declare const renderer: Renderer;
declare const material: Material; // its programs declare u_brightness
declare const shapes: MeshData[];

/** Draws each mesh with its own brightness. */
class StripLayer implements Layer {
  readonly meshes: Mesh[]; // the layer's own: delete them with device.deleteMesh when it goes
  readonly material: Material;
  constructor(r: Renderer, m: Material, data: readonly MeshData[]) {
    this.material = m;
    this.meshes = data.map((d) => r.createMesh(d, m));
  }
  draw(ctx: DrawContext): void {
    const p = this.material.program(ctx.pass);
    if (!p) return; // a pass this material does not draw in
    const state = this.material.state[ctx.pass];
    if (state) ctx.device.setState(state);
    ctx.device.use(p);
    // As MeshLayer does: depth programs need the light matrix, the others the shadow map's unit.
    if (ctx.pass === 'shadow') p.mat4('u_lightRender', ctx.lightRender);
    else p.int('u_shadowMap', SHADOW_MAP_UNIT);
    this.meshes.forEach((mesh, i) => {
      p.float('u_brightness', 0.5 + 0.1 * i);
      ctx.device.draw(mesh);
      ctx.count(mesh.triangles);
    });
  }
}
renderer.add(new StripLayer(renderer, material, shapes));
```

- Return early for passes you do not draw in.
- If the layer culls, implement `cull`. It runs when the shadow map is fitted again, and also for a view change while a map is kept and for updates of dynamic shadows.
- After changing what the layer draws, ask for a frame with `engine.invalidate()`. When static shadow casters changed, also call `renderer.invalidateShadows()`.

## Add a material

A material is a `MaterialDesc`. Instanced or displaced geometry needs its own shadow program, because `'depth'` only transforms `a_pos`.

Where: next to the generator whose layout it draws (content module or app).

```ts
import type { MaterialDesc, VertexLayout } from 'wallhammer-web/base';
import { DEPTH_FS } from 'wallhammer-web/render';

/** One instance, 5 floats (20 bytes): base x, y, z, a height, and a radius for culling. */
export const POST_INSTANCE: VertexLayout = {
  stride: 20, // bytes
  attribs: [{ name: 'i_base', size: 4, type: 'f32', offset: 0 }, { name: 'i_radius', size: 1, type: 'f32', offset: 16 }], // byte offsets
};
export const POST_ATTRIBS = { a_pos: 0, a_normal: 1, i_base: 2, i_radius: 3 } as const;

const PLACE = `vec3 placed(vec3 p) { return i_base.xyz + vec3(p.x, p.y * i_base.w, p.z); }`;

export const POST_MATERIAL: MaterialDesc = {
  name: 'post',
  attribs: POST_ATTRIBS,
  passes: {
    shadow: {
      vs: `#include <header>
uniform mat4 u_lightRender;
in vec3 a_pos;
in vec4 i_base;
${PLACE}
void main() { gl_Position = u_lightRender * vec4(placed(a_pos), 1.0); }`,
      fs: DEPTH_FS,
    },
    color: {
      vs: `#include <header>
in vec3 a_pos;
in vec3 a_normal;
in vec4 i_base;
out vec3 v_world;
out vec3 v_normal;
${PLACE}
void main() {
  v_world = placed(a_pos);
  v_normal = normalize(vec3(a_normal.x, a_normal.y / i_base.w, a_normal.z)); // y is scaled by the height
  gl_Position = u_viewProj * vec4(v_world, 1.0);
}`,
      fs: `#include <header>
#include <noise>
#include <lighting>
uniform vec3 u_albedo;
in vec3 v_world;
in vec3 v_normal;
out vec4 o_color;
void main() {
  vec3 n = normalize(v_normal);
  vec3 c = toDisplay(u_albedo * lightOn(n, sunVisibility(v_world, n, 1.0), 1.0));
  o_color = vec4(applyFog(c, v_world), 1.0);
}`,
    },
  },
};
```

Draw it with an `InstancedLayer`. Give the layer `uniforms: { u_albedo: { vec3: [0.6, 0.4, 0.2] } }` and, for culling, `bounds: { position: 0, radius: 4, height: 3 }`: these three are **float offsets** into a record (x at float 0, the radius at float 4, the height at float 3), not sizes in metres.

## Draw moving copies with instance sets

For things the app moves itself (parts posed by its own code, props that spin or swing), use an `InstanceSet` and an `InstanceSetLayer` ([Rendering](rendering.md#instance-sets)). A set is one mesh and up to `capacity` records; each record is a 3 × 4 matrix ([Concepts](concepts.md#3--4-matrices)) and four free numbers (`i_extra`, default 1, 1, 1, 0). One instanced draw per visible set and pass, no culling.

Where: the app or example. The material is the app's; it only adds the instance attributes:

- `instanceSetAttribs(first)` in its `attribs` takes four attribute locations in a row from `first`: give the first of four unused ones, usually one above the mesh's highest.
- `INSTANCE_SET_GLSL` in the vertex shader of every pass it draws, the shadow pass too. It declares the attributes and gives `instancePoint(p)` and `instanceNormal(n)`.

In the material above, the shadow vertex shader then ends in `u_lightRender * vec4(instancePoint(a_pos), 1.0)`, and the colour pass takes `v_world = instancePoint(a_pos)`, `v_normal = instanceNormal(a_normal)` and may read `i_extra`.

Then: `const set = instanceSet(mesh, capacity, { name?, castShadow?, visible? })`, `layer = new InstanceSetLayer(renderer, { material })`, `layer.add(set)`, `renderer.add(layer)`. Each frame or tick write the records with `writeInstance(set, i, m, a, b, c, d)` from one reused 12-number matrix, set `set.count` and `set.dirty = true`; the layer uploads at the start of the next frame. A worked loop: [Vehicles and people on schedules](cookbook.md#vehicles-and-people-on-schedules).

- `pushInstance(set, m, …)` appends: it returns the record's index, grows `count` and sets `dirty`, or returns −1 and changes nothing when the set is full.
- Keep sets few: each visible set is a draw call per pass.
- A set may be added to several layers of one renderer (another material for an outline); its records are uploaded once.
- `castShadow: false` keeps a set out of the shadow pass.
- The layer does not cull. For many still copies over a large area use `InstancedLayer` or `InstanceCellLayer`.

## Add an environment slot

Where: the content module or app that uses the value. Slots are fixed when the engine is created.

```ts
import type { EnvSlot } from 'wallhammer-web/base';
import type { Engine } from 'wallhammer-web/runtime';

export interface HazeParams {
  strength: number; // 0–1
}

/** `u_haze.x`: haze 0–1 that grows with fog and at low sun. */
export function hazeSlot(params: Partial<HazeParams> = {}): EnvSlot<HazeParams, number> {
  return {
    name: 'haze',
    params: { strength: 1, ...params },
    fields: [{ member: 'u_haze', order: 110, lanes: 'x', doc: 'x haze 0–1' }],
    compute: (env, p) => Math.min(1, p.strength * (env.fog + Math.max(0, 10 - env.sunElevationDeg) / 30)),
    lanes: (v) => [v], // one number per lane named in `fields`
    glsl: `float hazeAmount() { return u_haze.x; }`,
  };
}

/** `slot` must be the very object given to createEngine: the value is looked up by identity. */
export function readHaze(engine: Engine, slot: EnvSlot<HazeParams, number>): number {
  return engine.link.value(slot) ?? 0;
}
```

Register it: `const haze = hazeSlot(); createEngine({ …, slots: [haze] })`, and pass the same `haze` to `readHaze`. Shaders then read `u_haze` directly, or `#include <haze>` for `hazeAmount()`.

- `order` places the member within its region of the frame block; equal orders are sorted by member name. The core members use 10 to 90 and the optional built-in slots (sky, atmosphere, cloud shadows) orders from 1000; the minimal example's glow slot uses 100. A member declared twice, or a lane filled twice, throws.
- To fill a free lane of an engine member instead, name it and leave out `order`: `member: 'u_wind', lanes: 'z'` (free unless `swaySlot()` is registered, which takes `zw`). Return as many numbers as lanes.
- If the value changes shadows, add `shadowKey`. The rules: [Environment](environment.md).

## Add a generator

Where: `gen-mesh` or `gen-tex` if it is generic and names no use case; `gen-arch`, `gen-ground` or `gen-vegetation` if it is content; the app otherwise ([Rules for a new generator](generators.md#rules-for-a-new-generator)).

```ts
import type { InstanceData, VertexLayout } from 'wallhammer-web/base';
import { hashInts, unit } from 'wallhammer-web/gen-core';
import type { HeightField } from 'wallhammer-web/gen-core';

export const MARKER_LAYOUT: VertexLayout = { stride: 16, attribs: [{ name: 'i_base', size: 4, type: 'f32', offset: 0 }] };

/**
 * A marker in a `share` (0–1) of the grid cells of `gridM` metres (positive): 0 gives none, 1 all. The hash keys are
 * the cell indices, never a running counter, so a cell's marker does not depend on its neighbours or on the order.
 */
export function scatterMarkers(field: HeightField, seed: number, gridM: number, share: number): InstanceData {
  const out: number[] = [];
  const cols = Math.floor(((field.cols - 1) * field.stepM) / gridM);
  const rows = Math.floor(((field.rows - 1) * field.stepM) / gridM);
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      if (unit(hashInts(seed, i, j, 0)) >= share) continue;
      const x = (i + 0.2 + 0.6 * unit(hashInts(seed, i, j, 1))) * gridM;
      const z = (j + 0.2 + 0.6 * unit(hashInts(seed, i, j, 2))) * gridM;
      out.push(x, field.heightAt(x, z), z, 1 + 2 * unit(hashInts(seed, i, j, 3)));
    }
  }
  return { layout: MARKER_LAYOUT, data: Float32Array.from(out) };
}
```

Then pin its output with a golden recipe. In `tools/golden/engine/golden.ts`, import it by relative path and add an entry to `RECIPES` (the file has a local `hash` helper and a `HeightField` named `field`):

<!-- check: skip -->
```ts
'gen-mesh scatterMarkers': () => hash(scatterMarkers(field, 7, 8, 0.4).data),
```

Run the golden test, read the `MISSING` line and accept as described in [Tools](tools.md#add-an-entry).

## Add a destructible structure

A `StructureDesc` can come from `gen-arch` or be written by hand. Lengths are integer centimetres; parts and bonds must be sorted.

```ts
import { PART_FLAG, PART_ROLE } from 'wallhammer-web/base';
import type { StructureDesc } from 'wallhammer-web/base';
import { applyEvent, destructionEvent, intactState, stateHash } from 'wallhammer-web/sim/destruction';

/** An axis-aligned box piece in centimetres, corners counter-clockwise. */
const box = (x0: number, z0: number, x1: number, z1: number, y0: number, y1: number) => ({ xz: Int32Array.from([x0, z0, x1, z0, x1, z1, x0, z1]), y0, y1 });

const pier: StructureDesc = {
  id: 1,
  keepOut: false,
  groundY: 0,
  cx: 50,
  cz: 50,
  outline: Int32Array.from([0, 0, 100, 0, 100, 100, 0, 100]),
  materials: [{ crack: 200, breach: 500, gone: 900, density: 2000 }],
  parts: [
    { key: 1, role: PART_ROLE.foundation, material: 0, mass: 2000, piece: box(0, 0, 100, 100, -50, 0), flags: PART_FLAG.anchor | PART_FLAG.indestructible, maxSpan: 255 },
    { key: 2, role: PART_ROLE.bearing, material: 0, mass: 1200, piece: box(0, 0, 100, 30, 0, 300), flags: 0, maxSpan: 255 },
  ],
  bonds: [{ a: 1, b: 2, bearing: true, x: 50, y: 0, z: 15, area: 3000 }],
};

const ev = destructionEvent({ position: [0.5, 1.5, 0.15], radius: 1, energy: 1000, seed: 3, tick: 1 }); // metres
const res = applyEvent(pier, intactState(pier.id), ev);
console.log(res.changes.map((c) => `${c.part}: ${c.from} → ${c.to}`), stateHash(res.state));
```

To draw a hand-written structure you need your own mesh; `gen-arch`'s damage drawing works only for structures it generated. Test the description in Node first ([Headless use](headless.md), [Destruction](destruction.md)).

## Add a streamed cell provider

A provider delivers `CellContent` for a cell id. Write one when cells come from somewhere new: a server, another file layout. Where: the app or example (`fetch` is browser code), or `platform` if it becomes generic.

```ts
import type { CellId } from 'wallhammer-web/gen-core';
import { cellKey } from 'wallhammer-web/gen-core';
import { decodeCell } from 'wallhammer-web/world';
import type { CellProvider, CellResult } from 'wallhammer-web/world';

/** Reads cells from an HTTP endpoint that serves cell-file bytes under `<base>?cell=<key>`. */
export class EndpointCellProvider implements CellProvider {
  readonly name = 'endpoint';
  readonly blocking = false;
  private readonly base: string;
  constructor(base: string) {
    this.base = base;
  }
  async request(cell: CellId, signal: AbortSignal): Promise<CellResult> {
    const key = cellKey(cell);
    const res = await fetch(`${this.base}?cell=${encodeURIComponent(key)}`, { signal });
    if (!res.ok) throw new Error(`cell ${key}: HTTP ${res.status}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    signal.throwIfAborted(); // after every await
    const content = decodeCell(bytes); // throws on malformed bytes
    if (cellKey(content.cell) !== key) throw new Error(`cell ${key}: the endpoint sent ${cellKey(content.cell)}`);
    return { content, bytes, origin: 'file' };
  }
}
```

- `request` must reject with an error named `AbortError` when the signal fires first, also where it answers without `fetch` (from a cache of its own): check `signal.aborted` before returning.
- Do not cache in the provider: wrap it in `CachedCellProvider` ([A cache in the browser's storage](streaming.md#a-cache-in-the-browsers-storage)).
- Set `blocking: true` only if `request` does its work synchronously; the streamer then calls it within a frame budget.
- A provider that stands in for a generator must deliver the bytes the generator makes: compare with `GeneratorCellProvider.bytes(cell)` in a Node script, as `examples/endless/scripts/verify.ts` does. Seams need neighbours and levels to agree on their shared borders.

## Add an animated rig

Where: the app, in a folder of its own. A rig is a `RigDesc`, plain data: parts (a `shape`, a place `at`, a `motion` with its `amount`, a `tint`), shadow `segments`, a `height` and a `radius`. The layer animates it ([Rigs](rigs.md)).

1. Local axes: x right, y up, z forward, origin on the ground under the anchor (where the mover's position is).
2. Give every wheel the motion `spin` with its radius as `amount`, so it rolls without slipping at any speed.
3. Draw it with `RigLayer.addKind(rig, capacity)`. A mover's pose (8 floats from `extractPose`) is not a rig record (24 floats): convert each to a `RigInstance`, write it with `writeRigInstance(layer.staging(kind), i, record)` and call `layer.commit(kind, count)` ([Rigs](rigs.md#drawing-instances)). `examples/minimal-3d/src/rigs.ts` has rig descriptions and this adapter from `Movers` to a `RigLayer`.
4. Pin it with a golden recipe that hashes `rigMesh(desc, false)` and `rigMesh(desc, true)` of `gen-mesh`, as the `gen-mesh rig options` entry does.

## Add a wheeled body of your own

Where: the app (the examples keep theirs in `examples/shared/src/vehicles/`). A `WheeledBody` is numbers: a box of mass, a hull and a list of 1 to 64 wheels. `fourWheels` makes the usual four; any other layout is a list of `WheelSpec`s: `{ x, y, z, radiusM, restLengthM, travelM, stiffness, damping, grip, steers, driven, handbrake }`. Creating, driving and drawing one: [A body on wheels](cookbook.md#a-body-on-wheels); every number: [Wheeled body](wheeled.md).

- The frame: origin at the centre of mass, +x right, +y up, −z forward; the wheel mounts are in it. Draw the hull mesh round the same origin.
- The mass, the hull's half extents, a wheel's radius, rest length and stiffness must be positive; travel and damping not negative. Otherwise the constructor throws.
- The mass, the box and the wheels are fixed at construction; the drive, brakes, tyres and steering change with `retune` ([Tuning](wheeled.md#tuning)).
- A sled or a trolley is the same body with no driven wheels.
- For a first estimate on level ground, each spring carries (mass plus loads) × gravity ÷ wheels: keep that over `stiffness` well below `travelM`, or a heavy body sits on its bump stops. `restHeight` is the height that estimate rests at.

## Add a way of stepping

Where: the app, with the figure whose legs step (the examples' steed keeps its patterns in `examples/shared/src/figures/steed.ts`). A `StepCycle` holds no gait of its own: each way of stepping is a `StepPattern`, and the cycle blends them by speed: `new StepCycle({ homes, patterns, reach?, endHeight? })`, with `homes` the resting point of each leg's end in the root's frame. A fast pattern of six legs as two tripods: `{ speed: 1.2, stride: 0.6, offsets: [0, 0.5, 0.5, 0, 0, 0.5], duty: 0.55, lift: 0.07 }`. Wiring it to a walker: [Legs that step](cookbook.md#legs-that-step); a set of patterns: [Steps of several legs](motion.md#steps-of-several-legs).

- `speed` is metres per second over the ground; `stride`, `lift` and `reach` are metres. An offset is the phase (0–1 of a pass) at which the leg's end is put down; `duty` is the share of the pass it stays down.
- A pattern has a flight when the times its legs are down leave a gap: check offsets and duty together.
- Neighbouring patterns blend by speed, so a change of speed changes the way of stepping without a jump. Give the slowest pattern a speed near the body's walk; a turn adds its ends' speed.
- Check the steps in a headless script: `cycle.downs[i]` and `cycle.planted[i]` per leg, `cycle.supportHeight` for the body.

## Add a seat to a figure

Where: the app, with the carrier's skeleton. A seat, a grip or a stirrup is a `Socket` (`motion`): `{ bone, local }`, a bone and a 3 × 4 transform in its frame, the place and turn of the carried root (or of a held end) there. A seat on the trunk, 0.55 m up and 0.1 m back, facing the trunk's way: `{ bone: carrier.index('trunk'), local: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0.55, -0.1] }`. Riding it: [A body carried by another](cookbook.md#a-body-carried-by-another).

- The seat's turn is the carried root's turn: its axes must be those of the root the figure stands on (scale and facing included), or the figure sits turned. For a carried figure drawn at another size, scale the seat's axes (the first nine numbers, not its place) by the figure's scale.
- A held end's socket gives `TwoBoneReach.setTargetSocket` both the point and the end bone's turn (with `useEndRotation`).
- Check the sockets with the carrier at rest and moving: `socketTransform(world, socket, out)` gives each one's place to draw a marker at.

## Drive entities with agendas

Where: the app. The engine routes, moves and times; the app says what places are and what happens there. Here people take a ride: they walk to a stop, wait until a vehicle of the app's timetable dwells there, are carried to the stop of their next activity and walk on from it.

An activity's `mode` is the app's number. `a.now` and `activity.at` are ticks; `a.time` is seconds.

<!-- check: wrap -->
```ts
import { Agendas, Movers, NavGraph, Simulation } from 'wallhammer-web/sim';
import type { AgendaEntity, AgendaPlace } from 'wallhammer-web/sim';
declare const nav: NavGraph;
declare const places: AgendaPlace[];
declare const entities: AgendaEntity[]; // each: walk to a stop (mode board), the next stop (mode alight), walk on
/** Is a vehicle dwelling at this place at agenda time `t` (seconds)? From the app's timetable. */
declare const dwelling: (place: number, t: number) => boolean;

const hz = 10;
const MODE = { walk: 0, board: 1, alight: 2 } as const;
const sim = new Simulation({ seed: 'rides', hz });
const people = new Movers('people', { hz, collision: 'agents', width: 0.5 });
let WAITING = -1;
let RIDING = -1;
// At a stop to board: wait. At the activity to get off at (reached by arriveNext, or first in an agenda): ride.
const stateFor = (mode: number | undefined): number | undefined => (mode === MODE.board ? WAITING : mode === MODE.alight ? RIDING : undefined);
const agendas = new Agendas('people.agendas', {
  movers: people,
  nav,
  places,
  origin: 7 * 3600,
  spawn: () => ({ cruise: 1.3, gap: 0.8 }),
  onAppear: (e, a) => stateFor(a.activity(e).mode),
  onArrive: (e, a) => stateFor(a.activity(e).mode),
});
WAITING = agendas.states.define('waiting', {
  update: (e, a) => {
    if (!dwelling(a.activity(e).place, a.time)) return;
    a.hide(e); // on board
    return a.arriveNext(e); // the next activity's onArrive runs: riding
  },
});
RIDING = agendas.states.define('riding', {
  enter: (e, a) => a.hide(e),
  update: (e, a) => {
    const act = a.activity(e);
    if (a.now < act.at || !dwelling(act.place, a.time)) return;
    const p = a.places[act.place]!;
    a.show(e, p.x ?? nav.nodeX[p.node]!, p.z ?? nav.nodeZ[p.node]!); // a place without a point is at its node
    return a.leave(e); // walk on to the next activity
  },
});
for (const entity of entities) agendas.add(entity);
sim.addState(people);
sim.addState(agendas);
sim.addSystem('people', people.system);
sim.addSystem('agendas', agendas.system);
```

- Add every entity before the first tick: a snapshot holds the table, not the activity lists.
- Keep app state that matters for the outcome in the agenda table (`setData`, `setTimer`) or compute it from the tick; anything else breaks `seek` and snapshots.
- People at places marked `inside` have no mover while they stay; their agenda rows still advance every tick.
- `agenda.unreachable` reports a route that failed between two places in a row. The entity skips the trip and arrives; count the event.

The reference: [Agendas and states](simulation.md#agendas-and-states).

## Feed agendas from external data

Where: a preparation script in the app writes a file; the app reads it and maps it to `AgendaPlace` and `AgendaEntity` records. A format that keeps the external model out of the app: places as kinds and points in local metres, people as activities in seconds of the day.

For the ride of the recipe above, a person's activities are: a place with a stay, a stop with `mode` `board`, the stop to get off at with `mode` `alight`, and the place to walk on to; the file also carries a `version`, its `source` and `notes`.

<!-- check: wrap -->
```ts
import type { AgendaEntity, AgendaPlace } from 'wallhammer-web/sim';
declare const file: { places: { kind: string; x: number; z: number }[]; people: { activities: { place: number; at: number; stay: number; mode?: string }[] }[] };
/** Nearest node of the walking graph to a point (the app's own lookup). */
declare const nearestNode: (x: number, z: number) => number;

const MODES: Record<string, number> = { walk: 0, board: 1, alight: 2 };
const places: AgendaPlace[] = file.places.map((p) => ({ node: nearestNode(p.x, p.z), x: p.x, z: p.z, inside: p.kind === 'entrance' }));
const entities: AgendaEntity[] = file.people.map((person, i) => ({
  tag: i,
  activities: person.activities.map((a) => ({ place: a.place, at: a.at, stay: a.stay, mode: MODES[a.mode ?? 'walk'] ?? 0 })),
}));
```

- Write down in `notes` what the source does not have (stay lengths, the way back, which vehicle someone rides) and what was assumed instead.

## Report loading progress

A `Progress` is a list of named stages with weights. Whoever does the work advances its stage; whoever shows it subscribes. It has no DOM and no clock, so a worker job, an upload or a shader compile can feed it.

Where: the app. The stages, their labels and the screen belong to the app.

<!-- check: wrap -->
```ts
import { Progress } from 'wallhammer-web/base';
declare const pieces: Promise<unknown>[];
declare function showBar(fraction: number, label: string): void;

const progress = new Progress([
  { key: 'data', label: 'Loading data', weight: 1 },
  { key: 'pieces', label: 'Building pieces', weight: 6 },
]);
const stop = progress.subscribe((r) => showBar(r.fraction, r.of > 1 ? `${r.label} (${r.units}/${r.of})` : r.label));
try {
  // ... fetch the data, then:
  progress.complete('data');
  await progress.track('pieces', pieces); // one unit per job, advanced as each settles, also when it fails
} finally {
  stop(); // track rejects when a job does
}
```

- Weights are relative shares of the whole bar; set them from measured times, not from the number of units.
- A stage for shader compiles: `progress.total(key, n)` with `n = device.compiling()`, then `progress.advance` as that count falls, polled between frames. `device.compiling()` is 0 where the browser cannot compile in parallel, and it does not tell whether a program linked: `device.checkPrograms()` does.
