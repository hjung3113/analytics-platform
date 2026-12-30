import tsParser from '@typescript-eslint/parser';
import { ESLint } from 'eslint';
import type { Linter } from 'eslint';
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { OBJECT_ASSIGN_LEGACY_COUNTS, OBJECT_ASSIGN_SELECTOR } from './feature.js';
import {
  contracts,
  featureBridgePreset,
  featureScreensPreset,
  featureServerPreset,
  featureServerUntypedPreset,
  featureSharedPreset,
} from './index.js';
import noDirectQueryHook, { parseDirectQueryHookAllowlist } from './no-direct-query-hook.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..', '..');

const PACKAGES = {
  // Probes lint text under paths that do not exist; the typed block cannot open them (#1972). It is pinned on its own below.
  'apps/platform-api': { name: '@ap/platform-api', preset: featureServerUntypedPreset },
  'packages/feature/shared': { name: '@ap/feature-shared', preset: featureSharedPreset },
  'packages/feature/screens': { name: '@ap/feature-screens', preset: featureScreensPreset },
} as const;
type PackageDir = keyof typeof PACKAGES;

async function lint(dir: PackageDir, relFile: string, code: string, preset?: Linter.Config[]) {
  const cwd = path.join(REPO_ROOT, dir);
  const eslint = new ESLint({ cwd, overrideConfigFile: true, overrideConfig: preset ?? PACKAGES[dir].preset });
  const [result] = await eslint.lintText(code, { filePath: path.join(cwd, relFile) });
  return (result?.messages ?? []).map((message) => `${message.ruleId ?? 'parse'}`);
}

const SERVER = 'apps/platform-api' as const;
const SHARED = 'packages/feature/shared' as const;
const SCREENS = 'packages/feature/screens' as const;
// The feature UI primitives live in the screens package since #2211 (src/ui); the shared-policy tests below probe the same package directory.
const UI = SCREENS;

describe('save and read ownership', () => {
  it.each([
    'useMutation({ onSuccess: async () => { await client.invalidateQueries({}); } });',
    'useMutation({ onSuccess: () => client.refetchQueries({}) });',
    'useMutation({ onSuccess: () => Promise.all([client.invalidateQueries({})]) });',
  ])('detects a save coupled to a read: %s', async (code) => {
    expect(await lint(SCREENS, 'src/save-probe.ts', code)).toContain('ap/no-save-read-wait');
  });

  it.each([
    'useMutation({ onSuccess: (answer) => client.setQueryData(["row"], answer) });',
    'useMutation({ onMutate: () => client.setQueriesData({}, (previous) => previous) });',
  ])('detects a cache edit: %s', async (code) => {
    expect(await lint(SCREENS, 'src/save-probe.ts', code)).toContain('ap/no-screen-cache-write');
  });

  it('permits staling queries and an independent explicit reread', async () => {
    const rules = await lint(SCREENS, 'src/save-probe.ts', `
      useMutation({ onSuccess: () => { void client.invalidateQueries({}); } });
      export const retry = async () => { await client.refetchQueries({}); };
    `);
    expect(rules).not.toContain('ap/no-save-read-wait');
  });

  it('requires deleting spent exceptions', async () => {
    const rules = await lint(SCREENS, 'src/features/findings/hooks/useFindingStatusMutation.ts', 'export {};');
    expect(rules).toContain('ap/no-screen-cache-write');
  });
});

