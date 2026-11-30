// Cases of `meshSoundness` (tools mesh-soundness.ts) for check:mesh (cases `sound-…`): the closed bare shapes of
// gen-mesh have no finding, also far from the origin through a transform; each kind of fault made on purpose is found
// with its count (a hole, a flipped triangle, a mesh turned inside out, a fin on an edge, a triangle of no area, two
// parts over a limit, a triangle budget, a part in the air, a flat base on a slope, no triangle at all, indices after
// the last whole triangle) and nothing else is reported for it.

import { box, cylinder, extrude, revolve, sweep } from '../../packages/wallhammer-web/src/gen-mesh/bare-shapes.ts';
import { MeshBuilder } from '../../packages/wallhammer-web/src/gen-mesh/mesh-builder.ts';
import type { VertexFormat } from '../../packages/wallhammer-web/src/gen-mesh/mesh-builder.ts';
import { meshSoundness } from '../../packages/wallhammer-web/src/tools/mesh-soundness.ts';
import type { MeshFindingKind, MeshSoundnessOptions } from '../../packages/wallhammer-web/src/tools/mesh-soundness.ts';
import { fail, pass, timed } from './timed.ts';
import type { Result } from './timed.ts';

const FORMAT: VertexFormat<null> = {
  layout: { stride: 24, attribs: [{ name: 'a_pos', size: 3, type: 'f32', offset: 0 }, { name: 'a_normal', size: 3, type: 'f32', offset: 12 }] },
  stride: 24,
  write(view, o, p, n) {
    for (let k = 0; k < 3; k++) {
      view.setFloat32(o + k * 4, p[k]!, true);
      view.setFloat32(o + 12 + k * 4, n[k]!, true);
    }
  },
};
const none = (): null => null;
const built = (make: (b: MeshBuilder<null>) => void): { P: Float32Array; I: Uint32Array } => {
  const b = new MeshBuilder(FORMAT);
  make(b);
  return { P: Float32Array.from(b.positions()), I: Uint32Array.from(b.indices({ index: 32 })) };
};
const unitBox = (): { P: Float32Array; I: Uint32Array } => built((b) => box(b, [-1, 0, -1], [1, 2, 1], none));

/** The kinds found, with counts, as one text: `kind×count, …` in order. */
const kinds = (P: ArrayLike<number>, I: ArrayLike<number>, o: MeshSoundnessOptions = {}): string =>
  meshSoundness(P, I, o).findings.map((f) => `${f.kind}×${f.count}`).join(', ');

/** A case expecting exactly the given findings (an empty text: none). */
function expect(name: string, make: () => { P: ArrayLike<number>; I: ArrayLike<number>; o?: MeshSoundnessOptions }, want: string): [string, () => Result] {
  return timed(name, 500, () => {
    const { P, I, o } = make();
    if (I.length === 0) return fail('no triangles');
    const got = kinds(P, I, o);
    const detail = `${I.length / 3} triangles: ${got || 'no finding'} (want ${want || 'no finding'})`;
    return got === want ? pass(detail) : fail(detail);
  });
}

const SHAPES: [string, (b: MeshBuilder<null>) => void][] = [
  ['box', (b) => box(b, [-1, 0, -2], [1, 3, 2], none)],
  ['cylinder', (b) => cylinder(b, 1, 0, 2, none, { radiusTop: 0.5, segments: 24 })],
  ['revolve', (b) => revolve(b, [[1, 0], [1.4, 1], [0.6, 2]], none, { segments: 16, capStart: true, capEnd: true })],
  ['revolve-flat', (b) => revolve(b, [[1, 0], [1, 2]], none, { segments: 12, smooth: false, capStart: true, capEnd: true, capFan: false })],
  ['sweep-torus', (b) => {
    const path = Array.from({ length: 16 }, (_, k) => [3 * Math.cos((k / 16) * 2 * Math.PI), 0, 3 * Math.sin((k / 16) * 2 * Math.PI)]);
    sweep(b, path, [[0.5, 0], [0, 0.5], [-0.5, 0], [0, -0.5]], none, { loop: true });
  }],
  ['extrude-concave', (b) => extrude(b, [[0, 0], [2, 0], [2, 1], [1, 1], [1, 2], [0, 2]], 0, 1, none)],
];

