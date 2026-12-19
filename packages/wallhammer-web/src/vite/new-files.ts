// Dev-server plugin for Vite: reports files created or deleted while the server runs.
//
// Why: in Docker on macOS the bind mount does not update a directory's mtime when a file is added from the host.
// Chokidar's polling watches files and directories by stat, so it sees changes to existing files but never sees a new
// one. Vite then keeps its public file set (a new public file is answered with index.html) and its resolver cache (an
// import that failed once keeps failing) until a restart. A package linked from outside the app's root is not covered
// by the default watcher at all.
//
// The fix lists the watched folders by readdir (which is not cached) on an interval and emits the missing `add` and
// `unlink` events on Vite's own watcher, so Vite does its normal bookkeeping.

import { readdirSync } from 'node:fs';
import { join } from 'node:path';

/** The part of Vite's dev server `newFiles` uses. */
export interface NewFilesDevServer {
  config: { root: string };
  watcher: { add(paths: string | string[]): unknown; emit(event: string, path: string): boolean };
  httpServer: { on(event: 'close', listener: () => void): unknown } | null;
}

/** The plugin `newFiles` returns: the part of Vite's plugin shape it uses, so the package does not depend on Vite. */
export interface NewFilesPlugin {
  name: string;
  apply: 'serve';
  configureServer(server: NewFilesDevServer): void;
}

export interface NewFilesOptions {
  /** Whether the folders are scanned (normally: whether the server polls). Off, only `watch` is added to the watcher. Default true. */
  enabled?: boolean;
  /** Absolute folders scanned for new and deleted files. Default: the app's root. */
  dirs?: readonly string[];
  /** Absolute folders outside the root (the source of a linked package) that are added to Vite's watcher and scanned as well. */
  watch?: readonly string[];
  /** Time between two scans in milliseconds. Default 700. */
  intervalMs?: number;
}

const SKIP = new Set(['node_modules', 'dist', '.git']);

function listFiles(dir: string, out: Set<string>): void {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (SKIP.has(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) listFiles(p, out);
    else if (e.isFile()) out.add(p);
  }
}

/**
 * A Vite plugin (dev server only) that scans `dirs` and `watch` on an interval and tells Vite's watcher about files
 * that appeared or went, for a server whose file events do not arrive (a folder mounted into a container). The folders
 * `node_modules`, `dist` and `.git` are skipped.
 */
export function newFiles(options: NewFilesOptions = {}): NewFilesPlugin {
  return {
    name: 'wh-new-files',
    apply: 'serve',
    configureServer(server) {
      const watch = [...(options.watch ?? [])];
      const dirs = [...(options.dirs ?? [server.config.root]), ...watch];
      if (watch.length > 0) server.watcher.add(watch);
      if (options.enabled === false) return;
      let known = new Set<string>();
      for (const d of dirs) listFiles(d, known);
      const timer = setInterval(() => {
        const now = new Set<string>();
        for (const d of dirs) listFiles(d, now);
        for (const f of now) if (!known.has(f)) server.watcher.emit('add', f);
        for (const f of known) if (!now.has(f)) server.watcher.emit('unlink', f);
        known = now;
      }, options.intervalMs ?? 700);
      timer.unref();
      server.httpServer?.on('close', () => clearInterval(timer));
    },
  };
}
