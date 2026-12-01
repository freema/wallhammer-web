// Cases of check:render for the CPU twin of the shader include `<noise>` (`shaderHashU`, `shaderHash2U`,
// `shaderHash3U`, `shaderHash2`, `shaderHash3`, `shaderValueNoise2`, `shaderValueNoise3` of gen-core). The pinned
// numbers were read from the GPU: the GLSL text of render/glsl.ts compiled in Chrome on an Apple M4 Pro (ANGLE on
// Metal), its hash words written out bit for bit and its noise as 32-bit floats. Points with negative coordinates, on
// and next to whole numbers, far from the origin, and seeds 0, 71 and 2^32 − 1. The words must be the same bits; the
// noise within 4e-6 (the GPU interpolates in 32-bit floats; the largest difference seen over 54 points was 1.5e-6).

import type { Result } from './result.ts';
import { fail, pass } from './result.ts';

const SRC = new URL(process.env.RENDER_SRC ?? '../../packages/wallhammer-web/src/', import.meta.url);
const at = (p: string): Promise<Record<string, any>> => import(new URL(p, SRC).href) as Promise<Record<string, any>>;

/** x, y, z, seed, hash3 word, hash2 word (of the floor of x, y, z), vnoise3, vnoise(x, y): read from the GPU. */
const GPU: readonly (readonly [number, number, number, number, number, number, number, number])[] = [
  [-0.5, -1, -2.25, 0, 0x5a43a9bc, 0x458485a, 0.344452918, 0.0974010229],
  [1, 2, 3, 0, 0x98232b32, 0xbe477fa1, 0.594286621, 0.743278503],
  [0.999999, 1.000001, -0.000001, 0, 0xcc6dc6fc, 0x58f54975, 0.234847158, 0.0681198388],
  [-1000.25, 2000.5, -3000.75, 0, 0xd73cc0fc, 0x1a7eeecf, 0.333077103, 0.328665823],
  [65535.5, -65536.5, 131071.25, 0, 0x7057047c, 0x6df76d32, 0.38577047, 0.484296173],
  [-0.5, -1, -2.25, 71, 0x54939e29, 0x21e906c9, 0.246580601, 0.223107398],
  [1, 2, 3, 71, 0xcb67d557, 0x1fae081d, 0.794553101, 0.123749264],
  [0.999999, 1.000001, -0.000001, 71, 0xf346f72f, 0xc9eb5f13, 0.36790213, 0.880855918],
  [-1000.25, 2000.5, -3000.75, 71, 0xfd430a7a, 0xfee4de5b, 0.413627714, 0.425881267],
  [65535.5, -65536.5, 131071.25, 71, 0xc81be9bd, 0xdeb37855, 0.62121433, 0.730172992],
  [-0.5, -1, -2.25, 0xffffffff, 0x794bbee5, 0x9dd8fc34, 0.489972591, 0.338012993],
  [1, 2, 3, 0xffffffff, 0xeeb8cf57, 0xe6a00b4c, 0.932507455, 0.900879562],
  [0.999999, 1.000001, -0.000001, 0xffffffff, 0xf334159a, 0xd3418870, 0.847113371, 0.98746109],
  [-1000.25, 2000.5, -3000.75, 0xffffffff, 0xac002616, 0xad92c66c, 0.559192002, 0.274448931],
  [65535.5, -65536.5, 131071.25, 0xffffffff, 0x74550fe8, 0x7ef56174, 0.462233484, 0.356341571],
];

async function gpuPins(): Promise<Result> {
  const N = await at('gen-core/index.ts');
  if (typeof N.shaderHash3U !== 'function') return fail('no shaderHash3U in gen-core');
  const problems: string[] = [];
  let worst3 = 0;
  let worst2 = 0;
  for (const [x, y, z, s, w3, w2, n3, n2] of GPU) {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const iz = Math.floor(z);
    const a3 = N.shaderHash3U(ix, iy, iz, s);
    const a2 = N.shaderHash2U(ix, iy, s);
    if (a3 !== w3) problems.push(`hash3 word at (${ix}, ${iy}, ${iz}) seed ${s}: ${a3.toString(16)}, GPU ${w3.toString(16)}`);
    if (a2 !== w2) problems.push(`hash2 word at (${ix}, ${iy}) seed ${s}: ${a2.toString(16)}, GPU ${w2.toString(16)}`);
    // The values: the word over 2^32; the GPU's float is the word rounded to 32-bit float first.
    if (N.shaderHash3(ix, iy, iz, s) !== w3 / 4294967296 || N.shaderHash2(ix, iy, s) !== w2 / 4294967296) problems.push(`hash values at seed ${s} are not the words over 2^32`);
    const d3 = Math.abs(N.shaderValueNoise3(x, y, z, s) - n3);
    const d2 = Math.abs(N.shaderValueNoise2(x, y, s) - n2);
    worst3 = Math.max(worst3, d3);
    worst2 = Math.max(worst2, d2);
    if (d3 > 4e-6) problems.push(`vnoise3 at (${x}, ${y}, ${z}) seed ${s}: ${N.shaderValueNoise3(x, y, z, s)}, GPU ${n3}`);
    if (d2 > 4e-6) problems.push(`vnoise at (${x}, ${y}) seed ${s}: ${N.shaderValueNoise2(x, y, s)}, GPU ${n2}`);
  }
  if (problems.length) return fail(problems.slice(0, 6).join('; '));
  return pass(`${GPU.length} points read from the GPU (negative, on and next to whole numbers, ±65536, seeds 0, 71, 2^32 − 1): hash words bit for bit; vnoise3 within ${worst3.toExponential(1)}, vnoise within ${worst2.toExponential(1)}`);
}

