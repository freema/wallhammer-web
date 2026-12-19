// The flicker of a point light on the CPU: the same formula the shader include `<point-lights>` of render applies to
// a light with a `flicker` (its GLSL twin), so a game can match what goes with the light (a glow it draws itself, a
// sound, sparks) to the light's brightness. The GPU computes it in 32-bit floats (its time too), the twin in doubles:
// they agree closely at small times and phases and drift apart slowly as the animation time grows.

/**
 * The brightness factor of a flickering point light at animation time `timeS` (the Frame block's `u_time.x`: the
 * environment's `time` clock), 1 when steady. `phase` is the light's phase as the set packs it (its `phase`, or its
 * index in `PointLightSet.lights` when it has none; the fraction is dropped) and `flicker` its strength 0–1 (clamped
 * to 0–0.999 as the set packs it). Between `1 − flicker` and `1 + 0.3 · flicker`, for any phase.
 */
export function pointLightFlicker(timeS: number, phase: number, flicker: number): number {
  const fl = Math.min(Math.max(flicker, 0), 0.999);
  if (fl === 0) return 1;
  const fi = Math.floor(phase);
  const t = timeS;
  return 1 - fl * (0.35 + 0.35 * Math.sin(t * 8.7 + fi * 7.31) * Math.sin(t * 5.3 + fi * 3.17) + 0.3 * Math.sin(t * 13.1 + fi));
}
