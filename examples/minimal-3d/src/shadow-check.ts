// A small visual regression for kept shadow maps. The entire scene is static except for one slab.
import { PerspectiveOrbitRig, definePalette } from 'wallhammer-web';
import { MeshLayer } from 'wallhammer-web/render';
import { createEngine } from 'wallhammer-web/runtime';
import { glowSlot } from './glow.ts';
import { seaMesh, slabMesh } from './scene.ts';
import { SOLID_MATERIAL } from './shaders.ts';

const canvas = document.querySelector('canvas')!;
const output = document.querySelector('output')!;
const engine = createEngine({
  canvas, background: [0.61, 0.73, 0.83], slots: [glowSlot()], palette: definePalette({ sky: '#9bbbd4' }),
  view: new PerspectiveOrbitRig({ fovYDeg: 40, minDistance: 1 }, { target: [0, 1, 0], distance: 25, yawDeg: 22, pitchDeg: 35 }),
  renderer: { shadowDistanceM: 50, shadowMapSize: 2048, shadowSoftnessM: 0.12, shadows: { reuse: true } },
  environment: { mode: 'day', site: { latitudeDeg: 47, longitudeDeg: 0, dayOfYear: 180, utcOffsetHours: 0 }, hour: 15, hoursPerSecond: 0 },
});
const { renderer } = engine;
renderer.bounds = { min: [-30, -2, -30], max: [30, 8, 30] };
const material = renderer.material(SOLID_MATERIAL);
const floor = new MeshLayer({ material, mesh: renderer.createMesh(seaMesh(0, 30), material), uniforms: { u_albedo: { vec3: [0.68, 0.73, 0.71] } } });
const caster = new MeshLayer({ material, uniforms: { u_albedo: { vec3: [0.85, 0.29, 0.11] } } });
engine.add(floor);
engine.add(caster);

function slab(x: number) {
  const data = slabMesh();
  const vertices = data.vertices as Float32Array;
  for (let i = 0; i < vertices.length; i += data.layout.stride / 4) {
    vertices[i] = vertices[i]! * 4 + x;
    vertices[i + 1] = vertices[i + 1]! * 4;
    vertices[i + 2] = vertices[i + 2]! * 4;
  }
  return { x, mesh: renderer.createMesh(data, material) };
}

const left = slab(-5), right = slab(5);
let current: ReturnType<typeof slab> | null = null;
function move(next: typeof current): void {
  if (current === next) return;
  for (const pose of [current, next]) {
    if (pose) renderer.invalidateShadowsIn([pose.x - 2, -1.2, -1], [pose.x + 2, 4, 1]);
  }
  caster.mesh = next?.mesh ?? null;
  current = next;
}

function frame(): string {
  engine.renderNow();
  return canvas.toDataURL();
}

function check(): void {
  const initial = frame();
  for (const target of [left, right, left, null]) {
    move(target);
    const moved = frame();
    const changed = renderer.lastStats.shadowTexels;
    const still = frame();
    if (!changed || renderer.lastStats.shadowTexels || still !== moved) throw Error('Unstable shadow at rest');
    renderer.invalidateShadows();
    if (frame() !== moved) throw Error('Partial update differs from a complete redraw');
    if (target) {
      caster.passes.delete('shadow');
      renderer.invalidateShadows();
      if (frame() === moved) throw Error('No visible shadow');
      caster.passes.add('shadow');
      renderer.invalidateShadows();
      frame();
    } else if (moved !== initial) throw Error('Shadow persisted after removal');
  }
  move(left);
  frame();
  output.value = 'Passed · movement, return, removal and idle reuse';
}
document.querySelector('button')!.onclick = () => {
  move(current === left ? right : left);
  frame();
  const updated = renderer.lastStats.shadowTexels;
  frame();
  output.value = `Moved · ${updated} texels updated · ${renderer.lastStats.shadowTexels} at rest`;
};
try { check(); } catch (error) {
  output.value = String(error);
  throw error;
}
