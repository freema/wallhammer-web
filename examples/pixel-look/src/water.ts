// The water and the wake. The water's shader is a handful of sines per pixel and no noise: at a few hundred pixels
// across nothing finer would show, and a phone's graphics card is slow at integer hashes. Streaks run with the
// current, faster in the middle; foam lies along the banks. The wake is a strip laid over the last places of the
// hull, given to the vertex shader as a uniform array, so nothing is uploaded or allocated for it.

import type { MeshData } from 'wallhammer-web/base';
import { MeshLayer } from 'wallhammer-web/render';
import type { Material, Renderer } from 'wallhammer-web/render';

const WATER_VS = /* glsl */ `#include <header>
in vec3 a_pos;
in vec2 a_flow;
out vec2 v_flow;
void main() {
  v_flow = a_flow;
  gl_Position = u_viewProj * vec4(a_pos, 1.0);
}`;

const WATER_FS = /* glsl */ `#include <header>
in vec2 v_flow;
out vec4 o_color;
uniform float u_clock;
void main() {
  float a = v_flow.y;
  float edge = abs(a);
  // Along the current: the pattern runs toward the bow of what drives with it.
  float u = v_flow.x - u_clock * 5.0;
  float bend = sin(u * 0.21 + a * 4.0);
  mediump vec3 c = mix(vec3(0.16, 0.42, 0.60), vec3(0.27, 0.60, 0.68), smoothstep(0.45, 1.0, edge + 0.06 * bend));
  // Long streaks: thin crests of a wave across the river, cut into lengths along it.
  float crest = sin(a * 19.0 + bend * 1.7) * sin(u * 0.55 + a * 9.0);
  c = mix(c, vec3(0.435, 0.753, 0.80), step(0.72, crest));
  c = mix(c, vec3(0.12, 0.33, 0.52), step(0.80, -crest) * step(edge, 0.8));
  // Foam along the banks, in and out with the current.
  c = mix(c, vec3(0.92, 0.96, 0.93), step(1.0, edge + 0.025 * sin(u * 0.9) + 0.02 * sin(v_flow.x * 1.7 + u_clock * 1.3)));
  o_color = vec4(c, 1.0);
}`;

/** Places of the wake: the strip has as many rows. */
export const WAKE_ROWS = 24;

const WAKE_VS = /* glsl */ `#include <header>
in vec2 a_row; // x row, y side (-1 to 1)
uniform vec4 u_trail[${WAKE_ROWS}]; // xz place, zw unit vector to the right
uniform float u_part; // how much of a step the newest row has gone since the last one was laid down
out vec2 v_wake;
void main() {
  vec4 t = u_trail[int(a_row.x)];
  float age = max(a_row.x - 1.0 + u_part, 0.0) * step(0.5, a_row.x) / ${WAKE_ROWS - 1}.0;
  v_wake = vec2(age, a_row.y);
  vec2 p = t.xy + t.zw * a_row.y * (0.9 + 5.2 * age);
  gl_Position = u_viewProj * vec4(p.x, 0.04, p.y, 1.0);
}`;

const WAKE_FS = /* glsl */ `#include <header>
in vec2 v_wake;
out vec4 o_color;
uniform float u_clock;
void main() {
  float age = v_wake.x;
  float side = abs(v_wake.y);
  // Two arms that thin out, and churned water between them just behind the stern.
  float arm = step(0.72 + 0.2 * age, side) * step(side, 0.98);
  float churn = step(side, 0.5 - 1.1 * age);
  float broken = step(age * 1.5 - 0.35, sin(age * 70.0 + v_wake.y * 5.0 - u_clock * 9.0));
  if (max(arm * broken, churn) <= 0.0) discard;
  // No blending: old foam takes the light water's colour, which the palette holds.
  o_color = vec4(mix(vec3(0.92, 0.96, 0.93), vec3(0.435, 0.753, 0.80), step(0.55, age)), 1.0);
}`;

export function waterMaterial(renderer: Renderer): Material {
  return renderer.material({ name: 'water', attribs: { a_pos: 0, a_flow: 1 }, passes: { color: { vs: WATER_VS, fs: WATER_FS } } });
}

/** The strip behind the hull. `push` remembers where it was; the newest place moves with the hull. */
export class Wake {
  readonly layer: MeshLayer;
  /** xz place, zw right, the newest first. */
  private readonly trail = new Float32Array(WAKE_ROWS * 4);
  private readonly stepM: number;
  private filled = false;
  private part = 0;
  clock = 0;

  constructor(renderer: Renderer, stepM: number) {
    this.stepM = stepM;
    const vertices = new Float32Array(WAKE_ROWS * 4 * 2);
    const indices: number[] = [];
    const across = [-1, -0.45, 0.45, 1];
    for (let r = 0; r < WAKE_ROWS; r++) {
      across.forEach((a, i) => vertices.set([r, a], (r * 4 + i) * 2));
      if (r + 1 < WAKE_ROWS) {
        for (let i = 0; i < 3; i++) {
          const p = r * 4 + i;
          indices.push(p, p + 4, p + 1, p + 1, p + 4, p + 5);
        }
      }
    }
    const data: MeshData = { layout: { stride: 8, attribs: [{ name: 'a_row', size: 2, type: 'f32', offset: 0 }] }, vertices, indices: new Uint32Array(indices), count: indices.length };
    const material = renderer.material({
      name: 'wake',
      attribs: { a_row: 0 },
      passes: { color: { vs: WAKE_VS, fs: WAKE_FS } },
      state: { color: { depthWrite: false, cull: 'none' } },
    });
    this.layer = new MeshLayer({
      name: 'wake',
      material,
      mesh: renderer.createMesh(data, material),
      bind: (program) => {
        program.vec4v('u_trail', this.trail);
        program.float('u_clock', this.clock);
        program.float('u_part', this.part);
      },
    });
  }

  /** The stern at (`x`, `z`) with the unit vector (`rx`, `rz`) to its right. `shiftZ`: the world was moved by a loop. */
  push(x: number, z: number, rx: number, rz: number, shiftZ = 0): void {
    const t = this.trail;
    if (!this.filled) {
      // At the start the water lies still behind the hull: every row under the stern.
      for (let i = 0; i < WAKE_ROWS; i++) t.set([x, z, rx, rz], i * 4);
      this.filled = true;
      return;
    }
    if (shiftZ !== 0) for (let i = 0; i < WAKE_ROWS; i++) t[i * 4 + 1]! += shiftZ;
    // A new place each `stepM`; until then the newest row follows the stern.
    if (Math.hypot(x - t[4]!, z - t[5]!) >= this.stepM) t.copyWithin(4, 0, (WAKE_ROWS - 1) * 4);
    this.part = Math.min(1, Math.hypot(x - t[4]!, z - t[5]!) / this.stepM);
    t[0] = x;
    t[1] = z;
    t[2] = rx;
    t[3] = rz;
  }
}
