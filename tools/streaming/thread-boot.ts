// The start of a thread of node-worker.ts: the dedicated-worker globals a worker script of the engine uses
// (`postMessage`, `onmessage`), then the script itself. Messages that arrive while the script is still loading are
// kept and handed to it in order once it has loaded, as a browser does for a module worker.

import { parentPort, workerData } from 'node:worker_threads';

const port = parentPort!;
const g = globalThis as unknown as { postMessage: (m: unknown, t?: unknown[]) => void; onmessage: ((e: { data: unknown }) => void) | null };
g.onmessage = null;
g.postMessage = (m, t) => port.postMessage(m, (t ?? []) as never);
let loaded = false;
const early: unknown[] = [];
port.on('message', (data: unknown) => {
  if (loaded) g.onmessage?.({ data });
  else early.push(data);
});
await import((workerData as { url: string }).url);
loaded = true;
// The script set its handler while it loaded: read it as the property it is, not as the null assigned above.
const handler = g.onmessage as ((e: { data: unknown }) => void) | null;
for (const data of early.splice(0)) handler?.({ data });
