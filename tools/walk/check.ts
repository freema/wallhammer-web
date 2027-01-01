// Headless check of walking in the engine: the collision world, the walker, wading and swimming, the follow camera, the wheeled body, the rolling body and ground contacts' traces, in plain Node,
// without a browser or graphics. One line per scenario; exit code 1 when a check fails or the run uses over 12 s of CPU time.
//
//   node tools/walk/check.ts            all scenarios      (pnpm check:walk)
//   node tools/walk/check.ts slide      only scenarios whose name contains "slide"
//
// To add a package of scenarios: write `<package>-scenarios.ts` next to this file exporting a `Scenario[]`
// (see scenario.ts), import it below and append it to PACKAGES. Names must be unique.

import { BODY_API_SCENARIOS } from './body-api-scenarios.ts';
import { COLLIDE_SCENARIOS } from './collide-scenarios.ts';
import { CAR_SCENARIOS } from './car-scenarios.ts';
import { COURSE_SCENARIOS } from './course-scenarios.ts';
import { FLYING_SCENARIOS } from './flying-scenarios.ts';
import { FLYING_LATCH_SCENARIOS } from './flying-latch-scenarios.ts';
import { GLIDE_SCENARIOS } from './glide-scenarios.ts';
import { RIDE_SCENARIOS } from './ride-scenarios.ts';
import { ROLLING_SCENARIOS } from './rolling-scenarios.ts';
import type { Scenario } from './scenario.ts';
import { SEAT_SCENARIOS } from './seat-scenarios.ts';
import { SOLID_SCENARIOS } from './solid-scenarios.ts';
import { SPHERE_SCENARIOS } from './sphere-scenarios.ts';
import { STREAMING_SCENARIOS } from './streaming-scenarios.ts';
import { TRACE_SCENARIOS } from './trace-scenarios.ts';
import { WATER_SCENARIOS } from './water-scenarios.ts';
import { WALKER_SCENARIOS } from './walker-scenarios.ts';
import { WHEELED_API_SCENARIOS } from './wheeled-api-scenarios.ts';
import { WHEELED_LOAD_SCENARIOS } from './wheeled-load-scenarios.ts';
import { WHEELED_SCENARIOS } from './wheeled-scenarios.ts';

const PACKAGES: { label: string; scenarios: Scenario[] }[] = [
  { label: 'collision world', scenarios: COLLIDE_SCENARIOS },
  { label: 'walker', scenarios: WALKER_SCENARIOS },
  { label: 'water movement', scenarios: WATER_SCENARIOS },
  { label: 'test course (examples/movement)', scenarios: COURSE_SCENARIOS },
  { label: 'streaming preload along a path', scenarios: STREAMING_SCENARIOS },
  { label: 'walking on a sphere (moving chart)', scenarios: SPHERE_SCENARIOS },
  { label: 'solids of loaded cells (index and feed)', scenarios: SOLID_SCENARIOS },
  { label: 'stand spots, seats and fixed steps', scenarios: SEAT_SCENARIOS },
  { label: 'riding (examples/movement)', scenarios: RIDE_SCENARIOS },
  { label: 'driving (examples/movement)', scenarios: CAR_SCENARIOS },
  { label: 'wheeled body', scenarios: [...WHEELED_SCENARIOS, ...WHEELED_LOAD_SCENARIOS, ...WHEELED_API_SCENARIOS] },
  { label: 'rolling body', scenarios: ROLLING_SCENARIOS },
  { label: 'flying body', scenarios: [...FLYING_SCENARIOS, ...FLYING_LATCH_SCENARIOS] },
  { label: 'gliding (examples/movement)', scenarios: GLIDE_SCENARIOS },
  { label: 'contact trail, bursts and surface tags', scenarios: TRACE_SCENARIOS },
  { label: 'shared body API (queries, setting down, step hooks, rates)', scenarios: BODY_API_SCENARIOS },
];

// The limit of the whole run, there to catch a scenario that became pathologically slow. It is CPU time of this process
// (user + system, `process.cpuUsage`), not wall time: on a loaded machine the run waits for a core and its wall time
// grows several times while the work it does stays the same, so a wall limit failed without any fault. Measured
// (wall, idle machine): 162 scenarios in about 3.7 s on a developer machine; 151 scenarios took 5.2 s on a GitHub runner.
// CPU time is about 1.6 times the wall time here (worker threads of the streaming scenarios, the garbage collector and
// the compiler run beside the main thread): 178 scenarios took 3.3 s of wall time and 5.2 s of CPU. 12 s keeps the
// margin the wall limit of 8 s had.
const LIMIT_MS = 12000;
const cpuStart = process.cpuUsage();
const filter = process.argv[2] ?? '';
const start = performance.now();
let failed = 0;
let run = 0;
const names = new Set<string>();

for (const pkg of PACKAGES) {
  console.log(`# ${pkg.label}`);
  for (const sc of pkg.scenarios) {
    if (names.has(sc.name)) throw new Error(`check:walk: duplicate scenario name ${sc.name}`);
    names.add(sc.name);
    if (filter && !sc.name.includes(filter)) continue;
    run++;
    const t0 = performance.now();
    let ok: boolean;
    let detail: string;
    try {
      const r = sc.run();
      ok = r.ok;
      detail = r.detail;
    } catch (e) {
      ok = false;
      detail = `threw: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`;
    }
    const ms = performance.now() - t0;
    const timing = sc.kind === 'timing';
    const word = ok ? 'ok  ' : timing ? 'slow' : 'FAIL';
    if (!ok && !timing) failed++;
    console.log(`${word} ${sc.name} (${ms.toFixed(0)} ms): ${detail}`);
  }
}

const total = performance.now() - start;
const used = process.cpuUsage(cpuStart);
const cpuMs = (used.user + used.system) / 1000;
const late = cpuMs > LIMIT_MS;
console.log(`walk: ${run - failed} of ${run} scenarios ok, ${total.toFixed(0)} ms (${cpuMs.toFixed(0)} ms of CPU${late ? `, over the limit of ${LIMIT_MS} ms` : ''})`);
if (failed > 0 || late || run === 0) process.exit(1);
