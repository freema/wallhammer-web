// The machine-readable list of the package's entries, `packages/wallhammer-web/docs/entries.json`: for every entry
// of `exports` its import path, its layer, the engine modules it loads and whether it is pure. Generated from the
// sources of truth, never written by hand:
//
//   - the entries: `exports` of packages/wallhammer-web/package.json;
//   - the layers and the Node-only modules: `LAYERS` and `NODE_ONLY_MODULES` of tools/layers/check.ts;
//   - `loads`: the modules reached from the entry's index file through imports that stay at run time (`import type` and
//     `export type` are erased and do not count), the entry's own module left out;
//   - `side`: `node` for a Node-only module (a dev server, a command-line tool: never in a page), `render` when the
//     entry is or loads `platform` (the only module with the DOM) or `gpu` (the only one with WebGL), else `pure`: no
//     DOM and no WebGL behind it, so it runs in plain Node and in a worker;
//   - `purpose`: the one line of PURPOSES below (the only hand-written part; an entry without one fails).
//
//   node tools/docs/entries.ts            checks that the file is up to date (exit 1 when it is stale); `check:docs` runs the same
//   node tools/docs/entries.ts --write    writes it

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LAYERS, NODE_ONLY_MODULES } from '../layers/check.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(HERE, '../../packages/wallhammer-web');
const SRC = path.join(PKG, 'src');
export const ENTRIES_FILE = path.join(PKG, 'docs/entries.json');

/** Modules that make an entry render-side: the only one with the DOM and the only one with WebGL. */
const RENDER_SIDE: ReadonlySet<string> = new Set(['platform', 'gpu']);

/** One line per entry (the key of `exports`): what it is for. */
const PURPOSES: Readonly<Record<string, string>> = {
  '.': 'Convenience: the modules listed in `loads` in one import (not the content modules, `motion`, `gen-plan`, `render`, `sim`, `runtime` or the Node-only ones: import their own entries).',
  './base': 'Data contracts (meshes, instances, textures, materials, marks) and the smallest vector and matrix math.',
  './platform': 'The browser: canvas, input, the frame loop, workers and the keyed share, stores, page parameters, the marks panel.',
  './core': 'Clocks, fixed steps, the palette, fades and other small arithmetic shared with shaders.',
  './gen-core': 'Stateless randomness in named streams, noise, planar geometry, height and distance fields, the cube sphere.',
  './motion': 'Skeletons and poses as data, the motion graph, reaches, aimed chains and steps of several legs.',
  './gen-mesh': 'Mesh generators: height field and line meshes, primitives, rig parts, a surface within a tolerance.',
  './gen-tex': 'Texture generators on the CPU, noise volumes included.',
  './gen-arch': 'Content: structures from recipes (walls, roofs, openings, interiors, damage) and their material.',
  './gen-ground': 'Content: ground from surface classes, markings, their materials, the season and snow slots.',
  './gen-vegetation': 'Content: vegetation, its placement, its material and the sway slot.',
  './gen-plan': 'Coarse plans over a whole sphere: a node grid, drainage, lines and sites.',
  './gpu': 'WebGL2: the context, the device, programs, buffers, textures and meshes.',
  './render': 'The renderer: passes, shadows, layers, materials, bakes, shared GLSL, instances with levels of detail, bloom.',
  './camera': 'Views, camera rigs (orbit, free, follow, stepped orthographic) and keyframed paths.',
  './env': 'Time, sun, sky, weather, clouds, fog and wind as frame parameters, and the Frame block from environment slots.',
  './world': 'Picking, the collision world, the walking, wheeled and flying bodies, and streaming of cells with providers.',
  './sim': 'The fixed-step deterministic simulation: ticks, commands, systems, snapshots, navigation, movers.',
  './sim/destruction': 'Deterministic destruction of structure descriptions: what breaks, what falls, the hashable state.',
  './runtime': 'The engine (`createEngine`, `createHeadlessEngine`), streamed worlds, the sky, cloud and precipitation layers.',
  './tools': 'Developer aids: the data view, the frame profile, collision lines, mesh checks and the script interface of a page.',
  './marks-store': 'Node only: the dev-server store of the marks (a Vite plugin) and the `wallhammer-marks` tool.',
  './vite': 'Node only: Vite plugins for a project (`workerUrls` for builds with workers handed to the engine, `newFiles`).',
};

export interface EntryInfo {
  /** The import path: `wallhammer-web` or `wallhammer-web/<entry>`. */
  import: string;
  /** The engine module the entry belongs to; null for the root entry. */
  module: string | null;
  /** The module's layer (a module imports only lower layers); null for the root entry. */
  layer: number | null;
  /** `pure`: no DOM, no WebGL, runs in Node and in workers. `render`: is or loads `platform` or `gpu`. `node`: Node only. */
  side: 'pure' | 'render' | 'node';
  /** The other engine modules loaded with the entry at run time, lowest layer first. */
  loads: string[];
  purpose: string;
}

