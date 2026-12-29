import type { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildRevertSteps } from '../scripts/probe.ts';
import { APP_PKG, MENUS_TS, MOCK_ASSEMBLY_TSX, STYLE_CSS } from './generate.ts';
import { CODEOWNERS } from './codeowners.ts';
import { OWNERS_JSON } from './owners-json.ts';

/** #805: the revert must put pnpm-lock.yaml back and install frozen, so a re-resolve cannot leave `M pnpm-lock.yaml`. */
const SNAPSHOT_LOCK = 'lockfileVersion: snapshot\n';
const snapshots = { menus: 'menus\n', main: 'main\n', style: 'style\n', appPkg: 'appPkg\n', codeowners: '/platform/ @fixture-owner\n', lock: SNAPSHOT_LOCK };

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot(lock: string): string {
  const root = mkdtempSync(join(tmpdir(), 'gen-menu-probe-revert-'));
  roots.push(root);
  for (const [rel, text] of [[MENUS_TS, 'x'], [MOCK_ASSEMBLY_TSX, 'x'], [STYLE_CSS, 'x'], [APP_PKG, 'x'], [CODEOWNERS, '/platform/gen-probe/ @fixture-owner\n'], ['pnpm-lock.yaml', lock]] as const) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}

/** Records each install's argv with the lockfile bytes at that moment: the restore must land before the frozen install. */
function recordingSpawn(root: string, calls: { args: string[]; lock: string }[]): typeof spawnSync {
  return ((_cmd: string, args: string[]) => {
    calls.push({ args, lock: readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8') });
    return { status: 0 };
  }) as unknown as typeof spawnSync;
}

describe('probe revert restores the lockfile (#805)', () => {
  it.each(['restoreHandEdits', 'fallbackRestore'] as const)('install after %s: lockfile equals the snapshot, argv is a frozen install', (path) => {
    const root = tempRoot('lockfileVersion: rewritten by a re-resolve\n');
    const calls: { args: string[]; lock: string }[] = [];
    const steps = buildRevertSteps(snapshots, root, recordingSpawn(root, calls));
    steps[path]();
    steps.install();
    expect(readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8')).toBe(SNAPSHOT_LOCK);
    expect(calls).toEqual([{ args: ['install', '--frozen-lockfile'], lock: SNAPSHOT_LOCK }]);
  });
});

describe('probe revert fallback follows the placement', () => {
  it('restores the pre-probe CODEOWNERS bytes on fallback', () => {
    const root = tempRoot(SNAPSHOT_LOCK);
    buildRevertSteps(snapshots, root).fallbackRestore();
    expect(readFileSync(join(root, CODEOWNERS), 'utf8')).toBe(snapshots.codeowners);
  });

  it('restores the pre-probe owners.json bytes on fallback', () => {
    const root = tempRoot(SNAPSHOT_LOCK);
    mkdirSync(dirname(join(root, OWNERS_JSON)), { recursive: true });
    writeFileSync(join(root, OWNERS_JSON), 'rewritten\n');
    buildRevertSteps({ ...snapshots, owners: 'owners\n' }, root).fallbackRestore();
    expect(readFileSync(join(root, OWNERS_JSON), 'utf8')).toBe('owners\n');
  });

  it('platform placement: fallbackRestore removes platform/gen-probe, and the frozen install still restores the lockfile', () => {
    const root = tempRoot('lockfileVersion: rewritten by a re-resolve\n');
    mkdirSync(join(root, 'platform/gen-probe/src'), { recursive: true });
    writeFileSync(join(root, 'platform/gen-probe/src/index.ts'), 'export const manifests = [];\n');
    const calls: { args: string[]; lock: string }[] = [];
    const steps = buildRevertSteps(snapshots, root, recordingSpawn(root, calls), 'platform');
    steps.fallbackRestore();
    expect(existsSync(join(root, 'platform/gen-probe'))).toBe(false);
    steps.install();
    expect(readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8')).toBe(SNAPSHOT_LOCK);
    expect(calls).toEqual([{ args: ['install', '--frozen-lockfile'], lock: SNAPSHOT_LOCK }]);
  });
});
