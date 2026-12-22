#!/usr/bin/env node
// Asks a real edge image for its assets with and without `br` and compares every answer with the original file (#4550).
// Usage: node brotli-image-check.mjs <image>   e.g. platform-release-web:local (already on this host)
// It starts one container with a memory cap and a random loopback port, and removes it, also on Ctrl-C and SIGTERM. No
// backend is needed.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { constants, tmpdir } from 'node:os';
import { basename, extname, join, relative } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { brotliCopy, compressibleAssets } from './precompress-brotli.mjs';

const IMMUTABLE = 'public, max-age=31536000, immutable';
const DECODE = { br: brotliDecompressSync, gzip: gunzipSync, undefined: (body) => body };

/** Accept-Encoding values and the Content-Encoding a compressible asset must come back with. */
const ENCODINGS = [
  ['br', 'br'],
  ['gzip, br', 'br'],
  ['gzip', 'gzip'],
  ['gzip, br;q=0', 'gzip'],
  ['br;q=0', undefined],
  [undefined, undefined],
];

// node:http, not fetch: fetch adds its own Accept-Encoding and decodes the body.
function ask(base, path, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = request(new URL(path, base), { method, headers, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () =>
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }),
      );
    });
    req.setTimeout(10_000, () => req.destroy(new Error(`${method} ${path}: no answer in 10 s`)));
    req.on('error', reject);
    req.end();
  });
}

const accepting = (value) => (value === undefined ? {} : { 'accept-encoding': value });

function files(root) {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)));
}

/** The largest file with this extension: always big enough for gzip and Brotli to matter. */
function largest(root, paths, extension) {
  const [first] = paths
    .filter((path) => extname(path) === extension)
    .map((path) => ({ path, size: readFileSync(join(root, path)).length }))
    .sort((a, b) => b.size - a.size);
  assert.ok(first, `the image has no ${extension} asset to check`);
  return first.path;
}

function assertDocumentHeaders(answer, label) {
  assert.match(
    answer.headers['content-security-policy'] ?? '',
    /default-src 'self'/,
    `${label}: CSP`,
  );
  assert.equal(answer.headers['x-content-type-options'], 'nosniff', `${label}: nosniff`);
  assert.equal(answer.headers['referrer-policy'], 'no-referrer', `${label}: Referrer-Policy`);
  assert.equal(answer.headers['x-frame-options'], 'SAMEORIGIN', `${label}: X-Frame-Options`);
}

/** Every Brotli copy decodes to its original, and an original without a copy would not have shrunk. Returns the totals. */
export async function checkCopies(htmlRoot, brotliRoot) {
  const copies = new Set(existsSync(brotliRoot) ? files(brotliRoot) : []);
  assert.ok(copies.size > 0, 'the image holds no Brotli copy');
  let bytes = 0;
  for (const path of copies) {
    const copy = readFileSync(join(brotliRoot, path));
    bytes += copy.length;
    assert.ok(
      brotliDecompressSync(copy).equals(readFileSync(join(htmlRoot, path))),
      `${path}: the Brotli copy does not decode to the original`,
    );
  }
  for (const path of await compressibleAssets(htmlRoot)) {
    if (copies.has(path)) continue;
    const missed = await brotliCopy(readFileSync(join(htmlRoot, path)));
    assert.equal(missed, null, `${path}: no Brotli copy although it would be smaller`);
  }
  return { count: copies.size, bytes };
}

