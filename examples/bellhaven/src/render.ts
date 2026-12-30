import type { MaterialDesc, MeshData, Vec3 } from 'wallhammer-web/base';
import type { Device, PresentPass, Program } from 'wallhammer-web/gpu';
import { InkPass, MeshLayer, TOON_GLSL } from 'wallhammer-web/render';
import type { Renderer } from 'wallhammer-web/render';
import { Pen } from './mesh.ts';
import { island } from './island.ts';
import { millHub, millYaw } from './town.ts';
import paintVS from './paint.vert?raw';
import paintFS from './paint.frag?raw';
import skyFS from './sky.frag?raw';
import seaFS from './sea.frag?raw';

export const defaults = { ink: 0.53, grain: 0.37, steps: 1, dusk: 0 };
export const look = { ...defaults };
export const clock = { float: 0 };
export const eye: Vec3 = [0, 0, 0];
export const lens: [number, number] = [1, 1];

export function inkPass(device: Device): PresentPass {
  return new InkPass(device, { strength: look.ink, grain: look.grain, distanceFade: [135, 305] });
}

const skyVS = `#include <header>
in vec3 a_pos;
out vec2 v_screen;
void main() {
  v_screen = a_pos.xy;
  gl_Position = vec4(v_screen,0.,1.);
}`;

const seaVS = `#include <header>
in vec3 a_pos;
out vec3 v_world;
void main() {
  v_world = a_pos;
  gl_Position = u_viewProj * vec4(a_pos,1.);
}`;

export function layers(renderer: Renderer): MeshLayer[] {
  // The animated vertices and the pigment shaders are local. Lighting uses the same function as toonMaterial.
  renderer.defineInclude('toon', TOON_GLSL);
  const { land, motion, distance } = island();
  const sky = new Pen(),
    sea = new Pen();
  sky.face(0, [-1, -1, 0], [1, -1, 0], [1, 1, 0], [-1, 1, 0]);
  sea.face(0, [-950, 0, 950], [950, 0, 950], [950, 0, -950], [-950, 0, -950]);
  const attribs = { a_pos: 0, a_normal: 1, a_paint: 2 };
  const bind = (p: Program) => {
    p.float('u_steps', look.steps);
    p.float('u_dusk', look.dusk);
  };
  const uniforms = {
    u_clock: clock,
    u_eye: { vec3: eye },
    u_lens: { vec2: lens },
    u_hub: { vec3: millHub },
    u_axis: { vec2: [Math.cos(millYaw), Math.sin(millYaw)] as const },
    u_mirror: { int: 0 },
  };
  function layer(data: MeshData, desc: MaterialDesc): MeshLayer {
    const material = renderer.material(desc);
    return new MeshLayer({ name: desc.name, material, mesh: renderer.createMesh(data, material), uniforms, bind });
  }
  const paint = renderer.material({
    name: 'gouache',
    attribs,
    passes: { color: { vs: paintVS, fs: paintFS }, shadow: 'depth' },
    state: { color: { cull: 'none' } },
  });
  // Only the fixed world casts into the cached sun map. One copy of the vertices is shared
  // by the ordinary draw and its reflection below sea level. The sea covers both last.
  const town = renderer.createMesh(land, paint),
    boats = renderer.createMesh(motion, paint);
  const copies = (mirror: boolean) =>
    [town, boats].map(
      (mesh, i) =>
        new MeshLayer({
          name: (mirror ? 'reflection ' : '') + (i ? 'motion' : 'island'),
          material: paint,
          mesh,
          bind,
          passes: !mirror && !i ? ['shadow', 'color'] : ['color'],
          uniforms: { ...uniforms, u_mirror: { int: mirror ? 1 : 0 } },
        }),
    );
  return [
    layer(sky.mesh(), {
      name: 'cumulus',
      attribs,
      passes: { color: { vs: skyVS, fs: skyFS } },
      state: { color: { depthWrite: false, depthTest: false } },
    }),
    new MeshLayer({ name: 'headlands', material: paint, mesh: renderer.createMesh(distance, paint), passes: ['color'], uniforms, bind }),
    ...copies(false),
    ...copies(true),
    layer(sea.mesh(), {
      name: 'shallows',
      attribs,
      passes: { color: { vs: seaVS, fs: seaFS } },
      state: { color: { blend: { src: 'src-alpha', dst: 'one-minus-src-alpha', srcAlpha: 'one', dstAlpha: 'zero' } } },
    }),
  ];
}
