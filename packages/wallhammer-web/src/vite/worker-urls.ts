// Build plugin for Vite: bundles the module workers a page names with `new URL('./some-worker.ts', import.meta.url)`
// and hands to the engine.
//
// Why: Vite bundles a worker only when that URL stands directly inside `new Worker(...)`. A page that hands the URL to
// the engine (`WorkerPool`, `WorkerCellProvider`), which constructs the worker itself, has the file taken for a plain
// asset: a build ships the TypeScript source untranspiled (inlined as a data: URL) and the worker never starts. The dev
// server is not affected, it serves the .ts file transpiled, so the plugin only runs in a build.
//
// The fix rewrites every `new URL('<relative path>.ts', import.meta.url)` (also .mts, .js, .mjs) whose file exists into
// `new URL(<url of the bundled worker>, import.meta.url)`, the URL coming from Vite's `?worker&url` import. The worker
// bundle follows the config's `worker.format`: set it to `'es'`, the engine starts module workers.
//
// The source is read token by token, so the same text inside a string, a template's text or a comment is left alone
// (`codeSpans`). It is a scan, not a parser: a regular expression literal is told from a division by what stands
// before it, and the text between the tags of JSX is read as code.

import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

/** The plugin `workerUrls` returns: the part of Vite's plugin shape it uses, so the package does not depend on Vite. */
export interface WorkerUrlsPlugin {
  name: string;
  apply: 'build';
  enforce: 'pre';
  transform(code: string, id: string): { code: string; map: null } | null;
}

const SCRIPT = /\.(?:[cm]?[jt]s|[jt]sx)$/;
// Sticky: tried only where the scan stands in code.
const WORKER_URL = /new\s+URL\s*\(\s*(['"])(\.{1,2}\/[^'"\n]+\.(?:m?ts|m?js))\1\s*,\s*import\.meta\.url\s*,?\s*\)/y;
const IDENT = /[\w$]/;
// Words after which a `/` starts a regular expression, not a division.
const BEFORE_REGEX = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await']);

/**
 * Calls `at(i)` for every index of `code` where a `new` stands in code: outside strings, the text of template
 * literals, comments and regular expression literals. `at` returns the index to go on from (past what it used), or
 * −1 to go on with the next character.
 */
function codeSpans(code: string, at: (i: number) => number): void {
  const n = code.length;
  // Open `${` of template literals: for each, the depth of plain braces inside it.
  const templates: number[] = [];
  // The last character of code that is not white space, and the word it ends, for the `/` question.
  let last = '';
  let word = '';
  let i = 0;
  const skipString = (quote: string): void => {
    i++;
    while (i < n) {
      const c = code[i]!;
      if (c === '\\') i += 2;
      else if (c === quote) return void i++;
      else if (c === '\n') return; // not closed on its line: not a string after all
      else i++;
    }
  };
  // The text of a template from `i` on; stops after the closing back tick or after a `${`.
  const skipTemplateText = (): void => {
    while (i < n) {
      const c = code[i]!;
      if (c === '\\') i += 2;
      else if (c === '`') return void i++;
      else if (c === '$' && code[i + 1] === '{') {
        templates.push(0);
        i += 2;
        return;
      } else i++;
    }
  };
  const skipRegex = (): void => {
    let inClass = false;
    i++;
    while (i < n) {
      const c = code[i]!;
      if (c === '\\') i += 2;
      else if (c === '\n') return;
      else if (c === '/' && !inClass) return void i++;
      else {
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        i++;
      }
    }
  };
  while (i < n) {
    const c = code[i]!;
    if (c === '/' && code[i + 1] === '/') {
      const end = code.indexOf('\n', i);
      i = end < 0 ? n : end;
      continue;
    }
    if (c === '/' && code[i + 1] === '*') {
      const end = code.indexOf('*/', i + 2);
      i = end < 0 ? n : end + 2;
      continue;
    }
    if (c === "'" || c === '"') {
      skipString(c);
      last = c;
      word = '';
      continue;
    }
    if (c === '`') {
      i++;
      skipTemplateText();
      last = '`';
      word = '';
      continue;
    }
    if (c === '/') {
      const division = last === ')' || last === ']' || last === '}' || last === '`' || last === "'" || last === '"' || (IDENT.test(last) && !BEFORE_REGEX.has(word));
      if (division) i++;
      else skipRegex();
      last = '/';
      word = '';
      continue;
    }
    if (templates.length > 0 && (c === '{' || c === '}')) {
      const top = templates.length - 1;
      if (c === '{') templates[top]!++;
      else if (templates[top]! > 0) templates[top]!--;
      else {
        // The `}` that closes a `${`: the template's text goes on.
        templates.pop();
        i++;
        skipTemplateText();
        last = '`';
        word = '';
        continue;
      }
    }
    if (IDENT.test(c)) {
      const start = i;
      if (c === 'n' && code.startsWith('new', i) && !(last === '.' && word === '')) {
        const next = at(i);
        if (next >= 0) {
          i = next;
          last = ')';
          word = '';
          continue;
        }
      }
      while (i < n && IDENT.test(code[i]!)) i++;
      word = code.slice(start, i);
      last = code[i - 1]!;
      continue;
    }
    if (c !== ' ' && c !== '\t' && c !== '\n' && c !== '\r') {
      last = c;
      word = '';
    }
    i++;
  }
}

/**
 * A Vite plugin (builds only) that bundles every worker script named as `new URL('./x.ts', import.meta.url)` with a
 * relative path to an existing file, wherever that URL is handed to. Add it to `plugins` and set
 * `worker: { format: 'es' }`. The same text in a string or a comment is left as it is.
 */
export function workerUrls(): WorkerUrlsPlugin {
  return {
    name: 'wh-worker-urls',
    apply: 'build',
    enforce: 'pre',
    transform(code, id) {
      // With forward slashes, so a path with backslash separators is read as any other.
      const file = (id.split('?')[0] ?? id).replace(/\\/g, '/');
      if (id.startsWith('\0') || file.includes('/node_modules/') || !SCRIPT.test(file) || !code.includes('import.meta.url')) {
        return null;
      }
      // A name the module does not hold anywhere, so an import cannot meet a declaration of the module's own.
      let prefix = '__whWorkerUrl';
      while (code.includes(prefix)) prefix += '_';
      const names = new Map<string, string>();
      let out = '';
      let done = 0;
      codeSpans(code, (i) => {
        WORKER_URL.lastIndex = i;
        const m = WORKER_URL.exec(code);
        if (!m) return -1;
        const rel = m[2]!;
        if (!existsSync(resolve(dirname(file), rel))) return -1;
        let name = names.get(rel);
        if (name === undefined) {
          name = `${prefix}${names.size}`;
          names.set(rel, name);
        }
        // The line breaks of what is replaced are kept, so the line numbers of the module stay the same.
        out += code.slice(done, i) + `new URL(${name}, import.meta.url)` + m[0].replace(/[^\n]/g, '');
        done = i + m[0].length;
        return done;
      });
      if (names.size === 0) return null;
      const imports = [...names].map(([rel, name]) => `import ${name} from ${JSON.stringify(`${rel}?worker&url`)};`);
      // The imports go on the first line, so the line numbers of the module stay the same.
      return { code: imports.join(' ') + out + code.slice(done), map: null };
    },
  };
}
