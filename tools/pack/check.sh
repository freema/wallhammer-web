#!/bin/sh
# Check of the published shape of the wallhammer-web package: packs it (build included, as `pnpm publish` would),
# installs the tarball into an empty project outside the workspace and, there,
#   - imports every entry of the package in plain Node (the built JavaScript resolves and loads),
#   - finds the files a user needs (the README, the licence, the changelog with an entry for the packed version and
#     links that lead to files of the tarball, the agent pages docs/agents.md and docs/cookbook.md that the Claude
#     Code plugin points to),
#   - runs the package's `bin` (`wallhammer-marks list`) on an empty folder,
#   - type-checks a small program against the packed declarations (module resolution `nodenext`), the Node-only entries
#     `wallhammer-web/marks-store` and `wallhammer-web/vite` included (without Node's or Vite's types),
#   - compares the entries with docs/entries.json of the tarball (every export listed, nothing else) and runs the
#     build plugin of `wallhammer-web/vite` on its cases (worker-urls-cases.mjs: worker URLs in code, in strings and
#     in comments, a name of its own, path separators).
# Needs the network for the package's own dependency. Run in the dev container: pnpm check:pack
set -e
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

cd "$ROOT/packages/wallhammer-web"
pnpm pack --pack-destination "$WORK" >/dev/null
TARBALL=$(ls "$WORK"/wallhammer-web-*.tgz)
FILES=$(tar -tzf "$TARBALL" | wc -l | tr -d ' ')
BYTES=$(wc -c < "$TARBALL" | tr -d ' ')
echo "pack: $(basename "$TARBALL"), $FILES files, $BYTES bytes"
if tar -tzf "$TARBALL" | grep -q '^package/src/'; then echo "pack: FAIL the tarball contains src/"; exit 1; fi
for f in package/LICENSE package/README.md package/CHANGELOG.md package/dist/index.js package/dist/index.d.ts package/dist/marks-store/cli.js package/dist/vite/index.js package/dist/vite/index.d.ts package/docs/agents.md package/docs/cookbook.md package/docs/entries.json; do
  tar -tzf "$TARBALL" | grep -qx "$f" || { echo "pack: FAIL the tarball lacks $f"; exit 1; }
done

mkdir "$WORK/consumer"
cd "$WORK/consumer"
printf '{ "name": "consumer", "private": true, "type": "module" }\n' > package.json
npm install --no-audit --no-fund --loglevel=error "$TARBALL" >/dev/null

# The bin: a shebang, executable once installed, and it runs from dist on an empty store folder.
CLI=node_modules/wallhammer-web/dist/marks-store/cli.js
head -n 1 "$CLI" | grep -qx '#!/usr/bin/env node' || { echo "pack: FAIL $CLI has no node shebang"; exit 1; }
[ -x node_modules/.bin/wallhammer-marks ] || { echo "pack: FAIL the bin wallhammer-marks is not installed as an executable"; exit 1; }
mkdir "$WORK/marks"
OUT=$(node_modules/.bin/wallhammer-marks list --dir "$WORK/marks")
echo "$OUT" | grep -q '^No marks yet' || { echo "pack: FAIL wallhammer-marks list on an empty folder said: $OUT"; exit 1; }
[ "$(node_modules/.bin/wallhammer-marks list --json --dir "$WORK/marks")" = "[]" ] || { echo "pack: FAIL wallhammer-marks list --json on an empty folder"; exit 1; }
echo "bin: wallhammer-marks list runs from dist on an empty folder"

