// The build-time Brotli step of the edge image (#4550). No Docker is reached.
// Run: node --test ops/platform-api/edge/precompress-brotli.test.mjs

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { brotliDecompressSync } from 'node:zlib';

const script = fileURLToPath(new URL('precompress-brotli.mjs', import.meta.url));

function withDist(files, check) {
  const root = mkdtempSync(join(tmpdir(), 'ap-brotli-'));
  try {
    const dist = join(root, 'dist');
    const out = join(root, 'out');
    mkdirSync(join(dist, 'assets/nested'), { recursive: true });
    for (const [path, content] of Object.entries(files)) writeFileSync(join(dist, path), content);
    const run = () => spawnSync(process.execPath, [script, dist, out], { encoding: 'utf8' });
    check({ dist, out, run });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const text = 'const synthetic = "value";\n'.repeat(200);

test('compressible assets get a smaller copy under the same name that decodes to the original', () => {
  const names = ['a.js', 'a.css', 'a.json', 'a.svg', 'a.txt', 'nested/b.js'].map(
    (n) => `assets/${n}`,
  );
  withDist(Object.fromEntries(names.map((n) => [n, text + n])), ({ dist, out, run }) => {
    utimesSync(join(dist, names[0]), 1_700_000_000, 1_700_000_000);
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^precompress-brotli: 6 files, /);
    for (const name of names) {
      const copy = readFileSync(join(out, name));
      assert.ok(copy.length < text.length, name);
      assert.equal(brotliDecompressSync(copy).toString(), text + name, name);
    }
    assert.equal(statSync(join(out, names[0])).mtimeMs, 1_700_000_000_000);
  });
});

test('fonts, files outside assets and files that would not shrink get no copy', () => {
  withDist(
    { 'index.html': text, 'assets/f.woff2': text, 'assets/tiny.js': 'a', 'assets/a.js': text },
    ({ out, run }) => {
      const result = run();
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /1 files, .* 1 left out/);
      assert.equal(existsSync(join(out, 'assets/a.js')), true);
      for (const name of ['index.html', 'assets/f.woff2', 'assets/tiny.js']) {
        assert.equal(existsSync(join(out, name)), false, name);
      }
    },
  );
});

test('a dist with nothing to compress still leaves the directory the Dockerfile copies', () => {
  withDist({}, ({ out, run }) => {
    assert.equal(run().status, 0);
    assert.equal(existsSync(join(out, 'assets')), true);
  });
});
