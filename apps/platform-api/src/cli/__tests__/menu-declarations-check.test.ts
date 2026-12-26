// #4655: the check upgrade.sh runs in the target image gives the refusal of the starting server, with its real menus, and
// reaches nothing but the two files. The boot itself is compared in `entrypoints/__tests__/run-server.test.ts`.
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';

import { routedBundle } from '../../modules/menu-dispatch/__tests__/bundle-fixtures.js';
import { MenuDispatchRegistrationError } from '../../modules/menu-dispatch/registry.js';
import { menuSnapshot, menuSnapshotFor } from '../../test-support/menu-snapshot.js';
import { REFUSED_EXIT_CODE, checkMenuDeclarations } from '../menu-declarations-check.js';

let dir: string;
let serial = 0;
beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), 'menu-declarations-check-')); });
afterAll(async () => { await rm(dir, { recursive: true, force: true }); });
afterEach(() => { vi.restoreAllMocks(); });

/** The routed bundle names `/secrets/syn-db`, which does not exist here, and needs a Scope source only the env file names. */
async function files(snapshotOnly: readonly string[], over: Record<string, unknown> = {}): Promise<[string, string]> {
  const { digest: _digest, ...declared } = menuSnapshotFor(routedBundle());
  const [row] = declared.endpoints;
  if (!row) throw new Error('fixture has no endpoint');
  const snapshot = menuSnapshot({ ...declared, endpoints: [...declared.endpoints, ...snapshotOnly.map((id) => ({ ...row, id }))] });
  const paths: [string, string] = [join(dir, `bundle-${serial}.json`), join(dir, `snapshot-${serial++}.json`)];
  await Promise.all([writeFile(paths[0], JSON.stringify({ ...routedBundle(), ...over })), writeFile(paths[1], JSON.stringify(snapshot))]);
  return paths;
}

it('lists what neither the core, a shipped module nor the bundle serves, and passes once the array is pasted', async () => {
  // `home.notices` is the core's own endpoint, `improvement.itemDetail` a module's: neither may be listed.
  const snapshotOnly = ['home.notices', 'improvement.itemDetail', 'sample.demo.x', 'sample.demo.y'];
  const error = await checkMenuDeclarations(...await files(snapshotOnly)).then(() => undefined, (reason: unknown) => reason);
  expect(error).toBeInstanceOf(MenuDispatchRegistrationError);
  const { problems } = error as MenuDispatchRegistrationError;
  expect(problems).toHaveLength(1);
  const list = /\[[^[]*\]$/.exec(problems[0] ?? '')?.[0] ?? '';
  expect(JSON.parse(list)).toEqual(['sample.demo.x', 'sample.demo.y']);
  await expect(checkMenuDeclarations(...await files(snapshotOnly, { unimplementedEndpoints: JSON.parse(list) }))).resolves.toBeUndefined();
});

it('does not refuse what only the installation can judge, and opens no connection', async () => {
  const connect = vi.spyOn(Socket.prototype, 'connect');
  const fetch = vi.spyOn(globalThis, 'fetch');
  await expect(checkMenuDeclarations(...await files([]))).resolves.toBeUndefined();
  expect(connect).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it('answers the script: only the message of the server, and different exit codes for a refusal and a wrong call', async () => {
  const entry = fileURLToPath(new URL('../menu-declarations-check.ts', import.meta.url));
  const run = (...args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', entry, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH } });
  const refused = run(...await files(['sample.demo.x']));
  expect([refused.status, refused.stdout], refused.stderr).toEqual([REFUSED_EXIT_CODE, '']);
  expect(refused.stderr).toMatch(/this server does not serve.*\["sample\.demo\.x"\]\n$/);
  const accepted = run(...await files([]));
  expect([accepted.status, accepted.stdout, accepted.stderr]).toEqual([0, '', '']);
  expect(run('one-file-only').status).toBe(2);
  // upgrade.sh passes an unset snapshot path as an empty argument: the server refuses that configuration, it is no wrong call.
  const noSnapshot = run((await files([]))[0], '');
  expect([noSnapshot.status, noSnapshot.stdout], noSnapshot.stderr).toEqual([REFUSED_EXIT_CODE, '']);
  expect(noSnapshot.stderr).toContain('MENU_DECLARATIONS_SNAPSHOT_FILE is required when MENU_DECLARATIONS_FILE is set');
}, 60_000);