describe('feature full-source presets: correctness policy carried over from the Biome lint', () => {
  it.each([
    ['non-null assertion', 'export const f = (a?: string) => a!;\n', '@typescript-eslint/no-non-null-assertion'],
    ['unused import', "import { x } from './x';\nexport const y = 1;\n", '@typescript-eslint/no-unused-vars'],
    ['unused variable', 'export function f() {\n  const w = 1;\n  return 2;\n}\n', '@typescript-eslint/no-unused-vars'],
    ['unused parameter before a used one', 'export const f = (a: number, b: number) => b;\n', '@typescript-eslint/no-unused-vars'],
    ['unused caught error', 'export function f() {\n  try {\n    return 1;\n  } catch (e) {\n    return 2;\n  }\n}\n', '@typescript-eslint/no-unused-vars'],
    ['unused destructured array element', 'export const f = ([r, s]: number[]) => s;\n', '@typescript-eslint/no-unused-vars'],
    ['value import used only as a type', "import { Foo } from './foo';\nexport type T = Foo;\n", '@typescript-eslint/consistent-type-imports'],
    ['loose equality with a value', 'export const f = (a: number) => a == 1;\n', 'eqeqeq'],
    ['explicit any', 'export const f = (a: any) => a;\n', '@typescript-eslint/no-explicit-any'],
    ['var', 'export function f() {\n  var a = 1;\n  return a;\n}\n', 'no-var'],
    ['let never reassigned', 'export function f() {\n  let a = 1;\n  return a;\n}\n', 'prefer-const'],
    ['control character in a regex', 'export const r = /[\\x00-\\x1f]/;\n', 'no-control-regex'],
    ['delete of a named property', 'export function f(o: { a?: number }) {\n  delete o.a;\n}\n', 'no-restricted-syntax'],
    ['forEach with an inline callback', 'export const f = (a: number[]) => a.forEach((x) => x);\n', 'no-restricted-syntax'],
    ['map().flat()', 'export const f = (a: number[][]) => a.map((x) => x).flat();\n', 'no-restricted-syntax'],
    ['then property', 'export const f = { then: () => 1 };\n', 'unicorn/no-thenable'],
    ['focused describe', "declare const describe: any;\ndescribe.only('x', () => undefined);\n", 'no-restricted-syntax'],
    ['focused it', "declare const it: (n: string, f: () => void) => void & { only: unknown };\nit.only('x', () => undefined);\n", 'no-restricted-syntax'],
    ['focused test', "declare const test: { only: (n: string, f: () => void) => void };\ntest.only('x', () => undefined);\n", 'no-restricted-syntax'],
    ['focused table-driven it.only.each', "declare const it: any;\nit.only.each([1, 2])('x %i', () => undefined);\n", 'no-restricted-syntax'],
    ['focused describe.only.each', "declare const describe: any;\ndescribe.only.each([[1]])('x %i', () => undefined);\n", 'no-restricted-syntax'],
    ['focused concurrent variant', "declare const test: any;\ntest.concurrent.only('x', () => undefined);\n", 'no-restricted-syntax'],
    ['focused computed spelling', "declare const it: any;\nit['only']('x', () => undefined);\n", 'no-restricted-syntax'],
    ['object spread in a reduce callback', 'export const f = (a: string[]) => a.reduce((acc, k) => ({ ...acc, [k]: 1 }), {} as Record<string, number>);\n', 'no-restricted-syntax'],
    ['array spread returned from a reduce callback', 'export const f = (a: number[]) => a.reduce((acc: number[], n) => {\n  return [...acc, n];\n}, []);\n', 'no-restricted-syntax'],
    ['void outside a return type or generic argument', 'export const f = (a: void) => a;\n', '@typescript-eslint/no-invalid-void-type'],
    ['unreachable code', 'export function f() {\n  return 1;\n  const x = 2;\n  return x;\n}\n', 'no-unreachable'],
    ['const enum', 'export const enum E {\n  A,\n}\n', 'no-restricted-syntax'],
    ['instanceof Array', 'export const f = (a: unknown) => a instanceof Array;\n', 'no-restricted-syntax'],
    ['stale disable directive', '// eslint-disable-next-line no-var\nexport const a = 1;\n', 'parse'],
  ])('%s fails', async (_label, code, rule) => {
    for (const dir of [SERVER, SHARED, UI]) {
      const rules = await lint(dir, 'src/probe.ts', code);
      // Unused-directive reports carry no rule id; every other case names its rule.
      expect(rules.length, `${dir}: ${rules.join(',')}`).toBeGreaterThan(0);
      if (rule !== 'parse') expect(rules).toContain(rule);
    }
  });

  it.each([
    ['underscore-prefixed unused binding, parameter and caught error', 'export const f = (_a: number, b: number) => {\n  const _u = 1;\n  try {\n    return b;\n  } catch (_e) {\n    return 0;\n  }\n};\n'],
    ['null equality', 'export const f = (a?: number | null) => a == null;\n'],
    ['inline import() type annotation', "export const f = (a: import('./y').Z) => a;\n"],
    ['type import', "import type { Foo } from './foo';\nexport type T = Foo;\n"],
    ['rest sibling', 'export const f = ({ a, ...rest }: { a: number; b: number }) => rest;\n'],
    ['delete with a computed key', 'export function f(o: Record<string, number>, k: string) {\n  delete o[k];\n}\n'],
    ['delete of an environment variable', 'export function f() {\n  delete process.env.X;\n}\n'],
    ['forEach with a function reference or an index callback', 'declare const g: (x: number) => void;\nexport const f = (a: number[]) => {\n  a.forEach(g);\n  a.forEach((x, i) => g(x + i));\n};\n'],
    ['reasoned control-character exception', '// eslint-disable-next-line no-control-regex -- guard rejects control characters on purpose\nexport const r = /[\\x00-\\x1f]/;\n'],
    ['unfocused test calls', "declare const describe: { skip: (n: string, f: () => void) => void };\ndeclare const it: ((n: string, f: () => void) => void) & { each: (c: number[]) => (n: string, f: () => void) => void };\ndescribe.skip('x', () => undefined);\nit.each([1])('x %i', () => undefined);\nit('only', () => undefined);\n"],
    ['a property named only on something that is not a test runner', 'export const f = (o: { only: number }) => o.only;\n'],
    ['reduce that mutates a local accumulator', 'export const f = (a: string[]) => a.reduce((acc, k) => {\n  acc[k] = 1;\n  return acc;\n}, {} as Record<string, number>);\n'],
    ['spread outside a reduce callback', 'export const f = (a: number[], b: number[]) => [...a, ...b];\n'],
    ['void as a return type and as a generic argument', 'export const f = (): Promise<void> => Promise.resolve();\nexport const g = (): void => undefined;\n'],
    ['server code with no SDK/browser allowlist applied', "import { createServer } from 'node:http';\nexport const s = createServer;\n"],
  ])('%s passes', async (_label, code) => {
    for (const dir of [SERVER, SHARED, UI]) {
      expect(await lint(dir, 'src/probe.ts', code), dir).toEqual([]);
    }
  });

  it('does not apply the SDK allowlists: platform-api may import react, the contracts layer preset would not', async () => {
    const code = "import { useState } from 'react';\nexport const s = useState;\n";
    expect(await lint(SERVER, 'src/probe.ts', code)).toEqual([]);
    expect(await lint('packages/feature/shared', 'src/probe.ts', code, contracts)).not.toEqual([]);
  });
});

describe('feature full-source presets: generated output', () => {
  // The core boot test writes `apps/platform-api/build/core-boot-*/`, and a killed run leaves it there (#4466).
  it('skips a build folder and keeps linting a source file named build', async () => {
    for (const dir of [SERVER, SHARED, UI]) {
      const cwd = path.join(REPO_ROOT, dir);
      const eslint = new ESLint({ cwd, overrideConfigFile: true, overrideConfig: PACKAGES[dir].preset });
      expect(await eslint.isPathIgnored(path.join(cwd, 'build/core-boot-x/out/index.js')), dir).toBe(true);
      expect(await eslint.isPathIgnored(path.join(cwd, 'src/build.ts')), dir).toBe(false);
    }
  });
});

describe('server preset: type-aware no-floating-promises (#1972)', () => {
  // The project service opens only files on disk, so the probe text is linted under an existing source path.
  const code = 'export async function f(p: Promise<void>) {\n  p;\n  await p;\n}\n';

  it('reports an unawaited promise in server source', async () => {
    expect(await lint(SERVER, 'src/middleware/route-auth.ts', code, featureServerPreset)).toContain('@typescript-eslint/no-floating-promises');
  }, 300_000);

  it('leaves tests out of the typed block', async () => {
    expect(await lint(SERVER, 'src/middleware/__tests__/route-auth.test.ts', code, featureServerPreset)).not.toContain('@typescript-eslint/no-floating-promises');
  }, 300_000);
});

