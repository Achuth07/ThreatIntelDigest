import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// Vercel compiles each file on its own and Node then loads them as ES modules, which need the full
// file name. An import without ".js" passes the type check, the tests and the local server, and only
// crashes in production. That stopped the daily KEV sync in December 2026.

const ROOT = path.resolve(__dirname, '../..');
const ENTRIES = ['api/index.ts', 'api/page.ts', 'api/v1.ts'];

function findImportsWithoutExtension(): string[] {
  const seen = new Set<string>();
  const bad: string[] = [];

  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    // Compiling first drops type-only imports, which never reach Node.
    const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext, jsx: ts.JsxEmit.ReactJSX },
    });
    for (const { fileName } of ts.preProcessFile(outputText, true, true).importedFiles) {
      if (!fileName.startsWith('.')) continue;
      if (!/\.(js|mjs|json)$/.test(fileName)) bad.push(`${path.relative(ROOT, file)}: ${fileName}`);
      const base = path.resolve(path.dirname(file), fileName).replace(/\.js$/, '');
      const source = [`${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')].find((p) => existsSync(p) && statSync(p).isFile());
      if (source) visit(source);
    }
  };

  ENTRIES.forEach((entry) => visit(path.join(ROOT, entry)));
  expect(seen.size).toBeGreaterThan(ENTRIES.length);
  return bad;
}

describe('imports in the code Vercel runs', () => {
  it('name the file with its extension', () => {
    expect(findImportsWithoutExtension()).toEqual([]);
  });
});
