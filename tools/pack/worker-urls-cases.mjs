// Cases of the build plugin `workerUrls` (wallhammer-web/vite), for check:pack, which runs them on the plugin of the
// packed tarball. On the source: node tools/pack/worker-urls-cases.mjs (in /app).
//
// `runWorkerUrlCases(workerUrls, dir)` writes a worker file into `dir`, runs the transform on small modules there and
// returns the list of failures (empty: all cases pass).

import fs from 'node:fs';
import path from 'node:path';

const URL_TEXT = "new URL('./cell-worker.ts', import.meta.url)";

export function runWorkerUrlCases(workerUrls, dir) {
  const problems = [];
  fs.writeFileSync(path.join(dir, 'cell-worker.ts'), 'export {};\n');
  const plugin = workerUrls();
  const page = path.join(dir, 'page.ts');
  const run = (code, id = page) => plugin.transform(code, id);
  const importOf = (name) => `import ${name} from "./cell-worker.ts?worker&url";`;
  const check = (name, ok, detail) => {
    if (!ok) problems.push(`${name}: ${detail}`);
  };
  const text = (r) => (r === null ? 'null (no change)' : JSON.stringify(r.code));

  if (plugin.apply !== 'build') problems.push(`apply is ${plugin.apply}, not 'build'`);

  // A worker URL whose file exists is rewritten; one whose file does not exist stays.
  {
    const r = run(`const a = ${URL_TEXT}; const b = new URL('./none.ts', import.meta.url);`);
    check('rewrite', r !== null && r.code === `${importOf('__whWorkerUrl0')}const a = new URL(__whWorkerUrl0, import.meta.url); const b = new URL('./none.ts', import.meta.url);`, text(r));
  }
  // The same text in a string, in a template's text and in comments is left alone: nothing to do, so null.
  for (const [name, code] of [
    ['double-quoted string', `const s = "${URL_TEXT}"; const u = import.meta.url;`],
    ['single-quoted string', `const s = 'see new URL("./cell-worker.ts", import.meta.url)'; const u = import.meta.url;`],
    ['string with an escaped quote', `const s = 'it\\'s ${URL_TEXT.replaceAll("'", '"')}'; const u = import.meta.url;`],
    ['template text', `const s = \`${URL_TEXT}\`; const u = import.meta.url;`],
    ['line comment', `// ${URL_TEXT}\nconst u = import.meta.url;`],
    ['block comment', `/* use\n * ${URL_TEXT}\n */\nconst u = import.meta.url;`],
    ['regular expression', `const re = /['"]${URL_TEXT.replaceAll('(', '\\(').replaceAll(')', '\\)').replaceAll('/', '\\/')}/; const u = import.meta.url;`],
  ]) {
    const r = run(code);
    check(name, r === null, `rewritten to ${text(r)}`);
  }
  // Code beside such text is still rewritten, and only the code: after a string, after comments, inside `${}` of a
  // template, after a regular expression with a quote, after a division.
  for (const [name, code, want] of [
    ['string then code', `const s = "${URL_TEXT}"; const w = ${URL_TEXT};`, `const s = "${URL_TEXT}"; const w = new URL(__whWorkerUrl0, import.meta.url);`],
    ['comment then code', `// ${URL_TEXT}\n/* ${URL_TEXT} */ const w = ${URL_TEXT};`, `// ${URL_TEXT}\n/* ${URL_TEXT} */ const w = new URL(__whWorkerUrl0, import.meta.url);`],
    ['template expression', `const s = \`a ${URL_TEXT} \${${URL_TEXT}.href} b \${ { a: \`}\` }.a } ${URL_TEXT}\`;`, `const s = \`a ${URL_TEXT} \${new URL(__whWorkerUrl0, import.meta.url).href} b \${ { a: \`}\` }.a } ${URL_TEXT}\`;`],
    ['regular expression then code', `const re = /['"]/g; const h = a / b / c; const w = ${URL_TEXT};`, `const re = /['"]/g; const h = a / b / c; const w = new URL(__whWorkerUrl0, import.meta.url);`],
    ['apostrophe in a comment', `// don't\nconst w = ${URL_TEXT}; // isn't`, `// don't\nconst w = new URL(__whWorkerUrl0, import.meta.url); // isn't`],
    ['several lines, a trailing comma', `const w = new URL(\n  './cell-worker.ts',\n  import.meta.url,\n);\nconst x = new URL(\n  './cell-worker.ts',\n  import.meta.url\n);\nlast();`, `const w = new URL(__whWorkerUrl0, import.meta.url)\n\n\n;\nconst x = new URL(__whWorkerUrl0, import.meta.url)\n\n\n;\nlast();`],
    ['the same worker twice', `const a = ${URL_TEXT}, b = ${URL_TEXT};`, `const a = new URL(__whWorkerUrl0, import.meta.url), b = new URL(__whWorkerUrl0, import.meta.url);`],
  ]) {
    const r = run(code);
    check(name, r !== null && r.code === importOf('__whWorkerUrl0') + want, text(r));
  }
  // A module that already holds the plugin's name gets another one.
  {
    const code = `const __whWorkerUrl0 = 1; let __whWorkerUrl_0 = 2; const w = ${URL_TEXT};`;
    const r = run(code);
    const m = r && /^import (\S+) from/.exec(r.code);
    check('collision', !!m && !code.includes(m[1]) && r.code === `${importOf(m[1])}const __whWorkerUrl0 = 1; let __whWorkerUrl_0 = 2; const w = new URL(${m[1]}, import.meta.url);`, text(r));
  }
  // Modules under node_modules are not touched, with either path separator; other files of the folder are.
  {
    const code = `const w = ${URL_TEXT};`;
    for (const id of ['/proj/node_modules/pkg/page.ts', 'C:\\proj\\node_modules\\pkg\\page.ts', `${dir}/node_modules/pkg/page.ts`, '\0virtual.ts', path.join(dir, 'page.css')]) {
      const r = run(code, id);
      check(`not transformed: ${JSON.stringify(id)}`, r === null, `rewritten to ${text(r)}`);
    }
    const r = run(code, `${page}?v=1`);
    check('a query on the id', r !== null, 'not rewritten');
  }
  return problems;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const os = await import('node:os');
  const { workerUrls } = await import('../../packages/wallhammer-web/src/vite/index.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wh-worker-urls-'));
  let problems;
  try {
    // The Windows path of the cases is relative on other systems: run from the folder with the worker file, where a
    // missing normalisation of the separators would find it.
    process.chdir(dir);
    problems = runWorkerUrlCases(workerUrls, dir);
  } finally {
    process.chdir(os.tmpdir());
    fs.rmSync(dir, { recursive: true, force: true });
  }
  for (const p of problems) console.log(`FAIL worker-urls: ${p}`);
  console.log(problems.length ? `worker-urls: ${problems.length} case(s) failed` : 'worker-urls: all cases ok');
  process.exit(problems.length ? 1 : 0);
}
