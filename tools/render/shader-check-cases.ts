// Cases of check:render for the shader check of the device (`Device.checkPrograms`): a fake context whose driver
// rejects a stage that contains `BROKEN` (its log names the line, as drivers do) and a link whose fragment stage
// contains `NOLINK`. The check reports one fault per failed program with the stage, the log and the lines around the
// named line, reports them again on the next call without throwing, and a failed program still throws on its first
// use (once), as without the check. Includes that need others are expanded in order, each once, and a fault in an
// include names it and its own line; `<surface>` brings its includes and `litMaterial` compiles.

import assert from 'node:assert/strict';
import { PerspectiveOrbitRig } from '../../packages/wallhammer-web/src/camera/index.ts';
import { definePalette } from '../../packages/wallhammer-web/src/core/index.ts';
import { LIGHTING, SKY_FALLBACK, SURFACE_GLSL } from '../../packages/wallhammer-web/src/env/index.ts';
import { Device } from '../../packages/wallhammer-web/src/gpu/device.ts';
import { NOISE, expandIncludes, litMaterial } from '../../packages/wallhammer-web/src/render/index.ts';
import type { IncludeEntry } from '../../packages/wallhammer-web/src/render/index.ts';
import { createEngine } from '../../packages/wallhammer-web/src/runtime/index.ts';
import { HEIGHT_FIELD_LAYOUT } from '../../packages/wallhammer-web/src/gen-mesh/index.ts';
import { fakeCanvas, fakeGl, installPageStandIns } from '../post/gl-trace.ts';
import { pass, type Result } from './result.ts';

const VS = ['#version 300 es', 'in vec3 a_position;', 'void main() {', '  gl_Position = vec4(a_position, 1.0);', '}'].join('\n');
const FS = ['#version 300 es', 'precision highp float;', 'out vec4 o_colour;', 'void main() {', '  o_colour = vec4(1.0);', '}'].join('\n');
const BROKEN_VS = VS.replace('vec4(a_position, 1.0)', 'vec4(BROKEN, 1.0)');
const BROKEN_FS = FS.replace('vec4(1.0)', 'BROKEN');
const NOLINK_FS = FS.replace('void main', '// NOLINK\nvoid main');

/** A fake context whose driver fails what the sources above ask for. */
function failingContext(): WebGL2RenderingContext {
  const log: string[] = [];
  const gl = fakeGl(log, { width: 8, height: 8, lost: false, extensions: new Set() });
  const sources = new Map<unknown, string>();
  const attached = new Map<unknown, unknown[]>();
  const broken = (shader: unknown): boolean => (sources.get(shader) ?? '').includes('BROKEN');
  const brokenLine = (shader: unknown): number => (sources.get(shader) ?? '').split('\n').findIndex((l) => l.includes('BROKEN')) + 1;
  return new Proxy(gl, {
    get(target, key) {
      const own = Reflect.get(target, key) as unknown;
      switch (key) {
        case 'shaderSource':
          return (s: unknown, src: string) => (sources.set(s, src), (own as (...a: unknown[]) => void)(s, src));
        case 'attachShader':
          return (p: unknown, s: unknown) => (attached.set(p, [...(attached.get(p) ?? []), s]), (own as (...a: unknown[]) => void)(p, s));
        case 'getShaderParameter':
          return (s: unknown) => !broken(s);
        case 'getShaderInfoLog':
          return (s: unknown) => (broken(s) ? `ERROR: 0:${brokenLine(s)}: 'BROKEN' : undeclared identifier\nERROR: 1 compilation errors.  No code generated.` : '');
        case 'getProgramParameter':
          return (p: unknown) => !(attached.get(p) ?? []).some((s) => broken(s) || (sources.get(s) ?? '').includes('NOLINK'));
        case 'getProgramInfoLog':
          return () => 'error: varying not written by the vertex stage';
        default:
          return own;
      }
    },
  });
}