/** The answers of a running edge at `base`, against the files its image holds. */
export async function checkAnswers(base, htmlRoot, brotliRoot) {
  const assets = files(htmlRoot).filter((path) => path.startsWith('assets/'));

  for (const [extension, type] of [
    ['.js', /^application\/javascript\b/],
    ['.css', /^text\/css\b/],
  ]) {
    const path = largest(htmlRoot, assets, extension);
    const original = readFileSync(join(htmlRoot, path));
    const copy = readFileSync(join(brotliRoot, path));
    for (const [accept, encoding] of ENCODINGS) {
      const label = `/${path} with Accept-Encoding ${accept ?? '(none)'}`;
      const answer = await ask(base, `/${path}`, { headers: accepting(accept) });
      assert.equal(answer.status, 200, `${label}: status`);
      assert.equal(answer.headers['content-encoding'], encoding, `${label}: Content-Encoding`);
      assert.ok(DECODE[encoding](answer.body).equals(original), `${label}: decoded body differs`);
      assert.equal(answer.headers.vary, 'Accept-Encoding', `${label}: Vary`);
      assert.equal(answer.headers['cache-control'], IMMUTABLE, `${label}: Cache-Control`);
      assert.match(answer.headers['content-type'] ?? '', type, `${label}: Content-Type`);
      assertDocumentHeaders(answer, label);
    }

    const br = accepting('gzip, br');
    const head = await ask(base, `/${path}`, { method: 'HEAD', headers: br });
    assert.equal(head.status, 200, `HEAD /${path}: status`);
    assert.equal(head.headers['content-encoding'], 'br', `HEAD /${path}: Content-Encoding`);
    assert.equal(
      head.headers['content-length'],
      String(copy.length),
      `HEAD /${path}: Content-Length`,
    );
    assert.equal(head.body.length, 0, `HEAD /${path}: body`);

    // A Brotli answer ignores Range: one range, two, and one past the end of either file all get the whole body.
    for (const range of ['bytes=10-49', 'bytes=0-9,20-29', `bytes=${original.length}-`]) {
      const label = `/${path} with br, range ${range}`;
      const whole = await ask(base, `/${path}`, { headers: { ...br, range } });
      assert.equal(whole.status, 200, `${label}: status`);
      assert.equal(whole.headers['content-encoding'], 'br', `${label}: Content-Encoding`);
      assert.ok(DECODE.br(whole.body).equals(original), `${label}: decoded body differs`);
    }
    const label = `/${path} without br, range bytes=10-49`;
    const part = await ask(base, `/${path}`, { headers: { range: 'bytes=10-49' } });
    assert.equal(part.status, 206, `${label}: status`);
    assert.equal(part.headers['content-encoding'], undefined, `${label}: Content-Encoding`);
    assert.ok(part.body.equals(original.subarray(10, 50)), `${label}: bytes differ`);

    const plainTag = (await ask(base, `/${path}`)).headers.etag;
    const brTag = head.headers.etag;
    assert.ok(
      plainTag && brTag && plainTag !== brTag,
      `/${path}: each representation has its own ETag`,
    );
    const same = await ask(base, `/${path}`, { headers: { ...br, 'if-none-match': brTag } });
    assert.equal(same.status, 304, `/${path}: If-None-Match with its own ETag`);
    assert.equal(same.headers.vary, 'Accept-Encoding', `/${path}: Vary on 304`);
    const other = await ask(base, `/${path}`, { headers: { ...br, 'if-none-match': plainTag } });
    assert.equal(other.status, 200, `/${path}: If-None-Match with the ETag of the plain file`);

    // The directory of copies cannot be read from outside.
    const outside = await ask(base, `/__brotli/${path}`, { headers: br });
    assert.equal(outside.status, 404, `/__brotli/${path} from outside`);
    assert.ok(!outside.body.equals(copy), `/__brotli/${path} from outside: body`);
  }

  const font = largest(htmlRoot, assets, '.woff2');
  const index = readFileSync(join(htmlRoot, 'index.html'));
  for (const [accept] of ENCODINGS) {
    const headers = accepting(accept);
    const label = `with Accept-Encoding ${accept ?? '(none)'}`;
    const woff2 = await ask(base, `/${font}`, { headers });
    assert.equal(woff2.status, 200, `/${font} ${label}: status`);
    assert.equal(
      woff2.headers['content-encoding'],
      undefined,
      `/${font} ${label}: Content-Encoding`,
    );
    assert.equal(woff2.headers['content-type'], 'font/woff2', `/${font} ${label}: Content-Type`);
    assert.equal(woff2.headers['cache-control'], IMMUTABLE, `/${font} ${label}: Cache-Control`);
    assert.ok(woff2.body.equals(readFileSync(join(htmlRoot, font))), `/${font} ${label}: body`);

    for (const extension of ['js', 'css']) {
      const path = `/assets/missing-00000000.${extension}`;
      const missing = await ask(base, path, { headers });
      assert.equal(missing.status, 404, `${path} ${label}: status`);
      assert.equal(missing.headers['cache-control'], undefined, `${path} ${label}: Cache-Control`);
      const body = (DECODE[missing.headers['content-encoding']] ?? DECODE.undefined)(missing.body);
      assert.ok(!body.equals(index), `${path} ${label}: got index.html`);
      assertDocumentHeaders(missing, `${path} ${label}`);
    }

    const page = await ask(base, '/index.html', { headers });
    assert.equal(page.status, 200, `/index.html ${label}: status`);
    assert.notEqual(
      page.headers['content-encoding'],
      'br',
      `/index.html ${label}: Content-Encoding`,
    );
    assert.equal(page.headers['cache-control'], 'no-cache', `/index.html ${label}: Cache-Control`);
  }
}

