// The plan of bloom (bloom.ts), without the graphics card: the options and their defaults, the sizes of the chain of
// smaller images, the weights of its two filters, the soft threshold, and a processor twin of the whole chain for the
// checks (tools/post). Pure functions of numbers and arrays.
//
// The chain: the part of the picture above the threshold is taken into the first level (a fraction of the screen,
// `resolution`) with a 13-tap filter, then halved level by level with the same filter; on the way back every level
// adds a 3 × 3 tent of the level below it. The first level, divided by the level count, is the glow that the copy to
// the canvas adds to the picture, times `strength`.

/** Options of bloom (`RendererOptions.bloom`); every field has a default (`DEFAULT_BLOOM`). */
export interface BloomOptions {
  /**
   * How much of the glow is added to the picture: 0 none, 1 all of it. Default 0.5. 0 skips the chain only: the main
   * target stays in half floats and `emission` still adds its light (clamped to white), unlike a renderer without bloom.
   */
  strength?: number;
  /**
   * Brightness (the largest colour channel, in the display values materials write) above which a pixel glows. Default
   * 1: what the output curve gives ordinary lit surfaces stays below it, light given off on purpose (`emission`) and
   * additive particles past white go above it.
   */
  threshold?: number;
  /** Width of the soft start above the threshold, in the same units: 0 a hard cut. Default 0.5. */
  knee?: number;
  /**
   * How far the glow reaches, as a share of the view's height: about the size of a texel of the last level. It sets the
   * level count from the drawing surface's height in pixels, so the reach stays about the same (within a factor √2) at
   * every pixel ratio, as long as the count stays below `BLOOM_MAX_LEVELS` and the last level above 2 texels; beyond
   * that it reaches less. Default 0.03.
   */
  radius?: number;
  /** Size of the first level as a share of the drawing surface's (0.125 to 1). Default 0.5. */
  resolution?: number;
}

/** Options with every field filled in. */
export type BloomSettings = Required<BloomOptions>;

export const DEFAULT_BLOOM: Readonly<BloomSettings> = { strength: 0.5, threshold: 1, knee: 0.5, radius: 0.03, resolution: 0.5 };

/** At most this many levels (with a 2 × 2 last level the chain ends earlier). */
export const BLOOM_MAX_LEVELS = 8;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const finite = (v: number | undefined, d: number): number => (v !== undefined && Number.isFinite(v) ? v : d);

/** Options → settings: defaults for what is missing or not a number, every value clamped to its range. */
export function resolveBloom(o: BloomOptions = {}, base: Readonly<BloomSettings> = DEFAULT_BLOOM): BloomSettings {
  return {
    strength: clamp(finite(o.strength, base.strength), 0, 8),
    threshold: clamp(finite(o.threshold, base.threshold), 0, 64),
    knee: clamp(finite(o.knee, base.knee), 0, 64),
    radius: clamp(finite(o.radius, base.radius), 0.001, 0.5),
    resolution: clamp(finite(o.resolution, base.resolution), 0.125, 1),
  };
}

/** Size of one level in texels. */
export interface LevelSize {
  width: number;
  height: number;
}

/**
 * The levels for a drawing surface of `width` × `height` pixels: the first at `resolution` of it, each next one half
 * of the one before (rounded up). Their count is 1 + log2(radius × height × resolution) rounded, so the texel of the
 * last level spans about `radius` of the height; at most `BLOOM_MAX_LEVELS`, and the chain stops before a side would
 * fall below 2 texels. At least one level.
 */
export function bloomLevels(width: number, height: number, s: Pick<BloomSettings, 'radius' | 'resolution'>): LevelSize[] {
  const w0 = Math.max(1, Math.round(width * s.resolution));
  const h0 = Math.max(1, Math.round(height * s.resolution));
  const want = clamp(1 + Math.round(Math.log2(Math.max(1, s.radius * height * s.resolution))), 1, BLOOM_MAX_LEVELS);
  const out: LevelSize[] = [{ width: w0, height: h0 }];
  while (out.length < want) {
    const last = out[out.length - 1]!;
    if (last.width < 4 || last.height < 4) break;
    out.push({ width: Math.ceil(last.width / 2), height: Math.ceil(last.height / 2) });
  }
  return out;
}

/** One tap of a filter: an offset in texels of the image it reads, and its weight. */
export interface Tap {
  x: number;
  y: number;
  w: number;
}

/**
 * Boxes of the 13-tap downsampling filter (`DOWN_TAPS`): four tap indices each and the box's weight. Box 0 is the
 * centre box (taps at ±1, weight 0.5), boxes 1–4 the corner boxes (taps at 0 and ±2, weight 0.125 each).
 */
