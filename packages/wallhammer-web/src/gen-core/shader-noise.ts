// The integer hash and the value noise of the shader include `<noise>` (render), on the CPU: for a query on the CPU of
// a field the GPU draws (where is the fog thick, does a cloud cover this place), and for data the CPU makes that must
// line up with what a shader computes from the same lattice. Pure, no allocation.
//
// The GLSL, for reference (render/glsl.ts, `NOISE`):
//   uint hashU(uint x)                         the integer hash
//   float hash1(uint x)                        hashU(x) / 2^32
//   float hash2(ivec2 p, uint seed)            hashU(uint(p.x) * 0x9e3779b1 ^ hashU(uint(p.y) + seed * 0x85ebca6b)) / 2^32
//   float hash3(ivec3 p, uint seed)            hashU(uint(p.x) * 0x9e3779b1 ^ hashU(uint(p.y) * 0xc2b2ae35 ^ hashU(uint(p.z) + seed))) / 2^32
//   float vnoise(vec2 p, uint seed)            smooth value noise over the lattice of whole numbers, 0–1
//   float vnoise3(vec3 p, uint seed)           the same in three dimensions
//
// Units: the noise's argument is in lattice cells (one cell between two whole numbers); a shader that wants features
// of `sizeM` metres calls `vnoise3(q / sizeM, seed)`, and so does the CPU with `shaderValueNoise3(x / sizeM, …)`. A
// lattice coordinate is the floor of the argument as a 32-bit integer (a negative one as its two's complement, as
// GLSL's `uint(int)` reads it), so arguments must lie within ±2^31 cells. Seeds are unsigned 32-bit integers (other
// numbers are taken modulo 2^32).
//
// How close to the GPU: the words (`shaderHashU`, `shaderHash2U`, `shaderHash3U`) are the shader's bit for bit. The
// values 0–1 are the word divided by 2^32 in double precision; the shader's `float()` first rounds the word to 24
// bits, so a value differs from the GPU's by less than 2^-24 (6e-8), and `Math.fround(word) / 2 ** 32` is the GPU's
// exactly. The noise is interpolated in double precision (the GPU in 32-bit floats): within about 2e-6 of it.
//
// This is not `valueNoise2` / `valueNoise3` of this module (noise.ts): those take metres and a cell size and hash the
// corners with `hashInts`, a different hash; their values differ everywhere.

/** GLSL's `mix` as the twins write it: p + (q − p) t. */
function mix(p: number, q: number, t: number): number {
  return p + (q - p) * t;
}

/** `hashU` of `<noise>`: the integer hash of an unsigned 32-bit word. */
export function shaderHashU(x: number): number {
  x >>>= 0;
  x = (x ^ (x >>> 16)) >>> 0;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x = (x ^ (x >>> 15)) >>> 0;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  return (x ^ (x >>> 16)) >>> 0;
}

/** `hash1` of `<noise>`: `shaderHashU(x) / 2^32`, 0 ≤ value < 1. */
export function shaderHash1(x: number): number {
  return shaderHashU(x) / 4294967296;
}

/** The word of `hash2(ivec2(ix, iy), seed)` of `<noise>`, before the shader turns it into a float. */
export function shaderHash2U(ix: number, iy: number, seed: number): number {
  return shaderHashU((Math.imul(ix >>> 0, 0x9e3779b1) ^ shaderHashU(((iy >>> 0) + Math.imul(seed >>> 0, 0x85ebca6b)) >>> 0)) >>> 0);
}

/** `hash2(ivec2(ix, iy), seed)` of `<noise>` at the integer lattice point (ix, iy): 0 ≤ value < 1. */
export function shaderHash2(ix: number, iy: number, seed: number): number {
  return shaderHash2U(ix, iy, seed) / 4294967296;
}

/** The word of `hash3(ivec3(ix, iy, iz), seed)` of `<noise>`, before the shader turns it into a float. */
export function shaderHash3U(ix: number, iy: number, iz: number, seed: number): number {
  const hz = shaderHashU(((iz >>> 0) + (seed >>> 0)) >>> 0);
  const hy = shaderHashU((Math.imul(iy >>> 0, 0xc2b2ae35) ^ hz) >>> 0);
  return shaderHashU((Math.imul(ix >>> 0, 0x9e3779b1) ^ hy) >>> 0);
}

/** `hash3(ivec3(ix, iy, iz), seed)` of `<noise>` at the integer lattice point (ix, iy, iz): 0 ≤ value < 1. */
export function shaderHash3(ix: number, iy: number, iz: number, seed: number): number {
  return shaderHash3U(ix, iy, iz, seed) / 4294967296;
}

/** `vnoise(vec2(x, y), seed)` of `<noise>`: smooth value noise 0–1 at (x, y) in lattice cells. */
export function shaderValueNoise2(x: number, y: number, seed: number): number {
  const fx = Math.floor(x);
  const fy = Math.floor(y);
  let tx = x - fx;
  let ty = y - fy;
  tx = tx * tx * (3 - 2 * tx);
  ty = ty * ty * (3 - 2 * ty);
  const ix = fx | 0;
  const iy = fy | 0;
  const a = shaderHash2(ix, iy, seed);
  const b = shaderHash2(ix + 1, iy, seed);
  const c = shaderHash2(ix, iy + 1, seed);
  const d = shaderHash2(ix + 1, iy + 1, seed);
  const ab = a + (b - a) * tx;
  const cd = c + (d - c) * tx;
  return ab + (cd - ab) * ty;
}

/** `vnoise3(vec3(x, y, z), seed)` of `<noise>`: smooth value noise 0–1 at (x, y, z) in lattice cells. */
export function shaderValueNoise3(x: number, y: number, z: number, seed: number): number {
  const fx = Math.floor(x);
  const fy = Math.floor(y);
  const fz = Math.floor(z);
  let tx = x - fx;
  let ty = y - fy;
  let tz = z - fz;
  tx = tx * tx * (3 - 2 * tx);
  ty = ty * ty * (3 - 2 * ty);
  tz = tz * tz * (3 - 2 * tz);
  const ix = fx | 0;
  const iy = fy | 0;
  const iz = fz | 0;
  const a = mix(shaderHash3(ix, iy, iz, seed), shaderHash3(ix + 1, iy, iz, seed), tx);
  const b = mix(shaderHash3(ix, iy + 1, iz, seed), shaderHash3(ix + 1, iy + 1, iz, seed), tx);
  const c = mix(shaderHash3(ix, iy, iz + 1, seed), shaderHash3(ix + 1, iy, iz + 1, seed), tx);
  const d = mix(shaderHash3(ix, iy + 1, iz + 1, seed), shaderHash3(ix + 1, iy + 1, iz + 1, seed), tx);
  return mix(mix(a, b, ty), mix(c, d, ty), tz);
}
