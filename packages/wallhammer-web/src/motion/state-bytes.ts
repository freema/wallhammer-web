// The saved state of a motion piece: its numbers as doubles behind a version, copied into a caller's bytes or out of
// them (`saveState(out?, offset?)`, `loadState(bytes, offset?)`, `stateBytes`, as every saveable piece of the engine).

/** Copies `view` (a piece's state) into `out` at `offset` and returns `out`; without `out`, a copy. */
export function putState(owner: string, view: Uint8Array, out: Uint8Array | undefined, offset: number): Uint8Array {
  if (!out) return view.slice();
  if (out.length < offset + view.length) throw new Error(`${owner}.saveState: the output is too short`);
  out.set(view, offset);
  return out;
}

/** Copies `view.length` bytes of `bytes` from `offset` into `view`. */
export function takeState(owner: string, view: Uint8Array, bytes: Uint8Array, offset: number): void {
  if (bytes.length < offset + view.length) throw new Error(`${owner}.loadState: too few bytes`);
  view.set(bytes.subarray(offset, offset + view.length));
}