export const DOWN_BOXES: readonly { taps: readonly [number, number, number, number]; w: number }[] = [
  { taps: [9, 10, 11, 12], w: 0.5 },
  { taps: [0, 1, 3, 4], w: 0.125 },
  { taps: [1, 2, 4, 5], w: 0.125 },
  { taps: [3, 4, 6, 7], w: 0.125 },
  { taps: [4, 5, 7, 8], w: 0.125 },
];

/**
 * The 13 taps of the downsampling filter, offsets in texels of the image it reads (bilinear taps): a 3 × 3 grid at 0
 * and ±2, and four taps at ±1. A tap's weight is the sum of a quarter of the weight of every box it belongs to.
 */
export const DOWN_TAPS: readonly Tap[] = [
  [-2, 2], [0, 2], [2, 2],
  [-2, 0], [0, 0], [2, 0],
  [-2, -2], [0, -2], [2, -2],
  [-1, 1], [1, 1], [-1, -1], [1, -1],
].map(([x, y], i) => ({ x: x!, y: y!, w: DOWN_BOXES.reduce((w, b) => w + (b.taps.includes(i) ? b.w / 4 : 0), 0) }));

/** The 3 × 3 tent of the upsampling filter, in texels of the smaller level: weights 1 2 1 / 2 4 2 / 1 2 1 over 16. */
export const UP_TAPS: readonly Tap[] = [-1, 0, 1].flatMap((y) => [-1, 0, 1].map((x) => ({ x, y, w: ((2 - Math.abs(x)) * (2 - Math.abs(y))) / 16 })));

/**
 * The soft threshold on a brightness `b` (the largest channel): 0 up to `threshold`, a parabola over the `knee`, then
 * `b − threshold − knee / 2`; continuous with its slope. The colour is scaled by `softThreshold(b) / b`.
 */
export function softThreshold(b: number, threshold: number, knee: number): number {
  const d = b - threshold;
  if (d <= 0) return 0;
  if (knee <= 0) return d;
  return d < knee ? (d * d) / (2 * knee) : d - knee / 2;
}

/** Luminance weights of the box average of the first level (Karis), which keeps one bright pixel from flickering. */
export const LUMA: readonly [number, number, number] = [0.2126, 0.7152, 0.0722];

/**
 * The largest value a pixel is taken in with, so a half float out of range does not spread over the screen (an
 * infinity is taken in as this; a NaN, −∞ and any negative value as 0).
 */
export const BLOOM_INPUT_MAX = 64;

// ---- Processor twin of the chain (for the checks; the graphics card does the same in bloom-glsl.ts) ----

/** An RGB image of floats, row by row from the bottom, three per texel. */
export interface FloatImage {
  width: number;
  height: number;
  rgb: Float32Array;
}

/** Bilinear sample at `u, v` (0–1, texel centres at (i + 0.5) / size), clamped at the edges as the textures are. */
function sample(img: FloatImage, u: number, v: number, out: number[]): void {
  const x = clamp(u * img.width - 0.5, 0, img.width - 1);
  const y = clamp(v * img.height - 0.5, 0, img.height - 1);
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(x0 + 1, img.width - 1);
  const y1 = Math.min(y0 + 1, img.height - 1);
  const fx = x - x0;
  const fy = y - y0;
  for (let c = 0; c < 3; c++) {
    const a = img.rgb[(y0 * img.width + x0) * 3 + c]!;
    const b = img.rgb[(y0 * img.width + x1) * 3 + c]!;
    const d = img.rgb[(y1 * img.width + x0) * 3 + c]!;
    const e = img.rgb[(y1 * img.width + x1) * 3 + c]!;
    out[c] = (a * (1 - fx) + b * fx) * (1 - fy) + (d * (1 - fx) + e * fx) * fy;
  }
}

/** The first level: the 13-tap filter with the soft threshold and the Karis weight per box. */
function prefilter(src: FloatImage, size: LevelSize, s: BloomSettings): FloatImage {
  const out: FloatImage = { width: size.width, height: size.height, rgb: new Float32Array(size.width * size.height * 3) };
  const taps: number[][] = DOWN_TAPS.map(() => [0, 0, 0]);
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++) {
      const u = (x + 0.5) / size.width;
      const v = (y + 0.5) / size.height;
      DOWN_TAPS.forEach((t, i) => {
        sample(src, u + t.x / src.width, v + t.y / src.height, taps[i]!);
        const c = taps[i]!;
        // NaN and −∞ are taken in as 0 and +∞ as the maximum, as the shader does (`BLOOM_PREFILTER_FS`).
        for (let k = 0; k < 3; k++) c[k] = c[k]! > 0 ? Math.min(c[k]!, BLOOM_INPUT_MAX) : 0;
      });
      let sum = 0;
      const acc = [0, 0, 0];
      for (const box of DOWN_BOXES) {
        const avg = [0, 0, 0];
        for (const i of box.taps) for (let k = 0; k < 3; k++) avg[k]! += taps[i]![k]! / 4;
        const b = Math.max(avg[0]!, avg[1]!, avg[2]!);
        const keep = b > 0 ? softThreshold(b, s.threshold, s.knee) / b : 0;
        const luma = (avg[0]! * LUMA[0] + avg[1]! * LUMA[1] + avg[2]! * LUMA[2]) * keep;
        const w = box.w / (1 + luma);
        sum += w;
        for (let k = 0; k < 3; k++) acc[k]! += avg[k]! * keep * w;
      }
      for (let k = 0; k < 3; k++) out.rgb[(y * size.width + x) * 3 + k] = acc[k]! / sum;
    }
  }
  return out;
}