export const SOUNDNESS_CASES: [string, () => Result][] = [
  timed('sound-bare-shapes', 1500, () => {
    const lines: string[] = [];
    let bad = 0;
    for (const [name, make] of SHAPES) {
      const { P, I } = built(make);
      const s = meshSoundness(P, I, { label: name, maxParts: 1 });
      // Far from the origin, turned a quarter about y: still closed and outward.
      const far = meshSoundness(P, I, { label: name, maxParts: 1, transform: [0, 0, -1, 0, 1, 0, 1, 0, 0, 2e5, 30, -1e5], weld: 1e-3 });
      if (!s.ok || !far.ok || I.length === 0 || !(s.volume > 0)) {
        bad++;
        lines.push(`${name}: ${[...s.findings, ...far.findings].map((f) => f.detail).join('; ') || `volume ${s.volume}`}`);
      }
    }
    const detail = `${SHAPES.length} closed shapes, ${bad} with a finding`;
    return SHAPES.length > 0 && bad === 0 ? pass(detail) : fail(`${detail}: ${lines.join(' | ')}`);
  }),
  expect('sound-hole', () => {
    const { P, I } = unitBox();
    return { P, I: I.subarray(0, I.length - 3) };
  }, 'open-edge×3'),
  expect('sound-flipped-triangle', () => {
    const { P, I } = unitBox();
    const J = Uint32Array.from(I);
    [J[1], J[2]] = [J[2]!, J[1]!];
    return { P, I: J };
  }, 'flipped-edge×3'),
  expect('sound-inside-out', () => {
    const { P, I } = unitBox();
    const J = Uint32Array.from(I);
    for (let t = 0; t < J.length; t += 3) [J[t + 1], J[t + 2]] = [J[t + 2]!, J[t + 1]!];
    return { P, I: J };
  }, 'inward×1'),
  expect('sound-fin', () => {
    const { P, I } = unitBox();
    // A third triangle on the first triangle's first edge, out to a new point.
    const Q = Float32Array.from([...P, 0, 5, 0]);
    const n = P.length / 3;
    return { P: Q, I: Uint32Array.from([...I, I[0]!, I[1]!, n]) };
  }, 'open-edge×2, non-manifold-edge×1'),
  expect('sound-degenerate', () => {
    const { P, I } = unitBox();
    return { P, I: Uint32Array.from([...I, I[0]!, I[0]!, I[1]!]) };
  }, 'degenerate×1'),
  expect('sound-parts-over-limit', () => {
    const { P, I } = built((b) => {
      box(b, [0, 0, 0], [1, 1, 1], none);
      box(b, [3, 0, 0], [4, 1, 1], none);
    });
    return { P, I, o: { maxParts: 1 } };
  }, 'parts×2'),
  expect('sound-budget', () => {
    const { P, I } = unitBox();
    return { P, I, o: { maxTriangles: 10 } };
  }, 'budget×12'),
  expect('sound-floating', () => {
    const { P, I } = built((b) => {
      box(b, [0, 0, 0], [1, 1, 1], none);
      box(b, [0.2, 1, 0.2], [0.8, 1.5, 0.8], none); // stands on the first
      box(b, [3, 2, 0], [4, 3, 1], none); // in the air
    });
    return { P, I, o: { heightAt: () => 0 } };
  }, 'floating×1'),
  expect('sound-on-flat-ground', () => {
    const { P, I } = unitBox();
    return { P, I, o: { heightAt: () => 0.01 } };
  }, ''),
  expect('sound-hovering-on-slope', () => {
    const { P, I } = unitBox();
    // Ground rising along x, 0.3 m per m: the base touches at x = +1 and stands 0.3 m over the ground at x = −1.
    return { P, I, o: { heightAt: (x: number) => 0.3 * x } };
  }, `hovering×${(() => {
    // Every copy of the base's two corners at x = −1 (the box writes its corners once per face).
    const { P } = unitBox();
    let n = 0;
    for (let k = 0; k < P.length; k += 3) if (P[k] === -1 && P[k + 1] === 0) n++;
    return n;
  })()}`),
  timed('sound-empty-and-cut', 500, () => {
    // A mesh with no triangle is no sound shell (also as a soup without vertices, also when not closed); one or two
    // indices after the last whole triangle are a cut record.
    const { P, I } = unitBox();
    const runs: [string, ArrayLike<number>, ArrayLike<number> | null, MeshSoundnessOptions, string][] = [
      ['no indices', P, new Uint32Array(0), {}, 'empty×0'],
      ['no vertices, a soup', new Float32Array(0), null, {}, 'empty×0'],
      ['no indices, an open surface', P, new Uint32Array(0), { closed: false }, 'empty×0'],
      ['one index after the box', P, Uint32Array.from([...I, 0]), {}, 'incomplete×1'],
      ['two indices after the box', P, Uint32Array.from([...I, 0, 1]), {}, 'incomplete×2'],
      ['the box', P, I, {}, ''],
    ];
    const out = runs.map(([name, p, i, o, want]) => {
      const r = meshSoundness(p, i, o);
      const got = r.findings.map((f) => `${f.kind}×${f.count}`).join(', ');
      return { name, got, want, ok: got === want && r.ok === (want === '') };
    });
    const bad = out.filter((r) => !r.ok);
    const detail = out.map((r) => `${r.name}: ${r.got || 'no finding'}`).join('; ');
    return bad.length === 0 ? pass(detail) : fail(`${detail} (want ${bad.map((r) => `${r.name}: ${r.want || 'no finding'}`).join('; ')})`);
  }),
];

/** The kinds of finding, all of which the cases above produce. */
export const SOUNDNESS_KINDS: readonly MeshFindingKind[] = ['open-edge', 'non-manifold-edge', 'flipped-edge', 'inward', 'degenerate', 'parts', 'budget', 'floating', 'hovering', 'empty', 'incomplete'];
