// Cases of the copies that stand (`StandingSetLayer`): which records reach the graphics card, against an
// `InstanceSetLayer` with the same records; and the ready materials with vertex or stepped lighting.

import { mat34Multiply, mat34RotationY, mat34Scaling, mat34Translation } from '../../packages/wallhammer-web/src/base/index.ts';
import type { MeshData } from '../../packages/wallhammer-web/src/base/index.ts';
import { SteppedOrthoRig } from '../../packages/wallhammer-web/src/camera/index.ts';
import { definePalette } from '../../packages/wallhammer-web/src/core/index.ts';
import { rand } from '../../packages/wallhammer-web/src/gen-core/index.ts';
import { InstanceSetLayer, StandingSetLayer, instanceSet, litMaterial, pushInstance, toonMaterial, vertexLitMaterial } from '../../packages/wallhammer-web/src/render/index.ts';
import type { InstanceSet, VertexLitMaterialOptions } from '../../packages/wallhammer-web/src/render/index.ts';
import { createEngine } from '../../packages/wallhammer-web/src/runtime/index.ts';
import { fakeCanvas, installPageStandIns } from '../post/gl-trace.ts';
import type { FakeGlState } from '../post/gl-trace.ts';
import { fail, pass } from './result.ts';
import type { Result } from './result.ts';

const LAYOUT = { stride: 24, attribs: [{ name: 'a_pos', size: 3, type: 'f32', offset: 0 }, { name: 'a_normal', size: 3, type: 'f32', offset: 12 }] } as const;
/** An upright wedge 1 m wide and 2 m high. */
const WEDGE: MeshData = { layout: LAYOUT, vertices: new Float32Array([-0.5, 0, 0, 0, 0, 1, 0.5, 0, 0, 0, 0, 1, 0, 2, 0.5, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]), count: 3 };
const SIDE = 1000;
const KINDS = 8;
const EACH = 1000;

/** The same records every time: turned, scaled, tilted copies strewn over a square kilometre. */
function strewn(): InstanceSet[] {
  let drawn = 0;
  const rng = { next: (): number => rand(77, drawn++) };
  return Array.from({ length: KINDS }, (_, k) => {
    const set = instanceSet(WEDGE, EACH + 8, { name: `kind ${k}` });
    for (let i = 0; i < EACH; i++) {
      const s = 0.5 + rng.next() * 3;
      const m = mat34Multiply(mat34Translation(rng.next() * SIDE, rng.next() * 6, rng.next() * SIDE), mat34Multiply(mat34RotationY(rng.next() * 7), mat34Scaling(s, s, s)));
      pushInstance(set, m, 1, 1, 1, i);
    }
    return set;
  });
}

function scene(log: string[]) {
  const state: FakeGlState = { width: 390, height: 844, lost: false, extensions: new Set(['EXT_clip_control', 'EXT_color_buffer_float', 'EXT_color_buffer_half_float']) };
  const view = new SteppedOrthoRig({ yawDeg: 45, pitchDegByZoom: [35], pxPerMeterByZoom: [4] }, { state: { center: { x: 500, z: 500 } } });
  view.bounds = { minX: 0, maxX: SIDE, minZ: 0, maxZ: SIDE };
  const engine = createEngine({ canvas: fakeCanvas(log, state), view, palette: definePalette({ a: '#808080' }), background: [0.1, 0.1, 0.1], environment: { mode: 'fixed' } });
  engine.renderer.bounds = { min: [0, 0, 0], max: [SIDE, 20, SIDE] };
  return { engine, view };
}

