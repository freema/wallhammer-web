# Destruction

Destruction has three parts: the data types in `wallhammer-web/base` (`StructureDesc`, `StructureState`, `DAMAGE`, `PART_FLAG`, `PART_ROLE`), the model in `wallhammer-web/sim/destruction` (pure functions, no clock, no GPU) and the look in `wallhammer-web/gen-arch` and `wallhammer-web/render`.

The model works in integers: lengths in **centimetres**, areas in cm², mass in kg, density in kg/m³, energy in abstract units (a few hundred cracks masonry, about a thousand blows it out). The look works in metres and seconds.

## Descriptions

A `StructureDesc` is one structure as convex parts and bonds. Do not change it after `compileStructure(desc)`, which caches by the object.

| Field | Meaning |
| --- | --- |
| `id` | Stable id of the structure; the key of its state. |
| `keepOut` | `true`: events never change it. |
| `groundY`, `cx`, `cz` | Ground level and centre, cm. |
| `outline` | Convex outline as x, z pairs, cm: the footprint of a ruin. |
| `materials` | Energy thresholds `crack`, `breach`, `gone`, and `density`. `breach: 0` means no breach stage: the part goes from cracked to gone. |
| `parts` | `key` (uint32), `role` (`PART_ROLE`), `material` (index), `mass`, `piece` (a vertical prism: `xz` corners counter-clockwise, `y0`, `y1`), `flags` (`PART_FLAG.anchor`, `indestructible`, `inner`), `maxSpan` (lateral bonds it may hang over; 255 = plain connectivity). |
| `bonds` | `a`, `b` (part keys), `bearing` (`true`: `b` rests on `a`; `false`: a lateral tie), centre `x`, `y`, `z` and `area` of the shared face. |

