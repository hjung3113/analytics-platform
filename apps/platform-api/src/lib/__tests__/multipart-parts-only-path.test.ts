// Guard (#3851): every multipart read goes through `lib/multipart-parts.ts`, the only iterator that hears the parser's
// "no closing boundary" verdict, which `@fastify/multipart` swallows. A route that calls the plugin's request readers
// itself would accept a body cut off after its last part (the catalog import did, rq12 Q51). Source-text check, because
// the constraint is textual: no product file outside the helper calls `parts(`, `file(`, `files(` or `saveRequestFiles(`
// on a request.

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const HELPER = 'lib/multipart-parts.ts';
const READERS = '(?:parts|file|files|saveRequestFiles)';
/**
 * Any member call of a plugin reader, whatever the receiver (`req.parts(`, `(req as X).parts.call(req, …)`, `req?.file(`,
 * `this.files(`, `req['saveRequestFiles'](`), and a destructured reader (`const { parts } = req`). Wide on purpose: a
 * false positive is a renamed method elsewhere, cheaper than a missed read.
 */
const PLUGIN_READER = new RegExp(
  [
    `(?:\\.|\\?\\.)\\s*${READERS}\\s*(?:\\.\\s*call\\s*)?\\(`,
    `\\[\\s*['"\`]${READERS}['"\`]\\s*\\]\\s*\\(`,
    `\\{[^}]*\\b${READERS}\\b[^}]*\\}\\s*=\\s*(?:req|request|this)\\b`,
  ].join('|'),
);

function productFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : productFiles(path);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [path] : [];
  });
}

function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .split('\n')
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n');
}

describe('multipart reads go through lib/multipart-parts.ts only (#3851)', () => {
  it('no product file outside the helper calls the plugin request readers', () => {
    const offenders = productFiles(SRC_ROOT)
      .map((path) => relative(SRC_ROOT, path))
      .filter((rel) => rel !== HELPER && PLUGIN_READER.test(stripComments(readFileSync(join(SRC_ROOT, rel), 'utf8'))));
    expect(offenders).toEqual([]);
  });

  it('the pattern catches each spelling it guards', () => {
    for (const call of [
      'req.parts({',
      'request.file()',
      'req.files(o)',
      'req.saveRequestFiles()',
      'req.parts.call(req, o)',
      '(req as unknown as Multi).parts.call(req, o)',
      'req?.parts(o)',
      "req['parts'](o)",
      'const { parts } = req;',
    ]) {
      expect(PLUGIN_READER.test(call), call).toBe(true);
    }
    expect(PLUGIN_READER.test('multipartParts(req, o)')).toBe(false);
  });
});
