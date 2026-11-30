// The block generator of the neon city: one city block of 128 block metres from its integer coordinates and the seed.
// It is handed (seed, face, bi, bj) and returns its streets, buildings, signs, lamps and traffic in block metres from the
// block's own corner, x along bi and z along bj, y up. It knows nothing of cells or of the world's metres; layout.ts
// lays the blocks on the faces of the planet's cube. The only thing it takes from there is the block's direction, for
// the district noise, which must run on across the edges of the faces.
//
// Pure: only `hashInts`, `valueNoise3`, arithmetic, `Math.floor`, `Math.sqrt` and the engine's reproducible cube
// directions decide the output (no clock, no shared state). Every random choice is a named stream:
// hashInts(seed, TAG, face, bi, bj, …).
//
// Streets lie on the block lines: the line i (x = i · 128 m in block units) is an avenue when i ≡ 0 (mod 4), else a
// street. A block owns the half of every street along its edges, the lamps on its own kerbs and the traffic lanes over
// its west and south lines. The same rule is in the ground shader (`streetHalfWidth` there): keep them equal.

import { hashInts, unit, valueNoise3 } from 'wallhammer-web/gen-core';
import { BLOCKS_PER_FACE, blockDirection, isCornerBlock } from './layout.ts';
import { nameAllowed } from './deny.ts';
import { LOOP_BLOCKS, lineKey, loopAlong } from './lanes.ts';

/** Edge of a block in metres (65,536 / 2⁹: a block is exactly one cell of level 9 of the flat world). */
export const BLOCK_M = 128;
/** Lines i ≡ 0 (mod AVENUE_EVERY) are avenues. */
export const AVENUE_EVERY = 4;
/** Half widths of the street on a line, metres. */
export const AVENUE_HALF_M = 16;
export const STREET_HALF_M = 6;
/** Sidewalk width inside the lot, metres. */
export const SIDEWALK_M = 4;
/** Floor heights the window pattern of the shader uses (office, residential). */
export const FLOOR_OFFICE_M = 4;
export const FLOOR_HOME_M = 3.5;
/** Heights of the flying lanes over the avenues, metres. */
export const LANE_HEIGHTS: readonly number[] = [62, 94, 138, 196];

/**
 * Kinds of block. The open kinds (water, park, field) have no buildings: they cover the whole block, streets included,
 * so neighbouring open blocks join into one large dark shape (a reservoir, a park, a landing field).
 */
export const KIND = { tower: 0, terrace: 1, low: 2, industry: 3, plaza: 4, water: 5, park: 6, field: 7 } as const;
export type BlockKind = (typeof KIND)[keyof typeof KIND];

/** Surface codes of the parts (the shader's `kind`). */
export const MAT = {
  /** Blank wall (podium sides, service walls). */
  blank: 0,
  /** Office facade: windows 2 m wide on 4 m floors. */
  office: 1,
  /** Glass curtain wall: darker, cooler, windows in bands. */
  glass: 2,
  /** Residential facade: small windows on 3.5 m floors, warm. */
  home: 3,
  /** Industrial metal: no windows, a few lamps. */
  metal: 4,
  /** Neon strip: emissive in the building's hue. */
  neon: 5,
  /** Red warning light (blinks). */
  warn: 6,
  /** Flame at the top of a stack (flickers). */
  flame: 7,
  /** Roof top surfaces (the shader treats every upward face as roof anyway). */
  roof: 8,
  /** Podium and ground floor with shopfronts: lit bays, entrances, shutters, a band of small windows above. */
  shop: 9,
  /** Open ground over a whole block: still dark water, a park, a landing field with its markings. */
  water: 10,
  park: 11,
  field: 12,
} as const;

/** Whether a kind is one of the open kinds (no buildings, the whole block one surface). */
export const isOpenKind = (k: number): boolean => k >= KIND.water;

/**
 * Window grids of a facade (the shader's `grid`): 0 punched windows, 1 ribbon bands (continuous glass per floor),
 * 2 bays (windows in threes between wide piers), 3 curtain wall (floor-high glass, thin mullions).
 */
export const GRID = { punched: 0, ribbon: 1, bays: 2, curtain: 3 } as const;
/** Light tints of a building's windows: 0 mixed warm and cool, 1 fluorescent, 2 cool LED, 3 amber. */
export const TINT = { mixed: 0, fluorescent: 1, led: 2, amber: 3 } as const;

/** How fine a part is: 0 the massing (tiers), 1 middle detail (crowns, neon bands), 2 near only (roof units, pipes). */
export type Detail = 0 | 1 | 2;

/** An axis-aligned box in block metres. */
export interface Box {
  x0: number;
  y0: number;
  z0: number;
  x1: number;
  y1: number;
  z1: number;
  mat: number;
  detail: Detail;
}

/** An upright cylinder (faceted, `sides` from 6, 8, 12 or 16). */
export interface Cyl {
  x: number;
  z: number;
  r: number;
  y0: number;
  y1: number;
  sides: 6 | 8 | 12 | 16;
  mat: number;
  detail: Detail;
}

export interface Building {
  /** Logical id: a hash of (seed, block, index), the same at every level that shows the building. */
  id: number;
  kind: BlockKind;
  /** Outer footprint (block metres). */
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  /** Highest point including crowns and antennas. */
  top: number;
  /** Height of the highest tier (the massing's roof). */
  roof: number;
  boxes: Box[];
  cyls: Cyl[];
  /** Share of windows lit, 0–1. */
  lit: number;
  /** 0 cold to 1 warm light. */
  warm: number;
  /** Neon hue code 0–255 (the shader's palette of neon colours). */
  hue: number;
  /** Seed byte of the window pattern. */
  seed: number;
  /** Red warning lights: [x, y, z] points. */
  warn: [number, number, number][];
  /** Flames at the top of stacks: [x, y, z, radius]. */
  flames: [number, number, number, number][];
  /** Window grid (`GRID`), light tint (`TINT`), every how many floors a dark mechanical floor comes (0 none). */
  grid: number;
  tint: number;
  mech: number;
  /** The top two floors of every tier lit whole (crown lighting); tall lit atria in some column groups. */
  crown: boolean;
  atrium: boolean;
  /** Searchlights on the roof: [x, y, z] bases of beams that sweep the cloud deck. */
  beams: [number, number, number][];
}

/** A sign on a facade. The panel faces along `normal` (±x or ±z); `vertical` runs the text downward. */
export interface Sign {
  /** Centre of the panel, block metres. */
  x: number;
  y: number;
  z: number;
  /** Facing: 0 +x, 1 −x, 2 +z, 3 −z. */
  facing: 0 | 1 | 2 | 3;
  /** Width along the facade and height, metres. */
  w: number;
  h: number;
  vertical: boolean;
  /** Glyph codes (32–95 Latin capitals and signs, 128–255 the pseudo-CJK set). */
  glyphs: number[];
  hue: number;
  /** 'text' (glyphs on a dark panel) or 'screen' (an animated picture). */
  style: 'text' | 'screen';
  /** Animation seed byte. */
  anim: number;
  detail: Detail;
}

/** A light at street level: lamps on the kerbs and the glow of shop signs. */
export interface Lamp {
  x: number;
  y: number;
  z: number;
  r: number;
  g: number;
  b: number;
  /** Where the light reaches zero, metres. */
  radius: number;
  /** 0 street lamp, 1 neon of a shop. */
  kind: 0 | 1;
}

