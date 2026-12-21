// Unit tests for the browser-recording layer that need no browser: `defaultChromiumExecutable` (FINAL27 C18).
// Run: node --test apps/platform-e2e/scripts/perf/*.test.mjs
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { defaultChromiumExecutable } from './record.mjs';

/** A Playwright browser cache with one Chromium revision: `chromium-<rev>/…/chrome` and `chromium_headless_shell-<rev>/…/chrome-headless-shell`. */
function makeCache(root) {
  const file = (relative) => {
    const path = join(root, relative);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, '');
    return path;
  };
  return {
    chrome: file('chromium-1259/chrome-linux/chrome'),
    shell: file('chromium_headless_shell-1259/chrome-linux/chrome-headless-shell'),
  };
}

for (const [name, segments] of [
  ['the default cache root', []],
  ['a cache root that itself contains chromium-<number>', ['chromium-42', 'chromium-7']],
]) {
  test(`C18: the headless shell resolves from the revision directory nearest the executable under ${name}`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'perf-c18-'));
    try {
      const cache = makeCache(segments.reduce((path, segment) => join(path, segment), dir));
      assert.equal(defaultChromiumExecutable({ executablePath: () => cache.chrome }), cache.shell);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('C18: an executable outside any revision directory is rejected', () => {
  const dir = mkdtempSync(join(tmpdir(), 'perf-c18-'));
  try {
    assert.throws(() => defaultChromiumExecutable({ executablePath: () => join(dir, 'chrome-linux', 'chrome') }), /cannot locate the Playwright registry directory/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
