// A cache of at most `capacity` entries by key, the one used longest ago leaving first. What it holds is made by the
// caller's function on a miss, so with a pure function the cache changes how often things are made, never what they
// are. The order of use is the order of calls (no clock).

export class BoundedCache<V> {
  readonly capacity: number;
  /** Entries made on a miss since the cache was built. */
  made = 0;
  /** Entries that left to keep the cache within its capacity. */
  evicted = 0;
  private readonly map = new Map<string, V>();

  constructor(capacity: number) {
    if (!(capacity >= 1) || !Number.isInteger(capacity)) throw new Error(`bounded cache: capacity must be an integer ≥ 1 (got ${capacity})`);
    this.capacity = capacity;
  }

  /** Entries held now. */
  get size(): number {
    return this.map.size;
  }

  /** Whether the key is held (does not count as a use). */
  has(key: string): boolean {
    return this.map.has(key);
  }

  /** The entry of the key, made by `make` when it is not held; the least recently used entries leave beyond the capacity. */
  get(key: string, make: (key: string) => V): V {
    const map = this.map;
    if (map.has(key)) {
      const v = map.get(key) as V;
      map.delete(key);
      map.set(key, v);
      return v;
    }
    const v = make(key);
    this.made++;
    map.set(key, v);
    while (map.size > this.capacity) {
      map.delete(map.keys().next().value as string);
      this.evicted++;
    }
    return v;
  }

  /** The keys held, the least recently used first. */
  keys(): string[] {
    return [...this.map.keys()];
  }

  clear(): void {
    this.map.clear();
  }
}
