// Unit tests for the static server of one built app: the synthetic session of a production build (#4443). No browser.
// Run: node --test apps/platform-e2e/scripts/perf/*.test.mjs
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { serveStatic } from './serve.mjs';

async function withServer(options, run) {
  const root = mkdtempSync(join(tmpdir(), 'perf-serve-'));
  mkdirSync(join(root, 'assets'));
  writeFileSync(join(root, 'index.html'), '<title>shell</title>');
  writeFileSync(join(root, 'menu-declarations.snapshot.json'), JSON.stringify({
    menus: [{ permission: 'b:view' }, { permission: 'a:view' }, { permission: 'b:view' }],
    permissions: ['a:view', 'c:edit'],
  }));
  let server = null;
  try {
    server = await serveStatic(root, options);
    await run(server.url);
  } finally {
    await server?.close();
    rmSync(root, { recursive: true, force: true });
  }
}

test('production session: the bootstrap answer signs in a synthetic user with every declared permission', async () => {
  await withServer({ build: 'production' }, async url => {
    const response = await fetch(`${url}/api/v1/platform/bootstrap`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^application\/json/);
    const { session, publishedMetrics, defaultRangeTo, sessionVersion, csrfToken } = await response.json();
    // The fields `toBootstrap` (packages/host/http-adapter/src/validate.ts) requires.
    assert.deepEqual(session.user.permissions, ['a:view', 'b:view', 'c:edit']);
    assert.ok(session.user.id && session.user.name && session.user.title.ko && session.user.title.en);
    for (const scope of session.scopes) assert.deepEqual(Object.values(scope).map(value => typeof value), ['string', 'string', 'number', 'number']);
    assert.deepEqual(publishedMetrics, []);
    assert.match(defaultRangeTo, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/);
    assert.ok(sessionVersion && csrfToken);
  });
});

test('production session: other API and auth paths answer a plain 404 JSON, screens still get the shell', async () => {
  await withServer({ build: 'production' }, async url => {
    for (const path of ['/api/v1/platform/notices', '/api/features/voc', '/auth/login?return_to=%2Ffaq']) {
      const response = await fetch(url + path);
      assert.equal(response.status, 404, path);
      assert.match(response.headers.get('content-type'), /^application\/json/);
      assert.equal(typeof await response.json(), 'object');
    }
    assert.match(await (await fetch(`${url}/faq`)).text(), /shell/);
  });
});

test('production session: every API answer waits the chosen server time', async () => {
  await withServer({ build: 'production', serverMs: 120 }, async url => {
    for (const path of ['/api/v1/platform/bootstrap', '/api/v1/other']) {
      const start = performance.now();
      await (await fetch(url + path)).text();
      assert.ok(performance.now() - start >= 115, path);
    }
  });
});

test('mock build: the server answers no session, an API path gets the shell as before', async () => {
  await withServer({ build: 'mock' }, async url => {
    assert.match(await (await fetch(`${url}/api/v1/platform/bootstrap`)).text(), /shell/);
  });
});
