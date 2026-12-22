// Runs the operator's Brotli check exactly as both runbooks print it, against local stand-ins (#4550), and compares the base
// images they name with the Dockerfile. No Docker and no outside host is reached.
// Run: node --test ops/platform-api/edge/brotli-docs.test.mjs

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const DOCS = {
  'run-guide.md': read('../docs/release/run-guide.md'),
  'oidc-and-images.md': read('../docs/release/oidc-and-images.md'),
};

/** The two pasted lines: the addresses, then the check. */
function command(doc) {
  const lines = doc.split('\n').map((line) => line.trim());
  const start = lines.findIndex((line) => /^HOST=\S+ EDGE=\S+$/.test(line));
  assert.ok(start >= 0, 'the line that sets HOST and EDGE exists');
  return lines.slice(start, start + 2);
}

const ASSET = '/assets/index-1a2b.js';
const PAGE = `<html><script type="module" src="${ASSET}"></script></html>`;

/** Serves `page` at / and the asset, unless `login` answers every path with a 200 page. */
async function serve(t, { page = PAGE, encoding, login = false, status = 200 }) {
  const asked = [];
  const server = createServer((req, res) => {
    asked.push(req.url);
    const asset = req.url === ASSET && !login;
    const headers = { 'content-type': asset ? 'application/javascript' : 'text/html' };
    if (asset && encoding) headers['content-encoding'] = encoding;
    res.writeHead(asset ? status : 200, headers);
    res.end(asset ? 'asset body' : page);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return { url: `http://127.0.0.1:${server.address().port}`, asked };
}

async function run(host, edge) {
  const check = command(DOCS['run-guide.md'])[1];
  const child = spawn('bash', ['-c', `HOST=${host.url} EDGE=${edge.url}\n${check}`]);
  let out = '';
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (chunk) => {
      out += chunk;
    });
  await new Promise((resolve) => child.on('close', resolve));
  return out.replaceAll('\r', '');
}

test('both runbooks print the same command, and it survives being pasted unedited', () => {
  const [first, second] = Object.values(DOCS).map(command);
  assert.deepEqual(first, second);
  assert.doesNotMatch(first.join('\n'), /[<>]/);
  const parsed = spawnSync('bash', ['-n'], { input: first.join('\n'), encoding: 'utf8' });
  assert.equal(parsed.status, 0, parsed.stderr);
});

test('br behind the ingress and at the edge: both answers show JavaScript with br', async (t) => {
  const host = await serve(t, { encoding: 'br' });
  const edge = await serve(t, { encoding: 'br' });
  const out = await run(host, edge);
  assert.equal(out.match(/^content-encoding: br$/gim)?.length, 2, out);
  assert.equal(out.match(/^content-type: application\/javascript$/gim)?.length, 2, out);
});

test('no br behind the ingress: the same asset path is asked at the edge', async (t) => {
  const host = await serve(t, {});
  const edge = await serve(t, { encoding: 'br', page: 'another page' });
  const out = await run(host, edge);
  assert.deepEqual(host.asked, ['/', ASSET]);
  assert.deepEqual(edge.asked, [ASSET]);
  const [atHost, atEdge] = out.split(`${edge.url}${ASSET}\n`);
  assert.match(atHost, /^HTTP\S* 200/m);
  assert.doesNotMatch(atHost, /content-encoding/i);
  assert.match(atEdge, /^content-encoding: br$/im);
});

test('a page without an asset path (login page with 200) stops with a message', async (t) => {
  const host = await serve(t, { login: true, page: '<html>sign in</html>' });
  const edge = await serve(t, { encoding: 'br' });
  const out = await run(host, edge);
  assert.match(out, /No asset path/);
  assert.doesNotMatch(out, /^HTTP|content-/im);
  assert.deepEqual([host.asked, edge.asked], [['/'], []]);
});

test('a login page in place of the asset is visible as HTML', async (t) => {
  const host = await serve(t, { login: true });
  const out = await run(host, await serve(t, {}));
  assert.match(out.split('\n').slice(0, 3).join('\n'), /^content-type: text\/html$/im);
});

test('an error status is reported by curl', async (t) => {
  const out = await run(await serve(t, { status: 404 }), await serve(t, {}));
  assert.match(out, /curl: \(\d+\).*404/);
});

test('both runbooks name the base images the web Dockerfile builds from', () => {
  const dockerfile = read('../../../apps/platform-web/Dockerfile');
  const images = [...dockerfile.matchAll(/^FROM (?:--\S+ )?(\S+:\S+)/gm)].map((m) => m[1]);
  assert.equal(images.length, 2);
  for (const [name, doc] of Object.entries(DOCS)) {
    // Only the paragraphs (one line each) about building the web image; other text may name any version.
    const build = doc
      .split('\n')
      .filter((line) => /build-web-image\.sh|베이스 이미지|base images/.test(line))
      .join('\n');
    for (const image of images) assert.ok(build.includes(`\`${image}\``), `${name}: ${image}`);
    // A second, older copy of a version must not stay behind either.
    for (const [, named] of build.matchAll(/`((?:node|nginx):\d[^`]*)`/g))
      assert.ok(images.includes(named), `${name}: ${named} is not in the Dockerfile`);
  }
});
