// The build plugin that bundles the workers handed to the engine by URL: the engine's own, published as
// `wallhammer-web/vite` (packages/wallhammer-web/src/vite/worker-urls.ts). The examples' configs import it from here.

export { workerUrls } from '../../packages/wallhammer-web/src/vite/index.ts';
