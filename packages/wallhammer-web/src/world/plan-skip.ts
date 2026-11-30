// When a step of the streaming manager may be answered without running its plan: pure comparisons of tickets. The
// manager keeps a copy of the tickets of its last full step; a later step whose tickets compare equal to that copy
// (and in which nothing else the plan reads has changed) would decide exactly what the last full step decided, so it
// is not run (`StreamingConfig.replan`). The copy is deep: a caller that changes a ticket in place is still noticed.

import type { Ticket } from './streaming.ts';

/** Tickets in the manager's order (by id), each a copy whose arrays are copies too. */
export function ticketsSnapshot(tickets: readonly Ticket[]): Ticket[] {
  return [...tickets]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((t) => {
      const c: Ticket = { ...t, center: [t.center[0], t.center[1], t.center[2]] };
      if (t.dir) c.dir = t.dir.length === 3 ? [t.dir[0], t.dir[1], t.dir[2]] : [t.dir[0], t.dir[1]];
      return c;
    });
}

/**
 * True when `next` (in the manager's order, as `ticketsSnapshot` sorts) holds the same tickets as `kept`: the same
 * ids, kinds, bases, directions, pixels per radian and preload flags, and centres and altitudes that differ by at most
 * `moveM` metres (0: the same numbers). Allocates nothing.
 */
export function ticketsHold(kept: readonly Ticket[], next: readonly Ticket[], moveM: number): boolean {
  if (kept.length !== next.length) return false;
  for (let i = 0; i < kept.length; i++) {
    const a = kept[i]!;
    const b = next[i]!;
    if (a.id !== b.id || a.kind !== b.kind || a.base !== b.base || a.pixelsPerRadian !== b.pixelsPerRadian || (a.preload ?? false) !== (b.preload ?? false)) return false;
    if (!sameDir(a.dir, b.dir)) return false;
    if (moveM <= 0) {
      if (a.center[0] !== b.center[0] || a.center[1] !== b.center[1] || a.center[2] !== b.center[2] || a.altitude !== b.altitude) return false;
      continue;
    }
    const dx = a.center[0] - b.center[0];
    const dy = a.center[1] - b.center[1];
    const dz = a.center[2] - b.center[2];
    if (!(dx * dx + dy * dy + dz * dz <= moveM * moveM)) return false;
    if (!(Math.abs((a.altitude ?? 0) - (b.altitude ?? 0)) <= moveM)) return false;
  }
  return true;
}

function sameDir(a: Ticket['dir'], b: Ticket['dir']): boolean {
  if (a === undefined || b === undefined) return a === b;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** True when the tickets are in the manager's order already (by id), so `ticketsHold` can compare them as given. */
export function inTicketOrder(tickets: readonly Ticket[]): boolean {
  for (let i = 1; i < tickets.length; i++) if (!(tickets[i - 1]!.id <= tickets[i]!.id)) return false;
  return true;
}
