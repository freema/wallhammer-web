/** Two cascaded critically damped stages. Store all four numbers for deterministic replay. */
export interface DampedWeight {
  /** Output and its velocity. */
  x: number;
  v: number;
  /** Intermediate value and its velocity. */
  a: number;
  av: number;
}

/** Track a changing target without restarting a timed transition. Rate in inverse seconds, dt in seconds. */
export function stepDampedWeight(state: DampedWeight, target: number, rate: number, dt: number): number {
  if (!Number.isFinite(target) || !Number.isFinite(rate) || rate <= 0 || !Number.isFinite(dt) || dt < 0) {
    throw new RangeError('Expected a finite target, positive rate and non-negative time step');
  }
  if (dt === 0) return state.x;
  const f = 1 + 2 * dt * rate, h = dt * rate * rate, d = 1 / (f + dt * h);
  const a = (f * state.a + dt * state.av + dt * h * target) * d;
  state.av = (state.av + h * (target - state.a)) * d;
  state.a = a;
  const x = (f * state.x + dt * state.v + dt * h * a) * d;
  state.v = (state.v + h * (a - state.x)) * d;
  state.x = x;
  return x;
}