/** One slot of a flying lane: a car runs through it, wrapping at its end exactly as the next slot's car comes in. */
export interface CarSlot {
  /** Start of the slot, block metres. */
  x: number;
  y: number;
  z: number;
  /** 0 along +x, 1 along −x, 2 along +z, 3 along −z. */
  dir: 0 | 1 | 2 | 3;
  /** Length of the slot (it divides the block edge), speed m/s, phase m, colour seed. */
  length: number;
  speed: number;
  phase: number;
  look: number;
  /**
   * The speed as a whole number of slot lengths per CAR_PERIOD_S: speed = length · rate / CAR_PERIOD_S. So the
   * traffic repeats every CAR_PERIOD_S exactly and a shader can take the clock modulo that period.
   */
  rate: number;
  /** 16 bits of the lane's own hash: with `index` it names the car that runs through the slot (`carIdentity`). */
  lane: number;
  /**
   * Index of the slot round its lane's loop (lanes.ts): the loop's block × slots per block + slot, counted along the
   * loop's own direction, so it is the same whichever face asks; modulo `ring`.
   */
  index: number;
  /** +1 when the cars move along the loop's direction (rising index), −1 against it. */
  sense: 1 | -1;
  /** Slots round the whole loop (the identities are taken modulo it). */
  ring: number;
  /**
   * The lane over a seam of the cube ends at the corner plazas: 0 the slot is not at a corner, 1 its car leaves through
   * the gate at the slot's far end, 2 its car comes out of the gate at the slot's start.
   */
  gate: 0 | 1 | 2;
}

/** Seconds after which all traffic repeats exactly (every lane's speed is a whole number of slots per period). */
export const CAR_PERIOD_S = 64;

/**
 * The car that runs through a slot at a time: the lane's cars move on by one slot every time a slot's car wraps, so
 * the car in slot `index` after `w` wraps is the one that was in slot index − w (moving along +axis) or index + w
 * (moving along −axis). `epoch` is floor(t / CAR_PERIOD_S) and `tIn` the rest of the time (shaders get the two
 * apart, so long run times keep their precision). A whole number; equal for the car leaving one slot and the car
 * entering the next.
 */
export function carIdentity(slot: CarSlot, epoch: number, tIn: number): number {
  // The whole periods first reduced modulo the ring, so long run times stay exact.
  const wraps = Math.floor(slot.phase / slot.length + (tIn * slot.rate) / CAR_PERIOD_S) + ((epoch % slot.ring) * slot.rate) % slot.ring;
  const id = (slot.index - slot.sense * wraps) % slot.ring;
  return id < 0 ? id + slot.ring : id;
}

