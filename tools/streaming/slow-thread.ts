// Worker script of this check that takes a while to load (its own imports), then serves the cells of cell-thread.ts.
// A job posted before it has loaded must still be answered.
await new Promise((r) => setTimeout(r, 300));
await import('./cell-thread.ts');
export {};

