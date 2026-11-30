// Two optional parts of the endless page, both off by default:
//
// plans=shared | plans=own: the cells of region-plans.ts (markers from a costly plan per region). With `shared` a
// `KeyedShare` builds each plan once, in a builder worker, and hands it to the cell workers before the jobs that need
// it; the plans around the viewer are asked for ahead of need, and plans more than two regions away are forgotten
// (the page and the workers keep a 5 × 5 block). With `own` every cell worker builds the plans it needs itself (and
// keeps the last 25). The panel shows both counts: plans built by the share against plans the cell workers built for
// themselves.
//
// keep=1: finished cells (and with plans=shared also the plans) are kept between page loads in the origin private
// file system (`openFileStore`), keyed by everything that changes their bytes: the generator, its domain version, the
// world seed and the plan mode. A second visit reads them back instead of making them. Ignored on a scripted page
// (`navigator.webdriver`): pictures and checks always make their cells. Only for cells from workers: a provider that
// makes cells on the main thread (src=main) is not wrapped, because the keeping provider would run it outside the
// streaming's frame budget. A kept store is a speed-up only; Safari clears it after seven days without a visit.

import { KeyedShare, openFileStore } from 'wallhammer-web/platform';
import type { KeptStore, ShareCodec } from 'wallhammer-web/platform';
import { CachedCellProvider } from 'wallhammer-web/world';
import type { CellProvider, CellStore } from 'wallhammer-web/world';
import { WorkerCellProvider, shareCellKeys } from 'wallhammer-web/runtime';
import { planKeys, planKeysAround } from './region-plans.ts';

export type PlanMode = 'shared' | 'own' | null;

/** Plans as bytes for the store: the floats of the plan. */
const PLAN_CODEC: ShareCodec = {
  encode: (v) => {
    const f = v as Float32Array;
    return new Uint8Array(f.buffer.slice(f.byteOffset, f.byteOffset + f.byteLength));
  },
  decode: (b) => {
    if (b.byteLength % 4 !== 0) throw new Error('not a plan');
    return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  },
};

/** A cell store over a kept store that is still opening (or failed to open: then every read is a miss). */
function lateStore(store: Promise<KeptStore | null>): CellStore {
  return {
    get: async (k) => (await store)?.get(k) ?? null,
    put: async (k, b) => void (await (await store)?.put(k, b)),
  };
}

export interface PlansAndKeeping {
  provider: CellProvider;
  share: KeyedShare | null;
  /** Asks for the plans around the viewer ahead of need (plans=shared). */
  around(x: number, z: number): void;
  /** Panel lines (none when both parts are off). */
  lines(): string[];
  /** For `__wh.stats()`. */
  stats(): object;
}

/**
 * The provider of the page with the optional parts: `base()` when both are off (not made with plans on). `version` names what the cells depend
 * on besides the plan mode (generator, domain version, seed).
 */
export function plansAndKeeping(o: { base: () => CellProvider; seed: number; plans: PlanMode; keep: boolean; version: string }): PlansAndKeeping {
  const workers = o.plans ? new WorkerCellProvider(new URL('./planned-cell-worker.ts', import.meta.url), o.seed) : null;
  const inner = workers ?? o.base();
  let share: KeyedShare | null = null;
  const version = `${o.version}/plans-${o.plans ?? 'none'}`;
  // A blocking provider runs on the page within the streaming's budget; behind the keeping provider it would not be.
  const keep = o.keep && !inner.blocking;
  const cellStore = keep ? openFileStore({ name: 'endless-cells', version, maxBytes: 512 * 1024 * 1024, gzip: true }) : null;
  const planStore = keep && o.plans === 'shared' ? openFileStore({ name: 'endless-plans', version: o.version, maxBytes: 64 * 1024 * 1024 }) : null;
  if (o.plans === 'shared' && workers) {
    share = new KeyedShare({
      builderUrl: new URL('./plan-builder-worker.ts', import.meta.url),
      builders: 1,
      ...(planStore ? { store: lateStore(planStore), codec: PLAN_CODEC } : {}),
    });
    shareCellKeys(workers, share, planKeys);
  }
  const cached = cellStore ? new CachedCellProvider(inner, lateStore(cellStore), version) : null;
  let kept: KeptStore | null = null;
  void cellStore?.then((s) => void (kept = s));
  let lastRegion = '';

  const selfBuilt = (): { built: number; ms: number } => {
    const t = workers?.pool.threads ?? [];
    return { built: t.reduce((s, x) => s + x.built, 0), ms: t.reduce((s, x) => s + x.buildMs, 0) };
  };
  return {
    provider: cached ?? inner,
    share,
    around(x, z) {
      if (!share) return;
      const keys = planKeysAround(o.seed, x, z);
      if (keys[4] === lastRegion) return;
      lastRegion = keys[4]!;
      share.want(keys);
      // Plans further than two regions away are forgotten (here and on the workers that hold them).
      const near = new Set(planKeysAround(o.seed, x, z, 2));
      for (const key of share.keys()) if (!near.has(key)) share.forget(key);
    },
    lines() {
      const out: string[] = [];
      if (o.plans) {
        const self = selfBuilt();
        const s = share?.stats({ entries: false });
        out.push(
          s
            ? `plans  shared: ${s.built} built once in the builder worker, ${s.fromStore} from the store, ${s.adopted} copies to cell workers, ${s.pending} pending · built by cell workers themselves ${self.built} (${self.ms.toFixed(0)} ms)`
            : `plans  own: built by the cell workers themselves ${self.built} times (${self.ms.toFixed(0)} ms of their time; ${workers?.pool.size ?? 0} workers)`,
        );
      }
      if (cached) {
        const c = cached.stats;
        const k = kept as KeptStore | null;
        out.push(
          k
            ? `kept   cells ${c.hits} read back, ${c.misses} made, ${c.writes} handed to the store · store ${k.stats.writes} written, ${k.stats.failedWrites} failed, ${k.stats.entries} entries, ${(k.stats.bytes / 1048576).toFixed(1)} MB${k.gzip ? ' (gzip)' : ''}, ${k.stats.corrupt} broken, ${k.stats.evicted} evicted`
            : `kept   no file store in this browser: every cell is made`,
        );
      } else if (o.keep) out.push('kept   off: cells made on the main thread are not kept');
      return out;
    },
    stats() {
      const k = kept as KeptStore | null;
      return {
        plans: o.plans,
        share: share?.stats() ?? null,
        selfBuilt: selfBuilt(),
        keep: cached ? { provider: { ...cached.stats }, store: k ? { ...k.stats } : null } : null,
      };
    },
  };
}
