import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parsePort } from './port.ts';

test('ports use defaults only when absent and accept integers in range', () => {
  assert.equal(parsePort('E2E_PORT', 4190, {}), 4190);
  assert.equal(parsePort('E2E_REAL_BACKEND_PORT', 3011, {}), 3011);
  for (const value of ['1', '65535', '4190']) assert.equal(parsePort('E2E_PORT', 4190, { E2E_PORT: value }), Number(value));
  for (const value of ['', '0', '65536', '-1', '1.5', '1x', ' 1']) {
    assert.throws(() => parsePort('E2E_PORT', 4190, { E2E_PORT: value }), /E2E_PORT must be an integer port/);
  }
});

const root = new URL('../', import.meta.url);

test('mock, kit and base-path configs reserve distinct default ports', () => {
  const ports = Object.fromEntries(['playwright.config.ts', 'playwright.kit.config.ts', 'playwright.base-path.config.ts'].flatMap(config => {
    const source = readFileSync(new URL(config, root), 'utf8');
    return [...source.matchAll(/parsePort\('([A-Z0-9_]+)', (\d+)\)/g)].map(([, name, fallback]) => [name!, Number(fallback)]);
  }));
  assert.equal(new Set(Object.values(ports)).size, 6, JSON.stringify(ports));
  assert.deepEqual(ports, {
    E2E_PORT: 4190,
    E2E_STATE_PORT: 4194,
    E2E_GRANTS_PORT: 4198,
    E2E_KIT_PORT: 4192,
    E2E_BASE_PATH_PORT: 4191,
    E2E_BASE_PATH_STATE_PORT: 4193,
  });
});

test('base-path discovery ignores the mock dev port guard', () => {
  const output = execFileSync(process.execPath, ['node_modules/@playwright/test/cli.js', 'test', '--config', 'playwright.base-path.config.ts', '--list', '--reporter=list'], {
    cwd: root,
    env: { ...process.env, E2E_PORT: '4192', E2E_STATE_PORT: '4192', E2E_BASE_PATH_PORT: '4393', E2E_BASE_PATH_STATE_PORT: '4394' },
    encoding: 'utf8',
    stdio: 'pipe',
  });
  assert.match(output, /\[base-path\].*base-path\.spec\.ts/);
  assert.match(output, /\[base-path-state\].*base-path\.spec\.ts/);
});
