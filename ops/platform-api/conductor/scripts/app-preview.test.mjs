// Which Node `app-preview.py start` puts first on PATH (#4771): the major in the checkout's .nvmrc, from Homebrew's
// node@<major> when it is installed, else from PATH, else a refusal. The preview's `npx vite` is a stub that answers the
// port and records its PATH; the majors are ones no host has installed.
// Run: node --test ops/platform-api/conductor/scripts/app-preview.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('app-preview.py', import.meta.url));

function executable(path, body) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body, { mode: 0o755 });
}

/** Runs `start` for a checkout that wants Node 98, with the given Homebrew majors and `node --version` on PATH. */
function startPreview(t, { homebrew, onPath }) {
  const dir = mkdtempSync(join(tmpdir(), 'app-preview-'));
  const bin = join(dir, 'bin');
  const brew = join(dir, 'homebrew');
  const checkout = join(dir, 'checkout');
  const seenPath = join(dir, 'seen-path');
  mkdirSync(join(checkout, 'apps/platform-web'), { recursive: true });
  writeFileSync(join(checkout, 'apps/platform-web/vite.config.ts'), 'export default {};\n');
  writeFileSync(join(checkout, '.nvmrc'), '98.7.0\n');
  executable(join(bin, 'node'), `#!/bin/sh\necho ${onPath}\n`);
  for (const major of homebrew) executable(join(brew, `opt/node@${major}/bin/node`), `#!/bin/sh\necho v${major}.0.0\n`);
  executable(
    join(bin, 'npx'),
    `#!${process.execPath}
const { readFileSync, writeFileSync } = require('node:fs');
writeFileSync(${JSON.stringify(seenPath)}, process.env.PATH);
const config = readFileSync(process.argv[process.argv.indexOf('--config') + 1], 'utf8');
require('node:http').createServer((_, response) => response.end('ok')).listen(Number(/port: (\\d+)/.exec(config)[1]));
`,
  );
  const run = (...args) =>
    spawnSync('python3', [SCRIPT, ...args], {
      encoding: 'utf8',
      // Offline: a wrong pick may bring its own npx, which must fail rather than download vite.
      env: {
        PATH: `${bin}:/usr/bin:/bin`,
        HOMEBREW_PREFIX: brew,
        WAVE_STATE: join(dir, 'state'),
        npm_config_offline: 'true',
      },
    });
  const name = `node-major-${process.pid}`;
  t.after(() => {
    // By name: `stop --all` also kills the previews other sessions run on this host.
    run('stop', name);
    rmSync(dir, { recursive: true, force: true });
  });
  const result = run('start', checkout, '--name', name);
  return {
    output: JSON.parse(result.stdout),
    firstOnPath: existsSync(seenPath) ? readFileSync(seenPath, 'utf8').split(':')[0] : undefined,
    bin,
    brew,
  };
}

test("prefers Homebrew's node of the .nvmrc major over another installed major and PATH", (t) => {
  const { output, firstOnPath, brew } = startPreview(t, { homebrew: [97, 98], onPath: 'v98.1.0' });
  assert.equal(output.ok, true, JSON.stringify(output));
  assert.equal(firstOnPath, join(brew, 'opt/node@98/bin'));
});

test('uses the node on PATH when Homebrew does not have the major', (t) => {
  const { output, firstOnPath, bin } = startPreview(t, { homebrew: [97], onPath: 'v98.1.0' });
  assert.equal(output.ok, true, JSON.stringify(output));
  assert.equal(firstOnPath, bin);
});

test('refuses to start and names both versions when neither has the major', (t) => {
  const { output, firstOnPath } = startPreview(t, { homebrew: [97], onPath: 'v97.1.0' });
  assert.equal(output.ok, false, JSON.stringify(output));
  assert.match(output.error, /Node 98\b.*v97\.1\.0/);
  assert.equal(firstOnPath, undefined, 'nothing was started');
});
