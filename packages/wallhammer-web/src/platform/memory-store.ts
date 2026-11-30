// A kept store in memory: the same behaviour as the store in the origin private file system (versions, cap, entry
// checks, counters), for Node, tests and pages without storage. What it keeps lives in a shelf; passing the same shelf
// to a second open stands for the next visit of a page. Nothing here touches the browser.

import type { KeptBackend, KeptFile, KeptStore, KeptStoreOptions } from './kept-store.ts';
import { keptStoreOver } from './kept-store.ts';
import { gzipAvailable } from './kept-entry.ts';

/** Where memory stores keep their files: per store name, the version and its files. */
export type MemoryShelf = Map<string, { version: string; files: Map<string, { bytes: Uint8Array; time: number }> }>;

/** A new, empty shelf. */
export function memoryShelf(): MemoryShelf {
  return new Map();
}

/**
 * Opens a kept store in memory. With `shelf`, the store keeps its files there and a later open with the same shelf
 * finds them (another `version` deletes them first). Without it every open starts empty.
 */
export async function openMemoryStore(options: KeptStoreOptions & { shelf?: MemoryShelf }): Promise<KeptStore> {
  const shelf = options.shelf ?? memoryShelf();
  let place = shelf.get(options.name);
  if (!place || place.version !== options.version) {
    place = { version: options.version, files: new Map() };
    shelf.set(options.name, place);
  }
  const files = place.files;
  // A clock of its own: the order of writes, never the time of day.
  let clock = 0;
  for (const f of files.values()) clock = Math.max(clock, f.time);
  const backend: KeptBackend = {
    async list(): Promise<KeptFile[]> {
      return [...files].map(([name, f]) => ({ name, size: f.bytes.length, time: f.time }));
    },
    async read(name) {
      const f = files.get(name);
      return f ? f.bytes.slice() : null;
    },
    async write(name, bytes) {
      files.set(name, { bytes: bytes.slice(), time: ++clock });
    },
    async remove(name) {
      files.delete(name);
    },
    close() {},
  };
  return keptStoreOver(backend, options, (options.gzip ?? false) && gzipAvailable());
}