async function laws(): Promise<Result> {
  const N = await at('gen-core/index.ts');
  if (typeof N.shaderValueNoise3 !== 'function') return fail('no shaderValueNoise3 in gen-core');
  const problems: string[] = [];
  // On a lattice point the noise is the corner's hash; between, it stays within the corners.
  for (const s of [0, 7, 0xffffffff]) {
    for (const [i, j, k] of [[0, 0, 0], [-1, 3, -7], [40000, -40000, 5]] as const) {
      if (N.shaderValueNoise3(i, j, k, s) !== N.shaderHash3(i, j, k, s)) problems.push(`vnoise3 at the lattice point (${i}, ${j}, ${k}) is not its hash`);
      if (N.shaderValueNoise2(i, j, s) !== N.shaderHash2(i, j, s)) problems.push(`vnoise at the lattice point (${i}, ${j}) is not its hash`);
      const v = N.shaderValueNoise3(i + 0.37, j + 0.61, k + 0.05, s);
      const corners = [0, 1].flatMap((a) => [0, 1].flatMap((b) => [0, 1].map((c) => N.shaderHash3(i + a, j + b, k + c, s))));
      if (v < Math.min(...corners) - 1e-12 || v > Math.max(...corners) + 1e-12) problems.push('vnoise3 leaves the range of its corners');
    }
  }
  // Continuous across a whole number, also below zero.
  for (const x of [-3, 0, 5]) {
    const lo = N.shaderValueNoise3(x - 1e-9, 0.3, -0.7, 9);
    const hi = N.shaderValueNoise3(x + 1e-9, 0.3, -0.7, 9);
    if (Math.abs(hi - lo) > 1e-6) problems.push(`vnoise3 jumps at x = ${x}`);
  }
  // Seeds are taken modulo 2^32; −1 is 2^32 − 1.
  if (N.shaderHash3U(1, 2, 3, -1) !== N.shaderHash3U(1, 2, 3, 0xffffffff) || N.shaderHash2U(1, 2, 2 ** 32 + 5) !== N.shaderHash2U(1, 2, 5)) problems.push('seeds are not taken modulo 2^32');
  // hashU is the shader's: hashU(0) = 0, and a known word.
  if (N.shaderHashU(0) !== 0 || N.shaderHash1(0) !== 0) problems.push('hashU(0) is not 0');
  // Not valueNoise3 of the same module (another corner hash, metres and a cell size).
  const g = await at('gen-core/noise.ts');
  let same = 0;
  for (let i = 0; i < 20; i++) if (Math.abs(N.shaderValueNoise3(i * 0.7, i * 0.3, -i, 5) - g.valueNoise3(i * 0.7, i * 0.3, -i, 1, 5)) < 1e-9) same++;
  if (same > 2) problems.push(`shaderValueNoise3 agrees with valueNoise3 at ${same} of 20 points`);
  if (problems.length) return fail(problems.join('; '));
  return pass('the noise is the hash on lattice points, stays within its corners, is continuous across whole numbers (also below zero); seeds modulo 2^32; it is not valueNoise3');
}

/** The GLSL the twins follow still has the constants and the order they copy. */
async function glslText(): Promise<Result> {
  const { NOISE } = await at('render/glsl.ts');
  const want = [
    'x ^= x >> 16; x *= 0x7feb352dU;',
    'x ^= x >> 15; x *= 0x846ca68bU;',
    'return float(hashU(uint(p.x) * 0x9e3779b1U ^ hashU(uint(p.y) + seed * 0x85ebca6bU))) * (1.0 / 4294967296.0);',
    'return float(hashU(uint(p.x) * 0x9e3779b1U ^ hashU(uint(p.y) * 0xc2b2ae35U ^ hashU(uint(p.z) + seed)))) * (1.0 / 4294967296.0);',
    'return mix(mix(a, b, t.x), mix(c, d, t.x), t.y);',
    'return mix(mix(a, b, t.y), mix(c, d, t.y), t.z);',
    't = t * t * (3.0 - 2.0 * t);',
  ];
  const missing = want.filter((w) => !String(NOISE).includes(w));
  if (missing.length) return fail(`<noise> no longer has: ${missing.join(' | ')}`);
  return pass(`<noise> has the ${want.length} lines the twins copy (the hash's constants, hash2, hash3, the smoothstep and the blends)`);
}

export const NOISE_CASES: [string, () => Promise<Result>][] = [
  ['noise-gpu-pins', gpuPins],
  ['noise-laws', laws],
  ['noise-glsl-text', glslText],
];
