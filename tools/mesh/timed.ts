// A case of check:mesh with a deadline of its own: the case fails when it passes but takes longer than its deadline
// (a property that holds only after minutes is not a check that runs on every change).

export interface Result {
  ok: boolean;
  detail: string;
}

/** The case `name`, failing when `run` takes over `deadlineMs` (CPU wall time of this process). */
export function timed(name: string, deadlineMs: number, run: () => Result): [string, () => Result] {
  return [name, () => {
    const t0 = performance.now();
    const r = run();
    const ms = performance.now() - t0;
    if (ms > deadlineMs) return { ok: false, detail: `${r.detail}; took ${ms.toFixed(0)} ms, over its deadline of ${deadlineMs} ms` };
    return { ok: r.ok, detail: `${r.detail} (${ms.toFixed(0)} ms)` };
  }];
}

export const pass = (detail: string): Result => ({ ok: true, detail });
export const fail = (detail: string): Result => ({ ok: false, detail });