/** A level from the one before it with the 13-tap filter. */
function down(src: FloatImage, size: LevelSize): FloatImage {
  const out: FloatImage = { width: size.width, height: size.height, rgb: new Float32Array(size.width * size.height * 3) };
  const c = [0, 0, 0];
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++) {
      const u = (x + 0.5) / size.width;
      const v = (y + 0.5) / size.height;
      for (const t of DOWN_TAPS) {
        sample(src, u + t.x / src.width, v + t.y / src.height, c);
        for (let k = 0; k < 3; k++) out.rgb[(y * size.width + x) * 3 + k]! += c[k]! * t.w;
      }
    }
  }
  return out;
}

/** `add` plus the tent of the smaller `low`, at the size of `add`. */
function up(low: FloatImage, add: FloatImage): FloatImage {
  const out: FloatImage = { width: add.width, height: add.height, rgb: Float32Array.from(add.rgb) };
  const c = [0, 0, 0];
  for (let y = 0; y < add.height; y++) {
    for (let x = 0; x < add.width; x++) {
      const u = (x + 0.5) / add.width;
      const v = (y + 0.5) / add.height;
      for (const t of UP_TAPS) {
        sample(low, u + t.x / low.width, v + t.y / low.height, c);
        for (let k = 0; k < 3; k++) out.rgb[(y * add.width + x) * 3 + k]! += c[k]! * t.w;
      }
    }
  }
  return out;
}

/**
 * The glow of a picture as the chain makes it, at the size of the first level and already divided by the level count
 * (what the copy to the canvas multiplies by `strength` and adds). `levels` as `bloomLevels` gives them.
 */
export function bloomCpu(src: FloatImage, s: BloomSettings, levels: readonly LevelSize[]): FloatImage {
  const downs: FloatImage[] = [prefilter(src, levels[0]!, s)];
  for (let i = 1; i < levels.length; i++) downs.push(down(downs[i - 1]!, levels[i]!));
  let acc = downs[downs.length - 1]!;
  for (let i = downs.length - 2; i >= 0; i--) acc = up(acc, downs[i]!);
  const n = levels.length;
  const out: FloatImage = { width: acc.width, height: acc.height, rgb: acc.rgb.map((v) => v / n) };
  return out;
}

/**
 * The picture shown: the scene plus `strength` × the glow (the tent of the first level at every pixel), clamped to
 * 0–1, as the copy to the canvas does without a grade.
 */
export function compositeCpu(scene: FloatImage, glow: FloatImage, strength: number): FloatImage {
  const out: FloatImage = { width: scene.width, height: scene.height, rgb: new Float32Array(scene.rgb.length) };
  const c = [0, 0, 0];
  for (let y = 0; y < scene.height; y++) {
    for (let x = 0; x < scene.width; x++) {
      const u = (x + 0.5) / scene.width;
      const v = (y + 0.5) / scene.height;
      const g = [0, 0, 0];
      if (strength > 0) {
        for (const t of UP_TAPS) {
          sample(glow, u + t.x / glow.width, v + t.y / glow.height, c);
          for (let k = 0; k < 3; k++) g[k]! += c[k]! * t.w;
        }
      }
      for (let k = 0; k < 3; k++) {
        const i = (y * scene.width + x) * 3 + k;
        out.rgb[i] = clamp(scene.rgb[i]! + strength * g[k]!, 0, 1);
      }
    }
  }
  return out;
}

/**
 * Bytes of the chain's targets, `texel` bytes each (8: half floats, four channels): the levels down and the levels
 * back up but the last.
 */
export function bloomBytes(levels: readonly LevelSize[], texel = 8): number {
  let texels = 0;
  levels.forEach((l, i) => (texels += l.width * l.height * (i < levels.length - 1 ? 2 : 1)));
  return texels * texel;
}
