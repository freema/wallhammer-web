// Writes the package's copy of the changelog: packages/wallhammer-web/CHANGELOG.md from the repository's CHANGELOG.md,
// with the links that start at the repository root turned into links inside the package (its docs/ and README.md).
// Run by the package's `prepack`, so a packed or published tarball always carries the current changelog; the copy is
// not tracked (.gitignore). `pnpm check:pack` checks the copy inside the tarball.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const text = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8').replaceAll('](packages/wallhammer-web/', '](');
fs.writeFileSync(path.join(root, 'packages/wallhammer-web/CHANGELOG.md'), text);
