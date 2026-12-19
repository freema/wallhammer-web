// The page side of affine=1 (placements.ts): the archetype registration, the material and the numbers of the panel
// and of `__wh.stats().extras.placements`. Counted from what the streamed world reports (`listen`) and from the
// renderer's mesh uploads of the registered mesh, so the panel shows what happened, not what should have.

import type { MeshData } from 'wallhammer-web/base';
import type { Renderer } from 'wallhammer-web/render';
import type { StreamedWorld } from 'wallhammer-web/runtime';
import { cellKey } from 'wallhammer-web/gen-core';
import { PLACEMENT_ARCHETYPE, PLACEMENT_MAX_DISTANCE_M, placementMesh } from './placements.ts';

export interface PlacementView {
  /** The registered mesh (one level of detail). */
  readonly mesh: MeshData;
  /** For `StreamedWorldOptions.archetypes`. */
  readonly archetypes: Record<string, { material: string; lods: { mesh: MeshData; maxDistanceM: number }[] }>;
  /** Counts the uploads of the registered mesh by `renderer`; called before the world uploads anything. */
  countUploads(renderer: Renderer): void;
  /** Counts the rows of the world's resident cells. */
  listen(world: StreamedWorld): void;
  lines(): string[];
  stats(): { placements: number; cells: number; baseUploads: number; baseBytes: number; instanceGpuBytes: number; stableIdBytes: number; inlineBytes: number };
}

/** The placements' registration and counters. */
export function placementView(): PlacementView {
  const mesh = placementMesh();
  const baseBytes = mesh.vertices.byteLength + (mesh.indices?.byteLength ?? 0);
  /** Rows of the registered mesh per resident cell. */
  const rows = new Map<string, { rows: number; bytes: number; ids: number }>();
  let baseUploads = 0;
  const stats = (): ReturnType<PlacementView['stats']> => {
    let placements = 0;
    let instanceGpuBytes = 0;
    let stableIdBytes = 0;
    for (const r of rows.values()) {
      placements += r.rows;
      instanceGpuBytes += r.bytes;
      stableIdBytes += r.ids;
    }
    return { placements, cells: rows.size, baseUploads, baseBytes, instanceGpuBytes, stableIdBytes, inlineBytes: placements * baseBytes };
  };
  return {
    mesh,
    archetypes: { [PLACEMENT_ARCHETYPE]: { material: 'placement', lods: [{ mesh, maxDistanceM: PLACEMENT_MAX_DISTANCE_M }] } },
    countUploads(renderer) {
      const create = renderer.createMesh.bind(renderer);
      renderer.createMesh = (data, material, instances) => {
        if (data === mesh) baseUploads++;
        return create(data, material, instances);
      };
    },
    listen(world) {
      world.listen({
        resident: (cell, _meshes, content) => {
          const b = content.instances.filter((i) => i.archetype === PLACEMENT_ARCHETYPE);
          if (b.length === 0) rows.delete(cellKey(cell));
          else rows.set(cellKey(cell), { rows: b.reduce((s, i) => s + (i.data.data.length * 4) / i.data.layout.stride, 0), bytes: b.reduce((s, i) => s + i.data.data.byteLength, 0), ids: b.reduce((s, i) => s + i.ids.byteLength, 0) });
        },
        released: (cell) => void rows.delete(cellKey(cell)),
      });
    },
    lines() {
      const s = stats();
      return [`affine ${s.placements} placements in ${s.cells} cells; ${s.baseUploads} base upload (${s.baseBytes} B); ${s.instanceGpuBytes} instance GPU bytes; ${s.stableIdBytes} stable-ID bytes; inline copies would be ${s.inlineBytes} B`];
    },
    stats,
  };
}