/** Which copies a layer keeps, against every corner of every copy projected; what it uploads; what a change does. */
function standingSets(): Result {
  installPageStandIns();
  const problems: string[] = [];
  const { engine, view } = scene([]);
  try {
    const { renderer } = engine;
    const material = renderer.material(vertexLitMaterial({ name: 'standing', layout: LAYOUT, instanced: true, receive: 'vertex' }));
    const sets = strewn();
    const layer = new StandingSetLayer(renderer, { material, chunkM: 32 });
    for (const s of sets) layer.add(s);
    engine.add(layer);
    engine.renderNow();
    const total = KINDS * EACH;
    // Every copy with a corner in the picture must be there: its number is in the free value d.
    const missing = (): number => {
      let n = 0;
      for (const s of sets) {
        const kept = new Set<number>();
        const e = (layer as unknown as { entries: { set: InstanceSet; view: { data: Float32Array; mesh: { instances: number } } }[] }).entries.find((x) => x.set === s)!;
        for (let i = 0; i < e.view.mesh.instances; i++) kept.add(e.view.data[i * 16 + 15]!);
        for (let i = 0; i < s.count; i++) {
          const d = s.data.subarray(i * 16, i * 16 + 16);
          let seen = false;
          for (let v = 0; v < 3; v++) {
            const p = [0, 1, 2].map((k) => (WEDGE.vertices as Float32Array)[v * 6 + k]!) as [number, number, number];
            const w = [0, 1, 2].map((k) => d[k]! * p[0] + d[3 + k]! * p[1] + d[6 + k]! * p[2] + d[9 + k]!) as [number, number, number];
            const [x, y] = view.project(w);
            if (x >= 0 && x <= view.width && y >= 0 && y <= view.height) seen = true;
          }
          if (seen && !kept.has(d[15]!)) n++;
        }
      }
      return n;
    };
    const drawn = layer.drawnInstances;
    if (layer.instances !== total || drawn <= 0 || drawn > total / 4) problems.push(`drew ${drawn} of ${layer.instances}`);
    let lost = missing();
    // A small pan stays within the same chunks now and then: then nothing is uploaded.
    let quiet = 0;
    for (let i = 0; i < 60; i++) {
      const before = layer.uploads;
      view.panPixels(3, 1);
      engine.renderNow();
      if (layer.uploads === before) quiet++;
      if (i % 20 === 0) lost += missing();
    }
    if (lost) problems.push(`${lost} copies in the picture were not drawn`);
    if (quiet < 20) problems.push(`only ${quiet} of 60 frames of a pan uploaded nothing`);
    // A set that changed is sorted again and the shadows with it.
    const count = (): number => renderer.lastStats.shadowTriangles;
    engine.renderNow();
    const still = layer.uploads;
    pushInstance(sets[0]!, [1, 0, 0, 0, 1, 0, 0, 0, 1, view.centerX, 0, view.centerZ], 1, 1, 1, 5000);
    engine.renderNow();
    if (layer.uploads === still || layer.instances !== total + 1 || missing() || count() === 0) problems.push('a new copy did not come into the picture and the shadow map');
    sets[1]!.visible = false;
    engine.renderNow();
    if (layer.instances !== total + 1 - EACH) problems.push('a hidden set was drawn');
    // Far away nothing is left, and no draw is made (a mesh with 0 instances would be drawn once).
    view.bounds = { minX: -9000, maxX: 9000, minZ: -9000, maxZ: 9000 };
    view.setState({ center: { x: 8000, z: 8000 } });
    engine.renderNow();
    if (layer.drawnInstances !== 0) problems.push(`${layer.drawnInstances} copies drawn far away`);
    layer.dispose();
    if (layer.sets.length) problems.push('dispose left sets');
    const detail = `${total} copies in ${KINDS} sets, a phone's picture of 98 × 211 m: ${drawn} drawn, none missing; ${quiet} of 60 frames of a pan upload nothing`;
    return problems.length ? fail(`${problems.join(', ')} | ${detail}`) : pass(detail);
  } finally {
    engine.dispose();
  }
}