describe('feature full-source presets: checks the compiler no longer reports for files outside every tsc program', () => {
  // Paths no package `include` reaches: a package-level __tests__ folder, *.config.ts, vitest.setup.ts and plain JS.
  const OUTSIDE_TSC = [
    ['__tests__/probe.test.ts', UI],
    ['vitest.setup.ts', UI],
    ['vitest.config.ts', SERVER],
    ['drizzle.config.ts', SERVER],
  ] as const;

  it.each([
    ['duplicate object keys', 'export const o = { a: 1, a: 2 };\n', 'no-dupe-keys'],
    ['reassigned function', 'function g() {\n  return 1;\n}\ng = () => 2;\nexport { g };\n', 'no-func-assign'],
    ['reassigned class', 'class K {}\nK = class {};\nexport { K };\n', 'no-class-assign'],
    ['reassigned const', 'const c = 1;\nc = 2;\nexport { c };\n', 'no-const-assign'],
    ['negated left side of in', "export const f = (k: string, o: object) => !k in o;\n", 'no-unsafe-negation'],
    ['duplicate parameter', 'export function f(a: number, a: number) {\n  return a;\n}\n', 'no-dupe-args'],
    ['duplicate class member', 'export class K {\n  m() {\n    return 1;\n  }\n  m() {\n    return 2;\n  }\n}\n', '@typescript-eslint/no-dupe-class-members'],
    ['redeclared variable', 'var v = 1;\nvar v = 2;\nexport { v };\n', '@typescript-eslint/no-redeclare'],
    ['calling a global namespace', 'export const m = Math();\n', 'no-obj-calls'],
  ])('%s fails outside every tsc program', async (_label, code, rule) => {
    for (const [file, dir] of OUTSIDE_TSC) {
      expect(await lint(dir, file, code), `${dir}/${file}`).toContain(rule);
    }
  });

  it('keeps checking src files too, where the compiler reports the same mistake', async () => {
    for (const dir of [SERVER, SHARED, UI]) {
      expect(await lint(dir, 'src/probe.ts', 'export const o = { a: 1, a: 2 };\n')).toContain('no-dupe-keys');
    }
  });

  it('passes typed code the compatibility override exists for: overloads, declaration merging, type-only names', async () => {
    const code = [
      'export function f(a: string): string;',
      'export function f(a: number): number;',
      'export function f(a: string | number) {',
      '  return a;',
      '}',
      'export interface Shape {',
      '  w: number;',
      '}',
      'export namespace Shape {',
      '  export const unit: Shape = { w: 1 };',
      '}',
      'export class C {',
      '  m(a: string): string;',
      '  m(a: number): number;',
      '  m(a: string | number) {',
      '    return a;',
      '  }',
      '}',
      'export type Keys = keyof typeof Shape.unit | NodeJS.Timeout;',
      'export abstract class A {',
      '  abstract get x(): number;',
      '}',
      '',
    ].join('\n');
    for (const [file, dir] of OUTSIDE_TSC) {
      const rules = (await lint(dir, file, code)).filter((rule) => rule !== '@typescript-eslint/no-namespace');
      expect(rules, `${dir}/${file}`).toEqual([]);
    }
  });

  it('passes an ordinary tooling config file', async () => {
    const code = "import { defineConfig } from 'vitest/config';\n\nexport default defineConfig({ test: { include: ['**/*.test.ts'] } });\n";
    for (const [file, dir] of OUTSIDE_TSC) expect(await lint(dir, file, code), `${dir}/${file}`).toEqual([]);
  });

  it.each([
    ['an undeclared name', 'export default { name: missingBinding };\n', ['no-undef']],
    ['an undeclared name in a script', "process.stdout.write(typoBinding);\n", ['no-undef']],
  ])('plain JS: %s fails', async (_label, code, rules) => {
    for (const dir of [SERVER, SHARED, UI]) expect(await lint(dir, 'eslint.config.js', code), dir).toEqual(rules);
  });

  it('plain JS: Node globals and an ordinary config are accepted, TypeScript keeps no-undef off', async () => {
    const script = "import { readFileSync } from 'node:fs';\n\nconst home = process.env.HOME ?? '';\nprocess.stdout.write(`${Buffer.from(home)}${new URL('file:///x')}${String(readFileSync)}`);\nsetTimeout(() => undefined, 0);\n";
    for (const dir of [SERVER, SHARED, UI]) {
      expect(await lint(dir, 'scripts/probe.mjs', script), dir).toEqual([]);
      expect(await lint(dir, 'src/probe.ts', 'export type T = NodeJS.Timeout;\nexport const f = (x: JSX.Element | undefined) => x;\n'), dir).toEqual([]);
    }
  });
});

describe('feature full-source presets: misrefactored compound assignment (old Biome noMisrefactoredShorthandAssign)', () => {
  it.each([
    ['additive', 'export function f(count: number) {\n  count += count + 1;\n  return count;\n}\n'],
    ['multiplicative', 'export function f(n: number) {\n  n *= n * 2;\n  return n;\n}\n'],
  ])('%s duplicate of the target fails', async (_label, code) => {
    for (const dir of [SERVER, SHARED, UI]) {
      expect(await lint(dir, 'src/probe.ts', code), dir).toContain('unicorn/no-misrefactored-assignment');
    }
  });

  it('accepts a compound assignment that does not repeat its target', async () => {
    const code = 'export function f(start: number, step: number) {\n  let count = start;\n  count += step + 1;\n  count *= 2;\n  return count;\n}\n';
    for (const dir of [SERVER, SHARED, UI]) expect(await lint(dir, 'src/probe.ts', code), dir).toEqual([]);
  });
});

