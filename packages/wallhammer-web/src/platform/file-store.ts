// A kept store in the origin private file system (OPFS): under the engine's own folder `wallhammer-kept`, one folder
// per store name, in it one folder per version, one file per entry. Opened in a worker it reads and writes through
// synchronous access handles (the fast way, and the only one some browsers offer); on the page it uses the
// asynchronous file calls where the browser has them. Everything that can go wrong (no OPFS, a private window, the
// quota, a file held by another page of the origin, a store the browser cleared) is a miss or a dropped write.
//
// Versions: an open store holds a shared Web Lock on its version folder until `close` (or until the page or worker
// goes away). Opening removes the folders of other versions of the same store name that no page or worker holds,
// so two pages with different versions of one store both keep working. Only folders named like a version folder are
// ever removed; without Web Locks no other version is removed (it cannot be told whether another page uses it).
//
// Two pages of one origin: a synchronous access handle is exclusive, so a file the other page is writing cannot be
// opened for that moment; the read is a miss, the write is dropped. A file read while the other page writes it fails
// its length or checksum and is a miss as well.
//
// Safari removes storage that script wrote (OPFS included) after seven days without a visit to the site: a kept
// store is a speed-up, never the only copy of anything.

import type { KeptBackend, KeptFile, KeptStore, KeptStoreOptions } from './kept-store.ts';
import { keptStoreOver } from './kept-store.ts';
import { checksum32, gzipAvailable } from './kept-entry.ts';

