# Simulation

`wallhammer-web/sim` is a fixed-step simulation that runs in plain Node and in the browser. The image never writes into it; it reads it only through extraction.

## Time and inputs

- Time is an integer tick, 20 per second by default. The state never depends on the frame rate.
- Input is a log of tick-stamped commands. `data` is copied and frozen; its numbers are not rounded.
- Movement works in whole millimetres and millimetres per tick. `Movers`, `NavGraph` and `PathSet` convert the metres and m/s you pass; round other computed inputs yourself (`mm`, `snapMm`, `mmPerTick`, `mmPerTick2`).

Two runs give the same `stateHash()` when the seed, the state parts and systems in their order, the setup, the command log and the handlers are the same.

## `Simulation`

`new Simulation({ seed?, hz?, maxTicksPerFrame?, checkpointEvery?, checkpoints? })`. Defaults: `hz` 20 (an integer, at least 1), 8 ticks per `advance`, a checkpoint every 200 ticks, 32 checkpoints kept besides tick 0.

<!-- check: wrap -->
```ts
import { EntityTable, Simulation } from 'wallhammer-web/sim';

const sim = new Simulation({ seed: 'demo-1' });
const counters = new EntityTable('counters', { value: 'i32' });
sim.addState(counters);

sim.onCommand('add', (cmd, s) => {
  const id = counters.create();
  counters.col.value[counters.rowOf(id)] = Number(cmd.data.amount ?? 1);
  s.events.post('counter.added', id);
});
sim.command('add', { amount: 5 }); // applies before the systems of the next tick
sim.step(100);
const hash = sim.stateHash();
sim.seek(40);
sim.seek(100);
if (sim.stateHash() !== hash) throw new Error('the replay differs');
```

| Member | Meaning |
| --- | --- |
| `addSystem(name, fn)`, `removeSystem(name, fn?)` | A system runs every tick, in registration order. Not during a tick; a duplicate name throws. A change drops every checkpoint but tick 0's, so a seek back replays the past ticks with the systems registered now. |
| `addState(state)` | A part with a unique `name`, `save(writer)` and `load(reader)`: `EntityTable`, `NavGraph`, `Movers`, `Agendas`, `FlowNetwork`. Only registered parts are saved and hashed. |
| `onCommand(kind, handler)` | One handler per kind. A command without one throws when its tick runs. |
| `command(kind, data?, tick?)` | Queues a command (default: the next tick) and returns it. `data` is a flat record of numbers, strings and booleans. A tick that is not an integer or already ran throws. |
| `step(n = 1)`, `advance(realSeconds)` | `step` runs `n` ticks, paused or not. `advance` runs the whole ticks that fit and returns their number; ticks over `maxTicksPerFrame` are dropped, the fraction carries on as `alpha`. |
| `seek(tick)` | Forward: steps. Back: restores the latest kept checkpoint at or before the tick and replays the log; throws when there is none. |
| `snapshot()`, `restore(bytes)`, `stateHash()` | The tick and the state parts as bytes, and their hash. `restore` needs the same parts in the same order. Of the command log a snapshot holds only the pending commands that were queued inside ticks; the input is not in it: keep it yourself. |
| `rebase(snapshot?)` | Restores the snapshot (or keeps the state), makes it tick 0 and empties the checkpoints and the command log. |

