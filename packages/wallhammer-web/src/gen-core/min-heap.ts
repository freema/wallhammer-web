// A binary min-heap of (key, id) pairs with a fixed tie-break, for searches that must give the same result on every
// machine (least-cost ways, floods, priority queues of generators). Pairs are ordered by key, then by id: of equal keys
// the smaller id comes first. With that total order every pop takes the least pair of those in the heap, so the pops
// depend only on what was pushed and popped, never on the heap's inner layout or on the order of equal keys' pushes.
// Pairs equal in both key and id are interchangeable. Keys must not be NaN. Arithmetic only; the arrays grow by
// doubling and are kept by `clear`.

/** A binary min-heap of (key, id) pairs: the smallest key first, of equal keys the smaller id. */
export class MinHeap {
  private keys: Float64Array;
  private ids: Float64Array;
  private count = 0;
  /** The key of the pair the last `pop` removed. */
  poppedKey = 0;

  /** `capacity`: pairs held before the arrays first grow (default 64). */
  constructor(capacity = 64) {
    const n = Math.max(1, Math.floor(capacity));
    this.keys = new Float64Array(n);
    this.ids = new Float64Array(n);
  }

  /** Pairs in the heap. */
  get size(): number {
    return this.count;
  }

  /** The smallest key (only while `size` > 0). */
  get minKey(): number {
    return this.keys[0]!;
  }

  /** The id of the smallest pair (only while `size` > 0). */
  get minId(): number {
    return this.ids[0]!;
  }

  /** Empties the heap and keeps its arrays. */
  clear(): void {
    this.count = 0;
  }

  /** Adds a pair. `id` is any number (an index, a running counter for first-in-first-out among equal keys). */
  push(key: number, id: number): void {
    if (this.count === this.keys.length) this.grow();
    const keys = this.keys;
    const ids = this.ids;
    let i = this.count++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      const pk = keys[p]!;
      if (!(key < pk || (key === pk && id < ids[p]!))) break;
      keys[i] = pk;
      ids[i] = ids[p]!;
      i = p;
    }
    keys[i] = key;
    ids[i] = id;
  }

  /** Removes the smallest pair and returns its id; its key is then in `poppedKey`. Throws when empty. */
  pop(): number {
    if (this.count === 0) throw new Error('MinHeap: pop from an empty heap');
    const keys = this.keys;
    const ids = this.ids;
    const top = ids[0]!;
    this.poppedKey = keys[0]!;
    const size = --this.count;
    if (size === 0) return top;
    const lk = keys[size]!;
    const li = ids[size]!;
    let i = 0;
    for (;;) {
      const l = 2 * i + 1;
      if (l >= size) break;
      const r = l + 1;
      let c = l;
      if (r < size) {
        const rk = keys[r]!, ck = keys[l]!;
        if (rk < ck || (rk === ck && ids[r]! < ids[l]!)) c = r;
      }
      const ck = keys[c]!;
      if (!(ck < lk || (ck === lk && ids[c]! < li))) break;
      keys[i] = ck;
      ids[i] = ids[c]!;
      i = c;
    }
    keys[i] = lk;
    ids[i] = li;
    return top;
  }

  private grow(): void {
    const n = this.keys.length * 2;
    const k = new Float64Array(n);
    k.set(this.keys);
    this.keys = k;
    const d = new Float64Array(n);
    d.set(this.ids);
    this.ids = d;
  }
}