/** Look byte of a car from its lane and identity: the same function as `carLook` in the car shader. */
export function carLook(lane: number, id: number): number {
  let h = (Math.imul(lane, 0x9e3779b1) ^ Math.imul(id | 0, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0;
  return (h ^ (h >>> 16)) & 255;
}

export interface BlockPlan {
  face: number;
  bi: number;
  bj: number;
  kind: BlockKind;
  /** Half widths of the streets on the west, east, south and north edge. */
  street: [number, number, number, number];
  /** Lot (inside the streets), block metres: x0, z0, x1, z1. */
  lot: [number, number, number, number];
  /** District weights at the block: centre (towers) and industry, 0–1. */
  core: number;
  industry: number;
  buildings: Building[];
  signs: Sign[];
  lamps: Lamp[];
  cars: CarSlot[];
  /** Steam vents in the street and on the sidewalks: [x, z]. */
  vents: [number, number][];
}

// --- Streams ---------------------------------------------------------------------------------------------------------
const TAG = {
  district: 0x51a0,
  kind: 0x51a1,
  tower: 0x51a2,
  terrace: 0x51a3,
  low: 0x51a4,
  industry: 0x51a5,
  sign: 0x51a6,
  lamp: 0x51a7,
  lane: 0x51a8,
  text: 0x51a9,
  id: 0x51aa,
  look: 0x51ab,
  vent: 0x51ac,
  open: 0x51ad,
} as const;

const mod = (a: number, n: number): number => ((a % n) + n) % n;
const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Whether the block line i is an avenue. */
export function isAvenue(i: number): boolean {
  return mod(i, AVENUE_EVERY) === 0;
}

/** Half width of the street on block line i, metres. */
export function streetHalfWidth(i: number): number {
  return isAvenue(i) ? AVENUE_HALF_M : STREET_HALF_M;
}

/** Radius of the sphere the district noise is taken on, in blocks: a block is about one unit of it. */
const DISTRICT_R = (2 * BLOCKS_PER_FACE) / Math.PI;

/**
 * District weights of a point. `core` gathers towers, `industry` the works, `open` the open ground (above
 * OPEN_FROM a block is water, a park or a field, by `openType`).
 */
export interface DistrictWeights {
  core: number;
  industry: number;
  open: number;
  openType: number;
}
/** Open weight from which a block is open ground. */
export const OPEN_FROM = 0.7;

/**
 * District weights at a point of the planet given by its direction. Value noise on the sphere in units of about a
 * block, so it runs on across the edges of the cube's faces, at three scales: metropolitan regions of some 50 blocks
 * (bright centres and the dimmer land between them, what reads from orbit), districts of about 13 blocks and
 * neighbourhoods of a few. Industry lies in belts (the ridges of a noise of about 30 blocks), open ground in a few
 * large patches.
 */
export function districtAt(seed: number, d: readonly [number, number, number]): DistrictWeights {
  const s = hashInts(seed, TAG.district);
  const x = d[0] * DISTRICT_R;
  const y = d[1] * DISTRICT_R;
  const z = d[2] * DISTRICT_R;
  const metro = valueNoise3(x, y, z, 52, hashInts(s, 6));
  const local = 0.62 * valueNoise3(x, y, z, 13, hashInts(s, 1)) + 0.25 * valueNoise3(x, y, z, 5, hashInts(s, 2)) + 0.13 * valueNoise3(x, y, z, 2, hashInts(s, 3));
  // The sum of two noises is narrower than one: stretch it back round its middle.
  const core = Math.max(0, Math.min(1, 0.5 + (0.55 * metro + 0.45 * local - 0.5) * 1.7));
  const ridge = 1 - Math.abs(2 * valueNoise3(x, y, z, 30, hashInts(s, 4)) - 1);
  const industry = 0.8 * ridge * ridge * ridge * ridge + 0.2 * valueNoise3(x, y, z, 7, hashInts(s, 5));
  const open = valueNoise3(x, y, z, 34, hashInts(s, 7)) * 0.85 + 0.15 * valueNoise3(x, y, z, 6, hashInts(s, 8)) + 0.25 * (0.5 - metro);
  const openType = valueNoise3(x, y, z, 40, hashInts(s, 9));
  return { core, industry, open, openType };
}

/** District weights of a block, at its middle. */
export function district(seed: number, face: number, bi: number, bj: number): DistrictWeights {
  return districtAt(seed, blockDirection(face, bi + 0.5, bj + 0.5));
}

/**
 * Arterial avenues: every eighth line, three in four of them (always the face's edges), by a hash of the line and its
 * axis (0 lines along bi, 1 along bj). The ground shader has the same rule (`arterial` there): keep them equal.
 */
export function isArterial(i: number, axis: 0 | 1): boolean {
  if (mod(i, 8) !== 0) return false;
  if (mod(i, BLOCKS_PER_FACE) === 0) return true;
  const h = Math.imul((i + axis * 7919) | 0, 0x2c1b3c6d) >>> 0;
  return ((h >>> 16) & 3) !== 0;
}

/** The kind of a block from its district weights and a hash. */
export function blockKind(seed: number, face: number, bi: number, bj: number, weights = district(seed, face, bi, bj)): BlockKind {
  if (isCornerBlock(bi, bj)) return KIND.plaza;
  const { core, industry, open, openType } = weights;
  // Open ground keeps out of the strongest centres.
  if (open > OPEN_FROM && core < 0.66) return openType < 0.45 ? KIND.water : openType < 0.72 ? KIND.park : KIND.field;
  const r = unit(hashInts(seed, TAG.kind, face, bi, bj));
  const tower = smooth(0.6, 0.84, core);
  const terrace = 0.35 * smooth(0.45, 0.62, core) * (1 - tower);
  const works = smooth(0.58, 0.72, industry) * (1 - tower) * (1 - smooth(0.6, 0.7, core));
  const low = Math.max(0.05, 1 - tower - terrace - works);
  const total = tower + terrace + works + low;
  let x = r * total;
  if ((x -= tower) < 0) return KIND.tower;
  if ((x -= terrace) < 0) return KIND.terrace;
  if ((x -= works) < 0) return KIND.industry;
  return KIND.low;
}

// --- Text ------------------------------------------------------------------------------------------------------------
// Words of the signs: invented brand names made of syllables, and plain English shop words. Nothing is taken from
// any film or real company: a brand name is drawn from an invented syllable set and drawn again while it (or any
// start of it a sign could cut it to) is a real name (deny.ts); every string a sign shows is checked once more.
const ONSETS = ['K', 'Z', 'V', 'R', 'T', 'X', 'D', 'N', 'SH', 'KH', 'ZH', 'TS'];
const NUCLEI = ['A', 'O', 'U', 'E', 'I', 'AI', 'OU', 'YA'];
const CODAS = ['', '', '', 'N', 'X', 'Q', 'RK'];
const WORDS = ['NOODLE', 'RAMEN', 'HOTEL', 'BAR', 'OPEN', '24H', 'CLINIC', 'TEA', 'SOUP', 'REPAIR', 'PARTS', 'JADE', 'NEON', 'GAME', 'TAROT', 'EXIT', 'DRINK', 'CLUB', 'LIVE', 'NEWS', 'LOANS', 'DATA', 'CAFE', 'KARAOKE', 'MARKET', 'PAWN', 'DENTIST', 'OPTICS', 'GRILL', 'DUMPLING', 'BATHS', 'CABLE', 'CHIPS', 'ARCADE', 'NIGHT', 'RAIN', 'LUCKY', 'GOLD', 'EAST', 'TOWER'];

const code = (s: string): number[] => Array.from(s, (c) => c.charCodeAt(0));

/** Is a name free of real names, whole and cut to any length of two letters or more? */
function brandAllowed(s: string): boolean {
  for (let n = 2; n <= s.length; n++) if (!nameAllowed(s.slice(0, n))) return false;
  return true;
}

/** An invented brand name of 2–3 syllables (drawn again, at most 16 times, while it is a real name). */
export function brandName(h: number): string {
  for (let attempt = 0; attempt < 16; attempt++) {
    const a = attempt === 0 ? h : hashInts(h, 0x6e61, attempt);
    const n = 2 + (a % 2);
    let s = '';
    for (let k = 0; k < n; k++) {
      const g = hashInts(a, k);
      s += ONSETS[g % ONSETS.length]! + NUCLEI[(g >>> 8) % NUCLEI.length]!;
      if (k === n - 1) s += CODAS[(g >>> 16) % CODAS.length]!;
    }
    if (brandAllowed(s)) return s;
  }
  return 'ZOUXAQ';
}

/** Glyph codes of a sign: a brand, a shop word, a pair, or pseudo-CJK characters (codes 128–255). */
export function signText(h: number, maxGlyphs: number): number[] {
  const pick = h % 7;
  const cjk = (): number[] => {
    const n = 2 + (hashInts(h, 5) % 4);
    const out: number[] = [];
    for (let k = 0; k < n; k++) out.push(128 + (hashInts(h, 6, k) % 128));
    return out;
  };
  let g: number[];
  if (pick <= 1) g = code(brandName(hashInts(h, 1)));
  else if (pick <= 3) g = code(WORDS[hashInts(h, 2) % WORDS.length]!);
  else if (pick === 4) g = code(`${brandName(hashInts(h, 3))} ${WORDS[hashInts(h, 4) % WORDS.length]!}`);
  else g = cjk();
  const shown = g.slice(0, Math.max(1, maxGlyphs));
  // What the sign shows, after the cut, is checked again: a real name gives way to the made-up characters.
  if (!nameAllowed(signString(shown))) return cjk().slice(0, Math.max(1, maxGlyphs));
  return shown;
}

/** The Latin part of glyph codes as a string (the made-up characters are spaces). */
export function signString(glyphs: readonly number[]): string {
  return String.fromCharCode(...glyphs.map((c) => (c < 128 ? c : 32)));
}

// --- Geometry helpers ------------------------------------------------------------------------------------------------
const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, mat: number, detail: Detail): Box => ({ x0, y0, z0, x1, y1, z1, mat, detail });

/** Neon bands along the top edge of a tier: four thin boxes just outside its walls. */
function edgeBands(out: Box[], b: Box, y: number, t: number, detail: Detail): void {
  const o = 0.25;
  out.push(box(b.x0 - o, y - t, b.z0 - o, b.x1 + o, y, b.z0 + 0.05, MAT.neon, detail));
  out.push(box(b.x0 - o, y - t, b.z1 - 0.05, b.x1 + o, y, b.z1 + o, MAT.neon, detail));
  out.push(box(b.x0 - o, y - t, b.z0 + 0.05, b.x0 + 0.05, y, b.z1 - 0.05, MAT.neon, detail));
  out.push(box(b.x1 - 0.05, y - t, b.z0 + 0.05, b.x1 + o, y, b.z1 - 0.05, MAT.neon, detail));
}

/** Vertical neon strips on the four corners of a box. */
function cornerStrips(out: Box[], b: Box, y0: number, y1: number, w: number, detail: Detail): void {
  const o = 0.2;
  for (const [cx, cz] of [[b.x0, b.z0], [b.x1, b.z0], [b.x0, b.z1], [b.x1, b.z1]] as const) {
    const sx = cx === b.x0 ? -1 : 1;
    const sz = cz === b.z0 ? -1 : 1;
    const ax = cx + sx * o;
    const az = cz + sz * o;
    out.push(box(Math.min(ax, ax - sx * w), y0, Math.min(az, az - sz * w), Math.max(ax, ax - sx * w), y1, Math.max(az, az - sz * w), MAT.neon, detail));
  }
}

/** Roof units: one to three small boxes and maybe a water tank on a roof. Near detail only. */
function roofUnits(out: Box[], cyls: Cyl[], h: number, b: Box, y: number): void {
  const w = b.x1 - b.x0;
  const d = b.z1 - b.z0;
  if (w < 6 || d < 6) return;
  const n = 1 + (h % 3);
  for (let k = 0; k < n; k++) {
    const g = hashInts(h, 40, k);
    const ux = b.x0 + 1.5 + unit(g) * (w - 6);
    const uz = b.z0 + 1.5 + unit(hashInts(g, 1)) * (d - 6);
    const sx = 1.5 + 2.5 * unit(hashInts(g, 2));
    const sz = 1.5 + 2.5 * unit(hashInts(g, 3));
    out.push(box(ux, y, uz, Math.min(b.x1 - 0.5, ux + sx), y + 1.2 + 1.8 * unit(hashInts(g, 4)), Math.min(b.z1 - 0.5, uz + sz), MAT.metal, 2));
  }
  if (h % 4 === 0) cyls.push({ x: b.x0 + w * 0.7, z: b.z0 + d * 0.3, r: Math.min(2.2, w * 0.12), y0: y, y1: y + 4, sides: 8, mat: MAT.metal, detail: 2 });
}

// --- Kinds -----------------------------------------------------------------------------------------------------------

interface Area {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

function newBuilding(seed: number, face: number, bi: number, bj: number, k: number, kind: BlockKind, a: Area): Building {
  const h = hashInts(seed, TAG.id, face, bi, bj, k);
  // The look of the facade: a grid, a tint, mechanical floors, crown lighting and atria, each its own draw.
  const g = (n: number): number => unit(hashInts(h, TAG.look, n));
  const grid = kind === KIND.low ? (g(1) < 0.75 ? GRID.punched : GRID.ribbon) : Math.floor(g(1) * 4);
  const tint = g(2) < 0.4 ? TINT.mixed : g(2) < 0.6 ? TINT.fluorescent : g(2) < 0.82 ? TINT.led : TINT.amber;
  const mech = kind === KIND.tower && g(3) < 0.7 ? 8 + Math.floor(g(4) * 12) : 0;
  return { id: h, kind, x0: a.x0, z0: a.z0, x1: a.x1, z1: a.z1, top: 0, roof: 0, boxes: [], cyls: [], lit: 0.5, warm: 0.5, hue: h & 255, seed: (h >>> 8) & 255, warn: [], flames: [], grid, tint, mech, crown: g(5) < 0.45, atrium: g(6) < 0.3, beams: [] };
}

function finish(b: Building): Building {
  let top = 0;
  let roof = 0;
  let x0 = Infinity;
  let z0 = Infinity;
  let x1 = -Infinity;
  let z1 = -Infinity;
  for (const p of b.boxes) {
    top = Math.max(top, p.y1);
    if (p.detail === 0) roof = Math.max(roof, p.y1);
    x0 = Math.min(x0, p.x0);
    z0 = Math.min(z0, p.z0);
    x1 = Math.max(x1, p.x1);
    z1 = Math.max(z1, p.z1);
  }
  for (const c of b.cyls) {
    top = Math.max(top, c.y1);
    if (c.detail === 0) roof = Math.max(roof, c.y1);
    x0 = Math.min(x0, c.x - c.r);
    z0 = Math.min(z0, c.z - c.r);
    x1 = Math.max(x1, c.x + c.r);
    z1 = Math.max(z1, c.z + c.r);
  }
  for (const w of b.warn) top = Math.max(top, w[1] + 1);
  b.top = top;
  b.roof = roof;
  b.x0 = x0;
  b.z0 = z0;
  b.x1 = x1;
  b.z1 = z1;
  return b;
}

/**
 * The draws of a tower that the far levels need too: its height (150–1000 m, the tallest in the strongest centres)
 * and its lit share (strong centres burn brighter). One rule for the tower itself and for `blockSummary`.
 */
export function towerDraws(id: number, core: number): { height: number; lit: number } {
  const r = (n: number): number => unit(hashInts(id, TAG.tower, n));
  const tall = r(1);
  return {
    height: Math.min(1000, 150 + 850 * tall * tall * tall * (0.45 + 0.55 * smooth(0.55, 0.85, core))),
    lit: Math.min(0.8, (0.16 + 0.36 * r(3)) * (0.6 + 0.75 * smooth(0.45, 0.85, core))),
  };
}

/** A tower: a podium, shaft tiers stepping in, a crown, neon bands, warning lights; maybe a big screen. */
function tower(seed: number, face: number, bi: number, bj: number, k: number, a: Area, core: number, signs: Sign[], lamps: Lamp[]): Building {
  const b = newBuilding(seed, face, bi, bj, k, KIND.tower, a);
  const h = b.id;
  const r = (n: number): number => unit(hashInts(h, TAG.tower, n));
  const w = a.x1 - a.x0;
  const d = a.z1 - a.z0;
  const cx = (a.x0 + a.x1) / 2;
  const cz = (a.z0 + a.z1) / 2;
  const draws = towerDraws(h, core);
  const height = draws.height;
  const glass = r(2) < 0.5;
  const facade = glass ? MAT.glass : MAT.office;
  b.lit = draws.lit;
  // The colour of a district's light: cool white and blue in the hearts of the centres, warm on their fringes.
  b.warm = Math.max(0, Math.min(1, 0.85 - 0.7 * smooth(0.6, 0.9, core) + 0.35 * (r(4) - 0.5) - (glass ? 0.2 : 0)));
  // Podium over the whole plot: shopfronts at the street, a band of small windows above.
  const podium = 8 + 16 * r(5);
  b.boxes.push(box(a.x0, 0, a.z0, a.x1, podium, a.z1, MAT.shop, 0));
  edgeBands(b.boxes, b.boxes[0]!, podium - 1.2, 0.7, 1);
  // Shop signs along the podium's street faces, each with its light on the sidewalk.
  for (const f of [0, 1, 2, 3] as const) {
    const sh = hashInts(h, TAG.sign, 70 + f);
    const len = f <= 1 ? d : w;
    const n = Math.floor(len / 22);
    for (let k = 0; k < n; k++) {
      const g = hashInts(sh, k);
      if (unit(g) < 0.35) continue;
      const glyphs = signText(hashInts(g, 1), 7);
      const sw = Math.min(14, glyphs.length * 1.7 + 1.2);
      const along = (k + 0.5) * (len / n);
      const hue = hashInts(g, 2) & 255;
      const off = 0.25;
      const x = f === 0 ? a.x1 + off : f === 1 ? a.x0 - off : a.x0 + along;
      const z = f === 2 ? a.z1 + off : f === 3 ? a.z0 - off : a.z0 + along;
      signs.push({ x, y: 4.4, z, facing: f, w: sw, h: 1.7, vertical: false, glyphs, hue, style: 'text', anim: hashInts(g, 3) & 255, detail: 2 });
      const c = neonRgb(hue);
      const lx = f === 0 ? a.x1 + 2 : f === 1 ? a.x0 - 2 : x;
      const lz = f === 2 ? a.z1 + 2 : f === 3 ? a.z0 - 2 : z;
      lamps.push({ x: lx, y: 3.2, z: lz, r: c[0], g: c[1], b: c[2], radius: 11, kind: 1 });
    }
  }
  // Shaft: side from the plot and the height; slabs and crosses for variety.
  const side = Math.min(Math.min(w, d) - 6, 24 + 30 * r(7) + height * 0.02);
  const shape = Math.floor(r(8) * 3); // 0 square, 1 slab, 2 cross
  const tiers = 1 + Math.floor(r(9) * 4);
  let y = podium;
  let half = side / 2;
  let halfLong = shape === 1 ? Math.min((Math.max(w, d) - 6) / 2, half * 1.6) : half;
  const alongX = w >= d;
  for (let t = 0; t < tiers; t++) {
    const share = t === tiers - 1 ? 1 : 0.35 + 0.35 * r(20 + t);
    const y1 = t === tiers - 1 ? height : y + (height - y) * share;
    const hx = alongX ? halfLong : half;
    const hz = alongX ? half : halfLong;
    const main = box(cx - hx, y, cz - hz, cx + hx, y1, cz + hz, facade, 0);
    b.boxes.push(main);
    if (shape === 2) b.boxes.push(box(cx - hz, y, cz - hx * 1.35, cx + hz, y1 - (y1 - y) * 0.04, cz + hx * 1.35, facade, 0));
    edgeBands(b.boxes, main, y1, 0.8, 1);
    if (t === tiers - 1 && r(30) < 0.5) cornerStrips(b.boxes, main, y + 4, y1 - 2, 0.7, 1);
    // A big animated screen on one face of a tier for some towers.
    if (t === 0 && r(31) < 0.55 && y1 - y > 60) {
      const sw = (alongX ? hx : hz) * 2 * 0.7;
      const sh = Math.min(sw * 1.4, (y1 - y) * 0.5);
      const f = Math.floor(r(32) * 4) as 0 | 1 | 2 | 3;
      const sy = y + 12 + sh / 2;
      const off = 0.4;
      const [sx, sz] = f === 0 ? [cx + hx + off, cz] : f === 1 ? [cx - hx - off, cz] : f === 2 ? [cx, cz + hz + off] : [cx, cz - hz - off];
      const along = f <= 1 ? hz * 2 * 0.7 : sw;
      signs.push({ x: sx, y: sy, z: sz, facing: f, w: along, h: sh, vertical: false, glyphs: signText(hashInts(h, 33), 8), hue: (b.hue + 90) & 255, style: 'screen', anim: hashInts(h, 34) & 255, detail: 0 });
    }
    // A long vertical sign on the lowest tier of some towers.
    if (t === 0 && r(35) < 0.5) {
      const f = Math.floor(r(36) * 4) as 0 | 1 | 2 | 3;
      const glyphs = signText(hashInts(h, 37), 8);
      const gh = 5;
      const sh = glyphs.length * gh + 2;
      const off = 1.2;
      const along = 4.5;
      const edge = 0.75;
      const [sx, sz] = f === 0 ? [cx + hx + off, cz - hz * edge] : f === 1 ? [cx - hx - off, cz + hz * edge] : f === 2 ? [cx + hx * edge, cz + hz + off] : [cx - hx * edge, cz - hz - off];
      signs.push({ x: sx, y: y + 6 + sh / 2, z: sz, facing: f, w: along, h: sh, vertical: true, glyphs, hue: (b.hue + 40) & 255, style: 'text', anim: hashInts(h, 38) & 255, detail: 1 });
    }
    y = y1;
    half *= 0.78 + 0.12 * r(40 + t);
    halfLong *= 0.78 + 0.12 * r(50 + t);
  }
  // Crown.
  const crown = Math.floor(r(60) * 4); // 0 flat with units, 1 spire, 2 antenna, 3 neon ring
  const top = b.boxes[b.boxes.length - 1]!;
  const last = b.boxes.filter((p) => p.detail === 0).at(-1)!;
  void top;
  const lx = (last.x0 + last.x1) / 2;
  const lz = (last.z0 + last.z1) / 2;
  const lh = Math.min(last.x1 - last.x0, last.z1 - last.z0) / 2;
  if (crown === 1) {
    let s = lh * 0.7;
    let yy = height;
    for (let q = 0; q < 3; q++) {
      const hh = height * (0.025 + 0.01 * q);
      b.boxes.push(box(lx - s, yy, lz - s, lx + s, yy + hh, lz + s, MAT.glass, 1));
      yy += hh;
      s *= 0.55;
    }
    b.boxes.push(box(lx - 0.6, yy, lz - 0.6, lx + 0.6, yy + height * 0.06, lz + 0.6, MAT.metal, 1));
    b.warn.push([lx, yy + height * 0.06, lz]);
  } else if (crown === 2) {
    const ah = 40 + 90 * r(61);
    b.boxes.push(box(lx - 0.8, height, lz - 0.8, lx + 0.8, height + ah, lz + 0.8, MAT.metal, 1));
    b.boxes.push(box(lx - 3, height, lz - 3, lx + 3, height + 5, lz + 3, MAT.metal, 1));
    b.warn.push([lx, height + ah, lz]);
  } else if (crown === 3) {
    const ring = box(lx - lh * 0.8, height + 2, lz - lh * 0.8, lx + lh * 0.8, height + 6, lz + lh * 0.8, MAT.blank, 1);
    b.boxes.push(ring);
    edgeBands(b.boxes, ring, height + 6, 1.4, 1);
  } else {
    roofUnits(b.boxes, b.cyls, h, last, height);
  }
  // Searchlights on some of the tallest roofs: two beams from opposite corners.
  if (height > 450 && r(70) < 0.3) {
    b.beams.push([last.x0 + 2, height + 1, last.z0 + 2]);
    if (r(71) < 0.6) b.beams.push([last.x1 - 2, height + 1, last.z1 - 2]);
  }
  // Warning lights on the roof corners of tall towers, and every 150 m up the corners of the tallest tier.
  if (height > 250) {
    for (const [px, pz] of [[last.x0, last.z0], [last.x1, last.z0], [last.x0, last.z1], [last.x1, last.z1]] as const) {
      b.warn.push([px, height + 0.6, pz]);
      for (let yy = 150; yy < height - 60; yy += 150) if (yy > last.y0) b.warn.push([px + (px === last.x0 ? -0.3 : 0.3), yy, pz + (pz === last.z0 ? -0.3 : 0.3)]);
    }
  }
  return finish(b);
}

/** A terraced megastructure or a ziggurat over the whole lot, sometimes with a tower on top. */
function terrace(seed: number, face: number, bi: number, bj: number, a: Area, signs: Sign[]): Building {
  const b = newBuilding(seed, face, bi, bj, 0, KIND.terrace, a);
  const h = b.id;
  const r = (n: number): number => unit(hashInts(h, TAG.terrace, n));
  const levels = 4 + Math.floor(r(1) * 6);
  const ziggurat = r(2) < 0.5;
  const facade = r(3) < 0.6 ? MAT.home : MAT.office;
  b.lit = 0.4 + 0.45 * r(4);
  b.warm = 0.4 + 0.5 * r(5);
  let x0 = a.x0;
  let z0 = a.z0;
  let x1 = a.x1;
  let z1 = a.z1;
  let y = 0;
  for (let l = 0; l < levels; l++) {
    const hh = 14 + 18 * r(10 + l);
    const tier = box(x0, y, z0, x1, y + hh, z1, l === 0 ? MAT.shop : facade, 0);
    b.boxes.push(tier);
    edgeBands(b.boxes, tier, y + hh, 0.6, 1);
    // Signs on the street face of the lower levels.
    if (l === 1 && r(20) < 0.7) {
      const glyphs = signText(hashInts(h, 21), 10);
      const sw = Math.min(x1 - x0 - 10, glyphs.length * 4.5 + 3);
      signs.push({ x: (x0 + x1) / 2, y: y + hh * 0.5, z: z0 - 0.4, facing: 3, w: sw, h: Math.min(hh * 0.6, 7), vertical: false, glyphs, hue: (b.hue + 128) & 255, style: 'text', anim: hashInts(h, 22) & 255, detail: 1 });
    }
    y += hh;
    const inset = 4 + 5 * r(30 + l);
    if (ziggurat) {
      x0 += inset;
      z0 += inset;
      x1 -= inset;
      z1 -= inset;
    } else {
      // Terraces step back from the south and east only, a slope of decks toward one corner.
      z0 += inset * 1.6;
      x1 -= inset * 1.6;
    }
    if (x1 - x0 < 18 || z1 - z0 < 18) break;
  }
  if (r(40) < 0.4 && x1 - x0 > 20 && z1 - z0 > 20) {
    const th = 90 + 160 * r(41);
    const cx = (x0 + x1) / 2;
    const cz = (z0 + z1) / 2;
    const s = Math.min(x1 - x0, z1 - z0) * 0.35;
    const t = box(cx - s, y, cz - s, cx + s, y + th, cz + s, MAT.glass, 0);
    b.boxes.push(t);
    edgeBands(b.boxes, t, y + th, 0.8, 1);
    cornerStrips(b.boxes, t, y + 3, y + th - 2, 0.6, 1);
    y += th;
  }
  if (y > 250) b.warn.push([(x0 + x1) / 2, y + 0.6, (z0 + z1) / 2]);
  return finish(b);
}

/** Dense low streets: a grid of plots with buildings of 4–15 floors, shop signs and blade signs on the street side. */
function lowBlock(seed: number, face: number, bi: number, bj: number, a: Area, core: number, signs: Sign[], lamps: Lamp[]): Building[] {
  const out: Building[] = [];
  const g = hashInts(seed, TAG.low, face, bi, bj);
  const nx = 2 + (g % 3);
  const nz = 2 + ((g >>> 4) % 3);
  const alley = 3;
  const pw = (a.x1 - a.x0 - alley * (nx - 1)) / nx;
  const pd = (a.z1 - a.z0 - alley * (nz - 1)) / nz;
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      const px0 = a.x0 + i * (pw + alley);
      const pz0 = a.z0 + j * (pd + alley);
      const plot = { x0: px0, z0: pz0, x1: px0 + pw, z1: pz0 + pd };
      const b = newBuilding(seed, face, bi, bj, k, KIND.low, plot);
      const h = b.id;
      const r = (n: number): number => unit(hashInts(h, TAG.low, n));
      const floors = 4 + Math.floor(11 * r(1) * r(1));
      const height = floors * FLOOR_HOME_M + 1;
      b.lit = Math.min(0.9, (0.35 + 0.5 * r(2)) * (0.8 + 0.4 * core));
      b.warm = 0.55 + 0.45 * r(3);
      const main = box(plot.x0, 0, plot.z0, plot.x1, height, plot.z1, MAT.home, 0);
      b.boxes.push(main);
      // A stepped top floor on some.
      if (r(4) < 0.35) b.boxes.push(box(plot.x0 + 2, height, plot.z0 + 2, plot.x1 - 2, height + FLOOR_HOME_M, plot.z1 - 2, MAT.home, 1));
      if (r(5) < 0.3) edgeBands(b.boxes, main, height, 0.5, 1);
      roofUnits(b.boxes, b.cyls, h, main, height);
      // Street faces: the plot rows and columns on the lot's edges.
      const faces: (0 | 1 | 2 | 3)[] = [];
      if (i === 0) faces.push(1);
      if (i === nx - 1) faces.push(0);
      if (j === 0) faces.push(3);
      if (j === nz - 1) faces.push(2);
      for (const f of faces) {
        const sh = hashInts(h, TAG.sign, f);
        const rs = (n: number): number => unit(hashInts(sh, n));
        const len = f <= 1 ? pd : pw;
        // Shop sign over the ground floor.
        const glyphs = signText(hashInts(sh, 1), Math.max(2, Math.floor((len - 3) / 1.6)));
        const sw = Math.min(len - 2, glyphs.length * 1.6 + 1.2);
        const along = f <= 1 ? plot.z0 + len * (0.3 + 0.4 * rs(2)) : plot.x0 + len * (0.3 + 0.4 * rs(2));
        const clampAlong = (v: number, lo: number, hi: number): number => Math.min(hi - sw / 2 - 0.3, Math.max(lo + sw / 2 + 0.3, v));
        const off = 0.25;
        const sy = 4.2;
        const hue = hashInts(sh, 3) & 255;
        if (f === 0) signs.push({ x: plot.x1 + off, y: sy, z: clampAlong(along, plot.z0, plot.z1), facing: 0, w: sw, h: 1.6, vertical: false, glyphs, hue, style: 'text', anim: hashInts(sh, 4) & 255, detail: 2 });
        if (f === 1) signs.push({ x: plot.x0 - off, y: sy, z: clampAlong(along, plot.z0, plot.z1), facing: 1, w: sw, h: 1.6, vertical: false, glyphs, hue, style: 'text', anim: hashInts(sh, 4) & 255, detail: 2 });
        if (f === 2) signs.push({ x: clampAlong(along, plot.x0, plot.x1), y: sy, z: plot.z1 + off, facing: 2, w: sw, h: 1.6, vertical: false, glyphs, hue, style: 'text', anim: hashInts(sh, 4) & 255, detail: 2 });
        if (f === 3) signs.push({ x: clampAlong(along, plot.x0, plot.x1), y: sy, z: plot.z0 - off, facing: 3, w: sw, h: 1.6, vertical: false, glyphs, hue, style: 'text', anim: hashInts(sh, 4) & 255, detail: 2 });
        // The shop's light on the sidewalk.
        const [lx, lz] = f === 0 ? [plot.x1 + 2, clampAlong(along, plot.z0, plot.z1)] : f === 1 ? [plot.x0 - 2, clampAlong(along, plot.z0, plot.z1)] : f === 2 ? [clampAlong(along, plot.x0, plot.x1), plot.z1 + 2] : [clampAlong(along, plot.x0, plot.x1), plot.z0 - 2];
        const c = neonRgb(hue);
        lamps.push({ x: lx, y: 3.2, z: lz, r: c[0], g: c[1], b: c[2], radius: 11, kind: 1 });
        // A vertical blade sign on taller buildings, standing out from the facade near a corner.
        if (floors >= 6 && rs(5) < 0.6) {
          const bg = signText(hashInts(sh, 6), Math.min(6, Math.floor((height - 9) / 2.2)));
          const bh = bg.length * 2.2 + 1;
          const by = 7 + bh / 2;
          const bHue = hashInts(sh, 7) & 255;
          // A blade faces along the street: its panel is perpendicular to the facade.
          const corner = rs(8) < 0.5;
          if (f <= 1) {
            const z = corner ? plot.z0 + 1.2 : plot.z1 - 1.2;
            const x = f === 0 ? plot.x1 + 1.1 : plot.x0 - 1.1;
            signs.push({ x, y: by, z, facing: corner ? 3 : 2, w: 1.8, h: bh, vertical: true, glyphs: bg, hue: bHue, style: 'text', anim: hashInts(sh, 9) & 255, detail: 2 });
          } else {
            const x = corner ? plot.x0 + 1.2 : plot.x1 - 1.2;
            const z = f === 2 ? plot.z1 + 1.1 : plot.z0 - 1.1;
            signs.push({ x, y: by, z, facing: corner ? 1 : 0, w: 1.8, h: bh, vertical: true, glyphs: bg, hue: bHue, style: 'text', anim: hashInts(sh, 9) & 255, detail: 2 });
          }
        }
      }
      out.push(finish(b));
    }
  }
  return out;
}