cp "$ROOT/tools/pack/worker-urls-cases.mjs" .
cat > smoke.mjs <<'JS'
import fs from 'node:fs';
const pkg = JSON.parse(fs.readFileSync('node_modules/wallhammer-web/package.json', 'utf8'));
let names = 0;
for (const key of Object.keys(pkg.exports)) {
  const entry = key === '.' ? 'wallhammer-web' : `wallhammer-web/${key.slice(2)}`;
  const mod = await import(entry);
  const n = Object.keys(mod).length;
  if (n === 0) throw new Error(`${entry} exports nothing`);
  names += n;
}
const { marksStore } = await import('wallhammer-web/marks-store');
const plugin = marksStore({ dir: '.marks' });
if (plugin.apply !== 'serve' || typeof plugin.configureServer !== 'function') throw new Error('marksStore is not a dev-server plugin');
// The entries manifest lists exactly the exports, and the pure ones load without a DOM (they just did, in Node).
const manifest = JSON.parse(fs.readFileSync('node_modules/wallhammer-web/docs/entries.json', 'utf8'));
const listed = manifest.entries.map((e) => e.import).sort().join(' ');
const exported = Object.keys(pkg.exports).map((k) => (k === '.' ? pkg.name : `${pkg.name}/${k.slice(2)}`)).sort().join(' ');
if (listed !== exported) throw new Error(`docs/entries.json lists [${listed}], the package exports [${exported}]`);
// The build plugin rewrites a worker URL whose file exists and leaves alone another, the same text in a string or a
// comment, and a module under node_modules (tools/pack/worker-urls-cases.mjs).
const { workerUrls, newFiles } = await import('wallhammer-web/vite');
const { runWorkerUrlCases } = await import('./worker-urls-cases.mjs');
const urlProblems = runWorkerUrlCases(workerUrls, process.cwd());
if (urlProblems.length) throw new Error(`workerUrls: ${urlProblems.join('; ')}`);
if (newFiles().apply !== 'serve') throw new Error('newFiles is not a dev-server plugin');
const { HeightField } = await import('wallhammer-web/gen-core');
const { CollisionWorld } = await import('wallhammer-web/world');
const field = new HeightField({ stepM: 4, cols: 3, rows: 3, heights: Float32Array.from({ length: 9 }, (_, i) => i) });
const world = new CollisionWorld({ heightAt: (x, z) => field.heightAt(x, z) });
if (typeof world.groundBelow !== 'function') throw new Error('CollisionWorld has no groundBelow');
// The changelog: an entry for this version, and every relative link leads to a file of the package.
const changelog = fs.readFileSync('node_modules/wallhammer-web/CHANGELOG.md', 'utf8');
if (!changelog.includes(`\n## ${pkg.version}\n`)) throw new Error(`CHANGELOG.md has no entry "## ${pkg.version}"`);
let changelogLinks = 0;
for (const m of changelog.matchAll(/\]\(([^)#\s]+)(#[^)]*)?\)/g)) {
  if (/^[a-z]+:/.test(m[1])) continue;
  changelogLinks++;
  if (!fs.existsSync(`node_modules/wallhammer-web/${m[1]}`)) throw new Error(`CHANGELOG.md links to ${m[1]}, which the package does not contain`);
}
console.log(`changelog: entry ${pkg.version}, ${changelogLinks} links lead to files of the package`);
console.log(`smoke: ${Object.keys(pkg.exports).length} entries imported in Node ${process.version}, ${names} exported names (package ${pkg.name}@${pkg.version})`);
JS
node smoke.mjs

cat > types.ts <<'TS'
import { HeightField } from 'wallhammer-web/gen-core';
import { CollisionWorld, Walker } from 'wallhammer-web/world';
import type { MeshData } from 'wallhammer-web/base';
import { Simulation } from 'wallhammer-web/sim';
import { InkPass, toonMaterial, TOON_GLSL } from 'wallhammer-web/render';
import type { RendererOptions, ToonMaterialOptions } from 'wallhammer-web/render';
import * as engine from 'wallhammer-web';
import { marksStore } from 'wallhammer-web/marks-store';
import type { MarksStorePlugin } from 'wallhammer-web/marks-store';
import { newFiles, workerUrls } from 'wallhammer-web/vite';
import type { NewFilesPlugin, WorkerUrlsPlugin } from 'wallhammer-web/vite';
import { installMarking } from 'wallhammer-web/platform';
import type { Mark } from 'wallhammer-web/base';

const field: HeightField = new HeightField({ stepM: 4, cols: 3, rows: 3, heights: new Float32Array(9) });
const world = new CollisionWorld({ heightAt: (x: number, z: number) => field.heightAt(x, z) });
const paint: ToonMaterialOptions = { name: 'paint', layout: engine.CELL_SURFACE_LAYOUT, steps: 3 };
export const material = toonMaterial(paint);
export const present: RendererOptions['present'] = (device) => new InkPass(device, { distanceFade: [80, 120] });
export { TOON_GLSL };
export type { MeshData };
const plugin: MarksStorePlugin = marksStore({ dir: '.marks' });
export type { Mark };
const vitePlugins: [WorkerUrlsPlugin, NewFilesPlugin] = [workerUrls(), newFiles({ enabled: true, watch: [] })];
export { world, Walker, Simulation, engine, plugin, installMarking, vitePlugins };
TS
cat > tsconfig.json <<'JSON'
{ "compilerOptions": { "target": "ES2022", "module": "nodenext", "moduleResolution": "nodenext", "strict": true, "noEmit": true, "skipLibCheck": false, "lib": ["ES2022", "DOM", "DOM.Iterable"], "types": [] }, "files": ["types.ts"] }
JSON
"$ROOT/packages/wallhammer-web/node_modules/.bin/tsc" -p tsconfig.json
echo "types: a program type-checks against the packed declarations (nodenext, skipLibCheck off)"
echo "ok: the packed package installs, loads and type-checks"
