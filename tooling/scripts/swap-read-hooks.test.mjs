import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { runSwap } from './swap-read-hooks.mjs';

function makeFixture(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swap-read-hooks-'));
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
  return dir;
}

const TEST_RULES = {
  checkOnly: new Set(['packages/feature/screens/src/features/tasks/check.ts']),
  contentOnly: new Set(['packages/feature/screens/src/features/tasks/content.ts']),
  mixed: {
    'packages/feature/screens/src/features/tasks/mixed.ts': {
      check: [/\bperm\s*=\s*useQuery/],
      content: [/\blist\s*=\s*useQuery/],
    },
  },
};

test('explicit classification swaps content, check, and mixed files and second apply is zero-diff', () => {
  const dir = makeFixture({
    'packages/feature/screens/src/features/tasks/content.ts': [
      "import { useQuery, useQueryClient } from '@tanstack/react-query';",
      'export function useList(obj: { useQuery: () => void }) {',
      '  obj.useQuery();',
      '  const client = useQueryClient();',
      "  return [client, useQuery({ queryKey: ['list'], queryFn: async () => [] })];",
      '}',
      '',
    ].join('\n'),
    'packages/feature/screens/src/features/tasks/check.ts': [
      "import { useQuery } from '@tanstack/react-query';",
      "export const useGate = () => useQuery({ queryKey: ['gate'], queryFn: async () => true });",
      '',
    ].join('\n'),
    'packages/feature/screens/src/features/tasks/mixed.ts': [
      "import { useQuery } from '@tanstack/react-query';",
      'export function useMixed() {',
      "  const perm = useQuery({ queryKey: ['perm'], queryFn: async () => true });",
      "  const list = useQuery({ queryKey: ['list'], queryFn: async () => [] });",
      '  return { perm, list };',
      '}',
      '',
    ].join('\n'),
  });

  try {
    const first = runSwap({ rootDir: dir, checkOnly: false, rules: TEST_RULES });
    assert.equal(first.ok, true);
    assert.deepEqual(first.changed, [
      'packages/feature/screens/src/features/tasks/check.ts',
      'packages/feature/screens/src/features/tasks/content.ts',
      'packages/feature/screens/src/features/tasks/mixed.ts',
    ]);

    const contentAfter = fs.readFileSync(path.join(dir, 'packages/feature/screens/src/features/tasks/content.ts'), 'utf8');
    assert.match(contentAfter, /useContentQuery\(/);
    assert.match(contentAfter, /obj\.useQuery\(\)/);
    assert.match(contentAfter, /import \{ useQueryClient \} from '@tanstack\/react-query';/);

    const checkAfter = fs.readFileSync(path.join(dir, 'packages/feature/screens/src/features/tasks/check.ts'), 'utf8');
    assert.match(checkAfter, /useCheckQuery\(/);
    assert.doesNotMatch(checkAfter, /@tanstack\/react-query/);

    const mixedAfter = fs.readFileSync(path.join(dir, 'packages/feature/screens/src/features/tasks/mixed.ts'), 'utf8');
    assert.match(mixedAfter, /const perm = useCheckQuery\(/);
    assert.match(mixedAfter, /const list = useContentQuery\(/);

    // Second apply must be zero-diff and checkOnly must pass cleanly.
    const second = runSwap({ rootDir: dir, checkOnly: false, rules: TEST_RULES });
    assert.equal(second.ok, true);
    assert.deepEqual(second.changed, []);

    const checkPass = runSwap({ rootDir: dir, checkOnly: true, rules: TEST_RULES });
    assert.equal(checkPass.ok, true);
    assert.deepEqual(checkPass.changed, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('fails naming the file and writes nothing on aliased read-hook import', () => {
  const validBefore = "import { useQuery } from '@tanstack/react-query';\nexport const a = () => useQuery({ queryKey: ['a'], queryFn: async () => 1 });\n";
  const badBefore = "import { useQuery as uq } from '@tanstack/react-query';\nexport const b = () => uq({ queryKey: ['b'], queryFn: async () => 2 });\n";
  const dir = makeFixture({
    'packages/feature/screens/src/features/tasks/content.ts': validBefore,
    'packages/feature/screens/src/features/tasks/check.ts': badBefore,
  });

  try {
    const res = runSwap({ rootDir: dir, checkOnly: false, rules: TEST_RULES });
    assert.equal(res.ok, false);
    assert.equal(res.errors.some((e) => e.includes('packages/feature/screens/src/features/tasks/check.ts') && /alias/i.test(e)), true);
    // Atomic: neither file was modified.
    assert.equal(fs.readFileSync(path.join(dir, 'packages/feature/screens/src/features/tasks/content.ts'), 'utf8'), validBefore);
    assert.equal(fs.readFileSync(path.join(dir, 'packages/feature/screens/src/features/tasks/check.ts'), 'utf8'), badBefore);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('fails naming the file and writes nothing on multiple @tanstack/react-query import declarations', () => {
  const validBefore = "import { useQuery } from '@tanstack/react-query';\nexport const a = () => useQuery({ queryKey: ['a'], queryFn: async () => 1 });\n";
  const badBefore = [
    "import { useQuery } from '@tanstack/react-query';",
    "import { useQueries } from '@tanstack/react-query';",
    "export const b = () => [useQuery({ queryKey: ['b'], queryFn: async () => 1 }), useQueries({ queries: [] })];",
    '',
  ].join('\n');
  const dir = makeFixture({
    'packages/feature/screens/src/features/tasks/content.ts': validBefore,
    'packages/feature/screens/src/features/tasks/check.ts': badBefore,
  });

  try {
    const res = runSwap({ rootDir: dir, checkOnly: false, rules: TEST_RULES });
    assert.equal(res.ok, false);
    assert.equal(res.errors.some((e) => e.includes('packages/feature/screens/src/features/tasks/check.ts') && /multiple/i.test(e)), true);
    assert.equal(fs.readFileSync(path.join(dir, 'packages/feature/screens/src/features/tasks/content.ts'), 'utf8'), validBefore);
    assert.equal(fs.readFileSync(path.join(dir, 'packages/feature/screens/src/features/tasks/check.ts'), 'utf8'), badBefore);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('fails naming the file and writes nothing on unclassified file or unclassified call in a mixed file', () => {
  const validBefore = "import { useQuery } from '@tanstack/react-query';\nexport const a = () => useQuery({ queryKey: ['a'], queryFn: async () => 1 });\n";
  const unlistedBefore = "import { useQuery } from '@tanstack/react-query';\nexport const c = () => useQuery({ queryKey: ['perm'], queryFn: async () => true });\n";
  const mixedExtraBefore = [
    "import { useQuery } from '@tanstack/react-query';",
    'export function useMixed() {',
    "  const perm = useQuery({ queryKey: ['perm'], queryFn: async () => true });",
    "  const mystery = useQuery({ queryKey: ['mystery'], queryFn: async () => false });",
    '  return { perm, mystery };',
    '}',
    '',
  ].join('\n');
  const dir = makeFixture({
    'packages/feature/screens/src/features/tasks/content.ts': validBefore,
    'packages/feature/screens/src/features/tasks/unlisted-check.ts': unlistedBefore,
    'packages/feature/screens/src/features/tasks/mixed.ts': mixedExtraBefore,
  });

  try {
    const res = runSwap({ rootDir: dir, checkOnly: false, rules: TEST_RULES });
    assert.equal(res.ok, false);
    assert.equal(res.errors.some((e) => e.includes('packages/feature/screens/src/features/tasks/unlisted-check.ts') && /unclassified/i.test(e)), true);
    assert.equal(res.errors.some((e) => e.includes('packages/feature/screens/src/features/tasks/mixed.ts') && /unclassified/i.test(e)), true);
    assert.equal(fs.readFileSync(path.join(dir, 'packages/feature/screens/src/features/tasks/content.ts'), 'utf8'), validBefore);
    assert.equal(fs.readFileSync(path.join(dir, 'packages/feature/screens/src/features/tasks/unlisted-check.ts'), 'utf8'), unlistedBefore);
    assert.equal(fs.readFileSync(path.join(dir, 'packages/feature/screens/src/features/tasks/mixed.ts'), 'utf8'), mixedExtraBefore);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
