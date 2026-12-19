// Layer 8, vite: Node only, never in a page. Plugins for a project's `vite.config.ts`, typed structurally, so the
// package does not depend on Vite: `workerUrls` (a build bundles the workers handed to the engine by URL) and
// `newFiles` (a dev server in a container sees new and deleted files). Nothing in the engine imports it and the root
// entry does not re-export it; a project imports it in its `vite.config.ts` only.

export { workerUrls } from './worker-urls.ts';
export type { WorkerUrlsPlugin } from './worker-urls.ts';
export { newFiles } from './new-files.ts';
export type { NewFilesDevServer, NewFilesOptions, NewFilesPlugin } from './new-files.ts';
