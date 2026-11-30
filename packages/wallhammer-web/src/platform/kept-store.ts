// A kept store: byte arrays by key that outlive the page, over a backend that holds files of one version (the origin
// private file system in file-store.ts, memory in memory-store.ts). This part is the same for every backend: the
// caller's version (a backend opened with another version deletes the old entries), a cap in bytes with the least
// recently used entries removed first, an entry form with a length and a checksum (kept-entry.ts), optional gzip,
// and counters. Every failure of the backend is a miss or a dropped write, never an error for the caller.
//
// Recency is what this page saw: entries found at open are ordered by their time in the backend (the last write),
// then every read and write moves an entry to the end. Two pages of one origin using one store at once each keep
// their own order; an entry the other page wrote is found at the next open, and an entry the other removed is a miss.
//
// The cap holds for what one opened store knows: writes, removals and evictions run one at a time, room is made
// before a write and an entry leaves the count only once its removal is confirmed. Opening enforces the cap on what
// is found (a store reopened with a smaller cap shrinks). Two pages writing the same version at once each count their
// own writes, so together they may pass the cap until the next open.

import type { ByteStore } from './byte-store.ts';
import { entryKey, entryName, packEntry, unpackEntry } from './kept-entry.ts';

export interface KeptStoreOptions {
  /** Name of the store (a folder of the backend). */
  name: string;
  /**
   * What the bytes depend on, chosen by the caller (the content's version, the generator's, the world seed, …). A
   * store opened with another version than the one it holds deletes the old entries first.
   */
  version: string;
  /** Cap of the stored bytes; over it the least recently used entries are removed. Default 256 MiB. */
  maxBytes?: number;
  /** Store entries gzip-compressed where the platform has `CompressionStream`. Default false. */
  gzip?: boolean;
}

/** Counters of a kept store, for a status line. */
export interface KeptStoreStats {
  /** Entries and stored bytes held now (as this page knows them). */
  entries: number;
  bytes: number;
  hits: number;
  misses: number;
  /** Entries that were there but truncated, corrupt or for another key (each also counts as a miss). */
  corrupt: number;
  writes: number;
  /** Writes the backend refused (quota, another page holding the file, a store that went away), and writes over the cap. */
  failedWrites: number;
  /** Entries removed to stay under the cap. */
  evicted: number;
  /** Bytes handed out by `get` and taken by `put` (before compression). */
  bytesRead: number;
  bytesWritten: number;
}

/** A `ByteStore` with a version, a cap, integrity checks and counters. */
export interface KeptStore extends ByteStore {
  readonly version: string;
  readonly maxBytes: number;
  /** True when entries are written gzip-compressed (asked for and available). */
  readonly gzip: boolean;
  readonly stats: KeptStoreStats;
  delete(key: string): Promise<void>;
}

/** One file of a backend, as listed at open. */
export interface KeptFile {
  name: string;
  size: number;
  /** Time of its last write in the backend's own clock (only the order matters). */
  time: number;
}

/** What a kept store needs of a place to keep files. Every call may throw or reject; the store catches it. */
export interface KeptBackend {
  /** The files of the opened version. */
  list(): Promise<KeptFile[]>;
  /** The bytes of a file; `null` only when the file is known to be absent. Any other failure throws. */
  read(name: string): Promise<Uint8Array | null>;
  write(name: string, bytes: Uint8Array): Promise<void>;
  /** Resolves when the file is removed or known to be absent; throws when it may still be there. */
  remove(name: string): Promise<void>;
  close(): void;
}

const DEFAULT_MAX_BYTES = 256 * 1024 * 1024;

