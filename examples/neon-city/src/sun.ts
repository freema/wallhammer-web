// The sun of the neon city's planet: one direction for the whole planet that goes round it (the planet turns under
// it), and the rules by which the city's lights follow the sun of their own place. Pure functions of the clock and the
// options, without DOM or WebGL; `SUN_GLSL` is the shaders' twin of the rules.
//
// The sun moves on a great circle through the zenith of the start (the tallest tower of the strongest centre of face
// 4): its angle on that circle is the angle between the start's zenith and the sun, so the sun stands over the start
// at 0°, sets there at 90°, is under its feet at 180° and rises at 270°. The release's night is 112° (the sun 22° under
// the start's horizon, going down): the default, so the page at load and the night presets near the start look as
// before (the views from space take a sun of their own, main.ts).

import { hashInts, unit } from 'wallhammer-web/gen-core';

type V3 = [number, number, number];

/** The sun's angle from the start's zenith at load: the release's night (22° under the horizon, going down). */
export const SUN_NIGHT_DEG = 112;
/** Minutes of one turn of the planet (one day) by default; 0 holds the sun. */
export const DAY_MINUTES = 24;

/**
 * The plane of the sun's circle: the start's up and the direction a quarter turn from it toward the sun. `startDir`
 * is a unit vector. The quarter-turn direction is `startDir × t` (t the world's y axis, or x near the poles), as the
 * release's fixed sun took it.
 */
export function sunCircle(startDir: readonly number[]): { up: V3; side: V3 } {
  const t = Math.abs(startDir[1]!) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const s: V3 = [startDir[1]! * t[2]! - startDir[2]! * t[1]!, startDir[2]! * t[0]! - startDir[0]! * t[2]!, startDir[0]! * t[1]! - startDir[1]! * t[0]!];
  const l = Math.hypot(...s);
  return { up: [startDir[0]!, startDir[1]!, startDir[2]!], side: [s[0] / l, s[1] / l, s[2] / l] };
}

/** The unit direction to the sun when it stands `deg` from the start's zenith on its circle. */
export function sunDirection(startDir: readonly number[], deg: number): V3 {
  const { up, side } = sunCircle(startDir);
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [up[0] * c + side[0] * s, up[1] * c + side[1] * s, up[2] * c + side[2] * s];
}

/** Where the sun stood at a moment of the animation clock: the place it was set to, and the clock then. */
export interface SunAnchor {
  deg: number;
  clockS: number;
}

/**
 * The sun's angle (degrees, 0–360) at the animation clock `clockS`: it turns once in `dayMinutes` from where the
 * anchor put it (`dayMinutes` 0 or less holds it there). The clock is the page's `env.time` (paused by P and by the
 * pictures' `setView`), so the sun stops with every other animation.
 */
export function sunDegAt(anchor: SunAnchor, clockS: number, dayMinutes: number): number {
  const turn = dayMinutes > 0 ? ((clockS - anchor.clockS) / (dayMinutes * 60)) * 360 : 0;
  const d = (anchor.deg + turn) % 360;
  return d < 0 ? d + 360 : d;
}

/** The sun's height over the horizon of a place with unit up `up`, degrees. */
export function sunElevationDeg(up: readonly number[], sunDir: readonly number[]): number {
  const s = up[0]! * sunDir[0]! + up[1]! * sunDir[1]! + up[2]! * sunDir[2]!;
  return (Math.asin(Math.max(-1, Math.min(1, s))) * 180) / Math.PI;
}

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/**
 * Day at a place, 0–1, from the sun's height there: night up to 7° under the horizon, full day from 6° over it (the
 * city's own daylight, the dimming of its lights, the grey haze; `dayAt` in the shaders).
 */
export const DAY_BAND_DEG = { from: -7, to: 6 } as const;
export function dayShare(elevationDeg: number): number {
  return smooth(DAY_BAND_DEG.from, DAY_BAND_DEG.to, elevationDeg);
}

/**
 * Street lamps: each comes on when the sun sinks under its own height, spread evenly over this band (a sensor of its
 * own under a dark sky), so a street at dusk lights up unevenly and the dawn puts the lamps out one by one. The switch
 * takes `LAMP_SWITCH_DEG` round the threshold.
 */