function reportedFaults(): Result {
  const device = new Device(failingContext());
  const good = device.program('good', VS, FS);
  const vertex = device.program('bad vertex', BROKEN_VS, FS);
  const fragment = device.program('bad fragment', VS, BROKEN_FS);
  device.program('no link', VS, NOLINK_FS);
  const faults = device.checkPrograms();
  assert.deepEqual(faults.map((f) => [f.label, f.stage]), [['bad vertex', 'vertex'], ['bad fragment', 'fragment'], ['no link', 'link']]);
  const [v, f, l] = faults as [(typeof faults)[0], (typeof faults)[0], (typeof faults)[0]];
  assert.match(v.log, /0:4: 'BROKEN'/);
  assert.deepEqual(v.lines, ['    1: #version 300 es', '    2: in vec3 a_position;', '    3: void main() {', '>   4:   gl_Position = vec4(BROKEN, 1.0);', '    5: }']);
  assert.ok(f.lines.some((s) => s.startsWith('>   5:') && s.includes('BROKEN')), 'the fragment fault marks its line');
  assert.match(l.log, /varying/);
  assert.deepEqual(l.lines, []);
  // Reported again, without throwing.
  assert.deepEqual(device.checkPrograms().map((x) => x.label), ['bad vertex', 'bad fragment', 'no link']);
  assert.equal(device.compiling(), 0);
  // The first use still throws (once), as without the check; a good program does not.
  good.use();
  assert.throws(() => vertex.use(), /Shader bad vertex \(vertex\) failed to compile:[^]*>   4:   gl_Position = vec4\(BROKEN/);
  vertex.use();
  assert.throws(() => fragment.loc('u_x'), /bad fragment \(fragment\) failed to compile/);
  return pass('a broken vertex stage, a broken fragment stage and a failed link are reported with their logs and lines, again on the next call, and still throw on first use');
}

function lazyUse(): Result {
  const device = new Device(failingContext());
  const p = device.program('unchecked', VS, NOLINK_FS);
  assert.throws(() => p.use(), /Program unchecked failed to link: error: varying/);
  p.use();
  assert.deepEqual(device.checkPrograms().map((x) => [x.label, x.stage]), [['unchecked', 'link']]);
  return pass('without the check the first use throws the fault; a later check reports it without throwing');
}

/** Includes of a small registry: b needs a, c needs b and a, d is unknown to everyone, x and y need each other. */
const REGISTRY: Record<string, IncludeEntry> = {
  header: { glsl: '#version 300 es\nprecision highp float;\n', needs: [] },
  a: { glsl: 'float a() { return 1.0; }\n', needs: [] },
  b: { glsl: 'float b() { return a() + 1.0; }\nfloat b2() { return BROKEN; }\n', needs: ['a'] },
  c: { glsl: 'float c() { return b() + a(); }\n', needs: ['b', 'a'] },
  e: { glsl: 'float e() { return 0.0; }\n', needs: ['d'] },
  x: { glsl: '\n', needs: ['y'] },
  y: { glsl: '\n', needs: ['x'] },
};
const find = (name: string): IncludeEntry | undefined => REGISTRY[name];

function includeNeeds(): Result {
  // A source that lists every include in its order expands as a plain replacement would.
  const listed = '#include <header>\n#include <a>\n#include <b>\nvoid main() {}';
  const plain = listed.replace(/^#include <([\w-]+)>\n/gm, (_, n: string) => REGISTRY[n]!.glsl);
  assert.equal(expandIncludes(listed, find).text, plain);
  // Needs come first, each include once; a later line of an include already written adds nothing.
  const short = expandIncludes('#include <header>\n#include <c>\n#include <a>\nvoid main() {}', find).text;
  assert.equal(short, REGISTRY.header!.glsl + REGISTRY.a!.glsl + REGISTRY.b!.glsl + REGISTRY.c!.glsl + 'void main() {}');
  assert.equal(expandIncludes('#include <header>\n#include <a>\n#include <a>\nx', find).text, REGISTRY.header!.glsl + REGISTRY.a!.glsl + 'x');
  assert.throws(() => expandIncludes('#include <e>\n', find), /Unknown shader include <d>, needed by <e>/);
  assert.throws(() => expandIncludes('#include <zz>\n', find), /Unknown shader include <zz>$/);
  assert.throws(() => expandIncludes('#include <x>\n', find), /in a circle: <x> → <y> → <x>/);
  return pass('needs are written before the include that needs them, every include once, a listed source is unchanged; an unknown need names who needs it; a circle throws');
}

function includeLines(): Result {
  // The fault of a line that came from an include names the include and its own line.
  const src = '#include <header>\n#include <c>\nout vec4 o;\nvoid main() { o = vec4(c()); }';
  const out = expandIncludes(src, find);
  const at = out.text.split('\n').findIndex((l) => l.includes('BROKEN')) + 1;
  const device = new Device(failingContext());
  device.noteSourceOrigins(out.text, out.stretches);
  const p = device.program('mapped', VS, out.text);
  const [f] = device.checkPrograms();
  assert.ok(f, 'the broken include is reported');
  assert.deepEqual(f.spots, [{ at, include: 'b', line: 2 }]);
  assert.ok(f.lines.some((l) => l.startsWith(`>${String(at).padStart(4)} <b>:2: `)), `the named line shows its origin: ${f.lines.join(' | ')}`);
  assert.ok(f.lines.some((l) => / own:\d+: out vec4 o;/.test(l)), 'own lines are marked as own');
  assert.throws(() => p.use(), new RegExp(`line ${at} is line 2 of <b>`));
  // Without a line map the fault keeps the plain numbering.
  const plain = new Device(failingContext());
  plain.program('plain', VS, out.text);
  const [g] = plain.checkPrograms();
  assert.deepEqual(g!.spots, [{ at, include: null, line: at }]);
  assert.ok(g!.lines.some((l) => l.startsWith(`>${String(at).padStart(4)}: `)));
  return pass('a fault in an include names the include and its own line (spots, quoted lines, the thrown error); own lines say own; without a map the numbering is as before');
}

function surfaceInclude(): Result {
  installPageStandIns();
  const engine = createEngine({
    canvas: fakeCanvas([], { width: 64, height: 48, lost: false, extensions: new Set() }),
    view: new PerspectiveOrbitRig({}, { state: { yawDeg: 30, pitchDeg: 20, distance: 50 } }),
    palette: definePalette({ a: '#808080' }),
    background: [0.1, 0.1, 0.1],
    environment: { mode: 'day', hour: 13 },
  });
  const r = engine.renderer;
  const fs = r.resolve('#include <header>\n#include <surface>\nout vec4 o;\nvoid main() {}');
  // `<surface>` brings noise, lighting and sky before it, in that order, once each.
  const at = (text: string): number => fs.indexOf(text);
  assert.ok(at(NOISE) > 0 && at(LIGHTING) > at(NOISE) && at(SKY_FALLBACK) > at(LIGHTING) && at(SURFACE_GLSL) > at(SKY_FALLBACK), 'noise, lighting, sky, surface in order');
  assert.equal(fs.split(NOISE).length, 2, 'noise once');
  // The same text as a source that lists them by hand.
  assert.equal(fs, r.resolve('#include <header>\n#include <noise>\n#include <lighting>\n#include <sky>\n#include <surface>\nout vec4 o;\nvoid main() {}'));
  // A lit material compiles on the fake context with its shadow pass.
  const m = r.material(litMaterial({ name: 'lit check', layout: HEIGHT_FIELD_LAYOUT, albedo: [0.45, 0.47, 0.3] }));
  assert.deepEqual(m.passes.sort(), ['color', 'shadow']);
  engine.dispose();
  return pass('<surface> brings <noise>, <lighting> and <sky> in order, once each, the same text as listed by hand; litMaterial compiles');
}

export const SHADER_CHECK_CASES: [string, () => Result][] = [
  ['gpu-shader-check', reportedFaults],
  ['gpu-shader-check-lazy', lazyUse],
  ['render-include-needs', includeNeeds],
  ['render-include-lines', includeLines],
  ['render-surface-include', surfaceInclude],
];