const IMPORT = /^\s*(import|export)\s+(type\s+)?(?:[^'";]*?\sfrom\s+)?['"]([^'"]+)['"]/gm;

/** Relative run-time imports of a source file, as absolute paths. */
function importsOf(file: string): string[] {
  const out: string[] = [];
  for (const m of fs.readFileSync(file, 'utf8').matchAll(IMPORT)) {
    if (m[2] !== undefined || !m[3]!.startsWith('.')) continue;
    out.push(path.resolve(path.dirname(file), m[3]!));
  }
  return out;
}

/** The engine module of a source file (the first folder under src/); null for src/index.ts. */
function moduleOf(file: string): string | null {
  const rel = path.relative(SRC, file).split(path.sep);
  return rel.length > 1 ? rel[0]! : null;
}

export function buildEntries(): { package: string; note: string; entries: EntryInfo[] } {
  const pkg = JSON.parse(fs.readFileSync(path.join(PKG, 'package.json'), 'utf8')) as { name: string; exports: Record<string, string> };
  const entries: EntryInfo[] = [];
  for (const [key, source] of Object.entries(pkg.exports)) {
    const index = path.join(PKG, source);
    const own = moduleOf(index);
    const seen = new Set<string>([index]);
    const queue = [index];
    const modules = new Set<string>();
    while (queue.length > 0) {
      for (const f of importsOf(queue.pop()!)) {
        if (seen.has(f)) continue;
        if (!fs.existsSync(f)) throw new Error(`entries: ${f} (imported under ${source}) does not exist`);
        seen.add(f);
        queue.push(f);
        const m = moduleOf(f);
        if (m !== null && m !== own) modules.add(m);
      }
    }
    if (own !== null && !(own in LAYERS)) throw new Error(`entries: module ${own} of ${key} has no layer in tools/layers/check.ts`);
    for (const m of modules) if (!(m in LAYERS)) throw new Error(`entries: module ${m} (loaded by ${key}) has no layer in tools/layers/check.ts`);
    const purpose = PURPOSES[key];
    if (purpose === undefined) throw new Error(`entries: ${key} has no line in PURPOSES of tools/docs/entries.ts`);
    const render = (own !== null && RENDER_SIDE.has(own)) || [...modules].some((m) => RENDER_SIDE.has(m));
    entries.push({
      import: key === '.' ? pkg.name : `${pkg.name}/${key.slice(2)}`,
      module: own,
      layer: own === null ? null : LAYERS[own]!,
      side: own !== null && NODE_ONLY_MODULES.has(own) ? 'node' : render ? 'render' : 'pure',
      loads: [...modules].sort((a, b) => LAYERS[a]! - LAYERS[b]! || (a < b ? -1 : 1)),
      purpose,
    });
  }
  for (const key of Object.keys(PURPOSES)) if (!(key in pkg.exports)) throw new Error(`entries: PURPOSES names ${key}, which is not an export of the package`);
  return {
    package: pkg.name,
    note: 'Generated by tools/docs/entries.ts of the repository from the package exports and the layer table; do not edit. side: pure = no DOM and no WebGL behind the entry (plain Node, workers); render = the entry is or loads platform (DOM) or gpu (WebGL); node = Node only (a config or a command-line tool, never a page). loads = the other engine modules loaded with the entry. A module imports only lower layers.',
    entries,
  };
}

/** The text the file must hold. */
export function entriesText(): string {
  return `${JSON.stringify(buildEntries(), null, 2)}\n`;
}

/** Null when the file is up to date, else what is wrong with it. */
export function entriesFinding(): string | null {
  const want = entriesText();
  if (!fs.existsSync(ENTRIES_FILE)) return 'docs/entries.json is missing; write it with `node tools/docs/entries.ts --write`';
  return fs.readFileSync(ENTRIES_FILE, 'utf8') === want ? null : 'docs/entries.json is stale (the exports, the layer table or the imports changed); write it with `node tools/docs/entries.ts --write`';
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--write')) {
    fs.writeFileSync(ENTRIES_FILE, entriesText());
    console.log(`entries: wrote ${path.relative(process.cwd(), ENTRIES_FILE)} (${buildEntries().entries.length} entries)`);
  } else {
    const finding = entriesFinding();
    console.log(finding === null ? `entries: docs/entries.json is up to date (${buildEntries().entries.length} entries)` : `entries: ${finding}`);
    process.exit(finding === null ? 0 : 1);
  }
}