/** Works: halls, stacks with flames, tanks and pipes between them. */
function works(seed: number, face: number, bi: number, bj: number, a: Area): Building[] {
  const out: Building[] = [];
  const g = hashInts(seed, TAG.industry, face, bi, bj);
  const r = (n: number): number => unit(hashInts(g, n));
  const w = a.x1 - a.x0;
  const d = a.z1 - a.z0;
  // Halls along the south half.
  const halls = 1 + Math.floor(r(1) * 3);
  for (let k = 0; k < halls; k++) {
    const x0 = a.x0 + (w / halls) * k + 2;
    const x1 = a.x0 + (w / halls) * (k + 1) - 2;
    const z1 = a.z0 + d * (0.35 + 0.15 * r(10 + k));
    const b = newBuilding(seed, face, bi, bj, k, KIND.industry, { x0, z0: a.z0, x1, z1 });
    const hh = 10 + 12 * r(20 + k);
    b.boxes.push(box(x0, 0, a.z0, x1, hh, z1, MAT.metal, 0));
    b.boxes.push(box(x0 + 2, hh, a.z0 + 2, x1 - 2, hh + 3, z1 - 2, MAT.metal, 1));
    b.lit = 0.15;
    b.warm = 0.8;
    if (r(25 + k) < 0.5) edgeBands(b.boxes, b.boxes[0]!, hh, 0.5, 1);
    roofUnits(b.boxes, b.cyls, b.id, b.boxes[0]!, hh + 3);
    out.push(finish(b));
  }
  // Stacks and tanks in the north half.
  const north = { x0: a.x0, z0: a.z0 + d * 0.55, x1: a.x1, z1: a.z1 };
  const plant = newBuilding(seed, face, bi, bj, 8, KIND.industry, north);
  plant.lit = 0.1;
  plant.warm = 0.9;
  const stacks = 1 + Math.floor(r(2) * 4);
  const nw = north.x1 - north.x0;
  const nd = north.z1 - north.z0;
  const tanks: [number, number, number][] = [];
  for (let k = 0; k < stacks; k++) {
    const sx = north.x0 + nw * (0.15 + 0.7 * ((k + 0.5) / stacks));
    const sz = north.z0 + nd * (0.55 + 0.3 * r(30 + k));
    const sr = 2.5 + 2.5 * r(40 + k);
    const sh = 50 + 90 * r(50 + k);
    plant.cyls.push({ x: sx, z: sz, r: sr, y0: 0, y1: sh, sides: 12, mat: MAT.metal, detail: 0 });
    plant.cyls.push({ x: sx, z: sz, r: sr * 1.12, y0: sh * 0.8, y1: sh * 0.8 + 1.2, sides: 12, mat: MAT.neon, detail: 1 });
    if (r(60 + k) < 0.45) plant.flames.push([sx, sh, sz, sr * 0.8]);
    plant.warn.push([sx, sh + 0.5, sz]);
  }
  const ntanks = 1 + Math.floor(r(3) * 3);
  for (let k = 0; k < ntanks; k++) {
    const tr = 6 + 6 * r(70 + k);
    const tx = north.x0 + tr + 2 + (nw - 2 * tr - 4) * ((k + 0.5) / ntanks);
    const tz = north.z0 + tr + 2;
    const th = 9 + 14 * r(80 + k);
    plant.cyls.push({ x: tx, z: tz, r: tr, y0: 0, y1: th, sides: 16, mat: MAT.metal, detail: 0 });
    tanks.push([tx, tz, th]);
  }
  // Pipes from the tanks to the halls: square ducts at a few metres up.
  for (let k = 0; k < tanks.length; k++) {
    const [tx, tz] = tanks[k]!;
    const py = 5 + 3 * r(90 + k);
    plant.boxes.push(box(tx - 0.7, py, a.z0 + d * 0.3, tx + 0.7, py + 1.4, tz, MAT.metal, 2));
    if (k > 0) {
      const [ox] = tanks[k - 1]!;
      plant.boxes.push(box(ox, py + 2, tz - 0.7, tx, py + 3.4, tz + 0.7, MAT.metal, 2));
    }
  }
  out.push(finish(plant));
  return out;
}

