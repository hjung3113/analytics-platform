// Focused test for the cross-module-repo-import rule in check-boundaries.mjs.
// Builds throwaway fixture trees laid out by the path map (ops/platform-api/paths.mjs), runs the checker against each
// tree through its explicit fixture entry point, and removes the tree afterwards.
// Run: node ops/platform-api/scripts/check-boundaries.test.mjs

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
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
} from '../paths.mjs';

const SCRIPT = fileURLToPath(new URL('check-boundaries.mjs', import.meta.url));
const MODULES = join(FEATURE_BACKEND, 'src', 'modules');
const BASELINE = join(FEATURE_OPS, 'scripts', 'check-boundaries.baseline.json');
const SURFACES = join(FEATURE_OPS, 'scripts', 'check-boundaries.surfaces.json');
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

function copyProductionEntry(tmp) {
  const root = resolve(dirname(SCRIPT), '../../..');
  for (const rel of [
    join(FEATURE_OPS, 'scripts', 'check-boundaries.mjs'),
    join(FEATURE_OPS, 'scripts', 'check-schema-ownership.mjs'),
    join(FEATURE_OPS, 'paths.mjs'),
    'tooling/eslint/src/feature-packages.js',
    'tooling/eslint/src/prefix.js',
  ]) {
    const dest = join(tmp, rel);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(join(root, rel), dest);
  }
  symlinkSync(join(root, FEATURE_OPS, 'node_modules'), join(tmp, FEATURE_OPS, 'node_modules'));
  return join(tmp, FEATURE_OPS, 'scripts', 'check-boundaries.mjs');
}