/** A kept store over an opened backend (the backend has already deleted other versions). */
export async function keptStoreOver(backend: KeptBackend, o: KeptStoreOptions, gzip: boolean): Promise<KeptStore> {
  const maxBytes = Math.max(0, o.maxBytes ?? DEFAULT_MAX_BYTES);
  /** File name → stored size, in the order of use (least recent first). */
  const index = new Map<string, number>();
  let total = 0;
  try {
    const files = (await backend.list()).slice().sort((a, b) => a.time - b.time || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const f of files) {
      index.set(f.name, f.size);
      total += f.size;
    }
  } catch {
    // A store that cannot be listed starts empty; entries found later still count when read.
  }
  const stats: KeptStoreStats = { entries: 0, bytes: 0, hits: 0, misses: 0, corrupt: 0, writes: 0, failedWrites: 0, evicted: 0, bytesRead: 0, bytesWritten: 0 };
  const sync = (): void => {
    stats.entries = index.size;
    stats.bytes = total;
  };
  const touch = (name: string, size: number): void => {
    total -= index.get(name) ?? 0;
    index.delete(name);
    index.set(name, size);
    total += size;
  };
  const forgetName = (name: string): void => {
    total -= index.get(name) ?? 0;
    index.delete(name);
  };
  /** Removes a file; it leaves the count only when the removal is confirmed. True when it did. */
  const drop = async (name: string): Promise<boolean> => {
    try {
      await backend.remove(name);
    } catch {
      // Held by another page, or a failure of the moment: it may still be there, so it stays counted.
      return false;
    }
    forgetName(name);
    return true;
  };
  /** Least recently used entries go (never `keep`) until `need` more bytes fit; false when they still do not. */
  const makeRoom = async (need: number, keep: string | null): Promise<boolean> => {
    for (const old of [...index.keys()]) {
      if (total - (keep !== null ? (index.get(keep) ?? 0) : 0) + need <= maxBytes) return true;
      if (old === keep) continue;
      if (await drop(old)) stats.evicted++;
    }
    return total - (keep !== null ? (index.get(keep) ?? 0) : 0) + need <= maxBytes;
  };
  // Writes, removals and evictions one at a time: the room checked before a write is the room it gets.
  let chain: Promise<unknown> = Promise.resolve();
  const exclusive = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => {});
    return run;
  };
  // The cap holds from the start, also for a store reopened with a smaller one.
  await makeRoom(0, null);
  sync();
  const store: KeptStore = {
    name: o.name,
    version: o.version,
    maxBytes,
    gzip,
    stats,
    async get(key) {
      const name = entryName(key);
      let stored: Uint8Array | null = null;
      try {
        stored = await backend.read(name);
      } catch {
        // A failure of the moment (another page holds the file): a miss, and the entry stays counted.
        stats.misses++;
        return null;
      }
      if (!stored) {
        stats.misses++;
        if (index.has(name)) {
          // Listed but known to be gone (cleared by the browser or by another page).
          forgetName(name);
          sync();
        }
        return null;
      }
      const bytes = await unpackEntry(key, stored);
      if (!bytes) {
        stats.misses++;
        stats.corrupt++;
        return null;
      }
      touch(name, stored.length);
      sync();
      stats.hits++;
      stats.bytesRead += bytes.length;
      return bytes;
    },
    async put(key, bytes) {
      const name = entryName(key);
      let packed: Uint8Array;
      try {
        packed = await packEntry(key, bytes, gzip);
      } catch {
        stats.failedWrites++;
        return;
      }
      if (packed.length > maxBytes) {
        stats.failedWrites++;
        return;
      }
      await exclusive(async () => {
        // Room first: the least recently used entries go until the new one fits; when they cannot, it is dropped.
        if (!(await makeRoom(packed.length, name))) {
          stats.failedWrites++;
          sync();
          return;
        }
        try {
          await backend.write(name, packed);
          touch(name, packed.length);
          stats.writes++;
          stats.bytesWritten += bytes.length;
        } catch {
          // What is left of the file is not known: it is counted at the larger size until it is read or removed.
          touch(name, Math.max(index.get(name) ?? 0, packed.length));
          stats.failedWrites++;
        }
        sync();
      });
    },
    async delete(key) {
      await exclusive(async () => {
        await drop(entryName(key));
        sync();
      });
    },
    async keepOnly(prefix) {
      await exclusive(async () => {
        for (const name of [...index.keys()]) {
          let k: string | null;
          try {
            const s = await backend.read(name);
            k = s ? entryKey(s) : null;
          } catch {
            // Not readable now: kept, and decided at a later call.
            continue;
          }
          if (k === null || !k.startsWith(prefix)) await drop(name);
        }
        sync();
      });
    },
    async clear() {
      await exclusive(async () => {
        for (const name of [...index.keys()]) await drop(name);
        // Files this page never counted (written by another page): removed too, or counted when they stay.
        try {
          for (const f of await backend.list()) {
            if (index.has(f.name)) continue;
            try {
              await backend.remove(f.name);
            } catch {
              touch(f.name, f.size);
            }
          }
        } catch {
          // A store that cannot be listed keeps what this page could not remove counted.
        }
        sync();
      });
    },
    async usage() {
      return { keys: index.size, bytes: total };
    },
    close() {
      try {
        backend.close();
      } catch {
        // Nothing to do.
      }
    },
  };
  return store;
}