describe('feature UI preset: React, accessibility and design-system rules under ESLint 10', () => {
  const tsx = (body: string) =>
    `import React from 'react';\nexport const C = (p: { items: string[] }) => (\n  <section data-count={p.items.length}>${body}</section>\n);\nvoid React;\n`;

  it.each([
    ['list without key', tsx('<ul>{p.items.map((i) => <li>{i}</li>)}</ul>'), 'react/jsx-key'],
    ['array index as key', tsx('<ul>{p.items.map((i, n) => <li key={n}>{i}</li>)}</ul>'), 'react/no-array-index-key'],
    ['dangerouslySetInnerHTML', tsx('<div dangerouslySetInnerHTML={{ __html: p.items[0] ?? "" }} />'), 'react/no-danger'],
    ['children prop', tsx('<div children="x" />'), 'react/no-children-prop'],
    ['button without type', tsx('<button>x</button>'), 'react/button-has-type'],
    ['target blank without rel', tsx('<a href="https://x.test" target="_blank">x</a>'), 'react/jsx-no-target-blank'],
    ['image without alt', tsx('<img src="a.png" />'), 'jsx-a11y/alt-text'],
    ['autofocus', tsx('<input aria-label="x" autoFocus />'), 'jsx-a11y/no-autofocus'],
    ['click handler on a non-interactive element', tsx('<div onClick={() => undefined}>x</div>'), 'jsx-a11y/click-events-have-key-events'],
    ['positive tabindex', tsx('<div tabIndex={2}>x</div>'), 'jsx-a11y/tabindex-no-positive'],
  ])('%s fails', async (_label, code, rule) => {
    expect(await lint(UI, 'src/probe.tsx', code)).toContain(rule);
  });

  it.each([
    ['aria-hidden on a focusable element', tsx('<button type="button" aria-hidden="true">x</button>'), 'jsx-a11y/no-aria-hidden-on-focusable'],
    ['invalid lang value', tsx('<html lang="zz-invalid-xx" />'), 'jsx-a11y/lang'],
  ])('%s fails', async (_label, code, rule) => {
    expect(await lint(UI, 'src/probe.tsx', code)).toContain(rule);
  });

  it('keeps the React import convention without type-import changes and passes valid markup', async () => {
    const code = tsx('<ul>{p.items.map((i) => <li key={i}>{i}</li>)}</ul>');
    expect(await lint(UI, 'src/probe.tsx', code)).toEqual([]);
  });

  it('reports the Rules of Hooks and a raw color class', async () => {
    const hooks = "import { useState } from 'react';\nexport function useX(ok: boolean) {\n  if (ok) useState(0);\n}\n";
    expect(await lint(UI, 'src/probe.ts', hooks)).toContain('react-hooks/rules-of-hooks');
    const raw = tsx('<div className="bg-red-500">x</div>');
    expect(await lint(UI, 'src/probe.tsx', raw)).toContain('shadcn/no-raw-colors');
  });

  it('keeps `rich-editor` a known class, and does not check tests with the design rules', async () => {
    expect(await lint(UI, 'src/probe.tsx', tsx('<div className="rich-editor">x</div>'))).toEqual([]);
    expect(await lint(UI, 'src/__tests__/probe.test.tsx', tsx('<div className="bg-red-500">x</div>'))).toEqual([]);
  });

  it('keeps React and accessibility rules out of the server and shared presets', async () => {
    const code = tsx('<img src="a.png" />');
    expect(await lint(SERVER, 'src/probe.tsx', code)).not.toContain('jsx-a11y/alt-text');
    expect(await lint(SHARED, 'src/probe.tsx', code)).not.toContain('jsx-a11y/alt-text');
  });
});

describe('feature screens preset: the UI rules plus the restyled-component checks of the former Oxlint pass', () => {
  const button = (props: string) =>
    `import { Button } from '@ap/ui';\nexport const C = () => <Button ${props}>x</Button>;\n`;

  it('shares the correctness, React, accessibility and Hooks policy with the UI preset', async () => {
    const hooks = "import { useState } from 'react';\nexport function useX(ok: boolean) {\n  if (ok) useState(0);\n}\n";
    expect(await lint(SCREENS, 'src/probe.ts', hooks)).toContain('react-hooks/rules-of-hooks');
    expect(await lint(SCREENS, 'src/probe.ts', 'export const f = (a?: string) => a!;\n')).toContain('@typescript-eslint/no-non-null-assertion');
    expect(await lint(SCREENS, 'src/probe.tsx', '<img src="a.png" />;\n')).toContain('jsx-a11y/alt-text');
    expect(await lint(SCREENS, 'src/probe.tsx', '<div className="bg-red-500">x</div>;\n')).toContain('shadcn/no-raw-colors');
  });

  it('checks restyled components: screens add layout only, unlike the preset of the package that defines them', async () => {
    const restyled = button('className="text-xs"');
    expect(await lint(SCREENS, 'src/probe.tsx', restyled)).toContain('shadcn/no-restyle');
    expect(await lint(SCREENS, 'src/probe.tsx', button('className="mt-2"'))).toEqual([]);
    expect(await lint(SCREENS, 'src/ui/probe.tsx', restyled)).not.toContain('shadcn/no-restyle');
  });

  it('forbids the browser crypto.randomUUID() call, which is missing on plain HTTP, in sources and tests (#2017)', async () => {
    expect(await lint(SCREENS, 'src/probe.ts', 'export const k = () => crypto.randomUUID();\n')).toContain('ap/no-browser-random-uuid');
    expect(await lint(SCREENS, 'src/probe.ts', 'export const k = () => globalThis.crypto.randomUUID();\n')).toContain('ap/no-browser-random-uuid');
    expect(await lint(SCREENS, 'src/probe.ts', 'export const k = () => window.crypto.randomUUID();\n')).toContain('ap/no-browser-random-uuid');
    expect(await lint(SCREENS, 'src/__tests__/probe.test.ts', 'export const k = () => crypto.randomUUID();\n')).toContain('ap/no-browser-random-uuid');
    expect(await lint(SCREENS, 'src/ui/probe.ts', 'export const k = () => crypto.randomUUID();\n')).toContain('ap/no-browser-random-uuid');
  }, 60_000);

  it('asks the ui package whether nobody holds the focus, except in tests (#4971)', async () => {
    const direct = 'export const a = () => document.activeElement === document.body;\n';
    expect(await lint(SCREENS, 'src/probe.ts', direct)).toContain('ap/no-raw-focus-body');
    expect(await lint(SCREENS, 'src/__tests__/probe.test.ts', direct)).not.toContain('ap/no-raw-focus-body');
  }, 60_000);

  it('formats instants and numbers through the formatters, except the screens\' own formatter source and tests (#2181)', async () => {
    const direct = "export const a = new Intl.DateTimeFormat('ko-KR');\n";
    expect(await lint(SCREENS, 'src/probe.ts', direct)).toContain('ap/no-direct-locale-format');
    expect(await lint(SCREENS, 'src/probe.ts', 'export const a = (n: number) => n.toLocaleString();\n')).toContain('ap/no-direct-locale-format');
    expect(await lint(SHARED, 'src/probe.ts', direct)).toContain('ap/no-direct-locale-format');
    expect(await lint(SCREENS, 'src/lib/format/datetime.ts', direct)).not.toContain('ap/no-direct-locale-format');
    expect(await lint(SCREENS, 'src/__tests__/probe.test.ts', direct)).not.toContain('ap/no-direct-locale-format');
  }, 60_000);

  it('requires the IME Enter guard on a text field\'s Enter handler in screen sources, not in tests (#2217)', async () => {
    const field = "import { Input } from '@ap/ui';\nexport const A = ({ go }: { go: () => void }) => <Input onKeyDown={e => { if (e.key === 'Enter') go(); }} />;\n";
    expect(await lint(SCREENS, 'src/probe.tsx', field)).toContain('ap/ime-enter-guard');
    expect(await lint(SCREENS, 'src/__tests__/probe.test.tsx', field)).not.toContain('ap/ime-enter-guard');
    expect(await lint(SCREENS, 'src/ui/probe.tsx', field)).toContain('ap/ime-enter-guard');
  }, 60_000);

  it('lets a form carry the IME Enter guard onKeyDown, and still reports other handlers on a form (#2243)', async () => {
    const form = (attrs: string) => `export const A = ({ k }: { k: () => void }) => <form ${attrs}><input /></form>;\n`;
    const rule = 'jsx-a11y/no-noninteractive-element-interactions';
    expect(await lint(SCREENS, 'src/probe.tsx', form('onKeyDown={k}'))).not.toContain(rule);
    expect(await lint(SCREENS, 'src/ui/probe.tsx', form('onKeyDown={k}'))).not.toContain(rule);
    expect(await lint(SCREENS, 'src/probe.tsx', form('onClick={k}'))).toContain(rule);
    expect(await lint(SCREENS, 'src/probe.tsx', `export const A = ({ k }: { k: () => void }) => <section aria-label="x" onKeyDown={k} />;\n`)).toContain(rule);
  }, 60_000);

  it('allows safe randomUUID uses: feature detection, non-browser receivers, other properties (#2017)', async () => {
    expect(await lint(SCREENS, 'src/probe.ts', 'export const k = () => crypto.randomUUID === undefined;\n')).toEqual([]);
    expect(await lint(SCREENS, 'src/probe.ts', "export const k = () => typeof globalThis.crypto.randomUUID === 'function';\n")).toEqual([]);
    expect(await lint(SCREENS, 'src/probe.ts', 'const nodeCrypto = { randomUUID: () => "" };\nexport const k = () => nodeCrypto.randomUUID();\n')).toEqual([]);
    expect(await lint(SCREENS, 'src/probe.ts', 'export const k = () => crypto.getRandomValues(new Uint8Array(16));\n')).toEqual([]);
  }, 60_000);

  it('checks components imported from the feature UI (src/ui) as well', async () => {
    const code = "import { SeverityBadge } from '../ui';\nexport const C = () => <SeverityBadge className=\"text-xs\" />;\n";
    expect(await lint(SCREENS, 'src/probe.tsx', code)).toContain('shadcn/no-restyle');
  });

  it('does not check tests with the design rules, and keeps a reasoned exception working', async () => {
    expect(await lint(SCREENS, 'src/__tests__/probe.test.tsx', button('className="text-xs"'))).toEqual([]);
    const excepted = "import { Button } from '@ap/ui';\nexport const C = () => (\n  // eslint-disable-next-line shadcn/no-restyle -- probe\n  <Button className=\"text-xs\">x</Button>\n);\n";
    expect(await lint(SCREENS, 'src/probe.tsx', excepted)).toEqual([]);
  });
});

