// Proves the edge image check bites (#4550): a stand-in edge answers correctly, then with one fault at a time.
// No nginx or Docker is reached; the real image is checked by brotli-image-check.mjs itself.
// Run: node --test ops/platform-api/edge/brotli-image-check.test.mjs

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import test, { after, before } from 'node:test';
import { gzipSync } from 'node:zlib';
import { checkAnswers, checkCopies } from './brotli-image-check.mjs';
import { precompress } from './precompress-brotli.mjs';

const TYPES = {
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
  '.html': 'text/html',
};
let root;
let html;
let brotli;

before(async () => {
  root = mkdtempSync(join(tmpdir(), 'ap-brotli-check-'));
  html = join(root, 'html');
  brotli = join(root, 'brotli');
  mkdirSync(join(html, 'assets'), { recursive: true });
  writeFileSync(join(html, 'index.html'), '<html>synthetic entry</html>');
  writeFileSync(join(html, 'assets/a-1.js'), 'export const synthetic = 1;\n'.repeat(300));
  writeFileSync(join(html, 'assets/a-1.css'), '.synthetic { color: red; }\n'.repeat(300));
  writeFileSync(join(html, 'assets/f-1.woff2'), Buffer.from('wOF2 synthetic font bytes'));
  await precompress(html, brotli);
});
after(() => rmSync(root, { recursive: true, force: true }));

// The behaviour nginx.conf declares, small enough to read; `fault` switches one rule off.
function standIn(fault) {
  return createServer((req, res) => {
    const path = req.url;
    const accept = req.headers['accept-encoding'] ?? '';
    const asset = path.startsWith('/assets/');
    const wantsBr = fault === 'br;q=0 served' ? /br/.test(accept) : /br(?!;q=0)/.test(accept);
    const copy = join(brotli, path);
    const useBr = asset && wantsBr && existsSync(copy) && fault !== 'never br';
    const headers = {
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'x-frame-options': 'SAMEORIGIN',
    };
    if (!(fault === 'no CSP on br' && useBr))
      headers['content-security-policy'] = "default-src 'self'";
    const end = (status, body) => {
      res.writeHead(status, headers);
      res.end(req.method === 'HEAD' || status === 304 ? undefined : body);
    };
    let file = useBr ? copy : join(html, path);
    if (fault === 'copies reachable' && path.startsWith('/__brotli/'))
      file = join(brotli, path.slice('/__brotli'.length));
    if (!existsSync(file)) {
      if (fault === 'missing asset falls back')
        return end(200, readFileSync(join(html, 'index.html')));
      if (fault === '404 cached') headers['cache-control'] = 'public, max-age=31536000, immutable';
      return end(404, 'not found');
    }
    let body = readFileSync(file);
    headers['content-type'] = TYPES[extname(path)];
    if (fault === 'wrong type on br' && useBr) headers['content-type'] = 'application/octet-stream';
    if (!(fault === 'br not cached' && useBr))
      headers['cache-control'] = asset ? 'public, max-age=31536000, immutable' : 'no-cache';
    if (asset && !(fault === 'no Vary on br' && useBr) && !(fault === 'no Vary on gzip' && !useBr))
      headers.vary = 'Accept-Encoding';
    headers.etag = fault === 'shared ETag' ? '"same"' : `"${body.length}"`;
    if (useBr) headers['content-encoding'] = 'br';
    if (req.headers['if-none-match'] === headers.etag) return end(304);
    const range = req.headers.range?.match(/^bytes=(\d+)-(\d+)$/);
    if (range && fault !== 'no range') return end(206, body.subarray(+range[1], +range[2] + 1));
    const gzips = /gzip/.test(accept) && extname(path) !== '.woff2' && req.method !== 'HEAD';
    if (gzips && (!useBr || fault === 'compressed twice')) {
      body = gzipSync(body);
      if (!useBr) headers['content-encoding'] = 'gzip';
    }
    headers['content-length'] = body.length;
    return end(200, body);
  });
}

async function check(fault) {
  const server = standIn(fault);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await checkAnswers(`http://127.0.0.1:${server.address().port}`, html, brotli);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('a correct edge passes', () => check());

for (const [fault, message] of [
  ['never br', /Accept-Encoding br: Content-Encoding/],
  ['br;q=0 served', /br;q=0: Content-Encoding/],
  ['compressed twice', /gzip, br: decoded body differs|incorrect|Decompression failed/],
  ['no Vary on br', /Accept-Encoding br: Vary/],
  ['no Vary on gzip', /Accept-Encoding gzip: Vary/],
  ['br not cached', /Accept-Encoding br: Cache-Control/],
  ['no CSP on br', /Accept-Encoding br: CSP/],
  ['wrong type on br', /Accept-Encoding br: Content-Type/],
  ['no range', /range, .*: status/],
  ['shared ETag', /its own ETag/],
  ['copies reachable', /__brotli\/.* from outside/],
  ['missing asset falls back', /from outside|missing-00000000/],
  ['404 cached', /missing-00000000.*: Cache-Control/],
]) {
  test(`fault found: ${fault}`, () => assert.rejects(check(fault), message));
}

test('the copies in the image are compared with their originals', async () => {
  assert.equal((await checkCopies(html, brotli)).count, 2);
  await assert.rejects(checkCopies(html, join(root, 'absent')), /holds no Brotli copy/);

  const broken = join(root, 'broken');
  await precompress(html, broken);
  const js = join(broken, 'assets/a-1.js');
  writeFileSync(js, readFileSync(join(broken, 'assets/a-1.css')));
  await assert.rejects(checkCopies(html, broken), /a-1\.js: the Brotli copy does not decode/);
  rmSync(js);
  await assert.rejects(checkCopies(html, broken), /a-1\.js: no Brotli copy/);
});