function runCase(name, files, expectExit0, expectOutput, { flag, production } = {}) {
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
    const args = production ? [copyProductionEntry(tmp), ...flags] : fixtureArgs(tmp, ...flags);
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
      for (const fragment of expected) {
        assert.ok(stdout.includes(fragment), `${name}: output missing "${fragment}"\n${stdout}`);
      }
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
const SCHEMA_OWNERS = join(FEATURE_OPS, 'scripts/check-boundaries.schema-owners.json');
const SCHEMA_BASELINE = join(FEATURE_OPS, 'scripts/check-boundaries.schema-baseline.json');
const SCHEMA_USER = join(MODULES, 'tasks', 'schema-fixture.ts');
const schemaOwnersOf = (owners, sharedReads = {}) =>
  JSON.stringify({ owners: Object.entries(owners), sharedReads });
const schemaTree = {
  [join(MODULES, 'findings/index.ts')]: 'export {};',
  [join(SCHEMA_DIR, 'finding.ts')]:
    "import { pgSchema } from 'drizzle-orm/pg-core';\n" +
    "const findingSchema = pgSchema('finding');\n" +
    "export const findings = findingSchema.table('findings', {});\n",
  [join(SCHEMA_DIR, 'index.ts')]: "export { findings as records } from './finding.js';\n",
  [SCHEMA_OWNERS]: schemaOwnersOf({ 'finding.findings': 'findings' }),
  [SCHEMA_BASELINE]: baselineOf(),
};

for (const [form, source] of [
  ['named import', "import { findings as rows } from '../../db/schema/finding.js';"],
  ['namespace import', "import * as schema from '../../db/schema/finding.js';"],
  ['index import', "import { records } from '../../db/schema/index.js';"],
  ['named re-export', "export { records as rows } from '../../db/schema/index.js';"],
  ['star re-export', "export * from '../../db/schema/index.js';"],
  ['namespace re-export', "export * as schema from '../../db/schema/index.js';"],
  ['dynamic import', "const schema = await import('../../db/schema/index.js');"],
]) {
  runCase(`rule 13 denies an off-owner ${form}`, { ...schemaTree, [SCHEMA_USER]: source }, false, [
    'off-owner table import',
    'finding.findings',
  ]);
}

for (const sql of [
  'UPDATE finding.findings SET x = 1',
  'insert into "finding" . "findings" (x) values (1)',
  'DELETE FROM finding.findings',
]) {
  runCase(
    `rule 13 denies raw writes: ${sql}`,
    { ...schemaTree, [SCHEMA_USER]: `db.execute(sql\`${sql}\`);` },
    false,
    ['off-owner table write', 'finding.findings'],
  );
}

runCase(
  'rule 13 denies an ownerless table',
  { ...schemaTree, [SCHEMA_USER]: 'export {};', [SCHEMA_OWNERS]: schemaOwnersOf({}) },
  false,
  ['table has no owner', 'finding.findings'],
);

runCase(
  'rule 13 denies a stale owner',
  {
    ...schemaTree,
    [SCHEMA_USER]: 'export {};',
    [SCHEMA_OWNERS]: schemaOwnersOf({
      'finding.findings': 'findings',
      'finding.removed': 'findings',
    }),
  },
  false,
  ['owner entry no longer names a table', 'finding.removed'],
);

const sharedFindings = schemaOwnersOf(
  { 'finding.findings': 'findings' },
  { 'finding.findings': 'Fixture read projection' },
);
for (const method of ['insert', 'update', 'delete']) {
  runCase(
    `rule 13 denies query-builder ${method} on shared-read tables`,
    {
      ...schemaTree,
      [SCHEMA_OWNERS]: sharedFindings,
      [SCHEMA_USER]: `import * as schema from '../../db/schema/index.js';\nconst { records: table } = schema; db.${method}(table);`,
    },
    false,
    ['off-owner table write', 'finding.findings'],
  );
}

runCase(
  'rule 13 denies writes with a schema table interpolated into SQL',
  {
    ...schemaTree,
    [SCHEMA_OWNERS]: sharedFindings,
    [SCHEMA_USER]:
      "import { records } from '../../db/schema/index.js';\n" +
      'db.execute(sql`WITH input AS (SELECT 1) UPDATE ${records} SET x = 1`);',
  },
  false,
  ['off-owner table write', 'finding.findings'],
);

runCase(
  'rule 13 permits owner writes, shared imports and off-owner raw reads',
  {
    ...schemaTree,
    [SCHEMA_OWNERS]: sharedFindings,
    [SCHEMA_USER]:
      "import { records } from '../../db/schema/index.js'; db.select().from(records);\n" +
      "db.execute(sql`SELECT 'UPDATE finding.findings' FROM finding.findings FOR UPDATE`);\n" +
      '// db.execute(sql`DELETE FROM finding.findings`);',
    [join(MODULES, 'findings/write.ts')]:
      "import { findings } from '../../db/schema/finding.js'; db.update(findings);",
  },
  true,
  ['boundaries: OK'],
);

const schemaImportPair = `${SCHEMA_USER} -> import finding.findings`;
runCase(
  'rule 13 a frozen import does not grant a write',
  {
    ...schemaTree,
    [SCHEMA_BASELINE]: baselineOf(schemaImportPair),
    [SCHEMA_USER]: "import { records } from '../../db/schema/index.js'; db.update(records);",
  },
  false,
  ['off-owner table write'],
);

runCase(
  'rule 13 rejects a stale frozen pair',
  { ...schemaTree, [SCHEMA_USER]: 'export {};', [SCHEMA_BASELINE]: baselineOf(schemaImportPair) },
  false,
  ['schema baseline pair no longer exists', schemaImportPair],
);

runCase(
  'rule 13 rejects duplicate table owners',
  {
    ...schemaTree,
    [SCHEMA_USER]: 'export {};',
    [SCHEMA_OWNERS]: JSON.stringify({
      owners: [
        ['finding.findings', 'findings'],
        ['finding.findings', 'tasks'],
      ],
      sharedReads: {},
    }),
  },
  false,
  ['duplicate table owner entry'],
);

const findingImport = "import { records } from '../../db/schema/index.js';\n";
const sqlImport = "import { sql } from 'drizzle-orm';\n";
const sharedTree = { ...schemaTree, [SCHEMA_OWNERS]: sharedFindings };
const twoTableTree = {
  ...schemaTree,
  [join(SCHEMA_DIR, 'task.ts')]:
    "import { pgSchema } from 'drizzle-orm/pg-core';\n" +
    "const schema = pgSchema('task'); export const own = schema.table('findings', {});",
  [SCHEMA_OWNERS]: schemaOwnersOf({
    'finding.findings': 'findings',
    'task.findings': 'tasks',
  }),
};

for (const [form, source] of [
  [
    'SQL comments before a target',
    'db.execute(sql`UPDATE /* outer /* inner */ comment */ finding.-- schema\nfindings SET x = 1`);',
  ],
  [
    'literal identifier fragment',
    "const ns = sql.identifier('finding'); db.execute(sql`UPDATE ${ns}.${sql.identifier('findings')} SET x = 1`);",
  ],
  [
    'literal raw fragment',
    "const name = 'finding.findings'; const target = sql.raw(name); db.execute(sql`DELETE FROM ${target}`);",
  ],
  ['pool query with literal SQL', "pool.query('DELETE FROM finding.findings WHERE id = $1', [1]);"],
  [
    'mixed-owner truncate',
    "db.execute('TRUNCATE TABLE ONLY task.findings, finding.findings RESTART IDENTITY CASCADE');",
  ],
  [
    'upsert',
    'db.execute(sql`INSERT INTO finding.findings VALUES (1) ON CONFLICT (id) DO UPDATE SET id = 1`);',
  ],
  [
    'data-modifying CTE',
    'db.execute(sql`WITH gone AS (DELETE FROM finding.findings RETURNING id) SELECT * FROM gone`);',
  ],
]) {
  runCase(
    `rule 13 denies a write through ${form}`,
    { ...twoTableTree, [SCHEMA_USER]: sqlImport + source },
    false,
    ['off-owner table write', 'finding.findings'],
  );
}

runCase(
  'rule 13 requires a qualified ambiguous write target',
  { ...twoTableTree, [SCHEMA_USER]: "db.execute('UPDATE findings SET x = 1');" },
  false,
  ['qualify the table', 'findings'],
);

for (const [form, source] of [
  ['log string', "logger.info('UPDATE finding.findings SET x = 1');"],
  ['block comment', 'db.execute(sql`SELECT 1 /* UPDATE finding.findings SET x = 1 */`);'],
  ['dollar literal', 'db.execute(sql`SELECT $body$DELETE FROM finding.findings $body$`);'],
  ['escaped string', "db.execute(sql.raw(String.raw`SELECT E'it\\'s UPDATE finding.findings'`));"],
  ['ambiguous read', "db.execute('SELECT * FROM findings FOR UPDATE');"],
  ['owner write', 'db.execute(sql`TRUNCATE TABLE task.findings`);'],
  ['cache.delete', 'cache.delete(records);'],
]) {
  const owner = join(MODULES, 'findings', 'cache-fixture.ts');
  runCase(
    `rule 13 permits ${form}`,
    form === 'cache.delete'
      ? { ...schemaTree, [owner]: findingImport + source }
      : { ...twoTableTree, [SCHEMA_USER]: sqlImport + source },
    true,
    ['boundaries: OK'],
  );
}

runCase(
  'rule 13 does not spend a frozen write on cache.delete',
  {
    ...schemaTree,
    [SCHEMA_USER]: `${findingImport}cache.delete(records);`,
    [SCHEMA_BASELINE]: baselineOf(schemaImportPair, `${SCHEMA_USER} -> write finding.findings`),
  },
  false,
  ['schema baseline pair no longer exists', 'write finding.findings'],
);

for (const [form, source] of [
  ['helper argument', 'write(records);'],
  ['assignment', 'let table; table = records;'],
  ['local alias', 'const table = records;'],
  ['return', 'function target() { return records; }'],
  ['object', 'const wrapped = { records };'],
  ['array', 'const wrapped = [records];'],
  ['export', 'export { records };'],
  ['namespace object', "import * as tables from '../../db/schema/index.js'; publish(tables);"],
  [
    'dynamic namespace return',
    "async function get() { return import('../../db/schema/index.js'); }",
  ],
  [
    'alias escape',
    "import { alias } from 'drizzle-orm/pg-core'; const other = alias(records, 'other'); publish(other);",
  ],
  ['faux reader', 'cache.from(records);'],
]) {
  runCase(
    `rule 13 denies a shared-read table use through ${form}`,
    { ...sharedTree, [SCHEMA_USER]: findingImport + source },
    false,
    ['off-owner table use', 'finding.findings'],
  );
}

runCase(
  'rule 13 permits shared-read joins, columns, aliases, and types',
  {
    ...sharedTree,
    [join(SCHEMA_DIR, 'finding.ts')]: schemaTree[join(SCHEMA_DIR, 'finding.ts')].replace(
      "table('findings', {})",
      "table('findings', { id: integer('id') })",
    ),
    [SCHEMA_USER]: [
      findingImport,
      sqlImport,
      "import { alias } from 'drizzle-orm/pg-core';",
      "type Row = typeof records.$inferSelect; const other = alias(records, 'other');",
      'db.select({ record: records }).from(records).leftJoin(other, eq(records.id, other.id));',
      'db.execute(sql`SELECT * FROM ${records}`);',
    ].join('\n'),
  },
  true,
  ['boundaries: OK'],
);

for (const [name, tree, allowed] of [
  ['foreign', schemaTree, false],
  ['shared', sharedTree, true],
  ['frozen', { ...schemaTree, [SCHEMA_BASELINE]: baselineOf(schemaImportPair) }, false],
]) {
  runCase(
    `rule 13 checks a ${name} relational read without a table import`,
    { ...tree, [SCHEMA_USER]: "db.query['findings'].findMany();" },
    allowed,
    allowed ? ['boundaries: OK'] : ['off-owner table read', 'finding.findings'],
  );
}

runCase(
  'rule 13 follows renamed relational keys in the configured Drizzle schema',
  {
    ...schemaTree,
    [join(FEATURE_BACKEND, 'src/db/client.ts')]:
      "import { findings } from './schema/finding.js'; const schema = { currentFindings: findings };",
    [SCHEMA_USER]: 'db.query.currentFindings.findFirst();',
  },
  false,
  ['off-owner table read', 'finding.findings'],
);

runCase(
  'rule 13 limits a frozen write pair to a recognized write',
  {
    ...schemaTree,
    [SCHEMA_BASELINE]: baselineOf(schemaImportPair, `${SCHEMA_USER} -> write finding.findings`),
    [SCHEMA_USER]: `${findingImport}db.with(cte).delete(records);`,
  },
  true,
  ['boundaries: OK'],
);

for (const source of [
  "import { pgTableCreator } from 'drizzle-orm/pg-core'; const make = pgTableCreator(name => name); export const row = make('invisible', {});",
  "import { pgSchema } from 'drizzle-orm/pg-core'; const schema = pgSchema('fixture'); const make = schema.table.bind(schema); export const row = make('invisible', {});",
  "import { pgTable } from 'drizzle-orm/pg-core'; const make = pgTable; export const row = make('invisible', {});",
  "import * as pg from 'drizzle-orm/pg-core'; const { pgTable: make } = pg; export const row = make('invisible', {});",
  "import { pgSchema } from 'drizzle-orm/pg-core'; const schema = pgSchema('fixture'); const { table: make } = schema; export const row = make('invisible', {});",
]) {
  runCase(
    'rule 13 rejects unsupported schema factory declarations',
    { ...schemaTree, [join(SCHEMA_DIR, 'factory.ts')]: source },
    false,
    ['unsupported schema factory'],
  );
}

const PROVISIONING = join(MODULES, 'auth', 'session-service.ts');
const actorImport = "import { actors } from '../../db/schema/core.js';\n";
const actorTree = {
  ...schemaTree,
  [join(MODULES, 'core/index.ts')]: 'export {};',
  [join(SCHEMA_DIR, 'core.ts')]:
    "import { pgSchema } from 'drizzle-orm/pg-core'; const core = pgSchema('core'); export const actors = core.table('actors', {});",
  [SCHEMA_OWNERS]: schemaOwnersOf(
    { 'finding.findings': 'findings', 'core.actors': 'core' },
    { 'core.actors': 'Fixture Actor reads' },
  ),
};

runCase(
  'rule 13 permits only Auth session provisioning and claim updates to the Core Actor',
  {
    ...actorTree,
    [PROVISIONING]: [
      actorImport,
      "tx.insert(actors).values({ workspaceId, externalId, email, displayName, department, roleLevel: 'user', actorType: 'internal_member' });",
      'tx.update(actors).set({ email, displayName, department, updatedAt: now() });',
    ].join('\n'),
  },
  true,
  ['boundaries: OK'],
);

for (const [path, write] of [
  [PROVISIONING, 'tx.delete(actors);'],
  [PROVISIONING, "tx.update(actors).set({ roleLevel: 'admin' });"],
  [PROVISIONING, "tx.insert(actors).values({ roleLevel: 'admin' });"],
  [
    PROVISIONING,
    "tx.insert(actors).values({ roleLevel: 'user', actorType: 'internal_member' }).onConflictDoUpdate({ set: { roleLevel: 'admin' } });",
  ],
  [join(MODULES, 'auth', 'another.ts'), 'tx.update(actors).set({ email });'],
]) {
  runCase(
    'rule 13 rejects Actor mutations outside the provisioning exception',
    { ...actorTree, [path]: actorImport + write },
    false,
    ['off-owner table write', 'core.actors'],
  );
}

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

if (failures > 0) {
  console.error(`\n${failures} test case(s) failed`);
  process.exit(1);
}
process.stdout.write('\ncheck-boundaries tests: OK\n');
