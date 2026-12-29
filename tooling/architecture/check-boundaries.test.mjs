// Focused test for the cross-module-repo-import rule in check-boundaries.mjs.
// Builds throwaway fixture trees laid out by the path map (ops/platform-api/paths.mjs), runs the checker against each
// tree through its explicit fixture entry point, and removes the tree afterwards.
// Run: node tooling/architecture/check-boundaries.test.mjs

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FEATURE_BACKEND,
  FEATURE_FRONTEND,
  FEATURE_OPS,
  FEATURE_SHARED,
  FEATURE_UI,
} from '../../ops/platform-api/paths.mjs';
import { checkBaselineGrowth } from './baseline.mjs';

const ARCH_DIR = 'tooling/architecture';
const SCRIPT = fileURLToPath(new URL('check-boundaries.mjs', import.meta.url));
const MODULES = join(FEATURE_BACKEND, 'src', 'modules');
const BASELINE = join(ARCH_DIR, 'check-boundaries.baseline.json');
const SURFACES = join(ARCH_DIR, 'check-boundaries.surfaces.json');
const baselineOf = (...pairs) => JSON.stringify({ total: pairs.length, pairs });
const surfacesOf = (...entries) =>
  JSON.stringify({
    surfaces: entries.map((entry) =>
      typeof entry === 'string'
        ? { target: entry, reason: `fixture surface ${entry}` }
        : { reason: `fixture surface ${entry.target}`, ...entry },
    ),
  });
const ZERO_SURFACES = ['voc/index', 'voc/authorization', 'voc/read-service'];

let failures = 0;

// The checker reads git history for the baseline growth check (#1675). Fixture trees without history must not
// inherit the runner's CI/push settings, so every case starts from this environment.
function fixtureEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  for (const key of ['CI', 'GITHUB_EVENT_NAME', 'FEATURE_LINT_BASE', 'FEATURE_PATHS_REPO_ROOT'])
    if (!(key in extra)) delete env[key];
  return env;
}

function fixtureArgs(root, ...flags) {
  return [
    '--input-type=module',
    '--eval',
    `import { checkFixture } from ${JSON.stringify(new URL('check-boundaries.mjs', import.meta.url).href)};
     process.exitCode = checkFixture(process.argv[1], process.argv.slice(2));`,
    '--',
    root,
    ...flags,
  ];
}

function copyProductionEntry(tmp, withoutDrizzleDriver) {
  const root = resolve(dirname(SCRIPT), '../..');
  for (const rel of [
    join(ARCH_DIR, 'check-boundaries.mjs'),
    join(ARCH_DIR, 'check-schema-ownership.mjs'),
    join(ARCH_DIR, 'baseline.mjs'),
    join(ARCH_DIR, 'owners.mjs'),
    join(FEATURE_OPS, 'paths.mjs'),
    'tooling/eslint/src/feature-packages.js',
    'tooling/eslint/src/prefix.js',
  ]) {
    const dest = join(tmp, rel);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(join(root, rel), dest);
  }
  symlinkSync(join(root, 'node_modules'), join(tmp, 'node_modules'));
  const dependencies = join(root, FEATURE_BACKEND, 'node_modules');
  const fixtureDependencies = join(tmp, FEATURE_BACKEND, 'node_modules');
  mkdirSync(dirname(fixtureDependencies), { recursive: true });
  if (withoutDrizzleDriver) {
    // Keep the real package exports and pg-core declarations, masking only the driver.
    mkdirSync(join(fixtureDependencies, 'drizzle-orm'), { recursive: true });
    for (const entry of readdirSync(dependencies)) {
      if (entry !== 'drizzle-orm')
        symlinkSync(join(dependencies, entry), join(fixtureDependencies, entry));
    }
    for (const entry of readdirSync(join(dependencies, 'drizzle-orm'))) {
      if (entry !== 'node-postgres')
        symlinkSync(
          join(dependencies, 'drizzle-orm', entry),
          join(fixtureDependencies, 'drizzle-orm', entry),
        );
    }
  } else {
    symlinkSync(dependencies, fixtureDependencies);
  }
  return join(tmp, ARCH_DIR, 'check-boundaries.mjs');
}

