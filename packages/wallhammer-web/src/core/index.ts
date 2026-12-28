// Layer 2, core: clocks, fixed steps out of frame times, the palette mechanism, the ring of contact marks and small shared arithmetic (with its GLSL twins),
// among it the CPU twins of a point light's flicker and of the display grade.

export { Clock } from './clock.ts';
export type { ClockOptions } from './clock.ts';
export { FixedSteps } from './fixed-steps.ts';
export { PALETTE_CAPACITY, definePalette, hexColor } from './palette.ts';
export type { Palette } from './palette.ts';
export { TRACK_CRUMBLE_S, TRACK_FLOATS, TRACK_GLSL, TRACK_GRAVITY, TRACK_MAX_FLIGHT_S, trackAttribs, trackFlightTime, trackLifetime, trackPose, writeTrack } from './ballistic.ts';
export type { BallisticTrack, DustPuff, TrackPose } from './ballistic.ts';
export { ORBIT_MAX_ECCENTRICITY, ORBIT_SOLVER_STEPS, orbitPosition, orbitVelocity, prepareOrbit, prepareSpin, solveKepler, spinRate, spinRotation } from './kepler.ts';
export type { Orbit, OrbitElements, Spin, SpinElements } from './kepler.ts';
export { BODY_INFLUENCE_RADII, BodySystem } from './bodies.ts';
export type { Body, BodyDef, SubPoint } from './bodies.ts';
export { FADE_GLSL, LevelFade, fadeFragment, withFade } from './level-fade.ts';
export type { LevelFadeOptions } from './level-fade.ts';
export { COVER_FADE_GLSL, coverFade, coverKeep } from './cover-fade.ts';
export { DITHER_BAND_DEPTH_FS, DITHER_BAND_FS_GLSL, DITHER_BAND_VS_GLSL, DITHER_FADE_DEPTH_FS, DITHER_FADE_FS_GLSL, DITHER_FADE_GLSL, DITHER_THRESHOLD_GLSL, ditherBandAt, ditherBandKept, ditherFadeUniform, ditherKept, ditherThreshold } from './dither-fade.ts';
export type { DitherSide } from './dither-fade.ts';
export { PALETTE_DITHER_CAPACITY, PALETTE_DITHER_GLSL, paletteDitherColors, paletteDitherIndex } from './palette-dither.ts';
export { pixelSizeAt, pixelSizeRatio, pixelSizeSteps } from './pixel-size.ts';
export { MEDIUM_GLSL, mediumClearDistance, mediumFresnel, mediumPath, mediumThrough } from './medium.ts';
export { CONTACT_TRAIL_FADE_FROM, CONTACT_TRAIL_FLOATS, CONTACT_TRAIL_GLSL, ContactStreaks, ContactTrail, contactTrailFade } from './contact-trail.ts';
export type { ContactMark, ContactStreakOptions } from './contact-trail.ts';
export { AdaptiveLod, pixelsPerRadian, selectLodCover } from './adaptive-lod.ts';
export type { AdaptiveLodUpdate } from './adaptive-lod.ts';
export { pointLightFlicker } from './light-flicker.ts';
export { DEFAULT_DISPLAY_GRADE, applyDisplayGrade } from './display-grade.ts';
export type { DisplayGrade } from './display-grade.ts';
export { EASES, Tweens } from './ease.ts';
export type { Ease, EaseName, Tween, TweenOptions } from './ease.ts';
export { PixelBudget } from './pixel-budget.ts';
export type { PixelBudgetOptions } from './pixel-budget.ts';