/** RGB of a neon hue code (0–255): the six colours the city uses, hue codes spread over them. */
export function neonRgb(hue: number): [number, number, number] {
  const k = hue % 6;
  return k === 0 ? [1, 0.18, 0.55] : k === 1 ? [0.2, 0.85, 1] : k === 2 ? [1, 0.45, 0.1] : k === 3 ? [0.55, 0.3, 1] : k === 4 ? [0.25, 1, 0.55] : [1, 0.85, 0.3];
}

// --- Lamps and traffic -----------------------------------------------------------------------------------------------

/** Lamps on the kerbs of the block's own lot: every 24–32 m along each edge, sodium on avenues, white on streets. */
function kerbLamps(seed: number, face: number, bi: number, bj: number, lot: [number, number, number, number], street: [number, number, number, number], out: Lamp[]): void {
  const [x0, z0, x1, z1] = lot;
  // Arterials (isArterial) on the block's west, east, south and north lines.
  const art = [isArterial(bi, 0), isArterial(bi + 1, 0), isArterial(bj, 1), isArterial(bj + 1, 1)];
  const edges: [number, number, number, number, number][] = [
    // x, z start, dx, dz, half width of the street there
    [x0 + 0.8, z0, 0, 1, street[0]],
    [x1 - 0.8, z0, 0, 1, street[1]],
    [x0, z0 + 0.8, 1, 0, street[2]],
    [x0, z1 - 0.8, 1, 0, street[3]],
  ];
  for (let e = 0; e < 4; e++) {
    const [sx, sz, dx, dz, hw] = edges[e]!;
    const len = dx ? x1 - x0 : z1 - z0;
    const arterial = art[e]!;
    const step = arterial ? 16 : hw > STREET_HALF_M ? 24 : 32;
    const n = Math.max(1, Math.floor(len / step));
    const avenue = hw > STREET_HALF_M;
    for (let k = 0; k < n; k++) {
      const t = (k + 0.5) * (len / n);
      const hsh = hashInts(seed, TAG.lamp, face, bi, bj, e, k);
      if (!avenue && unit(hsh) < 0.25) continue;
      // Arterials burn a deeper sodium, higher and further.
      const c: [number, number, number] = arterial ? [1, 0.5, 0.18] : avenue ? [1, 0.62, 0.32] : unit(hashInts(hsh, 1)) < 0.6 ? [0.75, 0.85, 1] : [1, 0.55, 0.75];
      out.push({ x: sx + dx * t, y: arterial ? 9 : 7.5, z: sz + dz * t, r: c[0], g: c[1], b: c[2], radius: arterial ? 28 : avenue ? 24 : 18, kind: 0 });
    }
  }
}

