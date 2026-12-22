// Proves the edge image check bites (#4550): a stand-in edge answers correctly, then with one fault at a time.
// No nginx or Docker is reached; the real image is checked by brotli-image-check.mjs itself.
// Run: node --test ops/platform-api/edge/brotli-image-check.test.mjs

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { checkAnswers, checkCopies } from './brotli-image-check.mjs';
import { precompress } from './precompress-brotli.mjs';

const TYPES = {
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
  '.html': 'text/html',
};
/** Faults that answer this kind of Range on a Brotli copy, where nginx.conf ignores every Range. */
const BR_RANGE_FAULTS = {
  'a range on a Brotli answer': /^bytes=\d+-\d+$/,
  'two ranges on a Brotli answer': /,/,
  'an unsatisfiable range on a Brotli answer': /^bytes=\d+-$/,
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
      if (fault === 'missing asset falls back' && asset)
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
    const { range } = req.headers;
    if (range && (useBr ? BR_RANGE_FAULTS[fault]?.test(range) : fault !== 'no range')) {
      const single = range.match(/^bytes=(\d+)-(\d+)$/);
      if (single) return end(206, body.subarray(+single[1], +single[2] + 1));
      return range.includes(',') ? end(206, 'multipart envelope') : end(416, 'error page');
    }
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
  ['no range', /without br, range .*: status/],
  ['a range on a Brotli answer', /with br, range bytes=10-49: status/],
  ['two ranges on a Brotli answer', /with br, range bytes=0-9,20-29: status/],
  ['an unsatisfiable range on a Brotli answer', /with br, range bytes=\d+-: status/],
  ['shared ETag', /its own ETag/],
  ['copies reachable', /__brotli\/.* from outside/],
  ['missing asset falls back', /missing-00000000.*: status/],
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

// The container's life, with a stub `docker` on PATH that logs each call and whether the scratch directory was there.
const checker = fileURLToPath(new URL('brotli-image-check.mjs', import.meta.url));

/** Runs the check on a stub image. `port` is what the stub publishes, `fail` the docker commands that fail, and
 * `locked` makes the copied files undeletable, as an image with a read-only directory does. */
function runCheck(t, { port = 1, fail = '', scratch = true, locked = false } = {}) {
  const dir = mkdtempSync(join(root, 'stub-'));
  const tmp = join(dir, 'tmp');
  const log = join(dir, 'log');
  if (scratch) mkdirSync(tmp);
  writeFileSync(log, '');
  writeFileSync(
    join(dir, 'docker'),
    `#!/bin/sh
echo "scratch=$(ls "$TMPDIR" 2>/dev/null) $*" >> "$STUB_LOG"
case " $STUB_FAIL " in *" $1 "*) echo "stub $1 failed" >&2; exit 1 ;; esac
case "$1" in
  run) echo container-id ;;
  cp) cp -R "$STUB_IMAGE/$(basename "$3")" "$3" && { [ -z "$STUB_LOCKED" ] || chmod 555 "$3"; } ;;
  port) echo "127.0.0.1:$STUB_PORT" ;;
esac
`,
    { mode: 0o755 },
  );
  const child = spawn(process.execPath, [checker, 'stub-image'], {
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      TMPDIR: tmp,
      STUB_LOG: log,
      STUB_IMAGE: root,
      STUB_FAIL: fail,
      STUB_PORT: String(port),
      STUB_LOCKED: locked ? '1' : '',
    },
  });
  t.after(() => {
    child.kill('SIGKILL');
    if (!locked) return;
    for (const entry of readdirSync(tmp, { recursive: true, withFileTypes: true }))
      if (entry.isDirectory()) chmodSync(join(entry.parentPath, entry.name), 0o755);
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  const done = new Promise((resolve) => {
    child.on('close', (code) =>
      resolve({
        code,
        stderr,
        calls: readFileSync(log, 'utf8').split('\n').filter(Boolean),
        left: scratch ? readdirSync(tmp) : [],
      }),
    );
  });
  return { child, done };
}

/** The container started by the first call is the one removed by the last. */
function assertContainerRemoved({ calls }) {
  const [, scratch, name] = calls[0].match(/^scratch=(\S+) run .*--name (\S+) /) ?? [];
  assert.ok(scratch, `the scratch directory exists before the container: ${calls[0]}`);
  assert.match(calls[0], / --rm /);
  assert.ok(calls.at(-1).endsWith(` rm --force --volumes ${name}`), calls.at(-1));
}

/** The container is removed and no scratch directory stays. */
function assertCleaned(result) {
  assertContainerRemoved(result);
  assert.deepEqual(result.left, []);
}

test('no scratch directory: no container is started', async (t) => {
  const { code, calls } = await runCheck(t, { scratch: false }).done;
  assert.equal(code, 1);
  assert.deepEqual(calls, []);
});

for (const step of ['run', 'cp', 'port']) {
  test(`docker ${step} fails: the container and the scratch directory are removed`, async (t) => {
    const result = await runCheck(t, { fail: step }).done;
    assert.equal(result.code, 1);
    assert.match(result.stderr, new RegExp(`stub ${step} failed`));
    assertCleaned(result);
  });
}

for (const [fail, code] of [
  ['', 0],
  ['rm', 1],
]) {
  test(`a correct image exits ${code} when ${fail || 'no'} docker command fails`, async (t) => {
    const edge = standIn();
    await new Promise((resolve) => edge.listen(0, '127.0.0.1', resolve));
    t.after(() => edge.close());
    const result = await runCheck(t, { port: edge.address().port, fail }).done;
    assert.equal(result.code, code, result.stderr);
    assertCleaned(result);
  });
}

test('a container that cannot be removed is named, and the first error stays', async (t) => {
  const { code, stderr, left } = await runCheck(t, { fail: 'cp rm' }).done;
  assert.equal(code, 1);
  assert.match(stderr, /stub cp failed/);
  assert.match(stderr, /docker rm --force --volumes ap-edge-brotli-\S+/);
  assert.deepEqual(left, []);
});

// Root deletes from a read-only directory, so the fault cannot be made there.
const skip = process.getuid?.() === 0 && 'root can delete everything';

test('an undeletable scratch directory: the container is removed', { skip }, async (t) => {
  const result = await runCheck(t, { fail: 'port', locked: true }).done;
  assert.equal(result.code, 1);
  assertContainerRemoved(result);
  assert.match(result.stderr, /stub port failed/);
  assert.equal(result.left.length, 1);
  assert.ok(result.stderr.includes(`${result.left[0]} was not deleted`), result.stderr);
});

for (const [signal, code, locked] of [
  ['SIGINT', 130, false],
  ['SIGTERM', 143, false],
  ['SIGTERM', 143, true],
]) {
  const removed = locked
    ? 'the container is removed though the scratch directory cannot be'
    : 'the container and the scratch directory are removed';
  test(`${signal} while the edge is asked: ${removed}`, { skip: locked && skip }, async (t) => {
    // The first request proves the check is past `docker run` and waiting for the edge.
    let asked;
    const waiting = new Promise((resolve) => {
      asked = resolve;
    });
    const edge = createServer((_req, res) => {
      res.writeHead(503).end();
      asked();
    });
    await new Promise((resolve) => edge.listen(0, '127.0.0.1', resolve));
    t.after(() => edge.close());
    const { child, done } = runCheck(t, { port: edge.address().port, locked });
    await waiting;
    child.kill(signal);
    const result = await done;
    assert.equal(result.code, code, result.stderr);
    if (locked) assertContainerRemoved(result);
    else assertCleaned(result);
  });
}
