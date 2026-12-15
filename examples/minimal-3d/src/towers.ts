// One resident group mesh, five independently uploaded replacements and a single shadow caster.
import type { PerspectiveOrbitRig } from 'wallhammer-web';
import { AdaptiveLod } from 'wallhammer-web/core';
import { randRange, type HeightField } from 'wallhammer-web/gen-core';
import { MeshBuilder, revolve } from 'wallhammer-web/gen-mesh';
import { MeshLayer, type Material } from 'wallhammer-web/render';
import type { Engine } from 'wallhammer-web/runtime';
import { ISLAND_SIZE_M, SOLID_LAYOUT } from './scene.ts';

interface Tower { x: number; y: number; z: number; height: number }

function towers(group: Tower[], detail: boolean) {
  const builder = new MeshBuilder<null>({
    layout: SOLID_LAYOUT, stride: SOLID_LAYOUT.stride,
    write(view, offset, p, n) {
      for (let i = 0; i < 3; ++i) {
        view.setFloat32(offset + i * 4, p[i]!, true);
        view.setFloat32(offset + 12 + i * 4, n[i]!, true);
      }
    },
  });
  for (const { x, y, z, height: h } of group) {
    // Same anchors, eaves and peaks. Refinement adds courses and subdivides each side into three.
    const profile: [number, number][] = [[1.8, -2]];
    if (detail) {
      for (let k = 1; k <= 3; ++k) {
        const level = h * k / 4;
        profile.push([1.8, level], [1.96, level + 0.08], [1.96, level + 0.32], [1.8, level + 0.4]);
      }
    }
    profile.push([1.8, h], [2.3, h], [0, h + 3]);
    builder.with([1, 0, 0, 0, 1, 0, 0, 0, 1, x, y, z], b => {
      revolve(b, profile, () => null, { segments: detail ? 24 : 8, smooth: false, capStart: true });
    });
  }
  return builder.build();
}

export function towerGroup(engine: Engine<PerspectiveOrbitRig>, material: Material, field: HeightField, seed: number): void {
  const { view, renderer } = engine;
  const x = ISLAND_SIZE_M / 2 + 51, z = ISLAND_SIZE_M / 2;
  const group = Array.from({ length: 5 }, (_, i) => {
    const a = i * 2 * Math.PI / 5;
    const tx = x + Math.sin(a) * 6, tz = z + Math.cos(a) * 6;
    return { x: tx, z: tz, y: field.heightAt(tx, tz), height: randRange(6, 11, seed, i, 12) };
  });
  const bottom = Math.min(...group.map(t => t.y - 2));
  const top = Math.max(...group.map(t => t.y + t.height + 3));
  const centreY = (bottom + top) / 2;
  view.target = [x, centreY, z];
  const radius = Math.hypot(6 + 2.3, (top - bottom) / 2);
  const lod = new AdaptiveLod(390, 310);
  const uniforms = { u_albedo: { vec3: [0.72, 0.51, 0.33] as [number, number, number] }, u_water: { float: 0 }, u_glowShare: { float: 0 } };
  const proxy = renderer.createMesh(towers(group, false), material);
  const parent = new MeshLayer({ name: 'Tower group', material, mesh: proxy, uniforms });
  engine.add(parent);
  const children = group.map(() => {
    const layer = new MeshLayer({ name: 'Tower', material, uniforms, passes: [] });
    engine.add(layer);
    return layer;
  });

  const panel = document.createElement('aside');
  panel.style.cssText = 'position:fixed;top:12px;left:12px;padding:14px;background:#102330ec;color:white;font:14px/1.6 system-ui;border-radius:8px';
  panel.innerHTML = '<strong>Group LOD · island towers</strong><br><output style="white-space:pre-line"></output><br>'
    + '<label><input type="checkbox" checked> Hold last tower</label> <button>Evict detail</button><br>Zoom with the wheel to switch covers.';
  document.body.append(panel);
  const hold = panel.querySelector('input')!;
  const status = panel.querySelector('output')!;
  let ready = 0, lastReady = -1, lastDetail = false;
  hold.onchange = () => engine.invalidate();
  panel.querySelector('button')!.onclick = () => {
    for (const child of children) {
      if (child.mesh) engine.device.deleteMesh(child.mesh);
      child.mesh = null;
    }
    ready = 0;
    lastReady = -1;
    hold.checked = true;
    engine.invalidate();
  };

  renderer.beforeFrame.push(() => {
    const eye = view.eye();
    const distance = Math.hypot(eye[0] - x, eye[1] - centreY, eye[2] - z);
    const detail = lod.update(radius, distance, view.height, view.setup.fovYDeg * Math.PI / 180, ready === group.length);
    // Evaluate readiness before upload. The next frame can use the new mesh, even with the camera stationary.
    if (lod.wantsDetail && ready < group.length - Number(hold.checked)) {
      children[ready]!.mesh = renderer.createMesh(towers([group[ready]!], true), material);
      ++ready;
      engine.invalidate();
    }
    if (ready === lastReady && detail === lastDetail) return;
    lastReady = ready;
    lastDetail = detail;
    hold.disabled = ready === group.length;
    if (detail) parent.passes.delete('color');
    else parent.passes.add('color');
    let bytes = proxy.bytes, triangles = detail ? 0 : proxy.triangles;
    for (const child of children) {
      if (detail) child.passes.add('color');
      else child.passes.delete('color');
      bytes += child.mesh?.bytes ?? 0;
      if (detail) triangles += child.mesh!.triangles;
    }
    const label = (detail ? 'Children' : 'Group') + ' · ' + ready + '/' + group.length + ' ready\n'
      + 'Colour · ' + (detail ? group.length + ' draws' : '1 draw') + ' · ' + triangles + ' triangles\n'
      + 'Shadow caster · 1 group · ' + proxy.triangles + ' triangles\n'
      + 'Resident buffers · ' + bytes.toLocaleString('en-US') + ' bytes';
    if (status.value !== label) status.value = label;
  });
}