function runCase(
  name,
  files,
  expectExit0,
  expectOutput,
  { flag, production, withoutDrizzleDriver } = {},
) {
  const tmp = mkdtempSync(join(tmpdir(), 'boundary-test-'));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const dest = join(tmp, rel);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, content);
    }
    let stdout = '';
    let exit = 0;
    const flags = flag ? [flag] : [];
    const redirect = join(tmp, 'redirect');
    const args = production
      ? [copyProductionEntry(tmp, withoutDrizzleDriver), ...flags]
      : fixtureArgs(tmp, ...flags);
    if (production) mkdirSync(dirname(join(redirect, BASELINE)), { recursive: true });
    try {
      stdout = execFileSync('node', args, {
        encoding: 'utf8',
        env: fixtureEnv(production ? { FEATURE_PATHS_REPO_ROOT: redirect } : {}),
      });
    } catch (err) {
      exit = err.status ?? 1;
      stdout = `${err.stdout ?? ''}${err.stderr ?? ''}`;
    }
    if (flag && !expectExit0) {
      const path = join(tmp, BASELINE);
      if (files[BASELINE] !== undefined) {
        assert.equal(readFileSync(path, 'utf8'), files[BASELINE], 'baseline changed on disk');
      } else {
        assert.equal(existsSync(path), false, 'baseline was created');
      }
      if (production) {
        assert.equal(
          existsSync(join(redirect, BASELINE)),
          false,
          'redirected baseline was created',
        );
      }
    }
    if (expectExit0) {
      assert.equal(exit, 0, `${name}: expected exit 0, got ${exit}\n${stdout}`);
    } else {
      assert.equal(exit, 1, `${name}: expected exit 1, got ${exit}\n${stdout}`);
    }
    if (expectOutput) {
      const expected = Array.isArray(expectOutput) ? expectOutput : [expectOutput];
      const missing = expected.filter((fragment) => !stdout.includes(fragment));
      assert.deepEqual(missing, [], `${name}: output missing ${missing.join(', ')}\n${stdout}`);
    }
    process.stdout.write(`ok - ${name}\n`);
  } catch (err) {
    failures++;
    console.error(`not ok - ${name}\n${err.message}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const zero = {
  [join(MODULES, 'voc', 'index.ts')]: 'export const selectVocForUpdate = () => {};\n',
  [join(MODULES, 'voc', 'authorization.ts')]: 'export const canManage = () => true;\n',
  [join(MODULES, 'voc', 'read-service.ts')]: 'export type VocRow = {};\n',
  [SURFACES]: surfacesOf(...ZERO_SURFACES),
  [join(MODULES, 'findings', 'service.ts')]: [
    "import { selectVocForUpdate } from '../voc/index.js';",
    "import { canManage } from '../voc/authorization.js';",
    "import type { VocRow } from '../voc/read-service.js';",
    "import { findFindingById } from './repo.js';",
    "const s = await import('../voc/index.js');",
    "export { findFindingById } from './repo.js';",
  ].join('\n'),
  [join(MODULES, 'voc', 'jobs', 'purge.ts')]: [
    "import { insertVoc } from '../embedding/repo.js';",
    "import { selectVocForUpdate } from '../repo.js';",
  ].join('\n'),
};

runCase('zero-violation tree passes', zero, true, 'boundaries: OK');

runCase(
  'foreign repo.js at sibling depth fails',
  {
    ...zero,
    [join(MODULES, 'findings', 'record.ts')]: "import { lockTaskById } from '../tasks/repo.js';\n",
  },
  false,
  `${FEATURE_BACKEND}/src/modules/findings/record.ts:1`,
);

runCase(
  'foreign repo-read.js at nested depth fails',
  {
    ...zero,
    [join(MODULES, 'voc', 'jobs', 'purge.ts')]: [
      "import { findFindingById } from '../../findings/repo-read.js';",
    ].join('\n'),
  },
  false,
  `${FEATURE_BACKEND}/src/modules/voc/jobs/purge.ts:1`,
);

runCase(
  'foreign repositories/ file at sibling depth fails',
  {
    ...zero,
    [join(MODULES, 'findings', 'record.ts')]:
      "import { writeItem } from '../log-knowledge/repositories/item-write.js';\n",
  },
  false,
  `${FEATURE_BACKEND}/src/modules/findings/record.ts:1`,
);

runCase(
  'foreign repositories/ file at nested depth fails',
  {
    ...zero,
    [join(MODULES, 'voc', 'jobs', 'purge.ts')]:
      "import { readItem } from '../../log-knowledge/repositories/item-read.js';\n",
  },
  false,
  `${FEATURE_BACKEND}/src/modules/voc/jobs/purge.ts:1`,
);

runCase(
  'same-module repositories/ import passes',
  {
    ...zero,
    [join(MODULES, 'log-knowledge', 'service.ts')]:
      "import { writeItem } from './repositories/item-write.js';\n",
  },
  true,
  'boundaries: OK',
);

runCase(
  'seeded forbidden import identifies file and line',
  {
    ...zero,
    [join(MODULES, 'surveys', 'results.ts')]: [
      "import { ok } from './helpers.js';",
      "import { resolveVocEndpoint } from '../entity-links/repo.js';",
    ].join('\n'),
  },
  false,
  `${FEATURE_BACKEND}/src/modules/surveys/results.ts:2`,
);

runCase(
  'same-module repo, authorization/read-service imports, and comment pass',
  {
    ...zero,
    [join(MODULES, 'findings', 'authorization.ts')]:
      'export const checkFindingManage = () => {};\n',
    [SURFACES]: surfacesOf(...ZERO_SURFACES, 'findings/authorization'),
    [join(MODULES, 'dashboard', 'service.ts')]: [
      "import { checkFindingManage } from '../findings/authorization.js';",
      "import type { VocRow } from '../voc/read-service.js';",
      "// import { evil } from '../findings/repo.js';",
      'const notImport = "import { evil } from \'../findings/repo.js\'";',
    ].join('\n'),
  },
  true,
  'boundaries: OK',
);

runCase(
  'import-type expressions referencing foreign repo files fail',
  {
    ...zero,
    [join(MODULES, 'surveys', 'results.ts')]: [
      "import { ok } from './helpers.js';",
      "type Row = import('../findings/repo.js').FindingRow;",
      "type Mod = typeof import('../tasks/repo-read.js');",
    ].join('\n'),
  },
  false,
  [
    `${FEATURE_BACKEND}/src/modules/surveys/results.ts:2`,
    `${FEATURE_BACKEND}/src/modules/surveys/results.ts:3`,
  ],
);

runCase(
  'dynamic import with options argument targeting foreign repo fails',
  {
    ...zero,
    [join(MODULES, 'surveys', 'results.ts')]: [
      "import { ok } from './helpers.js';",
      "const mod = await import('../tasks/repo.js', { with: { type: 'json' } });",
    ].join('\n'),
  },
  false,
  `${FEATURE_BACKEND}/src/modules/surveys/results.ts:2`,
);

runCase(
  'rule 8 rejects VOC hook imports through the feature alias',
  {
    ...zero,
    [join(FEATURE_FRONTEND, 'src', 'features', 'findings', 'x.ts')]:
      "import { useThing } from '@/features/voc/hooks/useThing';\n",
  },
  false,
  `${FEATURE_FRONTEND}/src/features/findings/x.ts:1`,
);

runCase(
  'rule 8 rejects relative VOC lib imports from src/lib',
  {
    ...zero,
    [join(FEATURE_FRONTEND, 'src', 'lib', 'x.ts')]:
      "import { helper } from '../features/voc/lib/helper';\n",
  },
  false,
  `${FEATURE_FRONTEND}/src/lib/x.ts:1`,
);

runCase(
  'rule 8 treats voc-cluster as a non-VOC feature',
  {
    ...zero,
    [join(FEATURE_FRONTEND, 'src', 'features', 'voc-cluster', 'x.ts')]:
      "import { useThing } from '@/features/voc/hooks/useThing';\n",
  },
  false,
  `${FEATURE_FRONTEND}/src/features/voc-cluster/x.ts:1`,
);

runCase(
  'rule 8 excludes frontend tests and allows VOC feature internals',
  {
    ...zero,
    [join(FEATURE_FRONTEND, 'src', 'features', 'findings', '__tests__', 'x.test.ts')]:
      "import { useThing } from '@/features/voc/hooks/useThing';\n",
    [join(FEATURE_FRONTEND, 'src', 'features', 'voc', 'components', 'x.tsx')]:
      "import { helper } from '@/features/voc/lib/helper';\n",
  },
  true,
  'boundaries: OK',
);

runCase(
  'rule 9 rejects foreign imports of VOC seed helpers',
  {
    ...zero,
    [join(MODULES, 'voc-clusters', '__tests__', 'a.test.ts')]:
      "import { seed } from '../../voc/__tests__/_seed-helpers.js';\n",
  },
  false,
  `${FEATURE_BACKEND}/src/modules/voc-clusters/__tests__/a.test.ts:1`,
);

runCase(
  'rule 9 rejects any cross-module seed-helper import (#574)',
  {
    ...zero,
    [join(MODULES, 'tasks', '__tests__', 'a.test.ts')]:
      "import { seed } from '../../findings/__tests__/_seed-helpers.js';\n",
  },
  false,
  `${FEATURE_BACKEND}/src/modules/tasks/__tests__/a.test.ts:1`,
);

runCase(
  'rule 9 allows same-module VOC jobs seed-helper imports',
  {
    ...zero,
    [join(MODULES, 'voc', 'jobs', '__tests__', 'a.test.ts')]:
      "import { seed } from '../../__tests__/_seed-helpers.js';\n",
  },
  true,
  'boundaries: OK',
);

const ownerTableSql = {
  ...zero,
  [join(MODULES, 'managed-systems', 'repo.ts')]:
    'const result = await tx.execute(sql`select * from core.managed_systems`);\n',
  [join(MODULES, 'analytics-areas', 'repo.ts')]:
    'const result = await tx.execute(sql`select * from core.analytics_areas`);\n',
  [join(MODULES, 'tasks', '__tests__', 'fixture.integration.test.ts')]:
    'const result = await tx.execute(sql`select * from core.managed_systems`);\n',
};

runCase(
  'rule 10 allows owner-table SQL in owner modules and skips tests',
  ownerTableSql,
  true,
  'boundaries: OK',
);

runCase(
  'rule 10 rejects Core owner-table imports outside owner modules and in test-support',
  {
    ...zero,
    [join(MODULES, 'findings', 'creation.ts')]:
      "import { managedSystems as coreManagedSystems } from '../../db/schema/core.js';\n",
    [join(FEATURE_BACKEND, 'src', 'test-support', 'seed.ts')]:
      "import { analyticsAreas } from '../db/schema/core';\n",
  },
  false,
  [
    `${FEATURE_BACKEND}/src/modules/findings/creation.ts:1`,
    `${FEATURE_BACKEND}/src/test-support/seed.ts:1`,
  ],
);

runCase(
  'rule 10 allows Core owner-table imports in owner modules and skips tests',
  {
    ...zero,
    [join(MODULES, 'analytics-areas', 'schema-import.ts')]:
      "import { analyticsAreas } from '../../db/schema/core.js';\n",
    [join(MODULES, 'tasks', '__tests__', 'fixture.test.ts')]:
      "import { managedSystems } from '../../../db/schema/core.js';\n",
  },
  true,
  'boundaries: OK',
);

runCase(
  'rule 10 rejects raw Core owner-table SQL outside the owner modules',
  {
    ...ownerTableSql,
    [join(MODULES, 'findings', 'creation.ts')]:
      'const result = await tx.execute(sql`select * from core.analytics_areas`);\n',
    [join(MODULES, 'tasks', 'service.ts')]: [
      'const rows = await tx.execute(sql`select * from core.managed_systems`);',
      'await tx.execute(sql`update core.managed_systems set archived_at = now()`);',
    ].join('\n'),
  },
  false,
  [
    `${FEATURE_BACKEND}/src/modules/findings/creation.ts:1`,
    `${FEATURE_BACKEND}/src/modules/tasks/service.ts:1`,
    `${FEATURE_BACKEND}/src/modules/tasks/service.ts:2`,
  ],
);

runCase(
  'rule 10 rejects comma joins and USING references to Core owner tables',
  {
    ...zero,
    [join(MODULES, 'tasks', 'comma-join.ts')]:
      'const rows = await tx.execute(sql`select * from voc.vocs v, core.managed_systems ms`);\n',
    [join(MODULES, 'tasks', 'using.ts')]:
      'await tx.execute(sql`delete from voc.vocs using core.analytics_areas`);\n',
  },
  false,
  [
    `${FEATURE_BACKEND}/src/modules/tasks/comma-join.ts:1`,
    `${FEATURE_BACKEND}/src/modules/tasks/using.ts:1`,
  ],
);

runCase(
  'rule 11 allows @ap/ui in source and other @ap/* packages in tests only',
  {
    ...zero,
    [join(FEATURE_UI, 'index.ts')]:
      "export { Button } from '@ap/ui';\nimport '@ap/ui/styles.css';\n",
    [join(MODULES, 'platform-port', '__tests__', 'conformance.test.ts')]: [
      "import { describeServerConformance } from '@ap/server-conformance';",
      "import { bootstrapHttpAdapter } from '@ap/http-adapter';",
    ].join('\n'),
    [join(FEATURE_BACKEND, 'src', 'test-support', 'vocab.ts')]:
      "import type { Permission } from '@ap/contracts';\n",
    [join(FEATURE_FRONTEND, 'tests', 'visual', 'probe.ts')]:
      "import { PERMISSIONS } from '@ap/contracts';\n",
  },
  true,
  'boundaries: OK',
);

runCase(
  'rule 11 rejects a non-ui platform package imported from source',
  {
    ...zero,
    [join(MODULES, 'platform-port', 'permissions.ts')]:
      "import { PERMISSIONS } from '@ap/contracts';\n",
    [join(FEATURE_FRONTEND, 'src', 'lib', 'shell.ts')]: "export * from '@ap/shell';\n",
    [join(FEATURE_SHARED, 'src', 'kernel.ts')]: "const k = await import('@ap/kernel');\n",
  },
  false,
  [
    `${FEATURE_BACKEND}/src/modules/platform-port/permissions.ts:1`,
    `${FEATURE_FRONTEND}/src/lib/shell.ts:1`,
    `${FEATURE_SHARED}/src/kernel.ts:1`,
  ],
);

// #4478: the shared package may name contract types, in the forms the build erases whole.
runCase(
  'rule 11 allows feature/shared type-only imports and re-exports from @ap/contracts',
  {
    ...zero,
    [join(FEATURE_SHARED, 'src', 'row-reference.ts')]: [
      "import type { RowReference } from '@ap/contracts';",
      "export type { RowReferenceRead } from '@ap/contracts';",
      "export type Rows = import('@ap/contracts').RowReference[];",
    ].join('\n'),
  },
  true,
  'boundaries: OK',
);

runCase(
  'rule 11 rejects every other @ap/contracts form and any other SDK type in feature/shared',
  {
    ...zero,
    [join(FEATURE_SHARED, 'src', 'probe.ts')]: [
      "import { ROW_REFERENCE_LIMITS } from '@ap/contracts';",
      "export { ROW_REFERENCE_LIMITS as LIMITS } from '@ap/contracts';",
      "export * from '@ap/contracts';",
      "const lazy = import('@ap/contracts');",
      // verbatimModuleSyntax keeps these two as `import {}` / `export {}`, which load the module.
      "import { type RowReference } from '@ap/contracts';",
      "export { type RowReferenceRead } from '@ap/contracts';",
      "import type { Vocab } from '@ap/contracts/build';",
      "import type { Registry } from '@ap/kernel';",
      "import type { Wire } from '@ap/contract-schemas';",
    ].join('\n'),
  },
  false,
  [1, 2, 3, 4, 5, 6, 7, 8, 9].map((line) => `${FEATURE_SHARED}/src/probe.ts:${line}:`),
);

runCase(
  'rule 11 keeps the contract type exception to feature/shared',
  {
    ...zero,
    [join(FEATURE_BACKEND, 'src', 'probe.ts')]: "import type { Text } from '@ap/contracts';\n",
    [join(FEATURE_FRONTEND, 'src', 'probe.ts')]: "import type { Text } from '@ap/contracts';\n",
  },
  false,
  [`${FEATURE_BACKEND}/src/probe.ts:1`, `${FEATURE_FRONTEND}/src/probe.ts:1`],
);

runCase(
  'rule 11 allows @ap/ui as a runtime dependency and other @ap/* packages as devDependencies',
  {
    ...zero,
    [join(FEATURE_FRONTEND, 'package.json')]: JSON.stringify({
      dependencies: {
        '@ap/ui': 'git+https://example.test/sdk.git#sdk-v0.5.0',
        react: '19.0.0',
      },
    }),
    [join(FEATURE_BACKEND, 'package.json')]: JSON.stringify({
      dependencies: { fastify: '5.2.0' },
      devDependencies: {
        '@ap/contracts': 'link:../../../../packages/sdk/contracts',
        '@ap/http-adapter': 'link:../../../../packages/host/http-adapter',
        '@ap/server-conformance': 'link:../../../../packages/host/server-conformance',
      },
    }),
    [join(FEATURE_SHARED, 'package.json')]: JSON.stringify({
      name: '@ap/feature-shared',
    }),
  },
  true,
  'boundaries: OK',
);

runCase(
  'rule 11 rejects a non-ui platform package under runtime dependencies',
  {
    ...zero,
    [join(FEATURE_BACKEND, 'package.json')]: JSON.stringify({
      dependencies: {
        '@ap/contracts': 'link:../../../../packages/sdk/contracts',
      },
    }),
    [join(FEATURE_SHARED, 'package.json')]: JSON.stringify({
      dependencies: { '@ap/ui': '0.5.0', '@ap/kernel': '0.5.0' },
    }),
  },
  false,
  [
    `${FEATURE_BACKEND}/package.json: dependencies may list only @ap/ui from the platform; @ap/contracts`,
    `${FEATURE_SHARED}/package.json: dependencies may list only @ap/ui from the platform; @ap/kernel`,
  ],
);

runCase(
  'rule 11 also reads the feature tool package manifest and peer/optional dependencies',
  {
    ...zero,
    [join(FEATURE_OPS, 'package.json')]: JSON.stringify({
      dependencies: { '@ap/kernel': 'workspace:*' },
    }),
    [join(FEATURE_FRONTEND, 'package.json')]: JSON.stringify({
      peerDependencies: { react: '^19.0.0', '@ap/contracts': 'workspace:*' },
      optionalDependencies: { '@ap/http-adapter': 'workspace:*' },
    }),
  },
  false,
  [
    `${FEATURE_OPS}/package.json: dependencies may list only @ap/ui from the platform; @ap/kernel`,
    `${FEATURE_FRONTEND}/package.json: peerDependencies may list only @ap/ui from the platform; @ap/contracts`,
    `${FEATURE_FRONTEND}/package.json: optionalDependencies may list only @ap/ui from the platform; @ap/http-adapter`,
  ],
);

runCase(
  'frontend importing the sibling backend app fails',
  {
    ...zero,
    [join(FEATURE_FRONTEND, 'src', 'probe.ts')]:
      "import x from '../../../../apps/platform-api/src/server.js';\n",
  },
  false,
  [`${FEATURE_FRONTEND}/src/probe.ts:`, 'must not import apps/platform-api'],
);

runCase(
  'backend importing the sibling frontend app fails',
  {
    ...zero,
    [join(FEATURE_BACKEND, 'src', 'probe.ts')]:
      "import x from '../../../../packages/feature/screens/src/main.js';\n",
  },
  false,
  [`${FEATURE_BACKEND}/src/probe.ts:`, 'packages/feature/screens'],
);

// ADR-0097 partially supersedes rule 11 only for the core server.
runCase(
  'server contract-schemas runtime is permitted',
  {
    [join(FEATURE_BACKEND, 'src/port.ts')]:
      "import { x } from '@ap/contract-schemas'; const y = require('@ap/contract-schemas/wire');",
    [join(FEATURE_BACKEND, 'package.json')]: JSON.stringify({
      dependencies: {
        '@ap/contract-schemas': 'workspace:*',
        '@ap/feature-shared': 'workspace:*',
      },
    }),
  },
  true,
  'boundaries: OK',
);
for (const scope of [FEATURE_FRONTEND, FEATURE_SHARED, FEATURE_OPS]) {
  runCase(
    `${scope} cannot import server schemas`,
    {
      [join(scope, 'src/port.ts')]: "const x = require('@ap/contract-schemas');",
      [join(scope, 'package.json')]: JSON.stringify({
        optionalDependencies: { '@ap/contract-schemas': 'workspace:*' },
      }),
    },
    false,
    [
      `${scope}/src/port.ts:1`,
      `${scope}/package.json: optionalDependencies may list only @ap/ui from the platform; @ap/contract-schemas belongs in devDependencies`,
    ],
  );
}
for (const source of ['@ap/feature-shared', '@ap/feature-shared/wire']) {
  runCase(
    `own package ${source} allowed`,
    {
      [join(FEATURE_BACKEND, 'src/port.ts')]: `import { x } from '${source}';`,
    },
    true,
    'boundaries: OK',
  );
}
runCase(
  'near neighbor is not an own package',
  {
    [join(FEATURE_BACKEND, 'src/port.ts')]: "import { x } from '@ap/feature-shared-extra';",
  },
  false,
  `${FEATURE_BACKEND}/src/port.ts:1`,
);
runCase(
  'require cannot bypass runtime SDK ban',
  {
    [join(FEATURE_BACKEND, 'src/port.ts')]: "const x = require('@ap/kernel');",
  },
  false,
  `${FEATURE_BACKEND}/src/port.ts:1`,
);

// Lint-only exception (#1102): exact package-root eslint.config.js may import exactly @ap/eslint-config.
const LINT_PRESET = "export { featureServerPreset as default } from '@ap/eslint-config';\n";
runCase(
  'lint exception allows the exact root eslint.config.js of the migrated packages',
  {
    ...zero,
    [join(FEATURE_BACKEND, 'eslint.config.js')]: LINT_PRESET,
    [join(FEATURE_SHARED, 'eslint.config.js')]:
      "import { featureSharedPreset } from '@ap/eslint-config';\nexport default featureSharedPreset;\n",
    [join(FEATURE_FRONTEND, 'eslint.config.js')]:
      "export { featureScreensPreset as default } from '@ap/eslint-config';\n",
  },
  true,
  'boundaries: OK',
);
runCase(
  'lint exception does not reach runtime files, nested lookalikes or other package roots',
  {
    ...zero,
    [join(FEATURE_BACKEND, 'src', 'eslint.config.js')]: LINT_PRESET,
    [join(FEATURE_FRONTEND, 'src', 'nested', 'eslint.config.js')]: LINT_PRESET,
    [join(FEATURE_BACKEND, 'src', 'lint.ts')]:
      "import { featureServerPreset } from '@ap/eslint-config';\n",
    [join(FEATURE_OPS, 'eslint.config.js')]: LINT_PRESET,
    [join(FEATURE_FRONTEND, 'src', 'eslint.config.js')]: LINT_PRESET,
    [join(FEATURE_FRONTEND, 'src', 'lint.ts')]:
      "import { featureScreensPreset } from '@ap/eslint-config';\n",
    [join(FEATURE_SHARED, 'eslint.config.ts')]: LINT_PRESET,
  },
  false,
  [
    `${FEATURE_BACKEND}/src/eslint.config.js:1`,
    `${FEATURE_FRONTEND}/src/nested/eslint.config.js:1`,
    `${FEATURE_BACKEND}/src/lint.ts:1`,
    `${FEATURE_OPS}/eslint.config.js:1`,
    `${FEATURE_FRONTEND}/src/eslint.config.js:1`,
    `${FEATURE_FRONTEND}/src/lint.ts:1`,
    `${FEATURE_SHARED}/eslint.config.ts:1`,
  ],
);
runCase(
  'lint exception names one package: subpaths and other @ap/* stay denied in the config file',
  {
    ...zero,
    [join(FEATURE_BACKEND, 'eslint.config.js')]: "export * from '@ap/eslint-config/feature';\n",
    [join(FEATURE_SHARED, 'eslint.config.js')]:
      "import { PERMISSIONS } from '@ap/contracts';\nconst k = await import('@ap/kernel');\n",
    [join(FEATURE_FRONTEND, 'eslint.config.js')]:
      "export { featureScreensPreset } from '@ap/eslint-config/feature';\nimport '@ap/kernel';\n",
  },
  false,
  [
    `${FEATURE_FRONTEND}/eslint.config.js:1`,
    `${FEATURE_FRONTEND}/eslint.config.js:2`,
    `${FEATURE_BACKEND}/eslint.config.js:1`,
    `${FEATURE_SHARED}/eslint.config.js:1`,
    `${FEATURE_SHARED}/eslint.config.js:2`,
  ],
);

// Rule 12: approved cross-module surfaces and the shrink-only baseline.
const OFF = `${MODULES}/tasks/service.ts -> findings/record`;

runCase(
  'rule 12 fails a new off-surface import that is not in the baseline',
  {
    ...zero,
    [join(MODULES, 'tasks', 'service.ts')]: "import { x } from '../findings/record.js';\n",
  },
  false,
  [`${MODULES}/tasks/service.ts:1`, 'not an approved surface'],
);

runCase(
  'rule 12 passes an off-surface pair frozen in the baseline',
  {
    ...zero,
    [join(MODULES, 'tasks', 'service.ts')]: "import { x } from '../findings/record.js';\n",
    [BASELINE]: baselineOf(OFF),
  },
  true,
  'boundaries: OK',
);

runCase(
  'rule 12 fails a new pair in a file that already has a baseline pair',
  {
    ...zero,
    [join(MODULES, 'tasks', 'service.ts')]:
      "import { x } from '../findings/record.js';\nimport { y } from '../surveys/results.js';\n",
    [BASELINE]: baselineOf(OFF),
  },
  false,
  [`${MODULES}/tasks/service.ts:2`],
);

runCase(
  'rule 12 fails a stale baseline pair and says to delete it',
  {
    ...zero,
    [join(MODULES, 'findings', 'index.ts')]: 'export const x = 1;\n',
    [SURFACES]: surfacesOf(...ZERO_SURFACES, 'findings/index'),
    [join(MODULES, 'tasks', 'service.ts')]: "import { x } from '../findings/index.js';\n",
    [BASELINE]: baselineOf(OFF),
  },
  false,
  ['baseline pair no longer exists', OFF, 'delete the line'],
);

runCase(
  'rule 12 allows every listed surface, its bare module directory and same-module imports',
  {
    ...zero,
    [join(MODULES, 'findings', 'index.ts')]: 'export const a = 1; export const b = 2;\n',
    [join(MODULES, 'core', 'audit', 'audit-service.ts')]: 'export const k = 1;\n',
    [join(MODULES, 'menu-dispatch', 'types.ts')]: 'export type l = {};\n',
    [join(MODULES, 'dashboard', 'recorder.ts')]: 'export type r = {};\n',
    [SURFACES]: surfacesOf(
      ...ZERO_SURFACES,
      'findings/index',
      'core/audit/audit-service',
      'menu-dispatch/types',
      { target: 'dashboard/recorder', typeOnly: true },
    ),
    [join(MODULES, 'tasks', 'service.ts')]: [
      "import { a } from '../findings/index.js';",
      "import { b } from '../findings';",
      "import { h } from './inner/thing.js';",
      "import { k } from '../core/audit/audit-service.js';",
      "import type { l } from '../menu-dispatch/types.js';",
      "import type { r } from '../dashboard/recorder.js';",
    ].join('\n'),
  },
  true,
  'boundaries: OK',
);

runCase(
  'rule 12 keeps the menu-dispatch receipt validator off the approved surface',
  {
    ...zero,
    [join(MODULES, 'tasks', 'service.ts')]:
      "import { receiptProblems } from '../menu-dispatch/receipt-path-validation.js';\n",
  },
  false,
  [`${MODULES}/tasks/service.ts:1`],
);

runCase(
  'rule 12 catches re-export, dynamic import and import-type forms, and skips tests',
  {
    ...zero,
    [join(MODULES, 'tasks', 'a.ts')]: "export { x } from '../findings/record.js';\n",
    [join(MODULES, 'tasks', 'b.ts')]: "const m = await import('../findings/record.js');\n",
    [join(MODULES, 'tasks', 'c.ts')]: "type T = import('../findings/record.js').X;\n",
    [join(MODULES, 'tasks', 'd.ts')]: "import { x } from '../findings/nested/read-service.js';\n",
    [join(MODULES, 'tasks', '__tests__', 'e.test.ts')]:
      "import { x } from '../../findings/record.js';\n",
  },
  false,
  [
    `${MODULES}/tasks/a.ts:1`,
    `${MODULES}/tasks/b.ts:1`,
    `${MODULES}/tasks/c.ts:1`,
    `${MODULES}/tasks/d.ts:1`,
  ],
);

runCase(
  'rule 12 keeps .mjs and .js targets as different baseline pairs',
  {
    ...zero,
    [join(MODULES, 'tasks', 'service.ts')]:
      "import { x } from '../findings/record.js';\nimport { y } from '../findings/record.mjs';\n",
    [BASELINE]: baselineOf(OFF),
  },
  false,
  [`${MODULES}/tasks/service.ts:2`],
);

runCase(
  'rule 12 catches import-equals require',
  {
    ...zero,
    [join(MODULES, 'tasks', 'a.ts')]: "import other = require('../findings/record.cjs');\n",
  },
  false,
  [`${MODULES}/tasks/a.ts:1`],
);

runCase(
  'rule 12 fails a baseline whose total differs from its pairs',
  {
    ...zero,
    [join(MODULES, 'tasks', 'service.ts')]: "import { x } from '../findings/record.js';\n",
    [BASELINE]: JSON.stringify({ total: 2, pairs: [OFF] }),
  },
  false,
  ['total is 2'],
);

// --shrink-baseline removes stale pairs and never adds a live off-surface pair.
{
  const tmp = mkdtempSync(join(tmpdir(), 'boundary-test-'));
  try {
    const KEPT = `${MODULES}/tasks/service.ts -> findings/record`;
    const STALE = `${MODULES}/tasks/gone.ts -> findings/record`;
    const files = {
      ...zero,
      [join(MODULES, 'tasks', 'service.ts')]: "import { x } from '../findings/record.js';\n",
      [join(MODULES, 'tasks', 'new.ts')]: "import { y } from '../surveys/results.js';\n",
      [BASELINE]: baselineOf(KEPT, STALE),
    };
    for (const [rel, content] of Object.entries(files)) {
      const dest = join(tmp, rel);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, content);
    }
    try {
      execFileSync('node', fixtureArgs(tmp, '--shrink-baseline'), {
        encoding: 'utf8',
        stdio: 'pipe',
        env: fixtureEnv(),
      });
    } catch {
      // The live new pair still fails the run; the file is what this case checks.
    }
    const written = JSON.parse(readFileSync(join(tmp, BASELINE), 'utf8'));
    assert.deepEqual(written, { total: 1, pairs: [KEPT] });
    console.log('ok - rule 12 --shrink-baseline removes stale pairs and adds none');
  } catch (err) {
    failures += 1;
    console.error(`not ok - rule 12 --shrink-baseline: ${err.message}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// Baseline growth against the merge-base (#1675). Each case builds a real git history: `main` holds the base files,
// `feat` the head files; FEATURE_LINT_BASE points at main.
function gitCase(
  name,
  { base, head, trailer, env = {}, expectExit0, expectOutput, headBaselineDeleted },
) {
  const tmp = mkdtempSync(join(tmpdir(), 'boundary-git-'));
  const git = (...args) =>
    execFileSync(
      'git',
      ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
      {
        cwd: tmp,
        encoding: 'utf8',
        stdio: 'pipe',
      },
    );
  const write = (files) => {
    for (const [rel, content] of Object.entries(files)) {
      const dest = join(tmp, rel);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, content);
    }
  };
  try {
    git('init', '-q', '-b', 'main');
    write(base);
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
    git('checkout', '-q', '-b', 'feat');
    write(head);
    if (headBaselineDeleted) rmSync(join(tmp, BASELINE));
    git('add', '-A');
    git('commit', '-q', '-m', trailer ? `change\n\n${trailer}` : 'change');
    let out = '';
    let exit = 0;
    try {
      out = execFileSync('node', fixtureArgs(tmp), {
        encoding: 'utf8',
        env: fixtureEnv({ FEATURE_LINT_BASE: 'main', ...env }),
      });
    } catch (err) {
      exit = err.status ?? 1;
      out = `${err.stdout ?? ''}${err.stderr ?? ''}`;
    }
    assert.equal(exit, expectExit0 ? 0 : 1, `${name}: exit ${exit}\n${out}`);
    for (const fragment of expectOutput ?? []) {
      assert.ok(out.includes(fragment), `${name}: output missing "${fragment}"\n${out}`);
    }
    process.stdout.write(`ok - ${name}\n`);
  } catch (err) {
    failures++;
    console.error(`not ok - ${name}\n${err.message}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const SERVICE = join(MODULES, 'tasks', 'service.ts');
const baseTree = { ...zero, [BASELINE]: baselineOf() };
const grown = {
  [SERVICE]: "import { x } from '../findings/record.js';\n",
  [BASELINE]: baselineOf(OFF),
};

gitCase('rule 12 growth: an added pair with its baseline line fails and names the trailer', {
  base: baseTree,
  head: grown,
  expectExit0: false,
  expectOutput: ['pair added since the merge-base', 'Boundary-Baseline-Growth: #<issue> <reason>'],
});

gitCase('rule 12 growth: the same change passes with a Boundary-Baseline-Growth trailer', {
  base: baseTree,
  head: grown,
  trailer: 'Boundary-Baseline-Growth: #1675 tasks needs the record seam until the service split',
  expectExit0: true,
  expectOutput: ['approved by a Boundary-Baseline-Growth trailer'],
});

gitCase('rule 12 growth: a trailer without issue and reason does not count', {
  base: baseTree,
  head: grown,
  trailer: 'Boundary-Baseline-Growth: please',
  expectExit0: false,
});

gitCase('rule 12 growth: shrinking the baseline passes', {
  base: { ...zero, [SERVICE]: grown[SERVICE], [BASELINE]: baselineOf(OFF) },
  head: { [SERVICE]: 'export const x = 1;\n', [BASELINE]: baselineOf() },
  expectExit0: true,
});

gitCase('rule 12 growth: a baseline the merge-base has but the tree lacks fails', {
  base: { ...zero, [SERVICE]: grown[SERVICE], [BASELINE]: baselineOf(OFF) },
  head: {},
  headBaselineDeleted: true,
  expectExit0: false,
  expectOutput: ['missing here'],
});

gitCase('rule 12 growth: a push event skips the comparison', {
  base: baseTree,
  head: grown,
  env: { GITHUB_EVENT_NAME: 'push' },
  expectExit0: true,
});

gitCase('rule 12 growth: a manual release run skips the comparison', {
  base: baseTree,
  head: grown,
  env: { GITHUB_EVENT_NAME: 'workflow_dispatch' },
  expectExit0: true,
});

gitCase('rule 12 growth: a pull_request event compares', {
  base: baseTree,
  head: grown,
  env: { GITHUB_EVENT_NAME: 'pull_request' },
  expectExit0: false,
  expectOutput: ['pair added since the merge-base'],
});

gitCase('rule 12 growth: an unresolvable base fails under CI', {
  base: baseTree,
  head: grown,
  env: { CI: 'true', FEATURE_LINT_BASE: 'no-such-ref' },
  expectExit0: false,
  expectOutput: ['no merge-base'],
});

gitCase('rule 12 growth: an unresolvable base is skipped locally with a note', {
  base: baseTree,
  head: grown,
  env: { FEATURE_LINT_BASE: 'no-such-ref' },
  expectExit0: true,
  expectOutput: ['growth check skipped'],
});

gitCase('rule 12 growth: a merge-base without a baseline file compares nothing', {
  base: zero,
  head: grown,
  expectExit0: true,
});

gitCase(
  'rule 12 growth: new recovery-read, recorder and provider-types imports need no baseline change',
  {
    base: baseTree,
    head: {
      [join(MODULES, 'voc', 'recovery-read.ts')]: 'export const r = 1;\n',
      [join(MODULES, 'findings', 'recovery-read.ts')]: 'export const r = 1;\n',
      [join(MODULES, 'dashboard', 'recorder.ts')]: 'export type R = {};\n',
      [join(MODULES, 'entity-links', 'provider-types.ts')]: 'export type p = {};\n',
      [SURFACES]: surfacesOf(
        ...ZERO_SURFACES,
        'voc/recovery-read',
        'findings/recovery-read',
        { target: 'dashboard/recorder', typeOnly: true },
        'entity-links/provider-types',
      ),
      [join(MODULES, 'tasks', 'a.ts')]: "import { r } from '../voc/recovery-read.js';\n",
      [join(MODULES, 'voc', 'b.ts')]: "import { r } from '../findings/recovery-read.js';\n",
      [join(MODULES, 'voc', 'c.ts')]: "import type { R } from '../dashboard/recorder.js';\n",
      [join(MODULES, 'voc', 'c2.ts')]: "import { type R } from '../dashboard/recorder.js';\n",
      [join(MODULES, 'voc', 'c3.ts')]: "export type { R } from '../dashboard/recorder.js';\n",
      [join(MODULES, 'voc', 'd.ts')]:
        "import type { p } from '../entity-links/provider-types.js';\n",
    },
    expectExit0: true,
  },
);

gitCase('rule 12: a runtime import of the recorder is not the approved type-only seam', {
  base: baseTree,
  head: {
    [join(MODULES, 'dashboard', 'recorder.ts')]:
      'export const createRecoveryRecorder = () => {};\n',
    [SURFACES]: surfacesOf(...ZERO_SURFACES, { target: 'dashboard/recorder', typeOnly: true }),
    [join(MODULES, 'voc', 'c.ts')]:
      "import { createRecoveryRecorder } from '../dashboard/recorder.js';\n",
  },
  expectExit0: false,
  expectOutput: ['is not an approved surface'],
});

gitCase('rule 12: type-only import-equals of the recorder passes, runtime import-equals fails', {
  base: baseTree,
  head: {
    [join(MODULES, 'dashboard', 'recorder.ts')]: 'export type R = {};\n',
    [SURFACES]: surfacesOf(...ZERO_SURFACES, { target: 'dashboard/recorder', typeOnly: true }),
    [join(MODULES, 'voc', 'c.ts')]: "import type R = require('../dashboard/recorder.js');\n",
    [join(MODULES, 'voc', 'c2.ts')]: "import R = require('../dashboard/recorder.js');\n",
  },
  expectExit0: false,
  expectOutput: ['voc/c2.ts', 'is not an approved surface'],
});

gitCase('rule 12: a default binding beside inline types still loads the recorder', {
  base: baseTree,
  head: {
    [join(MODULES, 'dashboard', 'recorder.ts')]: 'export type R = {}; export default {};\n',
    [SURFACES]: surfacesOf(...ZERO_SURFACES, { target: 'dashboard/recorder', typeOnly: true }),
    [join(MODULES, 'voc', 'c.ts')]: "import d, { type R } from '../dashboard/recorder.js';\n",
  },
  expectExit0: false,
  expectOutput: ['is not an approved surface'],
});

gitCase('rule 12 growth: an approval line in the message body is not a trailer', {
  base: baseTree,
  head: grown,
  trailer:
    'Example of an approval line:\nBoundary-Baseline-Growth: #1675 example only\n\nThis paragraph discusses the example.',
  expectExit0: false,
  expectOutput: ['pair added since the merge-base'],
});

gitCase('rule 12 growth: an event outside the known skip list still compares', {
  base: baseTree,
  head: grown,
  env: { GITHUB_EVENT_NAME: 'merge_group' },
  expectExit0: false,
  expectOutput: ['pair added since the merge-base'],
});

// Rule 12 (#4031): explicit surface list replaces by-name approval and core/* wildcard.
runCase(
  'rule 12 rejects a new unlisted commands.ts imported across modules',
  {
    [join(MODULES, 'findings', 'commands.ts')]: 'export const run = () => {};\n',
    [join(MODULES, 'tasks', 'service.ts')]: "import { run } from '../findings/commands.js';\n",
    [SURFACES]: surfacesOf(),
  },
  false,
  [`${MODULES}/tasks/service.ts:1`, 'not an approved surface'],
);

runCase(
  'rule 12 rejects a new unlisted core/ file imported across modules',
  {
    [join(MODULES, 'core', 'internal-helper.ts')]: 'export const helper = () => {};\n',
    [join(MODULES, 'tasks', 'service.ts')]:
      "import { helper } from '../core/internal-helper.js';\n",
    [SURFACES]: surfacesOf(),
  },
  false,
  [`${MODULES}/tasks/service.ts:1`, 'not an approved surface'],
);

runCase(
  'rule 12 rejects a bare module-directory import whose index is not listed',
  {
    [join(MODULES, 'findings', 'index.ts')]: 'export const x = 1;\n',
    [join(MODULES, 'tasks', 'service.ts')]: "import { x } from '../findings';\n",
    [SURFACES]: surfacesOf(),
  },
  false,
  [`${MODULES}/tasks/service.ts:1`, 'not an approved surface'],
);

runCase(
  'rule 12 allows a bare module-directory import when its index is listed',
  {
    [join(MODULES, 'findings', 'index.ts')]: 'export const x = 1;\n',
    [join(MODULES, 'tasks', 'service.ts')]: "import { x } from '../findings';\n",
    [SURFACES]: surfacesOf('findings/index'),
  },
  true,
  'boundaries: OK',
);

runCase(
  'rule 12 allows extensionless entries for .mts and .cts source files',
  {
    [join(MODULES, 'findings', 'esm.mts')]: 'export const x = 1;\n',
    [join(MODULES, 'findings', 'common.cts')]: 'export const y = 1;\n',
    [join(MODULES, 'tasks', 'service.ts')]:
      "import { x } from '../findings/esm.mjs';\nimport { y } from '../findings/common.cjs';\n",
    [SURFACES]: surfacesOf('findings/esm', 'findings/common'),
  },
  true,
  'boundaries: OK',
);

runCase(
  'rule 12 fails a stale surface entry whose file no longer exists on disk',
  {
    [join(MODULES, 'tasks', 'service.ts')]: "import { x } from '../findings/index.js';\n",
    [SURFACES]: surfacesOf('findings/index'),
  },
  false,
  ['findings/index', 'no longer exists'],
);

for (const [resolution, files, specifier] of [
  [
    'a sibling source file',
    { [join(MODULES, 'findings.ts')]: 'export const x = 1;\n' },
    '../findings.js',
  ],
  [
    'a directory package main',
    {
      [join(MODULES, 'findings', 'package.json')]: '{"main":"./public.js"}',
    },
    '../findings',
  ],
  [
    'a directory package main with a separate types entry',
    {
      [join(MODULES, 'findings', 'package.json')]: '{"main":"./public.js","types":"./index.ts"}',
    },
    '../findings',
  ],
]) {
  runCase(
    `rule 12 rejects ${resolution} without counting it as a barrel caller`,
    {
      [join(MODULES, 'findings', 'index.ts')]: 'export const x = 1;\n',
      [join(MODULES, 'findings', 'public.ts')]: 'export const x = 1;\n',
      [join(MODULES, 'tasks', 'direct.ts')]: "import { x } from '../findings/public.js';\n",
      ...files,
      [join(MODULES, 'tasks', 'service.ts')]: `import x = require('${specifier}');\n`,
      [SURFACES]: surfacesOf('findings/index', 'findings/public'),
    },
    false,
    [
      `${MODULES}/tasks/service.ts:1: cross-module import is not an approved surface`,
      'surface entry is not imported by any other module (findings/index)',
    ],
  );
}

runCase(
  'rule 12 fails a stale surface entry that no other module imports',
  {
    [join(MODULES, 'findings', 'index.ts')]: 'export const x = 1;\n',
    [join(MODULES, 'findings', 'service.ts')]: "import { x } from './index.js';\n",
    [join(MODULES, 'tasks', '__tests__', 'a.test.ts')]:
      "import { x } from '../../findings/index.js';\n",
    [SURFACES]: surfacesOf('findings/index'),
  },
  false,
  ['findings/index', 'not imported by any other module'],
);

runCase(
  'rule 12 fails a stale typeOnly surface entry that no other module imports',
  {
    [join(MODULES, 'dashboard', 'recorder.ts')]: 'export type Recorder = {};\n',
    [SURFACES]: surfacesOf({ target: 'dashboard/recorder', typeOnly: true }),
  },
  false,
  ['dashboard/recorder', 'not imported by any other module'],
);

runCase(
  'rule 12 fails a surface entry with an empty reason',
  {
    [join(MODULES, 'findings', 'index.ts')]: 'export const x = 1;\n',
    [join(MODULES, 'tasks', 'service.ts')]: "import { x } from '../findings/index.js';\n",
    [SURFACES]: JSON.stringify({ surfaces: [{ target: 'findings/index', reason: '   ' }] }),
  },
  false,
  ['findings/index', 'reason'],
);

runCase(
  'rule 12 allows a fixture tree without a surfaces file when there are no cross-module imports',
  {
    [join(MODULES, 'tasks', 'repo.ts')]: 'export const r = 1;\n',
    [join(MODULES, 'tasks', 'service.ts')]: "import { r } from './repo.js';\n",
  },
  true,
  'boundaries: OK',
);

runCase(
  'production scans its own imports despite the fixture override',
  {
    [SURFACES]: surfacesOf(),
    [join(MODULES, 'tasks', 'service.ts')]: "import { x } from '../findings/record.js';\n",
  },
  false,
  ['tasks/service.ts:1', 'not an approved surface'],
  { production: true },
);

for (const flag of [undefined, '--init-baseline', '--shrink-baseline']) {
  runCase(
    `production requires its own surface list with ${flag ?? 'no flags'}`,
    flag === '--shrink-baseline' ? { [BASELINE]: baselineOf(OFF) } : {},
    false,
    'the cross-module surface list is required',
    { flag, production: true },
  );
}

for (const flag of ['--init-baseline', '--shrink-baseline']) {
  for (const [entry, diagnostic] of [
    [{ target: 'findings/index', reason: '' }, 'non-empty one-line reason'],
    ['findings/index', 'not imported by any other module'],
  ]) {
    runCase(
      `rule 12 refuses ${flag} when the list reports ${diagnostic}`,
      {
        [join(MODULES, 'findings', 'index.ts')]: 'export const x = 1;\n',
        [SURFACES]: surfacesOf(entry),
        ...(flag === '--shrink-baseline' ? { [BASELINE]: baselineOf(OFF) } : {}),
      },
      false,
      diagnostic,
      { flag },
    );
  }
}

// Rule 13: table ownership, shared reads, and exact frozen exceptions.
const SCHEMA_DIR = join(FEATURE_BACKEND, 'src/db/schema');
const SCHEMA_OWNERS = join(ARCH_DIR, 'check-boundaries.schema-owners.json');
const SCHEMA_BASELINE = join(ARCH_DIR, 'check-boundaries.schema-baseline.json');
const SCHEMA_USER = join(MODULES, 'tasks', 'schema-fixture.ts');
const schemaOwnersOf = (owners, sharedReads = {}, writeExceptions = {}) =>
  JSON.stringify({ owners: Object.entries(owners), sharedReads, writeExceptions });
const owners = {
  'finding.findings': 'findings',
  'finding.shared': 'findings',
  'finding.projection': 'findings',
};
const sharedReads = { 'finding.shared': 'Fixture read projection' };
const DB_CLIENT = join(FEATURE_BACKEND, 'src/db/client.ts');
const schemaTree = {
  [join(FEATURE_BACKEND, 'package.json')]: '{"type":"module"}',
  [join(MODULES, 'findings/index.ts')]: 'export {};',
  [join(SCHEMA_DIR, 'finding.ts')]: [
    "import { integer, pgSchema } from 'drizzle-orm/pg-core';",
    "const schema = pgSchema('finding');",
    "export const findings = schema.table('findings', { id: integer('id') });",
    "export const shared = schema.table('shared', { id: integer('id') });",
  ].join('\n'),
  [join(SCHEMA_DIR, 'index.ts')]: "export { findings as records } from './finding.js';\n",
  [join(SCHEMA_DIR, 'view.ts')]:
    "import { integer, pgSchema } from 'drizzle-orm/pg-core'; export const projection = pgSchema('finding').view('projection', { id: integer('id') }).existing();",
  [join(SCHEMA_DIR, 'shared.ts')]: "export { shared } from './finding.js';",
  [DB_CLIENT]: [
    "import { drizzle } from 'drizzle-orm/node-postgres';",
    "import { findings, shared } from './schema/finding.js';",
    'export const db = drizzle.mock({ schema: { permissionGrants: findings, shared } });',
    'export type Db = typeof db;',
  ].join('\n'),
  [SCHEMA_OWNERS]: schemaOwnersOf(owners, sharedReads),
  [SCHEMA_BASELINE]: baselineOf(),
};
const findingImport = "import { records } from '../../db/schema/index.js';\n";
const sharedImport = "import { shared as sharedTable } from '../../db/schema/finding.js';\n";
const dbImport = "import { db, type Db } from '../../db/client.js';\n";
const sqlImport = "import { sql } from 'drizzle-orm';\n";
const taskFile = (name) => join(MODULES, 'tasks', `${name}.ts`);
const fixtureFiles = (cases) =>
  Object.fromEntries(cases.map(([name, source]) => [taskFile(name), source]));

const importCases = [
  ['named-import', "import { findings as rows } from '../../db/schema/finding.js';"],
  ['namespace-import', "import * as schema from '../../db/schema/finding.js';"],
  ['index-import', findingImport],
  ['named-reexport', "export { records as rows } from '../../db/schema/index.js';"],
  ['star-reexport', "export * from '../../db/schema/index.js';"],
  ['namespace-reexport', "export * as schema from '../../db/schema/index.js';"],
  ['dynamic-import', "const schema = await import('../../db/schema/index.js');"],
  [
    'type-only-import',
    "import type { records } from '../../db/schema/index.js'; type Row = typeof records.$inferSelect;",
  ],
  [
    'relational-query',
    `${dbImport}const pinned: Db = db; pinned.query.permissionGrants.findFirst();`,
  ],
  ['relational-query-bracket', `${dbImport}db.query['permissionGrants'].findMany();`],
  [
    'relational-query-optional',
    `${dbImport}declare const pinned: Db | undefined; pinned?.query.permissionGrants.findFirst();`,
  ],
  [
    'relational-query-optional-bracket',
    `${dbImport}declare const pinned: Db | null; pinned?.query['permissionGrants'].findFirst();`,
  ],
  [
    'relational-query-optional-query-bracket',
    `${dbImport}declare const pinned: Db | undefined; pinned?.['query']['permissionGrants'].findFirst();`,
  ],
];

const builderCases = [
  ['pinned', 'const pinned: Db = db; pinned.insert(sharedTable);'],
  [
    'coalesced',
    'declare const tx: Db | undefined; const deps = { db }; (tx ?? deps.db).update(sharedTable);',
  ],
  [
    'split-builder',
    'const prepared = db.with(); const write = prepared.delete(sharedTable); write.where(sql`true`);',
  ],
  ['helper-return', 'function table() { return sharedTable; } db.update(table());'],
  [
    'destructured',
    "import * as schema from '../../db/schema/shared.js';\n" +
      'const { shared: table } = schema; db.delete(table);',
  ],
  ['table-parameter', "import { bump } from './shared-writer.js'; bump(db, sharedTable);"],
  ['table-parameter-raw', "import { wipe } from './shared-writer.js'; wipe(sharedTable);"],
  ['table-parameter-nested', "import { relay } from './shared-writer.js'; relay(sharedTable, db);"],
  [
    'table-parameter-bracket',
    "import * as writer from './shared-writer.js'; writer['bump'](db, sharedTable);",
  ],
].map(([name, source]) => [name, dbImport + sqlImport + sharedImport + source]);

// Generic writers have no table identity of their own: the caller that names the table is charged.
const sharedWriter = [
  `${dbImport}${sqlImport}import type { PgTable } from 'drizzle-orm/pg-core';`,
  'export function bump(tx: Db, table: PgTable) { return tx.insert(table); }',
  'export const wipe = (table: PgTable) => db.execute(sql`truncate table ${table}`);',
  'export const relay = (table: PgTable, tx: Db) => bump(tx, (table));',
  'export const peek = (tx: Db, table: PgTable) => tx.select().from(table);',
].join('\n');

const rawCases = [
  ['sql-template', 'db.execute(sql`UPDATE finding.findings SET id = 1`);'],
  ['execute-string', 'db.execute(\'insert into "finding" . "findings" (id) values (1)\');'],
  [
    'pool-query',
    "import { Pool } from 'pg'; const pool = new Pool(); pool.query('DELETE FROM finding.findings WHERE id = $1', [1]);",
  ],
  [
    'query-config',
    "import { Client } from 'pg'; const pgClient = new Client(); const text = 'MERGE INTO finding.findings'; pgClient.query({ text });",
  ],
  [
    'interpolated',
    `${sharedImport}db.execute(sql\`WITH input AS (SELECT 1) UPDATE \${sharedTable} SET id = 1\`);`,
  ],
  [
    'upsert',
    'db.execute(sql`INSERT INTO finding.findings VALUES (1) ON CONFLICT (id) DO UPDATE SET id = 1`);',
  ],
  [
    'cte',
    'db.execute(sql`WITH gone AS (DELETE FROM finding.findings RETURNING id) SELECT * FROM gone`);',
  ],
  ['truncate', "db.execute('TRUNCATE TABLE ONLY finding.findings');"],
  ['plain-text-write', "const message = 'delete from finding.findings';"],
].map(([name, source]) => [name, dbImport + sqlImport + source]);

const accessCases = [
  ...importCases.map(([name, source]) => ({
    name,
    source,
    kind: 'import',
    table: 'finding.findings',
  })),
  ...builderCases.map(([name, source]) => ({
    name,
    source,
    kind: 'write',
    table: 'finding.shared',
  })),
  ...rawCases.map(([name, source]) => ({
    name,
    source,
    kind: 'write',
    table: name === 'interpolated' ? 'finding.shared' : 'finding.findings',
  })),
];
runCase(
  'rule 13 rejects planted imports, writes, ownerless tables and stale entries',
  {
    ...schemaTree,
    ...fixtureFiles(accessCases.map(({ name, source }) => [name, source])),
    [taskFile('shared-writer')]: sharedWriter,
    [join(MODULES, 'tasks/raw.js')]: "export const statement = 'delete from finding.findings';",
    [join(SCHEMA_DIR, 'ownerless.ts')]:
      "import { pgSchema } from 'drizzle-orm/pg-core'; export const orphan = pgSchema('finding').table('orphan', {});",
    [join(SCHEMA_DIR, 'ownerless-custom.ts')]: [
      "import { pgTableCreator } from 'drizzle-orm/pg-core';",
      'const make = pgTableCreator(name => name);',
      "export const custom = make('custom_orphan', {});",
    ].join('\n'),
    [join(SCHEMA_DIR, 'duplicate-view.ts')]:
      "import { integer, pgSchema } from 'drizzle-orm/pg-core'; export const projection = pgSchema('task').view('projection', { id: integer('id') }).existing();",
    [SCHEMA_OWNERS]: schemaOwnersOf({ ...owners, 'finding.removed': 'findings' }, sharedReads),
  },
  false,
  [
    ...accessCases.map(({ name, kind, table, source }) => {
      const line = source.trimEnd().split('\n').length;
      return `${taskFile(name)}:${line}: off-owner table ${kind} for ${table}`;
    }),
    `${join(MODULES, 'tasks/raw.js')}:1: off-owner table write for finding.findings`,
    'table has no owner (finding.orphan)',
    'table has no owner (public.custom_orphan)',
    'duplicate view name (projection)',
    'owner entry no longer names a table (finding.removed)',
  ],
);

const schemaImportPair = `${SCHEMA_USER} -> import finding.findings`;
const schemaWritePair = `${SCHEMA_USER} -> write finding.findings`;
const actorOwner = join(MODULES, 'core/index.ts');
const authSession = join(MODULES, 'auth/session-service.ts');
const actorImport = "import { actors } from '../../db/schema/core.js';\n";
const actorTree = {
  ...schemaTree,
  [actorOwner]: 'export {};',
  [join(SCHEMA_DIR, 'core.ts')]:
    "import { integer, pgSchema } from 'drizzle-orm/pg-core'; export const actors = pgSchema('core').table('actors', { id: integer('id') });",
};
const actorOwners = { ...owners, 'core.actors': 'core' };
const actorReads = { ...sharedReads, 'core.actors': 'Fixture Actor reads' };
// A helper that takes an owned and a shared table; `write` is its body before the shared read.
const mixedHelper = (write) =>
  [
    `${dbImport}${findingImport}${actorImport}import { relay } from '../tasks/shared-writer.js';`,
    'export function touch(tx: Db, table: typeof records | typeof actors) {',
    `  ${write}`,
    '  return tx.select().from(table);',
    '}',
    'touch(db, actors);',
  ].join('\n');
// The write site names only the owned table, but the caller passes the shared one: the call is refused.
const ownedAtSiteWrites = [
  ['narrowed', 'if (table === records) return tx.update(table);'],
  ['narrowed-parenthesized', 'if (table === records) return tx.update((table));'],
  ['narrowed-nested', 'if (table === records) return relay(table, tx);'],
  ['asserted-as', 'return tx.update(table as typeof records);'],
  ['asserted-angle', 'return tx.update(<typeof records>table);'],
  [
    'asserted-satisfies',
    'if (table === records) return tx.update(table satisfies typeof records);',
  ],
  ['asserted-non-null', 'if (table === records) return tx.update(table!);'],
  [
    'reassigned-nested',
    'function swap() { table = actors; } table = records; swap(); return tx.update(table);',
  ],
  [
    'false-predicate',
    'const mine = (t: unknown): t is typeof records => true; if (mine(table)) return tx.update(table);',
  ],
].map(([name, write]) => [join(MODULES, `findings/${name}.ts`), mixedHelper(write)]);
// The declared type of the parameter is narrower than what the call may pass.
const narrowerParameterWrites = [
  [
    'wider-overload.ts',
    'function touch(tx: Db, table: typeof records | typeof actors): void;',
    'function touch(tx: Db, table: typeof records) { tx.update(table); }',
  ],
  [
    'asserted-helper.ts',
    'const touch = ((tx: Db, table: typeof records) => tx.update(table)) as',
    '  (tx: Db, table: typeof records | typeof actors) => unknown;',
  ],
].map(([name, ...helper]) => [
  join(MODULES, 'findings', name),
  [`${dbImport}${findingImport}${actorImport}${helper[0]}`, helper[1], 'touch(db, actors);'].join(
    '\n',
  ),
]);
const jsdocWrite = [
  join(MODULES, 'findings/asserted-jsdoc.js'),
  [
    `import { db } from '../../db/client.js';\n${findingImport}${actorImport}`,
    '/** @param {typeof records | typeof actors} table */',
    'function touch(table) { db.update(/** @type {typeof records} */ (table)); }',
    'touch(actors);',
  ].join('\n'),
];
const mixedSurface = { [SURFACES]: surfacesOf('tasks/shared-writer') };
const authPair = `${authSession.slice(MODULES.length + 1)} -> write core.actors`;
const authReason = 'Fixture first-login provisioning and claim refresh';

runCase(
  'rule 13 permits typed reads, owned writes, and exact listed pairs',
  {
    ...actorTree,
    [SCHEMA_OWNERS]: schemaOwnersOf(actorOwners, actorReads, { [authPair]: authReason }),
    [SCHEMA_BASELINE]: baselineOf(
      schemaImportPair,
      schemaWritePair,
      `${taskFile('frozen-relational')} -> import finding.findings`,
    ),
    [taskFile('frozen-relational')]: `${dbImport}db.query.permissionGrants.findMany();`,
    [SCHEMA_USER]: `${dbImport}${findingImport}db.with().delete(records);`,
    [authSession]: `${
      dbImport + actorImport
    }db.insert(actors).values({ id: 1 }); db.update(actors).set({ id: 2 });`,
    [taskFile('shared-writer')]: sharedWriter,
    ...mixedSurface,
    // The shared read stays allowed when the helper writes its own table by name.
    [join(MODULES, 'findings/named-write.ts')]: mixedHelper(
      'if (table === records) return tx.update(records);',
    ),
    [taskFile('reads')]: [
      dbImport,
      sqlImport,
      sharedImport,
      "import { peek } from './shared-writer.js'; peek(db, sharedTable);",
      actorImport,
      "import { alias } from 'drizzle-orm/pg-core';",
      'db.select({ actors }).from(actors);',
      'db.selectDistinctOn([actors.id], { actor: actors }).from(actors);',
      'const equipmentModels = sharedTable; const m = equipmentModels;',
      'const other = alias(m, "other");',
      'type Row = typeof sharedTable.$inferSelect;',
      'db.select({ record: sharedTable }).from(sharedTable).leftJoin(other, sql`true`);',
      'db.query.shared.findMany();',
      'declare const req: { query: { permissionGrants: string } }; req.query.permissionGrants;',
      'declare const optionalReq: typeof req | undefined; optionalReq?.query.permissionGrants;',
      'const cache = new Map(); cache.delete(sharedTable);',
      'db.execute(sql`select * from finding.findings, ${sharedTable} for update`);',
      '// db.execute(sql`DELETE FROM finding.findings`);',
      'console.info("Reading finding.findings");',
      "import { Client } from 'pg'; const client = new Client();",
      'const text = "select * from finding.findings"; client.query({ name: "menu-dispatch", text });',
    ].join('\n'),
    [join(MODULES, 'findings/write.ts')]: [
      dbImport,
      sqlImport,
      findingImport,
      "import type { PgTable } from 'drizzle-orm/pg-core';",
      'function moveRows(tx: Db, table: PgTable) { tx.delete(table); }',
      'const bump = (tx: Db, table: PgTable) => tx.insert(table);',
      'moveRows(db, records); bump(db, records); db.update(records);',
      'db.execute(sql`truncate table finding.findings`);',
      'db.execute(sql`insert into finding.findings values (1) on conflict (id) do update set id = 1`);',
    ].join('\n'),
  },
  true,
  'boundaries: OK',
);

runCase(
  'rule 13 rejects imports and writes outside their exact list entries',
  {
    ...actorTree,
    [SCHEMA_OWNERS]: schemaOwnersOf(actorOwners, actorReads, { [authPair]: authReason }),
    [SCHEMA_BASELINE]: baselineOf(schemaImportPair),
    [SCHEMA_USER]: `${dbImport}db.query.permissionGrants.findMany();\n${findingImport}db.update(records);`,
    [join(MODULES, 'auth/another.ts')]: `${dbImport}${actorImport}db.update(actors);`,
    [authSession]: `${dbImport}${actorImport}db.insert(actors);`,
    [taskFile('shared-writer')]: sharedWriter,
    ...mixedSurface,
    [join(MODULES, 'findings/unnarrowed.ts')]: mixedHelper('tx.update(table);'),
    [join(MODULES, 'findings/unnarrowed-nested.ts')]: mixedHelper('relay(table, tx);'),
    ...Object.fromEntries([...ownedAtSiteWrites, ...narrowerParameterWrites, jsdocWrite]),
    // A builder write records no view at its site, so the call that passes one is charged.
    [taskFile('view-builder')]: [
      `${dbImport}import { projection } from '../../db/schema/view.js';`,
      'const touch = (tx: Db, table: typeof projection) => tx.update(table);',
      'touch(db, projection);',
    ].join('\n'),
    // The write site is outside the scanned modules, so only the call is seen.
    [join(FEATURE_BACKEND, 'src/lib/actor-writer.ts')]: [
      "import type { Db } from '../db/client.js';",
      "import type { actors } from '../db/schema/core.js';",
      'export const touch = (tx: Db, table: typeof actors) => tx.update(table);',
    ].join('\n'),
    [taskFile('lib-writer')]:
      `${dbImport}${actorImport}import { touch } from '../../lib/actor-writer.js';\ntouch(db, actors);`,
  },
  false,
  [
    `${join(MODULES, 'findings/unnarrowed.ts')}:6: off-owner table write for core.actors`,
    `${join(MODULES, 'findings/unnarrowed-nested.ts')}:6: off-owner table write for core.actors`,
    ...ownedAtSiteWrites.map(([file]) => `${file}:9: off-owner table write for core.actors`),
    ...narrowerParameterWrites.map(([file]) => `${file}:6: off-owner table write for core.actors`),
    `${jsdocWrite[0]}:7: off-owner table write for core.actors`,
    `${taskFile('view-builder')}:4: off-owner table write for finding.projection`,
    `${taskFile('lib-writer')}:4: off-owner table write for core.actors`,
    `${SCHEMA_USER}:4: off-owner table write for finding.findings`,
    `${join(MODULES, 'auth/another.ts')}:3: off-owner table write for core.actors`,
  ],
);

runCase(
  'rule 13 rejects stale frozen pairs and invalid owner and exception lists',
  {
    ...schemaTree,
    [SCHEMA_USER]: `${dbImport}${findingImport}const cache = new Map(); cache.delete(records);`,
    [SCHEMA_BASELINE]: baselineOf(schemaImportPair, schemaWritePair),
    [SCHEMA_OWNERS]: JSON.stringify({
      owners: [...Object.entries(owners), ['finding.findings', 'absent']],
      sharedReads: { 'finding.shared': ' ', 'finding.removed': 'Fixture stale read' },
      writeExceptions: { [authPair]: ' ' },
    }),
  },
  false,
  [
    'schema baseline pair no longer exists',
    schemaWritePair,
    'duplicate table owner entry',
    'unknown module owner (finding.findings -> absent)',
    'shared-read entry no longer names a table',
    'shared-read entry requires a non-empty one-line reason',
    'write exception requires a non-empty one-line reason',
  ],
);

const schemaWithImport = {
  ...schemaTree,
  [SCHEMA_USER]: "import { records } from '../../db/schema/index.js';",
  [SCHEMA_BASELINE]: baselineOf(schemaImportPair),
};

gitCase('rule 13 prevents growth even with the rule 12 trailer', {
  base: { ...schemaTree, [SCHEMA_USER]: 'export {};' },
  head: schemaWithImport,
  trailer: 'Boundary-Baseline-Growth: #4031 fixture reason',
  expectExit0: false,
  expectOutput: ['schema baseline pair added since the merge-base', schemaImportPair],
});

gitCase('rule 13 permits removing a frozen import and its baseline pair', {
  base: schemaWithImport,
  head: { ...schemaTree, [SCHEMA_USER]: 'export {};' },
  expectExit0: true,
  expectOutput: ['boundaries: OK'],
});

runCase(
  'production checks schema ownership in its own checkout',
  {
    ...schemaTree,
    [SURFACES]: surfacesOf(),
    [SCHEMA_USER]: "import { records } from '../../db/schema/index.js';",
  },
  false,
  ['off-owner table import', 'finding.findings'],
  { production: true },
);

runCase(
  'production requires the Drizzle driver declarations even with pg-core intact',
  {
    ...schemaTree,
    [SURFACES]: surfacesOf(),
    [SCHEMA_USER]: `${dbImport}db.query.shared.findMany();`,
  },
  false,
  ['cannot resolve drizzle-orm/node-postgres declarations', '\n1 boundary violation(s)'],
  { production: true, withoutDrizzleDriver: true },
);

const OLD_BASELINE = 'ops/platform-api/scripts/check-boundaries.baseline.json';
const OLD_SCHEMA_BASELINE = 'ops/platform-api/scripts/check-boundaries.schema-baseline.json';
const { [SCHEMA_BASELINE]: _unusedSchemaBaseline, ...schemaTreeNoBaseline } = schemaTree;

gitCase('rule 12 growth: moved baseline is compared against its old path at merge-base', {
  base: { ...zero, [OLD_BASELINE]: baselineOf() },
  head: { [SERVICE]: grown[SERVICE], [BASELINE]: baselineOf(OFF) },
  expectExit0: false,
  expectOutput: ['pair added since the merge-base', OFF],
});

gitCase('rule 13 growth: moved schema baseline is compared against its old path at merge-base', {
  base: {
    ...schemaTreeNoBaseline,
    [SCHEMA_USER]: 'export {};',
    [OLD_SCHEMA_BASELINE]: baselineOf(),
  },
  head: { ...schemaWithImport, [SCHEMA_BASELINE]: baselineOf(schemaImportPair) },
  trailer: 'Boundary-Baseline-Growth: #4031 fixture reason',
  expectExit0: false,
  expectOutput: ['schema baseline pair added since the merge-base', schemaImportPair],
});

const REAL_GIT = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
const FAKE_MERGE_BASE = '0123456789abcdef0123456789abcdef01234567';
const FAKE_ROOT = '/virtual/repo';

function baselineCase(
  name,
  {
    rule,
    baseFiles = {},
    headPairs,
    trailer = '',
    fault,
    expectViolations,
    expectOutput = [],
    forbidOutput = [],
    forbidCalls = [],
  },
) {
  const isRule13 = rule === 'rule 13';
  const relPath = isRule13 ? SCHEMA_BASELINE : BASELINE;
  const oldPath = isRule13 ? OLD_SCHEMA_BASELINE : OLD_BASELINE;
  const options = isRule13
    ? {
        strict: true,
        basePaths: [relPath, oldPath],
        pairLabel: 'schema baseline pair',
        strictMessage: 'the schema baseline may only shrink',
      }
    : { basePaths: [relPath, oldPath] };
  const calls = [];
  const errors = [];
  const logs = [];
  const git = (...args) => {
    calls.push(args);
    const [cmd] = args;
    if (cmd === 'merge-base') return `${FAKE_MERGE_BASE}\n`;
    if (cmd === 'ls-tree') {
      if (fault?.kind === 'ls-tree') {
        const err = new Error('simulated tree lookup failure');
        err.stderr = 'fatal: simulated tree lookup failure';
        throw err;
      }
      const sepIdx = args.indexOf('--');
      const requested = sepIdx === -1 ? [] : args.slice(sepIdx + 1);
      const found = requested.filter((candidate) => candidate in baseFiles);
      return found.length > 0 ? `${found.join('\0')}\0` : '';
    }
    if (cmd === 'show') {
      const refSpec = args[1];
      const prefix = `${FAKE_MERGE_BASE}:`;
      const path = refSpec.startsWith(prefix) ? refSpec.slice(prefix.length) : refSpec;
      if (fault?.kind === 'show' && path === fault.path) {
        const err = new Error('simulated read failure');
        err.stderr = 'fatal: simulated read failure';
        throw err;
      }
      if (path in baseFiles) return baseFiles[path];
      const err = new Error(`path '${path}' does not exist`);
      err.stderr = `fatal: path '${path}' does not exist in '${FAKE_MERGE_BASE}'`;
      throw err;
    }
    if (cmd === 'log') return trailer ? `${trailer}\n` : '';
    throw new Error(`unexpected git command: ${args.join(' ')}`);
  };
  const saved = {
    CI: process.env.CI,
    GITHUB_EVENT_NAME: process.env.GITHUB_EVENT_NAME,
    FEATURE_LINT_BASE: process.env.FEATURE_LINT_BASE,
  };
  try {
    Reflect.deleteProperty(process.env, 'CI');
    Reflect.deleteProperty(process.env, 'GITHUB_EVENT_NAME');
    process.env.FEATURE_LINT_BASE = 'main';
    const violations = checkBaselineGrowth(FAKE_ROOT, join(FAKE_ROOT, relPath), headPairs, {
      ...options,
      error: (message) => errors.push(message),
      log: (message) => logs.push(message),
      git,
    });
    const out = [...logs, ...errors].join('\n');
    const resolveText = (value) => value.replaceAll('<mergeBase>', FAKE_MERGE_BASE);
    assert.equal(violations, expectViolations, `${name}: violations=${violations}\n${out}`);
    for (const fragment of expectOutput) {
      const expected = resolveText(fragment);
      assert.ok(out.includes(expected), `${name}: output missing "${expected}"\n${out}`);
    }
    for (const fragment of forbidOutput) {
      const forbidden = resolveText(fragment);
      assert.ok(
        !out.includes(forbidden),
        `${name}: output unexpectedly had "${forbidden}"\n${out}`,
      );
    }
    for (const forbiddenCall of forbidCalls) {
      const resolved = forbiddenCall.map(resolveText);
      const hit = calls.some(
        (call) =>
          call.length === resolved.length && call.every((part, idx) => part === resolved[idx]),
      );
      assert.ok(!hit, `${name}: unexpected git call ${resolved.join(' ')}`);
    }
    process.stdout.write(`ok - ${name}\n`);
  } catch (err) {
    failures++;
    console.error(`not ok - ${name}\n${err.message}`);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

for (const [rule, kind, layout, spec] of [
  [
    'rule 12',
    'growth',
    'old only',
    {
      baseFiles: { [OLD_BASELINE]: baselineOf() },
      headPairs: new Set([OFF]),
      faultPath: OLD_BASELINE,
      forbid: 'pair added since the merge-base',
    },
  ],
  [
    'rule 12',
    'growth',
    'new only',
    {
      baseFiles: { [BASELINE]: baselineOf() },
      headPairs: new Set([OFF]),
      faultPath: BASELINE,
      forbid: 'pair added since the merge-base',
    },
  ],
  [
    'rule 12',
    'growth',
    'both',
    {
      baseFiles: { [OLD_BASELINE]: baselineOf(OFF), [BASELINE]: baselineOf() },
      headPairs: new Set([OFF]),
      faultPath: BASELINE,
      forbid: 'pair added since the merge-base',
      forbidCalls: [['show', `<mergeBase>:${OLD_BASELINE}`]],
    },
  ],
  [
    'rule 12',
    'shrink',
    'old only',
    {
      baseFiles: { [OLD_BASELINE]: baselineOf(OFF) },
      headPairs: new Set(),
      faultPath: OLD_BASELINE,
    },
  ],
  [
    'rule 12',
    'shrink',
    'new only',
    {
      baseFiles: { [BASELINE]: baselineOf(OFF) },
      headPairs: new Set(),
      faultPath: BASELINE,
    },
  ],
  [
    'rule 12',
    'shrink',
    'both',
    {
      baseFiles: { [OLD_BASELINE]: baselineOf(), [BASELINE]: baselineOf(OFF) },
      headPairs: new Set(),
      faultPath: BASELINE,
      forbidCalls: [['show', `<mergeBase>:${OLD_BASELINE}`]],
    },
  ],
  [
    'rule 13',
    'growth',
    'old only',
    {
      baseFiles: { [OLD_SCHEMA_BASELINE]: baselineOf() },
      headPairs: new Set([schemaImportPair]),
      faultPath: OLD_SCHEMA_BASELINE,
      forbid: 'schema baseline pair added since the merge-base',
    },
  ],
  [
    'rule 13',
    'growth',
    'new only',
    {
      baseFiles: { [SCHEMA_BASELINE]: baselineOf() },
      headPairs: new Set([schemaImportPair]),
      faultPath: SCHEMA_BASELINE,
      forbid: 'schema baseline pair added since the merge-base',
    },
  ],
  [
    'rule 13',
    'growth',
    'both',
    {
      baseFiles: {
        [OLD_SCHEMA_BASELINE]: baselineOf(schemaImportPair),
        [SCHEMA_BASELINE]: baselineOf(),
      },
      headPairs: new Set([schemaImportPair]),
      faultPath: SCHEMA_BASELINE,
      forbid: 'schema baseline pair added since the merge-base',
      forbidCalls: [['show', `<mergeBase>:${OLD_SCHEMA_BASELINE}`]],
    },
  ],
  [
    'rule 13',
    'shrink',
    'old only',
    {
      baseFiles: { [OLD_SCHEMA_BASELINE]: baselineOf(schemaImportPair) },
      headPairs: new Set(),
      faultPath: OLD_SCHEMA_BASELINE,
    },
  ],
  [
    'rule 13',
    'shrink',
    'new only',
    {
      baseFiles: { [SCHEMA_BASELINE]: baselineOf(schemaImportPair) },
      headPairs: new Set(),
      faultPath: SCHEMA_BASELINE,
    },
  ],
  [
    'rule 13',
    'shrink',
    'both',
    {
      baseFiles: {
        [OLD_SCHEMA_BASELINE]: baselineOf(),
        [SCHEMA_BASELINE]: baselineOf(schemaImportPair),
      },
      headPairs: new Set(),
      faultPath: SCHEMA_BASELINE,
      forbidCalls: [['show', `<mergeBase>:${OLD_SCHEMA_BASELINE}`]],
    },
  ],
]) {
  baselineCase(
    `${rule} ${kind}: read failure at merge-base (${layout}) fails naming ref and path`,
    {
      rule,
      baseFiles: spec.baseFiles,
      headPairs: spec.headPairs,
      fault: { kind: 'show', path: spec.faultPath },
      expectViolations: 1,
      expectOutput: ['<mergeBase>', spec.faultPath],
      forbidOutput: spec.forbid ? [spec.forbid] : [],
      forbidCalls: spec.forbidCalls,
    },
  );
}

baselineCase('rule 12 lookup failure at merge-base fails naming ref and paths', {
  rule: 'rule 12',
  baseFiles: { [BASELINE]: baselineOf() },
  headPairs: new Set([OFF]),
  fault: { kind: 'ls-tree' },
  expectViolations: 1,
  expectOutput: ['<mergeBase>', BASELINE, OLD_BASELINE],
  forbidOutput: ['pair added since the merge-base'],
  forbidCalls: [
    ['show', `<mergeBase>:${BASELINE}`],
    ['show', `<mergeBase>:${OLD_BASELINE}`],
  ],
});

baselineCase('rule 13 lookup failure at merge-base fails naming ref and paths', {
  rule: 'rule 13',
  baseFiles: { [SCHEMA_BASELINE]: baselineOf() },
  headPairs: new Set([schemaImportPair]),
  fault: { kind: 'ls-tree' },
  expectViolations: 1,
  expectOutput: ['<mergeBase>', SCHEMA_BASELINE, OLD_SCHEMA_BASELINE],
  forbidOutput: ['schema baseline pair added since the merge-base'],
  forbidCalls: [
    ['show', `<mergeBase>:${SCHEMA_BASELINE}`],
    ['show', `<mergeBase>:${OLD_SCHEMA_BASELINE}`],
  ],
});

baselineCase('rule 12 both paths: new empty baseline beats stale populated old path', {
  rule: 'rule 12',
  baseFiles: { [OLD_BASELINE]: baselineOf(OFF), [BASELINE]: baselineOf() },
  headPairs: new Set([OFF]),
  expectViolations: 1,
  expectOutput: ['pair added since the merge-base', OFF],
  forbidCalls: [['show', `<mergeBase>:${OLD_BASELINE}`]],
});

baselineCase('rule 12 both paths: new populated baseline beats stale empty old path', {
  rule: 'rule 12',
  baseFiles: { [OLD_BASELINE]: baselineOf(), [BASELINE]: baselineOf(OFF) },
  headPairs: new Set([OFF]),
  expectViolations: 0,
  forbidCalls: [['show', `<mergeBase>:${OLD_BASELINE}`]],
});

baselineCase('rule 13 both paths: new empty schema baseline beats stale populated old path', {
  rule: 'rule 13',
  baseFiles: {
    [OLD_SCHEMA_BASELINE]: baselineOf(schemaImportPair),
    [SCHEMA_BASELINE]: baselineOf(),
  },
  headPairs: new Set([schemaImportPair]),
  trailer: '#4031 fixture reason',
  expectViolations: 1,
  expectOutput: ['schema baseline pair added since the merge-base', schemaImportPair],
  forbidCalls: [['show', `<mergeBase>:${OLD_SCHEMA_BASELINE}`]],
});

baselineCase('rule 13 both paths: new populated schema baseline beats stale empty old path', {
  rule: 'rule 13',
  baseFiles: {
    [OLD_SCHEMA_BASELINE]: baselineOf(),
    [SCHEMA_BASELINE]: baselineOf(schemaImportPair),
  },
  headPairs: new Set([schemaImportPair]),
  expectViolations: 0,
  forbidCalls: [['show', `<mergeBase>:${OLD_SCHEMA_BASELINE}`]],
});

baselineCase('rule 13 growth: a merge-base without a schema baseline file compares nothing', {
  rule: 'rule 13',
  baseFiles: {},
  headPairs: new Set([schemaImportPair]),
  expectViolations: 0,
});

function gitFaultCase(
  name,
  { base, head, trailer, env = {}, fault, expectExit0, expectOutput = [], forbidOutput = [] },
) {
  const tmp = mkdtempSync(join(tmpdir(), 'boundary-git-fault-'));
  const git = (...args) =>
    execFileSync(
      REAL_GIT,
      ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
      { cwd: tmp, encoding: 'utf8', stdio: 'pipe' },
    );
  const write = (files) => {
    for (const [rel, content] of Object.entries(files)) {
      const dest = join(tmp, rel);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, content);
    }
  };
  try {
    git('init', '-q', '-b', 'main');
    write(base);
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
    const mergeBase = git('rev-parse', 'main').trim();
    git('checkout', '-q', '-b', 'feat');
    write(head);
    git('add', '-A');
    git('commit', '-q', '--allow-empty', '-m', trailer ? `change\n\n${trailer}` : 'change');
    const extraEnv = { FEATURE_LINT_BASE: 'main', ...env };
    if (fault) {
      const binDir = join(tmp, '.fake-bin');
      mkdirSync(binDir, { recursive: true });
      const wrapper = join(binDir, 'git');
      const lines = ['#!/bin/sh'];
      if (fault.kind === 'show') {
        lines.push(
          `if [ "$1" = "show" ] && [ "$2" = "${mergeBase}:${fault.path}" ]; then`,
          '  echo "fatal: simulated read failure" >&2',
          '  exit 128',
          'fi',
        );
      } else if (fault.kind === 'ls-tree') {
        lines.push(
          'if [ "$1" = "ls-tree" ]; then',
          '  echo "fatal: simulated tree lookup failure" >&2',
          '  exit 128',
          'fi',
        );
      }
      lines.push(`exec "${REAL_GIT}" "$@"`);
      writeFileSync(wrapper, `${lines.join('\n')}\n`);
      chmodSync(wrapper, 0o755);
      extraEnv.PATH = `${binDir}:${process.env.PATH ?? ''}`;
    }
    let out = '';
    let exit = 0;
    try {
      out = execFileSync('node', fixtureArgs(tmp), {
        encoding: 'utf8',
        env: fixtureEnv(extraEnv),
      });
    } catch (err) {
      exit = err.status ?? 1;
      out = `${err.stdout ?? ''}${err.stderr ?? ''}`;
    }
    assert.equal(exit, expectExit0 ? 0 : 1, `${name}: exit ${exit}\n${out}`);
    const resolveText = (value) => value.replaceAll('<mergeBase>', mergeBase);
    for (const fragment of expectOutput) {
      const expected = resolveText(fragment);
      assert.ok(out.includes(expected), `${name}: output missing "${expected}"\n${out}`);
    }
    for (const fragment of forbidOutput) {
      const forbidden = resolveText(fragment);
      assert.ok(
        !out.includes(forbidden),
        `${name}: output unexpectedly had "${forbidden}"\n${out}`,
      );
    }
    process.stdout.write(`ok - ${name}\n`);
  } catch (err) {
    failures++;
    console.error(`not ok - ${name}\n${err.message}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// End-to-end wiring checks confirming both rules invoke checkBaselineGrowth with the fixed lookup path.
gitFaultCase('rule 12 e2e: read failure at merge-base (both) fails naming ref and path', {
  base: { ...zero, [OLD_BASELINE]: baselineOf(OFF), [BASELINE]: baselineOf() },
  head: { [SERVICE]: grown[SERVICE], [BASELINE]: baselineOf(OFF) },
  fault: { kind: 'show', path: BASELINE },
  expectExit0: false,
  expectOutput: ['<mergeBase>', BASELINE],
  forbidOutput: ['pair added since the merge-base'],
});

gitFaultCase('rule 13 e2e: read failure at merge-base (both) fails naming ref and path', {
  base: {
    ...schemaTree,
    [SCHEMA_USER]: 'export {};',
    [OLD_SCHEMA_BASELINE]: baselineOf(schemaImportPair),
  },
  head: schemaWithImport,
  fault: { kind: 'show', path: SCHEMA_BASELINE },
  expectExit0: false,
  expectOutput: ['<mergeBase>', SCHEMA_BASELINE],
  forbidOutput: ['schema baseline pair added since the merge-base'],
});

// Rules 14 (module direction) and 15 (source import cycles), #4464.
const OWNERS = join(ARCH_DIR, 'owners.json');
const GRAPH = join(ARCH_DIR, 'check-boundaries.graph-baseline.json');
const owners14 = JSON.stringify({
  serverModules: {
    roles: {
      'server-platform': { allow: ['server-platform'] },
      'server-mixed': { allow: ['server-mixed', 'server-platform'] },
      'server-reference': { allow: ['server-mixed', 'server-platform', 'server-reference'] },
    },
    modules: {
      'platform-notices': 'server-platform',
      'platform-port': 'server-mixed',
      findings: 'server-reference',
      tasks: 'server-reference',
    },
  },
});
const PLATFORM_FILE = join(MODULES, 'platform-notices', 'service.ts');
const MIXED_FILE = join(MODULES, 'platform-port', 'entity-read.ts');
const directionTree = {
  [OWNERS]: owners14,
  [SURFACES]: surfacesOf('findings/index'),
  [join(MODULES, 'findings', 'index.ts')]: 'export const a = 1;\nexport type A = number;\n',
  // The permitted twin: a product module reads the product through the same surface.
  [join(MODULES, 'tasks', 'service.ts')]: "import { a } from '../findings/index.js';\n",
};
const directionKey = (file, roles) => `direction: ${file} -> findings (${roles})`;
const PLATFORM_KEY = directionKey(PLATFORM_FILE, 'server-platform -> server-reference');
const MIXED_KEY = directionKey(MIXED_FILE, 'server-mixed -> server-reference');

for (const [how, file, key, source] of [
  ['by value', PLATFORM_FILE, PLATFORM_KEY, "import { a } from '../findings/index.js';"],
  ['by import type', PLATFORM_FILE, PLATFORM_KEY, "import type { A } from '../findings/index.js';"],
  [
    'through a directory specifier',
    PLATFORM_FILE,
    PLATFORM_KEY,
    "import { a } from '../findings';",
  ],
  ['through a re-export', PLATFORM_FILE, PLATFORM_KEY, "export { a } from '../findings/index.js';"],
  ['from a mixed module', MIXED_FILE, MIXED_KEY, "import type { A } from '../findings/index.js';"],
]) {
  runCase(
    `rule 14 fails a product read ${how} despite the approved surface`,
    { ...directionTree, [file]: `${source}\n` },
    false,
    [`${file}:1: module direction is not allowed (${key})`, '1 boundary violation(s)'],
  );
}

runCase(
  'rule 14 allows a baselined edge',
  {
    ...directionTree,
    [PLATFORM_FILE]: "import { a } from '../findings/index.js';\n",
    [GRAPH]: baselineOf(PLATFORM_KEY),
  },
  true,
  'boundaries: OK',
);

runCase(
  'rule 14 fails a baselined edge that no longer exists',
  { ...directionTree, [GRAPH]: baselineOf(PLATFORM_KEY) },
  false,
  ['baseline pair no longer exists', PLATFORM_KEY],
);

runCase(
  'rule 14 allows same-module, test-file and allowed-role type imports',
  {
    ...directionTree,
    [SURFACES]: surfacesOf('findings/index', 'platform-notices/index'),
    [join(MODULES, 'platform-notices', 'index.ts')]: 'export type N = number;\n',
    [PLATFORM_FILE]: "import type { N } from './index.js';\n",
    [join(MODULES, 'platform-notices', '__tests__', 'a.test.ts')]:
      "import { a } from '../../findings/index.js';\n",
    [join(MODULES, 'findings', 'history.ts')]:
      "import type { N } from '../platform-notices/index.js';\n",
  },
  true,
  'boundaries: OK',
);

// Rule 14, shared package half, and rule 17: one direction for the core definitions (#4466).
const CORE_ENTRY = '@ap/feature-shared/core';
const sharedOwners = JSON.stringify({
  serverModules: {
    roles: {
      'server-platform': { allow: ['server-platform', CORE_ENTRY] },
      'server-reference': {
        allow: ['server-platform', 'server-reference', '@ap/feature-shared', CORE_ENTRY],
      },
    },
    modules: { 'platform-notices': 'server-platform', findings: 'server-reference' },
  },
});
const LIB_FILE = join(FEATURE_BACKEND, 'src', 'lib', 'errors.ts');
for (const [where, file] of [
  ['a server-platform module', PLATFORM_FILE],
  ['lib/', LIB_FILE],
]) {
  for (const [entry, source] of [
    ['@ap/feature-shared', "import { x } from '@ap/feature-shared';"],
    ['@ap/feature-shared', "export type { X } from '@ap/feature-shared';"],
    ['@ap/feature-shared/enums', "import type { X } from '@ap/feature-shared/enums';"],
  ]) {
    runCase(
      `rule 14 fails ${where} that holds ${source}`,
      { [OWNERS]: sharedOwners, [file]: `${source}\n` },
      false,
      [
        `${file}:1: module direction is not allowed (direction: ${file} -> ${entry} (server-platform))`,
        '1 boundary violation(s)',
      ],
    );
  }
}

// `view.ts` sorts after the index that re-exports it: the finding must name the declaring file, not the index.
const VIEW_FILE = join(SCHEMA_DIR, 'view.ts');
const schemaFileRole = (owner) => ({
  ...schemaTree,
  [OWNERS]: sharedOwners,
  [join(MODULES, 'platform-notices/index.ts')]: 'export {};',
  // One table of a server-platform module makes the whole file the core server's.
  [SCHEMA_OWNERS]: schemaOwnersOf({
    ...owners,
    'finding.projection': owner,
    'finding.extra': 'findings',
  }),
  [join(SCHEMA_DIR, 'index.ts')]: "export * from './finding.js';\nexport * from './view.js';\n",
  [VIEW_FILE]: [
    "import type { X } from '@ap/feature-shared';",
    schemaTree[VIEW_FILE],
    "export const extra = pgSchema('finding').table('extra', { id: integer('id') });",
  ].join('\n'),
});
runCase(
  'rule 14 fails a schema file the core server owns that imports the shared barrel',
  schemaFileRole('platform-notices'),
  false,
  [
    `${VIEW_FILE}:1: a schema file the core server owns must not import @ap/feature-shared`,
    '1 boundary violation(s)',
  ],
);
runCase(
  'rule 14 allows the shared barrel in a schema file a product owns',
  schemaFileRole('findings'),
  true,
  'boundaries: OK',
);
runCase(
  'rule 14 allows the core entry to every role, the barrel to a product, and any entry to a test',
  {
    [OWNERS]: sharedOwners,
    [PLATFORM_FILE]: `import { x } from '${CORE_ENTRY}';\n`,
    [LIB_FILE]: `import { x } from '${CORE_ENTRY}';\n`,
    [join(MODULES, 'findings', 'service.ts')]: "import { x } from '@ap/feature-shared';\n",
    [join(MODULES, 'platform-notices', '__tests__', 'a.test.ts')]:
      "import { x } from '@ap/feature-shared';\n",
  },
  true,
  'boundaries: OK',
);

const SHARED_CORE = join(FEATURE_SHARED, 'src', 'core');
const CORE_FILE = join(SHARED_CORE, 'enums', 'platform.ts');
for (const [how, specifier, source] of [
  ['by value', '../../voc.js', "import { x } from '../../voc.js';"],
  ['by import type', '../../voc.js', "import type { X } from '../../voc.js';"],
  ['by import() type', '../../voc.js', "export type X = import('../../voc.js').X;"],
  ['through a re-export', '../../index.js', "export * from '../../index.js';"],
  ['by the package name', '@ap/feature-shared', "import { x } from '@ap/feature-shared';"],
]) {
  runCase(
    `rule 17 fails a core file that leaves the folder ${how}`,
    { [CORE_FILE]: `${source}\n` },
    false,
    [
      `${CORE_FILE}:1: ${SHARED_CORE} must not import a definition outside it (${specifier})`,
      '1 boundary violation(s)',
    ],
  );
}
runCase(
  'rule 17 allows imports inside the folder, a package, a test file and the other direction',
  {
    [CORE_FILE]: "import { z } from 'zod';\nexport * from '../actors.js';\n",
    [join(SHARED_CORE, '__tests__', 'a.test.ts')]: "import { x } from '../../voc.js';\n",
    [join(FEATURE_SHARED, 'src', 'voc.ts')]: "export * from './core/enums/platform.js';\n",
  },
  true,
  'boundaries: OK',
);

const SRC = join(FEATURE_BACKEND, 'src');
const A = join(SRC, 'lib', 'a.ts');
const B = join(SRC, 'lib', 'b.ts');
const SERVER = join(SRC, 'server.ts');
const TASKS = join(MODULES, 'tasks', 'service.ts');
const BARREL = join(MODULES, 'tasks', 'index.ts');
// A cycle key lists its files relative to apps/platform-api/src.
const eager = (...files) => `eager-cycle: ${files.join(' ')}`;
const typed = (...files) => `type-cycle: ${files.join(' ')}`;
const AB = ['lib/a.ts', 'lib/b.ts'];
const ABC = [...AB, 'lib/c.ts'];
const C = join(SRC, 'lib', 'c.ts');
const oneWay = {
  [A]: 'export const a = 1;\nexport type A = number;\n',
  [B]: "import { a } from './a.js';\nexport const b = 1;\nexport type B = number;\n",
};
const valueCycle = { ...oneWay, [A]: "import { b } from './b.js';\nexport const a = 1;\n" };
const typeCycle = {
  [A]: "import { b } from './b.js';\nexport type A = number;\n",
  [B]: "import type { A } from './a.js';\nexport const b = 1;\n",
};
// a -> b -> c -> a, plus b -> a: dropping c leaves the two-file cycle.
const threeCycle = {
  [A]: "import './b.js';\n",
  [B]: "import './c.js';\nimport './a.js';\n",
  [C]: "import './a.js';\n",
};

for (const [how, files, key] of [
  ['between two files', valueCycle, eager(...AB)],
  [
    'through a barrel re-export',
    {
      [BARREL]: "export * from './service.js';\n",
      [TASKS]: "import { x } from './index.js';\nexport const y = 1;\n",
    },
    eager('modules/tasks/index.ts', 'modules/tasks/service.ts'),
  ],
  [
    'between the composition root and a module',
    {
      [SERVER]: "import { y } from './modules/tasks/service.js';\nexport const x = 1;\n",
      [TASKS]: "import { x } from '../../server.js';\nexport const y = 1;\n",
    },
    eager('modules/tasks/service.ts', 'server.ts'),
  ],
]) {
  runCase(`rule 15 fails a new eager cycle ${how}`, files, false, [
    `new eager import cycle (${key})`,
    '1 boundary violation(s)',
  ]);
}

runCase('rule 15 reports a cycle that exists only through import type apart', typeCycle, false, [
  `new import cycle through import type (${typed(...AB)})`,
  '1 boundary violation(s)',
]);

runCase(
  'rule 15 fails a file that joins a baselined cycle and names it',
  { ...threeCycle, [GRAPH]: baselineOf(eager(...AB)) },
  false,
  [`new eager import cycle (${eager(...ABC)})`, 'Files on no recorded cycle: lib/c.ts'],
);

runCase(
  'rule 15 allows baselined cycles and another import among their files',
  {
    ...threeCycle,
    [C]: "import './a.js';\nimport './b.js';\n",
    [BARREL]: "export type * from './service.js';\n",
    [TASKS]: "import type { x } from './index.js';\n",
    [GRAPH]: baselineOf(eager(...ABC), typed('modules/tasks/index.ts', 'modules/tasks/service.ts')),
  },
  true,
  'boundaries: OK',
);

runCase(
  'rule 15 ignores one-way chains, lazy import() and test files',
  {
    ...oneWay,
    [A]: "export const a = () => import('./b.js');\nimport '../test-support/helper.js';\n",
    [join(SRC, 'test-support', 'helper.ts')]: "import '../lib/a.js';\n",
  },
  true,
  'boundaries: OK',
);

const PRODUCT_READ = "import { a } from '../findings/index.js';\n";
for (const [group, base, head, key] of [
  ['direction', directionTree, { [PLATFORM_FILE]: PRODUCT_READ }, PLATFORM_KEY],
  ['eager-cycle', oneWay, valueCycle, eager(...AB)],
  ['type-cycle', oneWay, typeCycle, typed(...AB)],
]) {
  const growth = {
    base: { ...base, [GRAPH]: baselineOf() },
    head: { ...head, [GRAPH]: baselineOf(key) },
  };
  gitCase(`${group} growth: a new baseline line fails and names the trailer`, {
    ...growth,
    expectExit0: false,
    expectOutput: [
      'pair added since the merge-base',
      key,
      'Boundary-Baseline-Growth: #<issue> <reason>',
    ],
  });
  // One trailer approves the file, so one group proves the permitted twin.
  if (group === 'direction') {
    gitCase(`${group} growth: the same change passes with the trailer`, {
      ...growth,
      trailer: 'Boundary-Baseline-Growth: #4464 fixture reason',
      expectExit0: true,
    });
  }
}

for (const [how, base, head, baseKey, headKey] of [
  ['breaking part of a cycle', threeCycle, valueCycle, eager(...ABC), eager(...AB)],
  ['turning an eager cycle into a type cycle', valueCycle, typeCycle, eager(...AB), typed(...AB)],
]) {
  gitCase(`cycle growth: ${how} is a shrink`, {
    base: { ...base, [GRAPH]: baselineOf(baseKey) },
    head: { ...head, [C]: 'export {};\n', [GRAPH]: baselineOf(headKey) },
    expectExit0: true,
  });
}
gitCase('cycle growth: turning a type cycle into an eager cycle is growth', {
  base: { ...typeCycle, [GRAPH]: baselineOf(typed(...AB)) },
  head: { ...valueCycle, [GRAPH]: baselineOf(eager(...AB)) },
  expectExit0: false,
  expectOutput: ['pair added since the merge-base', eager(...AB)],
});

{
  const tmp = mkdtempSync(join(tmpdir(), 'boundary-test-'));
  try {
    const files = { ...typeCycle, [SURFACES]: surfacesOf(), [GRAPH]: baselineOf(eager(...ABC)) };
    for (const [rel, content] of Object.entries(files)) {
      const dest = join(tmp, rel);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, content);
    }
    execFileSync('node', fixtureArgs(tmp, '--shrink-baseline'), {
      encoding: 'utf8',
      stdio: 'pipe',
      env: fixtureEnv(),
    });
    assert.deepEqual(JSON.parse(readFileSync(join(tmp, GRAPH), 'utf8')), {
      total: 1,
      pairs: [typed(...AB)],
    });
    console.log('ok - rule 15 --shrink-baseline narrows a cycle to what is left of it');
  } catch (err) {
    failures += 1;
    console.error(`not ok - rule 15 --shrink-baseline: ${err.stderr ?? err.message}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (failures > 0) {
  console.error(`\n${failures} test case(s) failed`);
  process.exit(1);
}
process.stdout.write('\ncheck-boundaries tests: OK\n');