// The lint runs in a temporary copy of the package, never in the checkout: turbo runs the same package's vitest
// and typecheck at the same time, and `eslint .` reading vitest's transient `vitest.config.ts.timestamp-*.mjs`
// (or a sibling task seeing the probe file) made this test fail on a race (#1681). The copy keeps the package's own
// package.json (its real `lint` script) and eslint.config.js. The package sits at its repo-relative path inside the
// scratch tree and every other repo entry is a symlink, because the design-system lint reads components.json,
// the Tailwind theme CSS and tsconfig bases from elsewhere in the repo.
function copyPackage(dir: string, into: string): string {
  // Walk the package's path level by level (a package may sit two or three folders deep): each level symlinks every sibling
  // and creates the folder that leads to the package.
  const parts = dir.split('/');
  let realBase = REPO_ROOT;
  let scratchBase = into;
  parts.forEach((keep, level) => {
    for (const entry of readdirSync(realBase)) {
      if ((level === 0 && entry === '.git') || entry === keep) continue;
      symlinkSync(path.join(realBase, entry), path.join(scratchBase, entry));
    }
    if (level < parts.length - 1) {
      mkdirSync(path.join(scratchBase, keep));
      realBase = path.join(realBase, keep);
      scratchBase = path.join(scratchBase, keep);
    }
  });
  const source = path.join(REPO_ROOT, dir);
  const target = path.join(into, dir);
  cpSync(source, target, {
    recursive: true,
    filter: (entry) => {
      const name = path.basename(entry);
      return name !== 'node_modules' && !/\.timestamp-\d+-[\da-f]+\.mjs$/.test(name);
    },
  });
  symlinkSync(path.join(source, 'node_modules'), path.join(target, 'node_modules'), 'dir');
  return target;
}

// Async dispatch: sync child waiting blocks the vitest worker event loop and starves the birpc
// onTaskUpdate heartbeat (#771). Start errors, signal exits and a missing status reject, so
// they can never be mistaken for the expected lint failure.
function dispatchPackageLint(name: string, cwd: string): Promise<{ status: number; output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn('pnpm', ['--config.verify-deps-before-run=false', 'run', 'lint'], {
      cwd,
      env: { ...process.env, NODE_OPTIONS: '' },
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (status, signal) => {
      if (signal !== null) {
        reject(new Error(`pnpm lint of ${name} exited on signal ${signal}`));
        return;
      }
      if (status === null) {
        reject(new Error(`pnpm lint of ${name} exited without a status`));
        return;
      }
      resolve({ status, output: `${stdout}${stderr}` });
    });
  });
}

