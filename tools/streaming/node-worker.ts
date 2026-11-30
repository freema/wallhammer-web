// A stand-in for the browser's `Worker` in plain Node, so the engine's worker pool, keyed share and worker cell
// provider run in this check on real threads (node:worker_threads). Each thread starts in `thread-boot.ts`, which
// gives the script the `postMessage` and `onmessage` of a dedicated worker and then imports it.

import { Worker as NodeWorker } from 'node:worker_threads';

interface ShimEvent {
  data: unknown;
}

/** Threads started and not yet terminated. */
const live = new Set<ShimWorker>();

class ShimWorker {
  onmessage: ((e: ShimEvent) => void) | null = null;
  onerror: ((e: { message: string; filename: string; lineno: number; colno: number }) => void) | null = null;
  private readonly thread: NodeWorker;

  constructor(url: URL | string) {
    this.thread = new NodeWorker(new URL('./thread-boot.ts', import.meta.url), { workerData: { url: String(url) } });
    this.thread.on('message', (data: unknown) => this.onmessage?.({ data }));
    this.thread.on('error', (e: Error) => this.onerror?.({ message: e.message, filename: '', lineno: 0, colno: 0 }));
    this.thread.on('exit', () => live.delete(this));
    live.add(this);
  }

  postMessage(message: unknown, transfer: Transferable[] = []): void {
    // Same as the browser: a value that cannot be copied throws here, at the sender.
    this.thread.postMessage(message, transfer as never);
  }

  terminate(): void {
    live.delete(this);
    void this.thread.terminate();
  }
}

/** Terminates every thread still running (what a case left behind); returns how many there were. */
export function terminateAllWorkers(): number {
  const n = live.size;
  for (const w of [...live]) w.terminate();
  return n;
}

/** Installs the stand-in as `globalThis.Worker` (once). */
export function installWorkerShim(): void {
  const g = globalThis as { Worker?: unknown };
  if (g.Worker === undefined) g.Worker = ShimWorker;
}
