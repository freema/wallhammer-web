// Headless check of contracts of the renderer and of shader code that a game builds on, in plain Node, without a
// browser or graphics. One line per case; exit code 1 when a case fails.
//
//   node tools/render/check.ts            all cases      (pnpm check:render)
//   node tools/render/check.ts cloud      only cases whose name contains "cloud"
//
// What it checks: the volumetric clouds' grid on screens of odd sizes (cloud-grid-cases.ts: one ratio per axis in the
// march, the accumulation and the composite, through a whole engine on the fake WebGL context of tools/post).
// The regions of the cloud cover by place (cloud-region-cases.ts: the CPU against the shader's twin, and nothing of
// them in the programs without regions). The shader check of the device (shader-check-cases.ts: broken stages and a
// failed link reported with their logs and lines, without throwing, and still thrown on first use). The script
// interface of a page (script-cases.ts: an engine's `exposeScriptApi` driven as a tool drives it). The helpers of
// point lights, the display grade's CPU twin and the layers' `dispose` (helper-cases.ts).
// The page's parameters (page-params-cases.ts: odd addresses read as by hand, values and their types).
// The picture and shader tools' decisions that need no browser (shot-plan-cases.ts: the order of a view and the
// clocks, views a page lacks, the pages of a shader run against shader-counts.json).
// Shadows that hold still (shadow-steady-cases.ts: the texel grid under a turning light, the light's steps, a turning
// camera, moving casters over a kept map in the modes with areas).
// Copies that stand, culled by chunks, against a layer without culling, and the material lit at the vertices
// (standing-set-cases.ts).
// The pass that shows the picture, alone, after bloom, over a resize, a restore and a dispose; the palette with its
// dither and whole drawn pixels (present-cases.ts).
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
import { SHADER_CHECK_CASES } from './shader-check-cases.ts';
import { SCRIPT_CASES } from './script-cases.ts';
import { HELPER_CASES } from './helper-cases.ts';
import { PAGE_PARAMS_CASES } from './page-params-cases.ts';
import { SHOT_PLAN_CASES } from './shot-plan-cases.ts';
import { SHADOW_STEADY_CASES } from './shadow-steady-cases.ts';
import { FRAME_GARBAGE_CASES } from './frame-garbage-cases.ts';
import { STANDING_SET_CASES } from './standing-set-cases.ts';
import { PRESENT_CASES } from './present-cases.ts';

const CASES: [string, () => Result | Promise<Result>][] = [...CLOUD_GRID_CASES, ...UNIT_CASES, ...NOISE_CASES, ...LIGHT_CASES, ...CLOUD_REGION_CASES, ...GPU_CASES, ...SHADER_CHECK_CASES, ...SCRIPT_CASES, ...HELPER_CASES, ...PAGE_PARAMS_CASES, ...SHOT_PLAN_CASES, ...SHADOW_STEADY_CASES, ...FRAME_GARBAGE_CASES, ...STANDING_SET_CASES, ...PRESENT_CASES, ['mesh-lod-group', meshLodGroup]];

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