Also `tick`, `time`, `alpha`, `random(stream, ...keys)` (a uint32 keyed by the tick), `events`, playback and listeners: [Reference](reference.md#wallhammer-websim-layer-5).

### Commands queued inside a tick

A system or a handler may call `s.command(…)`; the earliest tick it can name is the next one. Such a command carries `issuedIn` in `commandLog`, and `restore` and `seek` drop those issued at or after the restored tick, because replaying queues them again. The pending ones issued before it are part of the snapshot, and `restore` puts them back. Within a tick, commands queued from outside apply first. The input of a run is the commands without `issuedIn`.

## `EntityTable`

`new EntityTable(name, { column: type }, { namespace?, capacity? })` holds dense typed columns (`i32`, `u32`, `i16`, `u8`, `f64`).

- `create()` returns a stable id, never reused; 0 means none. `rowOf(id)` and `idAt(row)` convert.
- `col.<name>[row]` reads a column. The arrays are replaced when the table grows: read `col` again after `create`.
- `remove(id)` swaps the last row into the gap, so rows are not stable; ids are.

## Navigation and movement

**`NavGraph(name, { nodes, edges })`.** `nodes` are x, z pairs in metres. An edge is `{ from, to, cost?, speed?, both? }`: `cost` an integer (default the length in mm), `speed` a limit in m/s, `both` adds the opposite edge. `findPath(from, to)` returns edges or `null`. `path(edges, { loop?, rightOffset?, stops? })` makes a `PathDef`; it throws on an empty or unconnected route and on a loop that does not close.

**`PathDef`.** `points` (x, z pairs, m) is required. Optional: `loop`, `speeds` (m/s per segment, 0 = none), `lanes` (an id ≥ 0 per segment; segments of different paths with the same id are one lane, a missing id is a lane of the path's own) and `stops`.

**`Movers(name, options)`** moves entities along the paths of `movers.paths`. Only `hz` is required. Defaults: `collision` `'none'`, `width` 1.8 m, `headingSpanM` 0.8 (span the heading is taken over; positive), `holdM` 0.5 (distance kept before an obstacle or a zone). `namespace` sets the id namespace. `agents` overrides `DEFAULT_MOVER_AGENTS`: `cellM` 2, `lookM` 1.8, `corridorM` 0.65, `blockM` 0.48, `sideStepM` 0.76, `sideSpeedMps` 0.6, `patienceS` 3, `standGapM` 0.56, `standRadiusM` 2.

`spawn({ path, cruise, at?, accel?, decel?, gap?, speed?, tag?, front?, back?, width? })` returns an id. Units are metres, m/s and m/s². Defaults: `accel` 1, `decel` 2 (must stay positive after rounding), `gap` 2 (to the entity ahead), `front` and `back` `gap / 4` (body reach from the anchor; extended modes only).

Events: `move.arrive` and `move.depart` (`path`, `stop`), `move.end` (`path`).

### Collision modes

| Mode | What an entity respects |
| --- | --- |
| `none` | Nothing. |
| `follow` | `gap` to the entity ahead on the same lane. |
| `static` | Static obstacles, known obstacles and shared areas. |
| `lanes` | `follow` and `static`, plus conflict zones where lanes cross or merge. For vehicles. |
| `agents` | Local avoidance in a crowd, plus everything of `static`. For people. |

Row order decides the order of events and which entity first takes a free zone it stands in. Only `static`, `lanes` and `agents` (the extended modes) accept obstacles and body extents.

- **Static obstacles.** `addObstacle({ ax, az, bx, bz, radius })`, a capsule in metres. `blocked(path)` lists the stretches the set's default width cannot pass; leave such a path out, or entities wait there for ever.
- **Zones.** Call `buildZones({ clearance?, parallelClearance? })` once after the shared paths are added (`lanes` only, else it throws); it resets the holders. Segments of different lanes closer than `clearance` (3 m), or side by side closer than `parallelClearance` (2 m), become a zone with one holder at a time.
- **Known obstacles.** `setKnownObstacles((tick) => flat)` gives moving obstacles from outside the simulation. The function returns repeated `ax, az, bx, bz, radius` in metres, for example `[40, 0, 44, 0, 0.9]`, and must be a pure function of the tick. An entity already inside a capsule may leave.
- **Waiting.** `waited(id)` counts the consecutive ticks an obstacle, a zone or an area has limited an entity, also while it still brakes; following alone does not count. Zones do not prevent rings of queues: move a long waiter on with `setPath`.
- **Shared areas.** `Interlock(name, { areas, approach? })` lets two mover sets share crossings. An area is a capsule with `priority: 0 | 1`. Call `attach(people, 0)` and `attach(vehicles, 1)`, and register `interlock.system` **before** both sets' systems. The yielding side waits while a priority entity is on the area, within `approach` (3 m; even stopped) or unable to stop. Areas keep a fixed 0.5 m, not `holdM`.

<!-- check: wrap -->
```ts
import { Movers, NavGraph, Simulation } from 'wallhammer-web/sim';

const hz = 10;
const sim = new Simulation({ seed: 'lanes-demo', hz });
const nav = new NavGraph('streets', { nodes: [0, 0, 80, 0, 80, 80], edges: [{ from: 0, to: 1 }, { from: 1, to: 2 }, { from: 2, to: 0 }] });
const vehicles = new Movers('vehicles', { hz, collision: 'lanes' });
sim.addState(vehicles);
const route = [nav.findEdge(0, 1), nav.findEdge(1, 2), nav.findEdge(2, 0)];
const loop = vehicles.paths.add(nav.path(route, { loop: true, rightOffset: 1.7 }));
for (let i = 0; i < 3; i++) vehicles.spawn({ path: loop, at: i * 80, cruise: 9, gap: 8, front: 3.5, back: 1 });
vehicles.buildZones();
sim.addSystem('vehicles', vehicles.system);
sim.step(600);
```

A complete example: `examples/minimal-3d/src/life.ts`.

## Agendas and states

`Agendas(name, { movers, nav, places, origin?, rightOffset?, spawn?, onAppear?, onArrive? })` drives entities by lists of activities.

- A place is `{ node, x?, z?, inside? }`: a graph node, an optional spot off the graph, and `inside`, which removes the entity's mover while it stays (its agenda still ticks).
- An activity is `{ place, at, stay, arrive?, mode? }`, for example `{ place: 1, at: 8 * 3600 + 10, stay: 3600 }`. `at` and `stay` are **seconds** on the agenda clock, whose tick 0 is `origin`. With `arrive: true`, `at` is the time to be there by: the trip starts earlier by route length over cruise speed, but not before the previous stay ends.
- `add({ activities, tag? })` only before the first tick, else it throws: a snapshot holds the table, not the lists.
- The first activity is where the entity appears. A trip that began before tick 0 starts at the distance walked by then.
- Reads return **ticks**: `activity(e)` and `nextActivity(e)` give `at` and `stay` in ticks, and `now` is the tick. `time` is the clock in seconds; `tickOf(seconds)` converts.
- Events: `agenda.appear`, `agenda.arrive`, `agenda.leave`, `agenda.done`, `agenda.unreachable`.

The states are a `StateMachine` with `before`, `stay`, `travel` and `done` built in. Define your own with `agendas.states.define(name, { enter?, update? })`; `update` returns the next state's id or nothing. `onAppear` and `onArrive` may return such a state in place of the default, which then decides whether the entity shows. Helpers: `show`, `hide`, `walkTo`, `stayUntil`, `leave`, `finish`, `arriveNext` (to the next activity without a trip).

Register `sim.addState(agendas)` and `sim.addSystem(name, agendas.system)` beside the mover set's. Custom states and a file format: [drive entities with agendas](recipes.md#drive-entities-with-agendas), [feed agendas from external data](recipes.md#feed-agendas-from-external-data).

## A clock that jumps

A simulation only runs forward. When the app's clock jumps, set the world up again: keep a `snapshot()` from before the first tick, call `sim.rebase(snapshot)`, then `agendas.setOrigin(seconds)` and `flow.setOrigin(seconds)` before the next tick. `setOrigin` is only for a state in which no entity has begun.

## Movement over a whole network

For a network far larger than the view, `FlowNetwork(name, options)` makes every edge of a `NavGraph` a queue in which a trip is only a number. Movers exist only inside a focus circle.

Required options: `nav`, `routes` (a `RegionNav` of the graph) and `hz`. Defaults of the others:

- `period` 1 s between two steps of the queues; a trip needs at least one period per edge.
- `speed` 10 m/s on edges without a limit, and the most on any edge.
- `spacing` 7.5 m per trip and `lanes` 1 (one number, or one per edge): an edge holds `max(1, floor(length × lanes / spacing))` trips.
- `outflow` 0.5 trips per second and lane, as a rate allowance.
- `patience` 120 s: a head that waited this long is pushed on, also into a full edge.
- `horizon` 7200 s: trips that left earlier than this before tick 0 are over at set-up.
- `departuresPerStep` 256, `pathEdges` 24 (edges a mover's path looks ahead), `origin` 0 (clock second of tick 0).
- `collision` `'follow'`, `width` 1.8 m and `rightOffset` 0 m for the individual movers; `spawn(trip)` gives a trip's mover parameters and must be a pure function of its index.

Using it:

- **Trips.** `add({ from, to, at, tag? })` before the first `prepare` or tick; later, or with a node outside the graph, it throws. `at` is a clock second. States (`FLOW_STATE`): `pending`, `waiting`, `queued`, `individual`, `arrived`, `unreachable`. `census()` counts them; `check()` recounts everything and returns what is wrong, or `null`.
- **Registration.** `flow.attach(sim)` adds the state parts, both systems and the command `<name>.focus`.
- **Focus.** `sim.command('<name>.focus', { x, z, radius })` in metres; radius 0 means none. Send it only as a command, so a replay sees it. It takes effect at the next step of the queues. A directed edge with both ends inside is detailed.
- **Hand-over.** Trips move between `queued` and `individual`; their sum, `load`, is kept. When the circle moves, trips queued on an edge that turns detailed become movers along it, also inside the view: keep the circle larger than the view and grow it step by step.
- **Movers.** `flow.movers` is an ordinary set; its `tag` column is the trip index.
- **Routes.** `RegionNav(nav, { cell?, regionOf?, cacheLimit? })` splits the nodes into regions (a grid of `cell` metres, default 400). Its routes cost what `nav.findPath` finds. After `setCost` or `setBlocked` call `rebuild()`.
- **Set-up in pieces.** `flow.prepare(units)` sets the network up for tick 0: trips that left before `origin` are put where free travel has taken them. Each call spends at most `units` on regions and trips (sorting is outside the budget) and returns an estimate of what is left; 0 means ready. A simulation stepped earlier finishes the work in its first step.

<!-- check: wrap -->
```ts
import { FlowNetwork, NavGraph, RegionNav, Simulation } from 'wallhammer-web/sim';

const hz = 10;
const sim = new Simulation({ seed: 'flow-demo', hz });
const nav = new NavGraph('net', { nodes: [0, 0, 300, 0, 600, 0], edges: [{ from: 0, to: 1, both: true }, { from: 1, to: 2, both: true }] });
const flow = new FlowNetwork('flow', { nav, routes: new RegionNav(nav), hz, origin: 8 * 3600 });
for (let i = 0; i < 200; i++) flow.add({ from: 0, to: 2, at: 8 * 3600 - 60 + i * 3 });
flow.attach(sim);
while (flow.prepare(16) > 0); // once per frame in a frame loop
sim.command('flow.focus', { x: 0, z: 0, radius: 350 }); // the edges between nodes 0 and 1 are detailed
sim.step(3000);
const census = flow.census();
if (flow.check() !== null || census.queued + census.individual !== census.load) throw new Error('trips were lost');
```

`createFlowProbe()` is a reference workload and `flowProbeLine(probe.result())` one line with its state hash: compare a browser run with `node tools/golden/engine/flow-scenario.ts`.

## Wiring it to the image

With `createEngine`, pass the simulation as `sim`. `engine.command(kind, data)` queues a command for the next tick; `engine.system(name, fn)`, `engine.onInput(fn)` and `engine.onExtract(fn)` each return a disposer.

<!-- check: wrap -->
```ts
import { POSE_STRIDE } from 'wallhammer-web/sim';
import type { Movers } from 'wallhammer-web/sim';
import type { Engine } from 'wallhammer-web/runtime';
declare const engine: Engine;
declare const figures: Movers;

let poses = new Float32Array(256 * POSE_STRIDE);
engine.onExtract((alpha) => {
  if (poses.length < figures.count * POSE_STRIDE) poses = new Float32Array(2 * figures.count * POSE_STRIDE);
  const n = figures.extractPose(alpha, poses);
});
```

`extract(alpha, out)` writes `TRANSFORM_STRIDE` (6) floats per entity in row order, `extractPose(alpha, out)` `POSE_STRIDE` (8). Both return the entity count and throw when `out` is too short.

| Index | Value |
| --- | --- |
| 0, 1 | x, z in metres |
| 2, 3 | Heading as a unit direction x, z |
| 4 | Metres along the current path. It wraps on a loop and restarts on a new path: keep a distance of your own for a gait phase. |
| 5 | Speed, m/s |
| 6 | `extractPose` only: turn rate, rad/s, positive turns right |
| 7 | `extractPose` only: `MOVER_STATE` (`moving` 0, `dwelling` 1, `done` 2) |

[Rigs](rigs.md) turns these into instance records for `RigLayer`.
