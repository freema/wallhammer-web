import { defineConfig } from 'vite';
import { newFiles } from '../../tools/vite/new-files.ts';

// In a container on macOS file events do not arrive reliably through the mounted folder, so files are polled there
// (WH_POLL=1 is set by docker-compose.yml).
const poll = process.env.WH_POLL === '1';

export default defineConfig({
  plugins: [newFiles({ enabled: poll })],
  server: {
    port: 5281,
    strictPort: true,
    watch: poll ? { usePolling: true, interval: 300 } : undefined,
  },
  build: {
    target: 'esnext',
  },
});
