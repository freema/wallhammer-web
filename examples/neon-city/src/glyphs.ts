// The glyphs of the signs, made by code: a 5 × 7 bitmap font of Latin capitals, digits and a few signs written as data
// here, and a pseudo-CJK set of 128 characters built from strokes by a hash. Every glyph is a 7 × 7 bit grid (49 bits,
// row 0 at the top); the shader reads them from a constant array (`FONT_GLSL`), so no texture and no font file.

import { hashInts } from 'wallhammer-web/gen-core';

/** Rows of 5 bits (bit 4 the left column) of the Latin set, by character. Missing characters are blank. */
const LATIN: Record<string, readonly number[]> = {
  A: [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11], B: [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
  C: [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e], D: [0x1c, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1c],
  E: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f], F: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
  G: [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0f], H: [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  I: [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e], J: [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0c],
  K: [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11], L: [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
  M: [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11], N: [0x11, 0x11, 0x19, 0x15, 0x13, 0x11, 0x11],
  O: [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e], P: [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
  Q: [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d], R: [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
  S: [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e], T: [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  U: [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e], V: [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04],
  W: [0x11, 0x11, 0x11, 0x15, 0x15, 0x15, 0x0a], X: [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
  Y: [0x11, 0x11, 0x11, 0x0a, 0x04, 0x04, 0x04], Z: [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
  '0': [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e], '1': [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
  '2': [0x0e, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1f], '3': [0x1f, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0e],
  '4': [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02], '5': [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  '6': [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e], '7': [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  '8': [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e], '9': [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
  '!': [0x04, 0x04, 0x04, 0x04, 0x04, 0x00, 0x04], '-': [0x00, 0x00, 0x00, 0x1f, 0x00, 0x00, 0x00],
  '.': [0x00, 0x00, 0x00, 0x00, 0x00, 0x0c, 0x0c], ':': [0x00, 0x0c, 0x0c, 0x00, 0x0c, 0x0c, 0x00],
  '+': [0x00, 0x04, 0x04, 0x1f, 0x04, 0x04, 0x00], '/': [0x00, 0x01, 0x02, 0x04, 0x08, 0x10, 0x00],
  '?': [0x0e, 0x11, 0x01, 0x02, 0x04, 0x00, 0x04], '&': [0x0c, 0x12, 0x14, 0x08, 0x15, 0x12, 0x0d],
  '#': [0x0a, 0x0a, 0x1f, 0x0a, 0x1f, 0x0a, 0x0a], '*': [0x00, 0x04, 0x15, 0x0e, 0x15, 0x04, 0x00],
  $: [0x04, 0x0f, 0x14, 0x0e, 0x05, 0x1e, 0x04], '%': [0x18, 0x19, 0x02, 0x04, 0x08, 0x13, 0x03],
  "'": [0x0c, 0x04, 0x08, 0x00, 0x00, 0x00, 0x00],
};

/** A 7 × 7 grid as 49 booleans, row by row. */
type Grid = boolean[];

const set = (g: Grid, r: number, c: number): void => {
  if (r >= 0 && r < 7 && c >= 0 && c < 7) g[r * 7 + c] = true;
};

/** One stroke component inside the rectangle rows r0..r1, columns c0..c1 (inclusive), chosen by a hash. */
function component(g: Grid, h: number, r0: number, r1: number, c0: number, c1: number): void {
  const pick = h % 6;
  const rr = (k: number): number => r0 + (hashInts(h, k) % (r1 - r0 + 1));
  const cc = (k: number): number => c0 + (hashInts(h, k) % (c1 - c0 + 1));
  if (pick === 0 || pick === 3) {
    // Horizontal bars, one to three.
    const n = 1 + (hashInts(h, 1) % 3);
    for (let k = 0; k < n; k++) {
      const r = n === 1 ? rr(2) : r0 + Math.round(((r1 - r0) * k) / Math.max(1, n - 1));
      for (let c = c0; c <= c1; c++) set(g, r, c);
    }
    if (pick === 3) for (let r = r0; r <= r1; r++) set(g, r, cc(3));
  } else if (pick === 1) {
    // A box with a middle bar.
    for (let c = c0; c <= c1; c++) (set(g, r0, c), set(g, r1, c));
    for (let r = r0; r <= r1; r++) (set(g, r, c0), set(g, r, c1));
    if (r1 - r0 >= 3) for (let c = c0; c <= c1; c++) set(g, (r0 + r1) >> 1, c);
  } else if (pick === 2) {
    // A cross.
    const r = (r0 + r1) >> 1;
    const c = (c0 + c1) >> 1;
    for (let k = c0; k <= c1; k++) set(g, r, k);
    for (let k = r0; k <= r1; k++) set(g, k, c);
  } else if (pick === 4) {
    // A falling stroke and a hook.
    const n = Math.min(r1 - r0, c1 - c0);
    for (let k = 0; k <= n; k++) set(g, r0 + k, c1 - k);
    for (let c = c0; c <= c1; c++) set(g, r1, c);
  } else {
    // Two uprights joined at the top.
    for (let c = c0; c <= c1; c++) set(g, r0, c);
    for (let r = r0; r <= r1; r++) (set(g, r, c0 + ((c1 - c0) >> 2)), set(g, r, c1 - ((c1 - c0) >> 2)));
  }
}

/** A pseudo-CJK character from its index 0–127: a layout (left-right, top-bottom, enclosed, single) and strokes. */
function pseudoCjk(k: number): Grid {
  const g: Grid = new Array<boolean>(49).fill(false);
  const h = hashInts(0x6c7a, k);
  const layout = h % 4;
  if (layout === 0) {
    component(g, hashInts(h, 1), 0, 6, 0, 1);
    component(g, hashInts(h, 2), 0, 6, 3, 6);
  } else if (layout === 1) {
    component(g, hashInts(h, 3), 0, 2, 0, 6);
    component(g, hashInts(h, 4), 4, 6, 0, 6);
  } else if (layout === 2) {
    for (let c = 0; c < 7; c++) (set(g, 0, c), set(g, 6, c));
    for (let r = 0; r < 7; r++) (set(g, r, 0), set(g, r, 6));
    component(g, hashInts(h, 5), 2, 4, 2, 4);
  } else {
    component(g, hashInts(h, 6), 0, 6, 0, 6);
    set(g, 0, 3);
  }
  // Two short strokes (dots, ticks) at hashed places: what makes the characters of one layout tell apart.
  for (let t = 0; t < 2; t++) {
    const s = hashInts(h, 20, t);
    const r = s % 7;
    const c = (s >>> 3) % 7;
    const len = 1 + ((s >>> 6) % 3);
    const down = ((s >>> 8) & 1) === 1;
    for (let k = 0; k < len; k++) set(g, down ? r + k : r, down ? c : c + k);
  }
  return g;
}

/** The 7 × 7 grid of a glyph code: 32–95 Latin, 128–255 pseudo-CJK, the rest blank. */
export function glyphGrid(code: number): Grid {
  if (code >= 128 && code < 256) return pseudoCjk(code - 128);
  const g: Grid = new Array<boolean>(49).fill(false);
  const rows = LATIN[String.fromCharCode(code)];
  if (rows) for (let r = 0; r < 7; r++) for (let c = 0; c < 5; c++) if ((rows[r]! >> (4 - c)) & 1) g[r * 7 + c + 1] = true;
  return g;
}

/** The two words of a glyph: bits 0–31 and 32–48 of the grid, bit r · 7 + c for row r and column c. */
export function glyphWords(code: number): [number, number] {
  const g = glyphGrid(code);
  let lo = 0;
  let hi = 0;
  for (let b = 0; b < 49; b++) if (g[b]) b < 32 ? (lo = (lo | (1 << b)) >>> 0) : (hi = (hi | (1 << (b - 32))) >>> 0);
  return [lo, hi];
}

/** GLSL: `WH_FONT[256]` and `bool glyphBit(int code, ivec2 cell)` (cell x the column, y the row from the top). */
export function fontGlsl(): string {
  const items: string[] = [];
  for (let c = 0; c < 256; c++) {
    const [lo, hi] = glyphWords(c);
    items.push(`uvec2(${lo}u,${hi}u)`);
  }
  return `const uvec2 WH_FONT[256] = uvec2[256](${items.join(',')});
bool glyphBit(int code, ivec2 cell) {
  if (cell.x < 0 || cell.y < 0 || cell.x > 6 || cell.y > 6) return false;
  uvec2 w = WH_FONT[code & 255];
  int b = cell.y * 7 + cell.x;
  return b < 32 ? ((w.x >> uint(b)) & 1u) == 1u : ((w.y >> uint(b - 32)) & 1u) == 1u;
}
`;
}