describe('package lint dispatch', () => {
  // Real `pnpm run lint` of each package (its own script and config, in a temporary copy) with a new invalid source file.
  it.each(Object.entries(PACKAGES))('%s lint fails on a new invalid source file and names it', async (dir, { name }) => {
    const scratch = mkdtempSync(path.join(tmpdir(), 'ap-lint-dispatch-'));
    let heartbeats = 0;
    // Zero-delay interval: fires once per event-loop turn, so it only ticks if the worker loop stays live
    // while the lint child runs (sync waiting starves the vitest birpc onTaskUpdate heartbeat — #771).
    const heartbeat = setInterval(() => { heartbeats += 1; }, 0);
    try {
      const copy = copyPackage(dir, scratch);
      const probe = path.join(copy, 'src', 'zz-lint-dispatch-probe.ts');
      expect(existsSync(probe)).toBe(false);
      writeFileSync(probe, 'export const f = (a?: string) => a!;\nexport const g = (a: number) => a == 1;\n');
      const { status, output } = await dispatchPackageLint(name, copy);
      expect(heartbeats, output).toBeGreaterThan(0);
      expect(status, output).not.toBe(0);
      expect(output).toContain('zz-lint-dispatch-probe.ts');
      expect(output).toContain('no-non-null-assertion');
    } finally {
      clearInterval(heartbeat);
      rmSync(scratch, { recursive: true, force: true });
    }
  // The platform-api row runs the type-aware lint (#1972): it builds the package's TS program, about 2.5x the untyped run.
  }, 600_000);
});

describe('feature screen request paths', () => {
  it.each([
    "apiClient('GET', `/items/${id}`)",
    "apiRequest('GET', `/items/${id}`, parser)",
    "apiHref(`/items/${id}`)",
    "apiClient.get(`/items/${id}`)",
    "apiClient.post(`/items/${id}`, {})",
    "apiRequest('GET', flag ? `/items/${id}` : '/items', parser)",
    "apiClient.get(flag ? `/items/${id}` : '/items')",
    "apiClient.post(flag ? '/items' : `/items/${id}`, {})",
    "apiClient.get(flag ? '/items/' + id : '/items')",
    "apiClient('GET', `/items/${id}` + '?' + params)",
    "apiRequest('GET', `/items/${id}?` + params, parser)",
    "apiClient.get(`/items/${id}` + '?' + new URLSearchParams({ id }))",
    "apiHref(`/items/${id}` + '?' + params)",
    "apiClient('GET', '/items/' + id)",
    "apiClient('GET', '/items/' + id + '?' + params)",
    "apiClient('GET', id + '?' + params)",
    "apiClient('GET', '/items?' + `a=${id}`)",
    "apiClient('GET', '/items?a=' + id)",
  ])('requires apiPath: %s', async (call) => {
    expect(await lint(SCREENS, 'src/features/probe.ts', `export const f = (id: string) => ${call};`)).toContain('ap/require-api-path');
  });

  it('requires apiPath for composed local path constants', async () => {
    expect(
      await lint(
        SCREENS,
        'src/features/probe.ts',
        "export const f = (id: string, params: URLSearchParams) => { const url = `/items/${id}` + '?' + params; return apiRequest('GET', url, parser); };",
      ),
    ).toContain('ap/require-api-path');
  });

  it.each([
    "apiClient('GET', apiPath`/items/${id}`)",
    "apiHref(apiPath`/items/${id}`)",
    "apiClient.get(flag ? apiPath`/items/${id}` : '/items')",
    "apiClient('GET', '/items?' + new URLSearchParams({ id }))",
    "apiRequest('GET', apiPath`/items/${id}` + '?' + params, parser)",
    "apiRequest('GET', '/items' + (flag ? '?' + new URLSearchParams({ id }) : ''), parser)",
    "apiRequest('GET', apiPath`/items/${id}` + (flag ? '?' + params : ''), parser)",
    "({ to: `/items/${id}` })",
  ])('allows validated paths and other strings: %s', async (call) => {
    expect(await lint(SCREENS, 'src/features/probe.ts', `export const f = (id: string) => ${call};`)).not.toContain('ap/require-api-path');
  });

  it('allows validated composed local path constants', async () => {
    expect(
      await lint(
        SCREENS,
        'src/features/probe.ts',
        "export const f = (id: string, flag: boolean, params: URLSearchParams) => { const url = apiPath`/items/${id}` + (flag ? '?' + params : ''); return apiRequest('GET', url, parser); };",
      ),
    ).not.toContain('ap/require-api-path');
  });

  it('keeps lib/api outside the rule', async () => {
    expect(await lint(SCREENS, 'src/lib/api/probe.ts', 'export const f = (id: string) => apiHref(`/items/${id}`);')).not.toContain('ap/require-api-path');
  });

  it('preserves existing correctness selectors', async () => {
    expect(await lint(SCREENS, 'src/features/probe.ts', 'export const enum E { A }')).toContain('no-restricted-syntax');
  });
});

describe('server preset: Object.assign ban (#4130)', () => {
  it.each([
    ['expression form', "export const f = (a: { x: string }) => Object.assign({ id: 'a' }, a);\n"],
    ['statement form', 'export function f(d: { id: string }) {\n  Object.assign(d, { legacyId: 1 });\n  return d;\n}\n'],
  ])('reports %s in server source', async (_label, code) => {
    expect(await lint(SERVER, 'src/modules/eqv/probe.ts', code)).toContain('no-restricted-syntax');
  });

  it('allows error decoration with new Error(...)', async () => {
    const code = "export function f(): never {\n  throw Object.assign(new Error('x'), { code: 'y' });\n}\n";
    expect(await lint(SERVER, 'src/modules/eqv/probe.ts', code)).toEqual([]);
  });

  it('allows object spread, tests, and test-support', async () => {
    const spread = "export const f = (a: { x: string }) => ({ id: 'a', ...a });\n";
    const stmt = 'export function f(d: { id: string }) {\n  Object.assign(d, { legacyId: 1 });\n  return d;\n}\n';
    expect(await lint(SERVER, 'src/modules/eqv/probe.ts', spread)).toEqual([]);
    expect(await lint(SERVER, 'src/modules/eqv/__tests__/probe.test.ts', stmt)).toEqual([]);
    expect(await lint(SERVER, 'src/probe.test.ts', stmt)).toEqual([]);
    expect(await lint(SERVER, 'src/test-support/probe.ts', stmt)).toEqual([]);
  });

  it('preserves base no-restricted-syntax selectors in server source', async () => {
    expect(await lint(SERVER, 'src/modules/eqv/probe.ts', 'export const enum E {\n  A,\n}\n')).toContain('no-restricted-syntax');
  });

  it('legacy exemption list may only shrink and drops files with zero remaining sites', async () => {
    const frozenCeiling: Record<string, number> = {
      'src/lib/job-log.ts': 1,
      'src/modules/menu-dispatch/replay-targets.ts': 1,
      'src/modules/platform-port/preferences.ts': 1,
      'src/modules/voc/cluster-suggestions/service.ts': 3,
    };
    const cwd = path.join(REPO_ROOT, SERVER);
    const eslint = new ESLint({
      cwd,
      overrideConfigFile: true,
      overrideConfig: [
        {
          files: ['src/**/*.ts'],
          languageOptions: { parser: tsParser, ecmaVersion: 'latest', sourceType: 'module' },
          linterOptions: { reportUnusedDisableDirectives: 'off' },
          rules: { 'no-restricted-syntax': ['error', { selector: OBJECT_ASSIGN_SELECTOR, message: 'legacy Object.assign site' }] },
        },
      ],
    });
    let total = 0;
    for (const [relFile, ceiling] of Object.entries(OBJECT_ASSIGN_LEGACY_COUNTS)) {
      const maxAllowed = frozenCeiling[relFile];
      expect(maxAllowed, `${relFile} is not in the frozen legacy set`).toBeDefined();
      if (maxAllowed === undefined) continue;
      expect(ceiling, `${relFile} ceiling increased`).toBeLessThanOrEqual(maxAllowed);
      const filePath = path.join(cwd, relFile);
      const [result] = await eslint.lintText(readFileSync(filePath, 'utf8'), { filePath });
      const reported = (result?.messages ?? []).filter((m) => m.ruleId === 'no-restricted-syntax').length;
      expect(reported, `${relFile} has zero sites left — remove it from OBJECT_ASSIGN_LEGACY_COUNTS`).toBeGreaterThan(0);
      expect(reported, `${relFile} has ${reported} Object.assign sites, ceiling is ${ceiling}`).toBeLessThanOrEqual(ceiling);
      total += reported;
    }
    expect(total).toBeLessThanOrEqual(6);
  });
});