/** Steam vents: grates on the sidewalks and in the street along the block's west and south edges. */
function streetVents(seed: number, face: number, bi: number, bj: number, kind: BlockKind, lot: [number, number, number, number]): [number, number][] {
  const out: [number, number][] = [];
  const n = kind === KIND.industry ? 4 : kind === KIND.low ? 3 : 2;
  for (let k = 0; k < n; k++) {
    const h = hashInts(seed, TAG.vent, face, bi, bj, k);
    if (unit(h) < 0.35) continue;
    const t = lot[0] + 6 + unit(hashInts(h, 1)) * (lot[2] - lot[0] - 12);
    // On the sidewalk (2 m in from the kerb) or in the street (2–4 m out from the kerb).
    const off = unit(hashInts(h, 2)) < 0.5 ? 2 : -2 - 2 * unit(hashInts(h, 3));
    if (hashInts(h, 4) % 2 === 0) out.push([t, lot[1] + off]);
    else out.push([lot[0] + off, lot[1] + 6 + unit(hashInts(h, 1)) * (lot[3] - lot[1] - 12)]);
  }
  return out;
}

/**
 * Car slots of the lanes over the block's west and south lines (and the east and north edge of the face), when those
 * are avenues. A lane belongs to its canonical road (lanes.ts): its numbers come from (loop, line, height, sense) only,
 * never from the block or the face, so the slot of the next block on the same lane continues it exactly, across a seam
 * of the cube as well. The lanes over a seam are emitted by the edge's owner only and end at the corner plazas, where
 * their cars go into (and come out of) a gate. Traffic keeps to the left, as on the streets.
 */