export const LAMP_ON_DEG = { from: -3, to: 6 } as const;
export const LAMP_SWITCH_DEG = 0.6;
/** The threshold of a street lamp as the byte its glow point carries (0–127): from the block and the lamp's index. */
export function lampThresholdByte(seed: number, face: number, bi: number, bj: number, index: number): number {
  return Math.min(127, Math.floor(unit(hashInts(seed, 0x5a11, face, bi, bj, index)) * 128));
}
/** The sun's height under which a lamp of threshold byte `b` is on, degrees. */
export function lampThresholdDeg(b: number): number {
  return LAMP_ON_DEG.from + ((LAMP_ON_DEG.to - LAMP_ON_DEG.from) * b) / 127;
}
/** How much a lamp of threshold byte `b` burns with the sun at `elevationDeg`, 0–1. */
export function lampOn(b: number, elevationDeg: number): number {
  const t = lampThresholdDeg(b);
  return 1 - smooth(t - LAMP_SWITCH_DEG, t + LAMP_SWITCH_DEG, elevationDeg);
}

/**
 * Windows: by day most offices and flats turn their light off. Every zone (a group of windows lit together) goes dark
 * when the sun rises over its own height in this band, and on again when it sinks under it; a share of the zones
 * stays lit all day (corridors, labs, deep floors). `windowDay` is a zone's factor, `windowDayMean` its mean over all
 * zones (the far forms of the facade).
 */
export const WINDOW_OFF_DEG = { from: -5, to: 9 } as const;
export const WINDOW_KEEP_SHARE = 0.12;
export const WINDOW_SWITCH_DEG = 0.5;
export function windowDay(h: number, keep: number, elevationDeg: number): number {
  if (keep < WINDOW_KEEP_SHARE) return 1;
  const t = WINDOW_OFF_DEG.from + (WINDOW_OFF_DEG.to - WINDOW_OFF_DEG.from) * h;
  return 1 - smooth(t - WINDOW_SWITCH_DEG, t + WINDOW_SWITCH_DEG, elevationDeg);
}
export function windowDayMean(elevationDeg: number): number {
  const off = Math.max(0, Math.min(1, (elevationDeg - WINDOW_OFF_DEG.from) / (WINDOW_OFF_DEG.to - WINDOW_OFF_DEG.from)));
  // Written so that the night (off 0) gives exactly 1.
  return 1 - (1 - WINDOW_KEEP_SHARE) * off;
}

/** Dusk and dawn, 0–1: largest with the sun at the horizon, gone 9° under it and 12° over it. */
export function duskShare(elevationDeg: number): number {
  const e = elevationDeg;
  return Math.exp(-((e / (e < 0 ? 4 : 6)) ** 2));
}

const f = (v: number): string => v.toFixed(4);
/**
 * The shaders' twin of the rules above. Needs `u_sun` (xyz the unit direction to the sun in the world, w the day at
 * the eye) and the radial up (`localUp`).
 */
export const SUN_GLSL = /* glsl */ `
float sunElevation(vec3 w) {
  return degrees(asin(clamp(dot(localUp(w), u_sun.xyz), -1.0, 1.0)));
}
float dayShare(float e) {
  return smoothstep(${f(DAY_BAND_DEG.from)}, ${f(DAY_BAND_DEG.to)}, e);
}
float lampOn(float b, float e) {
  float t = ${f(LAMP_ON_DEG.from)} + ${f(LAMP_ON_DEG.to - LAMP_ON_DEG.from)} * b / 127.0;
  return 1.0 - smoothstep(t - ${f(LAMP_SWITCH_DEG)}, t + ${f(LAMP_SWITCH_DEG)}, e);
}
float windowDay(float h, float keep, float e) {
  if (keep < ${f(WINDOW_KEEP_SHARE)}) return 1.0;
  float t = ${f(WINDOW_OFF_DEG.from)} + ${f(WINDOW_OFF_DEG.to - WINDOW_OFF_DEG.from)} * h;
  return 1.0 - smoothstep(t - ${f(WINDOW_SWITCH_DEG)}, t + ${f(WINDOW_SWITCH_DEG)}, e);
}
float windowDayMean(float e) {
  float off = clamp((e - ${f(WINDOW_OFF_DEG.from)}) / ${f(WINDOW_OFF_DEG.to - WINDOW_OFF_DEG.from)}, 0.0, 1.0);
  return 1.0 - ${f(1 - WINDOW_KEEP_SHARE)} * off;
}
float duskShare(float e) {
  float k = e / (e < 0.0 ? 4.0 : 6.0);
  return exp(-k * k);
}
`;
