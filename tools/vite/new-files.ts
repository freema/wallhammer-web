// The dev-server plugin that reports files created or deleted while the server runs: the engine's own, published as
// `wallhammer-web/vite` (packages/wallhammer-web/src/vite/new-files.ts), with this repository's default: the engine
// package's source lies outside every example's root, so it is added to the watcher and scanned with the root.

import { fileURLToPath } from 'node:url';
import { newFiles as engineNewFiles } from '../../packages/wallhammer-web/src/vite/index.ts';
import type { NewFilesPlugin } from '../../packages/wallhammer-web/src/vite/index.ts';

/** The engine package source, shared by every example. */
export const ENGINE_SRC = fileURLToPath(new URL('../../packages/wallhammer-web/src', import.meta.url));

/**
 * Watch `dirs` (absolute; the example's root by default) and the engine source for new and deleted files.
 * `enabled` is normally the WH_POLL switch; off, the plugin only adds the engine folder to the watcher.
 */
export function newFiles(options: { enabled: boolean; dirs?: string[]; intervalMs?: number }): NewFilesPlugin {
  return engineNewFiles({ ...options, watch: [ENGINE_SRC] });
}