function laneSlots(seed: number, face: number, bi: number, bj: number, out: CarSlot[]): void {
  const last = BLOCKS_PER_FACE - 1;
  for (const axis of [0, 1] as const) {
    // Axis 0: the line of constant x (block line bi) running along z; axis 1: constant z (bj) running along x.
    const across0 = axis === 0 ? bi : bj;
    const along = axis === 0 ? bj : bi;
    const lines: [number, number][] = [[across0, 0]];
    if (across0 === last) lines.push([BLOCKS_PER_FACE, BLOCK_M]);
    for (const [line, at] of lines) {
      if (!isAvenue(line)) continue;
      const key = lineKey(face, axis, line);
      if (!key.owner) continue;
      // The block of the loop this block's stretch of the line lies in.
      const loopBlock = Math.floor(loopAlong(key, (along + 0.5) * BLOCK_M) / BLOCK_M);
      for (let l = 0; l < LANE_HEIGHTS.length; l++) {
        for (const sense of [1, -1] as const) {
          const lh = hashInts(seed, TAG.lane, key.loopAxis, key.line, l, sense > 0 ? 0 : 1);
          // Half the lanes of an avenue are empty; a busy lane has one or two cars per block.
          if (unit(hashInts(lh, 9)) < 0.5) continue;
          const count = 1 + (lh % 2);
          const length = BLOCK_M / count;
          // A whole number of slots per period, near the speed wanted.
          const rate = Math.max(1, Math.round(((22 + 30 * unit(hashInts(lh, 1)) + 6 * l) * CAR_PERIOD_S) / length));
          const speed = (length * rate) / CAR_PERIOD_S;
          const phase = unit(hashInts(lh, 2)) * length;
          const y = LANE_HEIGHTS[l]! + 4 * unit(hashInts(lh, 3));
          const lane = (lh >>> 8) & 0xffff;
          const ring = LOOP_BLOCKS * count;
          // +1: the cars move along the face's own coordinate.
          const local = key.flip ? -sense : sense;
          // Left of the travel: +x for +z, −x for −z, −z for +x, +z for −x.
          const off = 3 + 3.5 * l;
          for (let k = 0; k < count; k++) {
            const index = (loopBlock * count + (key.flip ? count - 1 - k : k)) % ring;
            // A slot at a corner of the face on a seam lane: its corner end is a gate.
            let gate: 0 | 1 | 2 = 0;
            if (key.edge && along === 0 && k === 0) gate = local < 0 ? 1 : 2;
            else if (key.edge && along === last && k === count - 1) gate = local > 0 ? 1 : 2;
            const base = { length, speed, phase, rate, lane, index, sense, ring, gate, look: carLook(lane, index) };
            if (axis === 0) out.push({ x: at + (local > 0 ? off : -off), y, z: k * length, dir: local > 0 ? 2 : 3, ...base });
            else out.push({ x: k * length, y, z: at + (local > 0 ? -off : off), dir: local > 0 ? 0 : 1, ...base });
          }
        }
      }
    }
  }
}

/**
 * Open ground over the whole block, streets included: still water a little under the kerbs' height, a park of dark
 * lawns with a few path lights, or a landing field (its markings drawn by the shader) with blue lights along the edges
 * where the field ends. Its one surface is a flat part of the building `openGround`.
 */
