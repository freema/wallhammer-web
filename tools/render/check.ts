// Headless check of contracts of the renderer and of shader code that a game builds on, in plain Node, without a
// browser or graphics. One line per case; exit code 1 when a case fails.
//
//   node tools/render/check.ts            all cases      (pnpm check:render)
//   node tools/render/check.ts cloud      only cases whose name contains "cloud"
//
// What it checks: the volumetric clouds' grid on screens of odd sizes (cloud-grid-cases.ts: one ratio per axis in the
// march, the accumulation and the composite, through a whole engine on the fake WebGL context of tools/post).
// The regions of the cloud cover by place (cloud-region-cases.ts: the CPU against the shader's twin, and nothing of
// them in the programs without regions).
// A filter that selects no case is a failure, not a pass.

import type { Result } from './result.ts';
import { fail } from './result.ts';
import { CLOUD_GRID_CASES } from './cloud-grid-cases.ts';
import { UNIT_CASES } from './unit-cases.ts';
import { NOISE_CASES } from './noise-cases.ts';
import { LIGHT_CASES } from './light-cases.ts';
import { CLOUD_REGION_CASES } from './cloud-region-cases.ts';
import { meshLodGroup } from './mesh-lod-group.ts';
import { GPU_CASES } from './gpu-cases.ts';

const CASES: [string, () => Result | Promise<Result>][] = [...CLOUD_GRID_CASES, ...UNIT_CASES, ...NOISE_CASES, ...LIGHT_CASES, ...CLOUD_REGION_CASES, ...GPU_CASES, ['mesh-lod-group', meshLodGroup]];

const filter = process.argv[2] ?? '';
const chosen = CASES.filter(([n]) => n.includes(filter));
if (chosen.length === 0) {
  console.log(`render: no case matches "${filter}"`);
  process.exit(1);
}
const t0 = performance.now();
let failed = 0;
for (const [name, run] of chosen) {
  let r: Result;
  try {
    r = await run();
  } catch (e) {
    r = fail(`threw: ${(e as Error).stack ?? e}`);
  }
  if (!r.ok) failed++;
  console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${name}: ${r.detail}`);
}
console.log(`render: ${chosen.length - failed} of ${chosen.length} cases ok, ${Math.round(performance.now() - t0)} ms`);
process.exit(failed ? 1 : 0);