describe('direct query hook import guard (#5016)', () => {
  async function lintBridge(relFile: string, code: string) {
    const cwd = path.join(REPO_ROOT, 'packages/feature/bridge');
    const eslint = new ESLint({ cwd, overrideConfigFile: true, overrideConfig: featureBridgePreset });
    const [result] = await eslint.lintText(code, { filePath: path.join(cwd, relFile) });
    return (result?.messages ?? []).map((message) => `${message.ruleId ?? 'parse'}`);
  }

  it.each([
    ['assignment', "const useRead = useRaw; export function useProbe() { useRead({ queryKey: ['a'] }); useRead({ queryKey: ['b'] }); }"],
    ['argument', 'const accept = (value: unknown) => value; export const expose = () => accept(useRaw);'],
    ['split re-export', 'export { useRaw as useRead };'],
  ])('rejects hook value transfer by %s in grandfathered files', async (_form, body) => {
    const code = `import { useQuery as useRaw } from '@tanstack/react-query';\n${body}\n`;
    expect(await lint(SCREENS, 'src/components/PermissionDeniedCard.tsx', code)).toContain('ap/no-direct-query-hook');
    expect(await lintBridge('src/nav-counts.tsx', code)).toContain('ap/no-direct-query-hook');
  });

  it.each(["'@tanstack/react-query'", '`@tanstack/react-query`'])(
    'rejects a dynamic import of %s regardless of the allowlist',
    async (source) => {
      const code = `export const load = () => import(${source});`;
      expect(await lint(SCREENS, 'src/features/tasks/probe.ts', code)).toContain('ap/no-direct-query-hook');
      expect(await lintBridge('src/probe.ts', code)).toContain('ap/no-direct-query-hook');
      expect(await lint(SCREENS, 'src/components/PermissionDeniedCard.tsx', code)).toContain('ap/no-direct-query-hook');
      expect(await lintBridge('src/nav-counts.tsx', code)).toContain('ap/no-direct-query-hook');
    },
  );

  it('enforces Rules of Hooks inside the drawing callback', async () => {
    const code = `import { ReadContent } from './ReadContent';
import { useCheckQuery } from './use-read';
export function Reader() {
  const read = useCheckQuery({ queryKey: ['a'], queryFn: async () => 'a' });
  return <ReadContent read={read}>{({ shown }) => {
    useCheckQuery({ queryKey: ['b', shown], queryFn: async () => 'b' });
    return <p>{shown}</p>;
  }}</ReadContent>;
}`;
    expect(await lint(SCREENS, 'src/lib/query/probe.tsx', code)).toContain('react-hooks/rules-of-hooks');
  });

  it.each([
    ['direct useQuery', "import { useQuery } from '@tanstack/react-query';\nexport const f = () => useQuery({ queryKey: ['a'] });\n"],
    ['direct useInfiniteQuery', "import { useInfiniteQuery } from '@tanstack/react-query';\nexport const f = () => useInfiniteQuery({ queryKey: ['a'] });\n"],
    ['direct useQueries', "import { useQueries } from '@tanstack/react-query';\nexport const f = () => useQueries({ queries: [] });\n"],
    ['direct usePrefetchQuery', "import { usePrefetchQuery } from '@tanstack/react-query';\nexport const f = () => usePrefetchQuery({ queryKey: ['a'] });\n"],
    ['direct usePrefetchInfiniteQuery', "import { usePrefetchInfiniteQuery } from '@tanstack/react-query';\nexport const f = () => usePrefetchInfiniteQuery({ queryKey: ['a'] });\n"],
    ['direct useSuspenseQuery', "import { useSuspenseQuery } from '@tanstack/react-query';\nexport const f = () => useSuspenseQuery({ queryKey: ['a'] });\n"],
    ['aliased useQuery', "import { useQuery as uq } from '@tanstack/react-query';\nexport const f = () => uq({ queryKey: ['a'] });\n"],
    ['namespace import', "import * as RQ from '@tanstack/react-query';\nexport const x = RQ.useQuery;\n"],
    ['namespace import even without read hook', "import * as RQ from '@tanstack/react-query';\nexport const x = RQ.useQueryClient;\n"],
    ['default import', "import RQ from '@tanstack/react-query';\nexport const x = RQ;\n"],
    ['named re-export', "export { useQuery } from '@tanstack/react-query';\n"],
    ['wildcard re-export', "export * from '@tanstack/react-query';\n"],
  ])('blocks %s in screens and bridge', async (_label, code) => {
    expect(await lint(SCREENS, 'src/features/tasks/probe.ts', code)).toContain('ap/no-direct-query-hook');
    expect(await lintBridge('src/probe.ts', code)).toContain('ap/no-direct-query-hook');
  });

  it('blocks a second read (and namespace/re-export) in an already allowlisted file, and fails if the file shrinks below its pinned count', async () => {
    const screensAllowlistPath = path.join(REPO_ROOT, SCREENS, 'src/lib/query/direct-query-hook-allowlist.txt');
    const screensEntries = parseDirectQueryHookAllowlist(readFileSync(screensAllowlistPath, 'utf8'), screensAllowlistPath);
    const listedScreensFile = [...screensEntries.entries()].find(([, count]) => count === 1)?.[0];
    expect(listedScreensFile).toBeDefined();

    const oneUse = "import { useQuery } from '@tanstack/react-query';\nexport const f = () => useQuery({ queryKey: ['a'] });\n";
    const aliasedUse = "import { useQuery as useRead } from '@tanstack/react-query';\nexport function useProbe() { return useRead({ queryKey: ['a'] }); }\n";
    const twoUses =
      "import { useQuery } from '@tanstack/react-query';\nexport const a = () => useQuery({ queryKey: ['a'] });\nexport const b = () => useQuery({ queryKey: ['b'] });\n";
    const zeroUses = 'export const x = 1;\n';
    const namespaceInListed = "import * as RQ from '@tanstack/react-query';\nexport const x = RQ.useQuery;\n";

    // Screens allowlisted count-1 file: 1 use passes, 2 uses fails, namespace fails
    expect(await lint(SCREENS, listedScreensFile as string, oneUse)).not.toContain('ap/no-direct-query-hook');
    expect(await lint(SCREENS, listedScreensFile as string, aliasedUse)).not.toContain('ap/no-direct-query-hook');
    expect(await lint(SCREENS, listedScreensFile as string, twoUses)).toContain('ap/no-direct-query-hook');
    expect(await lint(SCREENS, listedScreensFile as string, namespaceInListed)).toContain('ap/no-direct-query-hook');

    // Bridge allowlisted count-1 file (src/nav-counts.tsx): same exact-count contract
    expect(await lintBridge('src/nav-counts.tsx', oneUse)).not.toContain('ap/no-direct-query-hook');
    expect(await lintBridge('src/nav-counts.tsx', aliasedUse)).not.toContain('ap/no-direct-query-hook');
    expect(await lintBridge('src/nav-counts.tsx', twoUses)).toContain('ap/no-direct-query-hook');
    expect(await lintBridge('src/nav-counts.tsx', namespaceInListed)).toContain('ap/no-direct-query-hook');

    // Stale-check mode fails when a listed file drops below its pinned count
    const staleEslint = new ESLint({
      cwd: path.join(REPO_ROOT, 'packages/feature/bridge'),
      overrideConfigFile: true,
      overrideConfig: [
        {
          files: ['src/**/*.{ts,tsx}'],
          languageOptions: { parser: tsParser, ecmaVersion: 'latest', sourceType: 'module' },
          plugins: { ap: { rules: { 'no-direct-query-hook': noDirectQueryHook } } },
          rules: { 'ap/no-direct-query-hook': ['error', { allowlistFile: 'direct-query-hook-allowlist.txt', checkStale: true }] },
        },
      ],
    });
    const [staleRes] = await staleEslint.lintText(zeroUses, {
      filePath: path.join(REPO_ROOT, 'packages/feature/bridge/src/nav-counts.tsx'),
    });
    expect((staleRes?.messages ?? []).map((m) => m.ruleId)).toContain('ap/no-direct-query-hook');
  });

  it('allows type imports, useMutation, useQueryClient, use-read.ts, and test files', async () => {
    const safe = "import { type UseQueryResult, useMutation, useQueryClient } from '@tanstack/react-query';\nexport type R = UseQueryResult;\nexport const f = [useMutation, useQueryClient];\n";
    const direct = "import { useQuery } from '@tanstack/react-query';\nexport const f = () => useQuery({ queryKey: ['a'] });\n";
    expect(await lint(SCREENS, 'src/features/tasks/probe.ts', safe)).not.toContain('ap/no-direct-query-hook');
    expect(await lintBridge('src/probe.ts', safe)).not.toContain('ap/no-direct-query-hook');
    expect(await lint(SCREENS, 'src/lib/query/use-read.ts', direct)).not.toContain('ap/no-direct-query-hook');
    expect(await lint(SCREENS, 'src/features/tasks/__tests__/probe.test.ts', direct)).not.toContain('ap/no-direct-query-hook');
    expect(await lintBridge('src/__tests__/probe.test.ts', direct)).not.toContain('ap/no-direct-query-hook');
  });

  it('every entry in both direct-query-hook allowlists exists on disk and matches its exact use count (list may only shrink)', async () => {
    for (const [pkgDir, allowlistRel] of [
      ['packages/feature/screens', 'src/lib/query/direct-query-hook-allowlist.txt'],
      ['packages/feature/bridge', 'direct-query-hook-allowlist.txt'],
    ] as const) {
      const cwd = path.join(REPO_ROOT, pkgDir);
      const allowlistPath = path.join(cwd, allowlistRel);
      const entries = parseDirectQueryHookAllowlist(readFileSync(allowlistPath, 'utf8'), allowlistPath);
      const eslint = new ESLint({
        cwd,
        overrideConfigFile: true,
        overrideConfig: [
          {
            files: ['src/**/*.{ts,tsx}'],
            languageOptions: { parser: tsParser, ecmaVersion: 'latest', sourceType: 'module', parserOptions: { ecmaFeatures: { jsx: true } } },
            plugins: { ap: { rules: { 'no-direct-query-hook': noDirectQueryHook } } },
            rules: { 'ap/no-direct-query-hook': ['error', { allowlistFile: allowlistRel, checkStale: true }] },
          },
        ],
      });
      for (const relFile of entries.keys()) {
        const fullPath = path.join(cwd, relFile);
        expect(existsSync(fullPath), `stale allowlist entry: ${pkgDir}/${relFile}`).toBe(true);
        const [result] = await eslint.lintText(readFileSync(fullPath, 'utf8'), { filePath: fullPath });
        const errs = (result?.messages ?? []).filter((m) => m.ruleId === 'ap/no-direct-query-hook');
        expect(errs, `${pkgDir}/${relFile}: ${errs.map((e) => e.message).join('; ')}`).toEqual([]);
      }
    }
  });
});
