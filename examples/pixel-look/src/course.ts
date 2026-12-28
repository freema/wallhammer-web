// The river's course: a line along −z that sways in x and repeats after LOOP_M, so a hull that has gone once round is
// put back by one loop and nobody sees it. Banks, water and what stands on them follow the same period.

export const LOOP_M = 640;
/** Half the width of the water at its edge. */
export const HALF_WIDTH_M = 11;

const K = (2 * Math.PI) / LOOP_M;

/** The middle of the river at `s` metres along −z. */
export function middleX(s: number): number {
  return 26 * Math.sin(K * 2 * s) + 11 * Math.sin(K * 5 * s + 1.3) + 5 * Math.sin(K * 9 * s + 0.4);
}

/** How fast the middle moves sideways, metres per metre along. */
export function middleSlope(s: number): number {
  return K * (52 * Math.cos(K * 2 * s) + 55 * Math.cos(K * 5 * s + 1.3) + 45 * Math.cos(K * 9 * s + 0.4));
}
