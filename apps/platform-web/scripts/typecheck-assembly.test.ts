// @vitest-environment node
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APP_ROOT, resolveAssemblyPath, typecheckAssembly } from './typecheck-assembly.ts';

// #795: count only the check dirs this run made, inside its own parent; the machine-wide tmpdir is shared with other worktrees.
let tmpRoot = '';
const leftovers = () => readdirSync(tmpRoot).filter((n) => n.startsWith('ap-assembly-check-'));

describe('typecheckAssembly (#153)', () => {
  beforeAll(() => {
    tmpRoot = mkdtempSync(join(tmpdir(), 'ap-assembly-test-'));
  });
  afterAll(() => {
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('resolves a relative AP_PLATFORM_ASSEMBLY from the app directory, like the Vite alias', () => {
    expect(resolveAssemblyPath('src/dev/mock-assembly.tsx', '/repo/app')).toBe('/repo/app/src/dev/mock-assembly.tsx');
    expect(resolveAssemblyPath('/abs/a.ts', '/repo/app')).toBe('/abs/a.ts');
  });

  it('rejects browser assembly access to process.env keys other than NODE_ENV', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ap-env-assembly-'));
    try {
      const file = join(dir, 'env-assembly.ts');
      // Well typed but for the last line, so that line is the only cause of the error.
      writeFileSync(file, [
        "import type { CreateAssembly } from '#platform-assembly';",
        'export declare const createAssembly: CreateAssembly;',
        'export const mode = process.env.NODE_ENV;',
        'export const apiUrl = process.env.API_URL;',
        '',
      ].join('\n'));
      const errors = await typecheckAssembly(file);
      expect(errors?.match(/error TS\d+/g)).toEqual(['error TS2339']);
      expect(errors).toContain('API_URL');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  // #1680: the mock assembly's success case was dropped; `pnpm typecheck` (Platform static) checks src/dev/mock-assembly.tsx against
  // CreateAssembly, and `build:real-prod` runs this script's success path on the real assembly.
  it('fails an assembly of the wrong shape with a tsc error naming the property, and keeps the event loop free while tsc runs (#1311: a blocked Vitest worker misses its onTaskUpdate RPC)', async () => {
    const before = leftovers().length;
    const dir = mkdtempSync(join(tmpdir(), 'ap-bad-assembly-'));
    let ticks = 0;
    const timer = setInterval(() => { ticks += 1; }, 50);
    try {
      const file = join(dir, 'bad-assembly.ts');
      writeFileSync(file, 'export const createAssembly = () => ({ topBarTools: null });\n');
      const errors = await typecheckAssembly(file, APP_ROOT, tmpRoot);
      expect(errors).toMatch(/error TS\d+/);
      expect(errors).toContain('adapter');
    } finally {
      clearInterval(timer);
      rmSync(dir, { recursive: true, force: true });
    }
    expect(ticks).toBeGreaterThan(5);
    expect(leftovers().length).toBe(before);
  }, 60_000);
});