/** The numbers for the documentation: the same copies in both layers, 120 frames of a pan on the fake device. */
function standingSetsCost(): Result {
  installPageStandIns();
  const run = (kind: 'instance' | 'standing'): { drawn: number; bytes: number; ms: number; calls: number } => {
    const log: string[] = [];
    const { engine, view } = scene(log);
    try {
      const { renderer } = engine;
      const material = renderer.material(vertexLitMaterial({ name: kind, layout: LAYOUT, instanced: true }));
      const layer = kind === 'instance' ? new InstanceSetLayer(renderer, { material, shadowCasters: 'static' }) : new StandingSetLayer(renderer, { material });
      for (const s of strewn()) layer.add(s);
      engine.add(layer);
      engine.renderNow();
      let bytes = 0;
      const write = renderer.device.writeBuffer.bind(renderer.device);
      renderer.device.writeBuffer = (b, d, n, ...rest) => ((bytes += n * d.BYTES_PER_ELEMENT), write(b, d, n, ...rest));
      let drawn = 0;
      let ms = 0;
      log.length = 0;
      for (let i = 0; i < 120; i++) {
        view.panPixels(5, 3);
        const t = performance.now();
        engine.renderNow();
        ms += performance.now() - t;
        drawn += renderer.lastStats.instancesVisible;
      }
      return { drawn: drawn / 120, bytes: bytes / 120, ms: ms / 120, calls: log.filter((l) => l.startsWith('drawElementsInstanced')).length / 120 };
    } finally {
      engine.dispose();
    }
  };
  run('instance');
  const a = run('instance');
  const b = run('standing');
  const detail = `per frame of a pan: InstanceSetLayer ${a.drawn} copies, ${a.calls} instanced draws, ${a.ms.toFixed(2)} ms; StandingSetLayer ${Math.round(b.drawn)} copies, ${b.calls} draws, ${(b.bytes / 1024).toFixed(0)} KiB uploaded, ${b.ms.toFixed(2)} ms`;
  return b.drawn > 0 && b.drawn < a.drawn / 4 && a.drawn === KINDS * EACH ? pass(detail) : fail(detail);
}

/** What the vertex-lit material says and refuses; what its pixels are left with. */
function vertexLit(): Result {
  const problems: string[] = [];
  const color = (receive: 'sharp' | 'soft' | 'vertex' | 'none'): { vs: string; fs: string } => vertexLitMaterial({ name: receive, layout: LAYOUT, receive }).passes.color as { vs: string; fs: string };
  for (const r of ['sharp', 'soft', 'vertex', 'none'] as const) {
    const { vs, fs } = color(r);
    if (!vs.includes('shadeSurface(')) problems.push(`${r}: the vertex shader does not light`);
    if (fs.includes('shadeSurface(')) problems.push(`${r}: the pixels light`);
    if (fs.includes('sunVisibility') !== (r === 'sharp' || r === 'soft')) problems.push(`${r}: the pixels ${fs.includes('sunVisibility') ? 'ask' : 'do not ask'} for the shadow`);
    if (vs.includes('sunVisibility(') !== (r === 'vertex')) problems.push(`${r}: wrong lookup at the vertex`);
  }
  const lit = litMaterial({ name: 'a', layout: LAYOUT, instanced: true });
  const vertex = vertexLitMaterial({ name: 'a', layout: LAYOUT, instanced: true });
  if (JSON.stringify(lit.attribs) !== JSON.stringify(vertex.attribs) || JSON.stringify(lit.passes.shadow) !== JSON.stringify(vertex.passes.shadow)) problems.push('other locations or another shadow pass than litMaterial');
  if (vertexLitMaterial({ name: 'a', layout: LAYOUT, castShadows: false }).passes.shadow) problems.push('casts although told not to');
  let refused = false;
  try {
    vertexLitMaterial({ name: 'bad', layout: { stride: 12, attribs: [LAYOUT.attribs[0]] } });
  } catch (e) {
    refused = String(e).includes('vertexLitMaterial bad');
  }
  if (!refused) problems.push('a layout without a normal was taken');
  // A light of its own: nothing of the environment's, the colours as they are, blending by `alpha`.
  const light = { toSun: [0, 3, 4], sun: [0.5, 0.5, 0.25], sky: [0.75, 0.75, 1], ground: [0.5, 0.5, 0.5] } as const;
  const own = vertexLitMaterial({ name: 'own', layout: LAYOUT, albedo: [0.1, 0.2, 0.3], light, alpha: 0.25, pixel: 'col += fract(v_world.x);' }).passes.color as { vs: string; fs: string };
  if (/shadeSurface|sunVisibility|<surface>/.test(own.vs + own.fs)) problems.push('a fixed light asks for the environment');
  if (!own.vs.includes('vec3(0.0, 0.6, 0.8)')) problems.push('the direction of a fixed light is not of length 1');
  if (!own.vs.includes('v_alpha = 0.25') || !own.fs.includes('vec4(col, v_alpha)')) problems.push('alpha is lost');
  if (!own.vs.includes('out vec3 v_world') || !own.fs.includes('in vec3 v_world') || !own.fs.includes('col += fract(v_world.x);')) problems.push('`pixel` does not get the place');
  if (color('none').fs.includes('v_world') || color('none').fs.includes('v_alpha')) problems.push('a plain material carries more than it needs');
  for (const o of [{ receive: 'sharp' }, { pointLights: true }] as Partial<VertexLitMaterialOptions>[]) {
    let taken = true;
    try {
      vertexLitMaterial({ name: 'bad', layout: LAYOUT, light, ...o });
    } catch {
      taken = false;
    }
    if (taken) problems.push(`a fixed light with ${Object.keys(o).join()} was taken`);
  }
  return problems.length ? fail(problems.join(', ')) : pass('lit at the vertices in all four kinds of `receive`; locations and shadow pass as litMaterial; a layout without a normal refused; a fixed light takes nothing from the environment');
}