`compileStructure` throws when part keys do not strictly increase or a bond names a missing part. Keys must come from the input, never from emission order. `buildBuildingMesh(..., { describe: true })` makes descriptions; to write one by hand, see [Add a destructible structure](recipes.md#add-a-destructible-structure).

## Events and results

<!-- check: wrap -->
```ts
import type { StructureDesc, StructureState } from 'wallhammer-web/base';
import { applyEventToAll, compileStructure, destructionEvent, encodeStates, stateHash } from 'wallhammer-web/sim/destruction';
declare const descs: StructureDesc[];

const compiled = descs.map((d) => compileStructure(d));
let states = new Map<number, StructureState>();
const ev = destructionEvent({ position: [12, 4, 30], radius: 3, energy: 900, seed: 77, tick: 1 });
const res = applyEventToAll(compiled, states, ev);
states = res.states; // the input map is not modified
console.log(res.changes.length, stateHash([...states.values()]), encodeStates(states.values()));
```

- `destructionEvent` takes metres and rounds: position and radius to centimetres (radius at least 1 cm), energy and tick to non-negative integers, the seed to uint32.
- `applyEvent(structure, state, ev, { maxEntries? })` returns `{ state, changes, rubble, timeline }` for one structure; `applyEventToAll(structures, states, ev, options?)` returns `{ states, changes, rubble, timeline }` with a new map of all structures. Both accept descriptions or compiled structures.
- A change is `{ structure, part, from, to, cause }` with rungs of `DAMAGE` (`intact` 0, `cracked` 1, `breached` 2, `gone` 3) and `cause` `'damage'`, `'support'` or `'ruin'`.

What an event does to a structure:

1. **Damage.** A part within the radius takes energy × (r² − d²) / r² against its thresholds, scaled by one seeded factor of 80–120 % per part. A hit below the next threshold changes nothing. Gone and indestructible parts are skipped.
2. **Support.** A destructible part with no bond path to an anchor (within `maxSpan`) becomes gone. A part without support from the start counts as an anchor.
3. **Rubble.** Each newly gone part adds a footprint to `rubble`.
4. **Budget.** Over `maxEntries` (default 600) damaged parts the structure becomes a ruin: `state.ruin` is set, its entries are dropped and its rubble is one footprint over the outline.
5. **Timeline.** `timeline[k]` is the delay of `changes[k]` in ticks of `TIMELINE_TICK_S` (0.05 s); direct damage has delay 0.

The state is final at once. The timeline is presentation only: a state saved mid-collapse loads as the final state.

## Feeding events from the simulation

The engine does not connect events to a `Simulation`. Register one command per event kind and call the pure functions from the handlers. Keep the states in a part registered with `sim.addState`: a map held only in a handler's closure survives a seek unchanged ([Simulation](simulation.md)).

Without a simulation, call `applyEventToAll` from input handlers, as `examples/destruction` does.

## State in streamed cells

A streamed cell is rebuilt whenever it comes back, so damage cannot live in it. `CellStates` keeps the changed states of the whole world, keyed by each structure's home cell (the one cell that owns it) and its id.

- `commit(home, states)` replaces the states of a home cell and returns `{ accepted, ruined }`. Intact states are dropped; a ruin keeps no entries. `of(home)` reads them back.
- `text(under?)` is the canonical URL-safe text of the store, or of the home cells at or under one cell. Pass it to a cell's generator as its edits ([Edits and refresh](streaming.md#edits-and-refresh)). `decodeCellStates(text, { maxUnits? })` returns `{ store, errors }`; malformed, repeated or refused cells are skipped and listed in `errors`.
- `hash()` is a 64-bit hash of the store. Commit order can change the contents through the ceiling, so replay commits in the same order.
- **Ceiling.** `units` (1 per changed structure plus its part entries; 1 per ruin) stays at most `maxUnits` (default `DEFAULT_MAX_UNITS` = 20,000). Over it, the structure with the most entries becomes a ruin (ties: the earlier cell, then the lower id) and is listed in `ruined`. A commit that would leave more changed structures than `maxUnits` returns `accepted: false` and changes nothing. The text is at most `CELL_STATES_CHARS_PER_UNIT` (40) characters per unit.

The three limits are independent: `maxEntries` per structure, `maxUnits` per store, `maxPieces` per `TransientLayer`.

<!-- check: wrap -->
```ts
import type { CellId } from 'wallhammer-web/gen-core';
import type { DestructionEvent, StructureDesc } from 'wallhammer-web/base';
import { CellStates, applyEventToAll, decodeCellStates } from 'wallhammer-web/sim/destruction';

declare const home: CellId;
declare const structures: StructureDesc[]; // those this home cell owns
declare const ev: DestructionEvent;
declare function refresh(cell: CellId): void; // yours

const store = new CellStates({ maxUnits: 2000 });
const r = applyEventToAll(structures, store.of(home), ev);
const { accepted, ruined } = store.commit(home, r.states);
if (accepted) {
  refresh(home);
  for (const x of ruined) refresh(x.cell);
} // refused: the store is unchanged
const { errors } = decodeCellStates(store.text(), { maxUnits: 2000 });
```

The endless example (`dmg=1`) wires this up, with the state in the URL.

## Drawing damage

- `buildBuildingMesh(specs, props, groundAt, dims, { states })` draws structures in a damage state.
- `structureMaterial(dims, { damage: true })` is the damage program.
- `buildRubbleMesh(footprints, rubbleColours(specs), groundAt, arrival?)` draws rubble; `arrival` lets heaps grow in when pieces land.
- `fallPieces(input)` cuts the gone parts out of the structure as it stood before the event. Draw the result with `fallingMaterial` in a `TransientLayer`.
- `retimeFall(out, dt)` moves a prepared batch `dt` seconds later on the clock. Use it when a batch is prepared before it is shown.

`fallPieces` does not take the model's result as it is. Convert it:

<!-- check: wrap -->
```ts
import { DAMAGE } from 'wallhammer-web/base';
import { fallPieces } from 'wallhammer-web/gen-arch';
import type { FallChange, FallInput } from 'wallhammer-web/gen-arch';
import type { TransientLayer } from 'wallhammer-web/render';
import { TIMELINE_TICK_S } from 'wallhammer-web/sim/destruction';
import type { DestructionResult } from 'wallhammer-web/sim/destruction';

declare const res: DestructionResult; // of applyEvent for this structure
declare const rest: Omit<FallInput, 'changes' | 'budget'>; // desc, state, before, event, at, groundAt
declare const transient: TransientLayer;

const changes: FallChange[] = [];
res.changes.forEach((c, k) => {
  if (c.to !== DAMAGE.gone) return;
  changes.push({ part: c.part, hit: c.cause === 'damage', delay: res.timeline[k]! * TIMELINE_TICK_S });
});
const out = fallPieces({ ...rest, changes, budget: transient.room(rest.at) });
```

- `state` is the state after the event; `at` its clock time in seconds; `event` is `{ x, y, z, radius, energy, seed }` in metres.
- `before` is the mesh before the hit, built with `buildBuildingMesh(..., { states: statesBefore, byParts: true })`, without indices; an indexed mesh throws.
- `budget` is required. `TransientLayer` allows `maxPieces` (default 320) flying pieces and `transient.room(at)` is what is left. For several structures in one instant, subtract `out.pieces` after each call. Pieces over the budget show only as dust (`out.dust`).
- `out.start` and `out.end` are clock seconds; `out.arrivals` gives per part when its rubble starts to grow in.

`examples/destruction/src/main.ts` shows the whole chain; it does not use `retimeFall`.

## Limits

- **Cost.** A hit on a large structure is heavy: describe, apply, the before mesh, `fallPieces`, the new mesh. To spread it over tasks, commit the state at once, prepare the meshes later and call `retimeFall` before showing them.
- **Tracks are approximate.** A track is tested against standing parts at its landing spot and the middle of its flight only, and the last fallback (no horizontal speed) is not tested. Pieces are not tested against each other.
- **Shells.** A flying piece keeps an opening of its part only where enough of the source surface covers the broad face; otherwise the face is whole.
- **Interiors are generic**: the same division on every storey, empty rooms; rooms with little glazing stay dark.