function openGround(seed: number, face: number, bi: number, bj: number, kind: BlockKind, lamps: Lamp[]): Building {
  const all = { x0: 0, z0: 0, x1: BLOCK_M, z1: BLOCK_M };
  const b = newBuilding(seed, face, bi, bj, 0, kind, all);
  b.lit = 0;
  b.mech = 0;
  const mat = kind === KIND.water ? MAT.water : kind === KIND.park ? MAT.park : MAT.field;
  b.boxes.push(box(0, 0, 0, BLOCK_M, kind === KIND.water ? 0.15 : 0.3, BLOCK_M, mat, 0));
  const h = hashInts(seed, TAG.open, face, bi, bj);
  if (kind === KIND.park) {
    // Path lights along one diagonal path, dim and green-white.
    const n = 3 + (h % 3);
    for (let k = 0; k < n; k++) {
      const t = (k + 0.5) / n;
      const flip = (h >>> 4) % 2 === 0;
      lamps.push({ x: BLOCK_M * t, y: 3.5, z: BLOCK_M * (flip ? t : 1 - t), r: 0.7, g: 1, b: 0.8, radius: 14, kind: 0 });
    }
  } else if (kind === KIND.field) {
    // Edge lights on the sides where the neighbour is not a field.
    const sides: [number, number, number, number][] = [
      [bi - 1, bj, 0, 0],
      [bi + 1, bj, BLOCK_M, 0],
      [bi, bj - 1, 0, 1],
      [bi, bj + 1, BLOCK_M, 1],
    ];
    for (const [ni, nj, at, axis] of sides) {
      if (ni >= 0 && nj >= 0 && ni < BLOCKS_PER_FACE && nj < BLOCKS_PER_FACE && blockKind(seed, face, ni, nj) === KIND.field) continue;
      for (let k = 0; k < 8; k++) {
        const t = (k + 0.5) * (BLOCK_M / 8);
        const inset = at === 0 ? 3 : BLOCK_M - 3;
        lamps.push({ x: axis === 0 ? inset : t, y: 0.8, z: axis === 0 ? t : inset, r: 0.25, g: 0.55, b: 1, radius: 8, kind: 0 });
      }
    }
  }
  return finish(b);
}

// --- The block -------------------------------------------------------------------------------------------------------

/** The plan of one block. Pure: (seed, face, bi, bj) → plan, in block metres. */
export function planBlock(seed: number, face: number, bi: number, bj: number): BlockPlan {
  const street: [number, number, number, number] = [streetHalfWidth(bi), streetHalfWidth(bi + 1), streetHalfWidth(bj), streetHalfWidth(bj + 1)];
  const lot: [number, number, number, number] = [street[0], street[2], BLOCK_M - street[1], BLOCK_M - street[3]];
  const area: Area = { x0: lot[0] + SIDEWALK_M, z0: lot[1] + SIDEWALK_M, x1: lot[2] - SIDEWALK_M, z1: lot[3] - SIDEWALK_M };
  const weights = district(seed, face, bi, bj);
  const { core, industry } = weights;
  const kind = blockKind(seed, face, bi, bj, weights);
  const buildings: Building[] = [];
  const signs: Sign[] = [];
  const lamps: Lamp[] = [];
  const cars: CarSlot[] = [];
  if (kind === KIND.tower) {
    const r = unit(hashInts(seed, TAG.tower, face, bi, bj));
    const w = area.x1 - area.x0;
    const d = area.z1 - area.z0;
    if (r < 0.4) {
      // Two towers side by side along the longer axis.
      if (w >= d) {
        const m = area.x0 + w / 2;
        buildings.push(tower(seed, face, bi, bj, 0, { ...area, x1: m - 3 }, core, signs, lamps), tower(seed, face, bi, bj, 1, { ...area, x0: m + 3 }, core, signs, lamps));
      } else {
        const m = area.z0 + d / 2;
        buildings.push(tower(seed, face, bi, bj, 0, { ...area, z1: m - 3 }, core, signs, lamps), tower(seed, face, bi, bj, 1, { ...area, z0: m + 3 }, core, signs, lamps));
      }
    } else buildings.push(tower(seed, face, bi, bj, 0, area, core, signs, lamps));
  } else if (kind === KIND.terrace) buildings.push(terrace(seed, face, bi, bj, area, signs));
  else if (kind === KIND.low) buildings.push(...lowBlock(seed, face, bi, bj, area, core, signs, lamps));
  else if (kind === KIND.industry) buildings.push(...works(seed, face, bi, bj, area));
  else if (isOpenKind(kind)) {
    buildings.push(openGround(seed, face, bi, bj, kind, lamps));
    laneSlots(seed, face, bi, bj, cars);
    return { face, bi, bj, kind, street, lot, core, industry, buildings, signs, lamps, cars, vents: [] };
  }
  kerbLamps(seed, face, bi, bj, lot, street, lamps);
  laneSlots(seed, face, bi, bj, cars);
  const vents = streetVents(seed, face, bi, bj, kind, lot);
  return { face, bi, bj, kind, street, lot, core, industry, buildings, signs, lamps, cars, vents };
}

/** The tallest point of a block (for the presets and the skyline). */
export function blockTop(p: BlockPlan): number {
  let t = 0;
  for (const b of p.buildings) t = Math.max(t, b.top);
  return t;
}

/** What the far levels need of a block without building it: its kind, district weights and its tallest tower. */
export interface BlockSummary {
  kind: BlockKind;
  core: number;
  industry: number;
  /** Height of the tallest tower's main shaft (0 when the block has no tower), metres; its lit share. */
  towerM: number;
  towerLit: number;
  /** Lit facade of all the block's towers: the sum of lit share × height over them (metres; 0 without a tower). */
  towerLight: number;
  /** Stacks burning on the block (works only). */
  flames: number;
}

/**
 * The summary of a block from the same streams `planBlock` uses (the kind, and the height and lit share each tower
 * draws first), at the cost of a few hashes: what the light map of the far ground is made of, so the lights seen from
 * orbit stand where the towers stand.
 */
export function blockSummary(seed: number, face: number, bi: number, bj: number): BlockSummary {
  const weights = district(seed, face, bi, bj);
  const kind = blockKind(seed, face, bi, bj, weights);
  let towerM = 0;
  let towerLit = 0;
  let towerLight = 0;
  if (kind === KIND.tower) {
    const two = unit(hashInts(seed, TAG.tower, face, bi, bj)) < 0.4;
    for (let k = 0; k < (two ? 2 : 1); k++) {
      const t = towerDraws(hashInts(seed, TAG.id, face, bi, bj, k), weights.core);
      towerLight += t.lit * t.height;
      if (t.height > towerM) {
        towerM = t.height;
        towerLit = t.lit;
      }
    }
  }
  let flames = 0;
  if (kind === KIND.industry) {
    // The same draws as `works`: how many stacks, and which of them burn.
    const g = hashInts(seed, TAG.industry, face, bi, bj);
    const r = (n: number): number => unit(hashInts(g, n));
    const stacks = 1 + Math.floor(r(2) * 4);
    for (let k = 0; k < stacks; k++) if (r(60 + k) < 0.45) flames++;
  }
  return { kind, core: weights.core, industry: weights.industry, towerM, towerLit, towerLight, flames };
}

/**
 * The strongest centre within 64 blocks of the middle of a face (district weight sampled every four blocks): where
 * the start's views look and the checks take their dense cells.
 */
export function strongestCentre(seed: number, face: number): { bi: number; bj: number } {
  const mid = BLOCKS_PER_FACE / 2;
  let best = { bi: mid, bj: mid, core: -1 };
  for (let bj = mid - 64; bj <= mid + 64; bj += 4) {
    for (let bi = mid - 64; bi <= mid + 64; bi += 4) {
      const core = blockSummary(seed, face, bi, bj).core;
      if (core > best.core) best = { bi, bj, core };
    }
  }
  return { bi: best.bi, bj: best.bj };
}