function toon(): Result {
  const options = { name: 'paint', layout: LAYOUT, instanced: true, albedo: 'v_extra.rgb' };
  const lit = litMaterial(options);
  const paint = toonMaterial({ ...options, pixel: 'col += vec3(light);', steps: 4, shadowTint: '#223355', lightTint: [1, 1, 1] });
  const shader = (desc: typeof paint) => (desc.passes.color as { fs: string }).fs;
  if (JSON.stringify(lit.attribs) !== JSON.stringify(paint.attribs) || JSON.stringify(lit.passes.shadow) !== JSON.stringify(paint.passes.shadow)) return fail('instance locations or shadow pass differ');
  if (!['v_extra.rgb', 'sunVisibility(', 'col += vec3(light);', ', 4, float('].every((s) => shader(paint).includes(s))) return fail('missing instance colour, shadow, hook or step count');
  const sharp = toonMaterial({ ...options, receive: 'sharp', castShadows: false });
  const unshadowed = toonMaterial({ ...options, receive: 'none' });
  if (!shader(sharp).includes('sunVisibilitySharp(') || sharp.passes.shadow || !unshadowed.passes.shadow || shader(unshadowed).includes('<shadow>')) return fail('casting and receiving shadows are coupled');
  for (const bad of [{ steps: 1 }, { steps: 2.5 }, { steps: 9 }, { strength: NaN }, { softness: 0.6 }, { lightTint: 'red' }, { shadowTint: [1, -1, 0] as const }, { layout: { stride: 12, attribs: [LAYOUT.attribs[0]] } }]) {
    try {
      toonMaterial({ ...options, ...bad });
      return fail('accepted ' + JSON.stringify(bad));
    } catch { /* refused */ }
  }
  return pass('instanced layout and shadow pass match litMaterial, three shadow settings, fragment hook and invalid inputs');
}

export const STANDING_SET_CASES: [string, () => Result | Promise<Result>][] = [
  ['standing-sets', standingSets],
  ['standing-sets-cost', standingSetsCost],
  ['vertex-lit-material', vertexLit],
  ['toon-material', toon],
];