function docker(args) {
  const result = spawnSync('docker', args, { encoding: 'utf8' });
  if (result.error) throw new Error(`docker could not run: ${result.error.message}`);
  if (result.status !== 0)
    throw new Error(`docker ${args.join(' ')} exited ${result.status}: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

/** Never throws, so the error that ended the check is the one reported; a container left behind still fails the run. */
function removeContainer(name) {
  const args = ['rm', '--force', '--volumes', name];
  const { status, stderr, error } = spawnSync('docker', args, { encoding: 'utf8' });
  // `--rm` may have removed it already, or be doing so.
  if (status === 0 || /No such container|already in progress/i.test(stderr ?? '')) return;
  process.stderr.write(
    `brotli-image-check: the container was not removed (${(error?.message ?? stderr).trim()}); run: docker ${args.join(' ')}\n`,
  );
  process.exitCode = 1;
}

async function untilReady(base) {
  for (let attempt = 0; attempt < 75; attempt += 1) {
    const answer = await ask(base, '/index.html').catch(() => null);
    if (answer?.status === 200) return;
    await sleep(200);
  }
  throw new Error('the edge did not answer within 15 s');
}

export async function checkImage(image) {
  // The scratch directory comes first: failing to make it leaves no container. Its unique name is also the container's, so
  // the container can be removed even when `docker run` fails halfway or a signal arrives before its answer is read.
  const root = mkdtempSync(join(tmpdir(), 'ap-edge-brotli-'));
  const container = basename(root);
  // Neither step throws: each runs whatever happens to the other, and the error that ended the check stays the one reported.
  const cleanUp = () => {
    removeContainer(container);
    try {
      rmSync(root, { recursive: true, force: true });
    } catch (error) {
      process.stderr.write(`brotli-image-check: ${root} was not deleted (${error.message})\n`);
      process.exitCode = 1;
    }
  };
  // An exit from a signal skips `finally`.
  const onSignal = (signal) => {
    cleanUp();
    process.exit(128 + constants.signals[signal]);
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  try {
    docker([
      'run',
      '--detach',
      '--rm',
      '--name',
      container,
      '--memory',
      '256m',
      '--publish',
      '127.0.0.1::80',
      image,
    ]);
    docker(['cp', `${container}:/usr/share/nginx/html`, join(root, 'html')]);
    docker(['cp', `${container}:/usr/share/nginx/brotli`, join(root, 'brotli')]);
    const base = `http://${docker(['port', container, '80/tcp']).split('\n')[0]}`;
    await untilReady(base);
    const total = await checkCopies(join(root, 'html'), join(root, 'brotli'));
    await checkAnswers(base, join(root, 'html'), join(root, 'brotli'));
    return total;
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    cleanUp();
  }
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  const image = process.argv[2];
  if (!image || process.argv.length > 3) {
    process.stderr.write('usage: brotli-image-check.mjs <image>\n');
    process.exit(2);
  }
  try {
    const { count, bytes } = await checkImage(image);
    process.stdout.write(
      `brotli-image-check: ${image} serves br, gzip and plain correctly; ${count} Brotli copies (${bytes} bytes) decode to their originals\n`,
    );
  } catch (error) {
    process.stderr.write(
      `brotli-image-check: ${image} FAILED\n  ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exit(1);
  }
}