// The parts of the file system API used here, typed loosely: the DOM library of TypeScript lacks some of them.
export interface SyncHandle {
  getSize(): number;
  read(buffer: Uint8Array, options?: { at?: number }): number;
  write(buffer: Uint8Array, options?: { at?: number }): number;
  truncate(size: number): void;
  flush(): void;
  close(): void;
}
export interface Writable {
  write(data: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort?: () => Promise<void>;
}
export interface FileHandle {
  readonly kind: 'file';
  getFile(): Promise<File>;
  createSyncAccessHandle?: () => Promise<SyncHandle>;
  createWritable?: () => Promise<Writable>;
}
/** A folder of the origin private file system, as far as a kept store uses it. */
export interface DirHandle {
  readonly kind: 'directory';
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<DirHandle>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FileHandle>;
  removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>;
  entries(): AsyncIterable<[string, FileHandle | DirHandle]>;
}

function storageRoot(): (() => Promise<DirHandle>) | null {
  const storage = typeof navigator !== 'undefined' ? (navigator as { storage?: { getDirectory?: () => Promise<unknown> } }).storage : undefined;
  if (!storage || typeof storage.getDirectory !== 'function') return null;
  return () => storage.getDirectory!() as Promise<DirHandle>;
}

/** Does this browser offer the origin private file system here? (False in Node.) */
export function fileStoreAvailable(): boolean {
  return storageRoot() !== null;
}

const encoder = new TextEncoder();

/** The engine's folder in the origin private file system: every kept store lives in it. */
const ROOT_FOLDER = 'wallhammer-kept';
const VERSION_FOLDER = /^v-[0-9a-f]{8}-[0-9a-f]{8}$/;

/** The part of the Web Locks API used here. */
export interface KeptLocks {
  request(name: string, options: { mode: 'shared' | 'exclusive'; ifAvailable?: boolean }, callback: (lock: unknown) => Promise<void> | void): Promise<unknown>;
}

function webLocks(): KeptLocks | null {
  const locks = typeof navigator !== 'undefined' ? (navigator as { locks?: KeptLocks }).locks : undefined;
  return locks && typeof locks.request === 'function' ? locks : null;
}

/** Holds a shared lock until the returned function is called; null when it could not be taken. */
async function holdShared(locks: KeptLocks, name: string): Promise<(() => void) | null> {
  try {
    return await new Promise<() => void>((granted, failed) => {
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      locks.request(name, { mode: 'shared' }, () => {
        granted(release);
        return held;
      }).catch(failed);
    });
  } catch {
    return null;
  }
}

/** Is this error the file system's "no such entry"? */
function notFound(e: unknown): boolean {
  return (e as { name?: unknown } | null)?.name === 'NotFoundError';
}

/** The folder name of a version. */
function versionFolder(version: string): string {
  return `v-${checksum32(encoder.encode(version)).toString(16).padStart(8, '0')}-${checksum32(encoder.encode(version), 0x050c5d1f).toString(16).padStart(8, '0')}`;
}

/**
 * Opens (or creates) the kept store `name` in the origin private file system. Resolves to `null` where the browser
 * gives none or refuses it (the caller then works without a store, or with `openMemoryStore`). Where files can be
 * read but not written (a page without `createWritable`), the store opens, reads work and every write is dropped
 * (`stats.failedWrites`). `close` releases the version for other pages to remove.
 */
export async function openFileStore(options: KeptStoreOptions): Promise<KeptStore | null> {
  const root = storageRoot();
  if (!root) return null;
  let top: DirHandle;
  try {
    top = await root();
  } catch {
    return null;
  }
  return openFileStoreIn(top, webLocks(), options);
}

/**
 * `openFileStore` over a given folder and lock manager (`null`: none). For checks that stand in for the browser's
 * file system; a page calls `openFileStore`.
 */
export async function openFileStoreIn(root: DirHandle, locks: KeptLocks | null, options: KeptStoreOptions): Promise<KeptStore | null> {
  let dir: DirHandle;
  let release: (() => void) | null = null;
  try {
    const top = await (await root.getDirectoryHandle(ROOT_FOLDER, { create: true })).getDirectoryHandle(options.name, { create: true });
    const mine = versionFolder(options.version);
    const lockName = (folder: string): string => `${ROOT_FOLDER}/${options.name}/${folder}`;
    // The own version is held before its folder is touched: a page removing old versions waits for no one's.
    release = locks ? await holdShared(locks, lockName(mine)) : null;
    if (locks && release) {
      const others: string[] = [];
      for await (const [n, h] of top.entries()) if (n !== mine && h.kind === 'directory' && VERSION_FOLDER.test(n)) others.push(n);
      for (const n of others) {
        // Removed only while nobody holds it; the lock is kept for the removal.
        await locks
          .request(lockName(n), { mode: 'exclusive', ifAvailable: true }, async (lock) => {
            if (lock) await top.removeEntry(n, { recursive: true }).catch(() => {});
          })
          .catch(() => {});
      }
    }
    dir = await top.getDirectoryHandle(mine, { create: true });
  } catch {
    release?.();
    return null;
  }
  const backend: KeptBackend = {
    async list(): Promise<KeptFile[]> {
      const out: KeptFile[] = [];
      for await (const [name, h] of dir.entries()) {
        if (h.kind !== 'file') continue;
        try {
          const f = await h.getFile();
          out.push({ name, size: f.size, time: f.lastModified });
        } catch {
          // A file that cannot be read is left out; a read of it is a miss.
        }
      }
      return out;
    },
    async read(name) {
      let h: FileHandle;
      try {
        h = await dir.getFileHandle(name);
      } catch (e) {
        // Absent is a confirmed miss; anything else may be a failure of the moment.
        if (notFound(e)) return null;
        throw e;
      }
      if (typeof h.createSyncAccessHandle === 'function') {
        const a = await h.createSyncAccessHandle();
        try {
          const bytes = new Uint8Array(a.getSize());
          const n = a.read(bytes, { at: 0 });
          return n === bytes.length ? bytes : bytes.subarray(0, n);
        } finally {
          a.close();
        }
      }
      return new Uint8Array(await (await h.getFile()).arrayBuffer());
    },
    async write(name, bytes) {
      const h = await dir.getFileHandle(name, { create: true });
      if (typeof h.createSyncAccessHandle === 'function') {
        const a = await h.createSyncAccessHandle();
        try {
          a.truncate(0);
          const n = a.write(bytes, { at: 0 });
          if (n !== bytes.length) throw new Error('short write');
          a.flush();
        } finally {
          a.close();
        }
        return;
      }
      if (typeof h.createWritable !== 'function') throw new Error('no way to write a file here');
      // Written to a side file and moved into place on close by the browser: a reader sees the old file or the new one.
      const w = await h.createWritable();
      try {
        await w.write(bytes);
        await w.close();
      } catch (e) {
        // The side file is discarded; the old file (if any) stays as it was.
        await w.abort?.().catch(() => {});
        throw e;
      }
    },
    async remove(name) {
      try {
        await dir.removeEntry(name);
      } catch (e) {
        if (!notFound(e)) throw e;
      }
    },
    close() {
      release?.();
      release = null;
    },
  };
  return keptStoreOver(backend, options, (options.gzip ?? false) && gzipAvailable());
}
