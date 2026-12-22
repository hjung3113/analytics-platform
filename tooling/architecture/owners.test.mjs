// Fixtures for owner reconciliation, manifest role rules, and live repository check (#4464 PR 3).
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  OWNERS_REL,
  collectOwnershipObservations,
  decodeOwnersPolicy,
  evaluateOwnership,
} from './owners.mjs';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SURFACES_REL = 'tooling/architecture/check-boundaries.surfaces.json';
const BASELINE_REL = 'tooling/architecture/check-boundaries.baseline.json';
const TEMPS = [];
let TPL = '';

const tmp = (prefix) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  TEMPS.push(d);
  return d;
};
const write = (root, rel, val) => {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, typeof val === 'string' ? val : `${JSON.stringify(val, null, 2)}\n`);
};
const git = (cwd, ...args) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Owners Test',
      GIT_AUTHOR_EMAIL: 'owners-test@example.invalid',
      GIT_COMMITTER_NAME: 'Owners Test',
      GIT_COMMITTER_EMAIL: 'owners-test@example.invalid',
    },
  }).trim();
const commit = (cwd, msg) => {
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '--allow-empty', '-m', msg);
  return git(cwd, 'rev-parse', 'HEAD');
};
const cloneTpl = () => {
  const d = tmp('owners-r-');
  cpSync(TPL, d, { recursive: true });
  return d;
};
/** The public command on a fixture tree: check-boundaries.mjs's rules, rule 16 (owners) among them. */
const runCheck = (cwd, extraEnv = {}) => {
  const env = { ...process.env, ...extraEnv };
  for (const key of ['CI', 'GITHUB_EVENT_NAME', 'FEATURE_LINT_BASE', 'NODE_TEST_CONTEXT'])
    delete env[key];
  const entry = new URL('check-boundaries.mjs', import.meta.url).href;
  const res = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `import { checkFixture } from ${JSON.stringify(entry)};
       process.exitCode = checkFixture(process.argv[1], []);`,
      '--',
      cwd,
    ],
    { cwd, encoding: 'utf8', env },
  );
  return { ...res, output: `${res.stdout ?? ''}${res.stderr ?? ''}` };
};

const SYNTH_POLICY = {
  devToolRoles: ['tooling'],
  roles: {
    'sdk-contracts': {
      description: 'Contracts.',
      allow: [],
      allowDev: [],
      allowPeer: [],
      allowedPeerExternals: [],
      allowedEntryFields: ['exports'],
      allowedExports: ['.'],
    },
    'sdk-ui': {
      description: 'UI.',
      allow: ['sdk-contracts'],
      allowDev: [],
      allowPeer: [],
      allowedPeerExternals: ['react'],
      allowedEntryFields: ['exports'],
      allowedExports: ['.', './styles.css'],
    },
    'sdk-components': {
      description: 'Components.',
      allow: ['sdk-contracts', 'sdk-ui'],
      allowDev: [],
      allowPeer: [],
      allowedPeerExternals: ['react'],
      allowedEntryFields: ['exports'],
      allowedExports: ['.'],
    },
    'host-app-host': {
      description: 'App Host.',
      allow: ['sdk-contracts', 'sdk-ui', 'sdk-components'],
      allowDev: [],
      allowPeer: [],
      allowedPeerExternals: ['react'],
      allowedEntryFields: ['exports'],
      allowedExports: ['.'],
    },
    'eqv-core': {
      description: 'EQV core.',
      allow: [],
      allowDev: [],
      allowPeer: [],
      allowedPeerExternals: [],
      allowedEntryFields: ['exports'],
      allowedExports: ['.'],
    },
    'eqv-renderer': {
      description: 'EQV renderer.',
      allow: ['eqv-core'],
      allowDev: [],
      allowPeer: [],
      allowedPeerExternals: ['react'],
      allowedEntryFields: ['exports'],
      allowedExports: ['.'],
    },
    'eqv-ui': {
      description: 'EQV UI.',
      allow: ['eqv-core', 'sdk-ui'],
      allowDev: [],
      allowPeer: ['sdk-ui'],
      allowedPeerExternals: ['react'],
      allowedEntryFields: ['exports'],
      allowedExports: ['.'],
    },
    'eqv-replay': {
      description: 'EQV replay.',
      allow: ['eqv-core', 'eqv-ui', 'sdk-ui'],
      allowDev: [],
      allowPeer: ['sdk-ui'],
      allowedPeerExternals: ['react'],
      allowedEntryFields: ['exports'],
      allowedExports: ['.'],
    },
    'eqv-editor': {
      description: 'EQV editor.',
      allow: ['eqv-core', 'eqv-renderer', 'eqv-ui', 'sdk-ui'],
      allowDev: ['eqv-replay', 'eqv-views'],
      allowPeer: ['sdk-ui'],
      allowedPeerExternals: ['react'],
      allowedEntryFields: ['exports'],
      allowedExports: ['.'],
    },
    'eqv-views': {
      description: 'EQV views.',
      allow: ['eqv-core', 'eqv-renderer', 'eqv-replay', 'eqv-ui', 'sdk-ui'],
      allowDev: [],
      allowPeer: ['sdk-ui'],
      allowedPeerExternals: ['react'],
      allowedEntryFields: ['exports'],
      allowedExports: ['.'],
    },
    menu: {
      description: 'Menu.',
      allow: ['sdk-contracts', 'sdk-ui'],
      allowDev: [],
      allowPeer: [],
      allowedPeerExternals: ['react'],
      allowedEntryFields: ['exports'],
      allowedExports: ['.', './mock'],
    },
    'app-platform-api': {
      description: 'API.',
      allow: ['eqv-core'],
      allowDev: ['sdk-contracts'],
      allowPeer: [],
      allowedPeerExternals: [],
      allowedEntryFields: ['main'],
      allowedExports: [],
    },
    tooling: {
      description: 'Tooling.',
      allow: [],
      allowDev: ['tooling'],
      allowPeer: [],
      allowedPeerExternals: [],
      allowedEntryFields: ['exports'],
      allowedExports: ['.'],
    },
    ops: {
      description: 'Ops.',
      allow: [],
      allowDev: [],
      allowPeer: [],
      allowedPeerExternals: [],
      allowedEntryFields: [],
      allowedExports: [],
    },
  },
  ownerPublicEntries: {},
  owners: {
    'apps/platform-api': 'app-platform-api',
    'menus/alpha/one': 'menu',
    'menus/alpha/two': 'menu',
    ops: 'ops',
    'packages/eqv/core': 'eqv-core',
    'packages/eqv/editor': 'eqv-editor',
    'packages/eqv/renderer': 'eqv-renderer',
    'packages/eqv/replay': 'eqv-replay',
    'packages/eqv/ui': 'eqv-ui',
    'packages/eqv/views': 'eqv-views',
    'packages/host/app-host': 'host-app-host',
    'packages/sdk/components': 'sdk-components',
    'packages/sdk/contracts': 'sdk-contracts',
    'packages/sdk/ui': 'sdk-ui',
    tooling: 'tooling',
  },
  supportedContexts: {
    ops: { owner: 'ops', disposition: 'non-package-root', reason: 'Ops.' },
    tooling: { owner: 'tooling', disposition: 'non-package-root', reason: 'Tooling.' },
  },
  rootManifest: {
    role: 'tooling',
    disposition: 'workspace-root',
    allowedFields: ['name', 'private'],
  },
  nonWorkspaceManifestDispositions: {},
  ignoredTopLevelDirs: [],
  packageShapedPrefixes: ['apps/', 'menus/', 'packages/', 'platform/'],
  allowedExternalAliases: [
    {
      importer: 'tooling',
      dep: 'typescript7',
      spec: 'npm:typescript@7.0.2',
      reason: 'Pinned compiler alias.',
    },
  ],
  serverModules: {
    roles: {
      'server-platform': { description: 'Platform.', allow: ['server-platform'] },
      'server-reference': {
        description: 'Reference.',
        allow: ['server-platform', 'server-reference'],
      },
    },
    modules: {
      'platform-entity-read': 'server-platform',
    },
  },
};

function makeSynthFixture(mutate = () => {}) {
  const policy = decodeOwnersPolicy(JSON.stringify(SYNTH_POLICY));
  const dirs = Object.keys(SYNTH_POLICY.owners).filter((d) => d !== 'tooling' && d !== 'ops');
  const workspaceMembers = [
    { dir: '.', name: 'synth-root' },
    ...dirs.map((dir) => ({ dir, name: `@synth/${dir.replaceAll('/', '-')}` })),
  ];
  const manifests = { '.': { name: 'synth-root', private: true } };
  for (const m of workspaceMembers) {
    if (m.dir === '.') continue;
    manifests[m.dir] = { name: m.name, private: true };
  }
  manifests['apps/platform-api'].main = 'dist/index.js';
  const trackedPaths = [
    'package.json',
    'pnpm-workspace.yaml',
    ...workspaceMembers.filter((m) => m.dir !== '.').map((m) => `${m.dir}/package.json`),
    'apps/platform-api/src/modules/platform-entity-read/index.ts',
    'menus/alpha/one/src/mock/index.ts',
    'ops/platform-api/paths.mjs',
    'tooling/check.mjs',
  ];
  const observations = { trackedPaths, workspaceMembers, manifests };
  mutate({ policy, observations });
  return evaluateOwnership({ policy, observations });
}

before(() => {
  TPL = tmp('owners-tpl-');
  git(TPL, 'init', '-b', 'main');
  git(TPL, 'config', 'core.autocrlf', 'false');
  write(TPL, 'package.json', { name: 'owners-gate-test', private: true });
  write(TPL, 'pnpm-workspace.yaml', 'packages:\n  - apps/*\n  - menus/*/*\n  - packages/*/*\n');
  write(TPL, 'ops/platform-api/paths.mjs', 'export {};\n');
  write(TPL, SURFACES_REL, { surfaces: [] });
  write(TPL, BASELINE_REL, { total: 0, pairs: [] });
  write(TPL, OWNERS_REL, SYNTH_POLICY);
  for (const dir of Object.keys(SYNTH_POLICY.owners)) {
    if (dir === 'tooling' || dir === 'ops') continue;
    write(TPL, `${dir}/package.json`, {
      name: `@synth/${dir.replaceAll('/', '-')}`,
      private: true,
      ...(dir === 'apps/platform-api' ? { main: 'dist/index.js' } : {}),
    });
  }
  write(TPL, 'apps/platform-api/src/modules/platform-entity-read/index.ts', 'export {};\n');
  write(TPL, 'menus/alpha/one/src/mock/index.ts', 'export {};\n');
  write(TPL, 'tooling/check.mjs', 'export {};\n');
  commit(TPL, 'template');
});

after(() => {
  for (const d of TEMPS) rmSync(d, { recursive: true, force: true });
});

test('live repository satisfies owners.json with platform-entity-read as server-platform', () => {
  const policy = decodeOwnersPolicy(readFileSync(join(REPO_ROOT, OWNERS_REL), 'utf8'));
  assert.equal(policy.serverModules.modules['platform-entity-read'], 'server-platform');
  const observations = collectOwnershipObservations(REPO_ROOT);
  assert.deepEqual(evaluateOwnership({ policy, observations }).findings, []);
});

test('positive controls pass: registered platform module, App Host -> components, EQV peer with order, declared runtime dependency', () => {
  const res = makeSynthFixture(({ observations }) => {
    const m = observations.manifests;
    m['packages/host/app-host'].dependencies = {
      '@synth/packages-sdk-components': 'workspace:*',
    };
    m['packages/eqv/ui'].peerDependencies = {
      '@synth/packages-sdk-ui': 'workspace:*',
      react: '^19.0.0',
    };
    m['packages/eqv/editor'].dependencies = {
      '@synth/packages-eqv-core': 'workspace:*',
      '@synth/packages-eqv-renderer': 'workspace:*',
      '@synth/packages-eqv-ui': 'workspace:*',
    };
    m['packages/eqv/editor'].devDependencies = {
      '@synth/packages-eqv-replay': 'workspace:*',
      '@synth/packages-eqv-views': 'workspace:*',
    };
    m['menus/alpha/one'].dependencies = {
      '@synth/packages-sdk-ui': 'workspace:*',
    };
    m['apps/platform-api'].dependencies = {
      '@synth/packages-eqv-core': 'workspace:*',
    };
    m['packages/eqv/views'].dependencies = {
      '@synth/packages-eqv-core': 'workspace:*',
      '@synth/packages-eqv-renderer': 'workspace:*',
      '@synth/packages-eqv-replay': 'workspace:*',
      '@synth/packages-eqv-ui': 'workspace:*',
    };
  });
  assert.deepEqual(res.findings, []);
});

test('reconciliation faults fail: manifestless menu, unassigned/unexpected owner, server module, missing/duplicate workspace name, unowned root', () => {
  const manifestless = makeSynthFixture(({ observations }) => {
    observations.trackedPaths.push('menus/alpha/orphan/src/index.ts');
  });
  assert.ok(
    manifestless.findings.some(
      (f) => f.rule === 'manifestless-package' && f.context === 'menus/alpha/orphan',
    ),
  );

  const unassignedMod = makeSynthFixture(({ observations }) => {
    observations.trackedPaths.push('apps/platform-api/src/modules/new-mod/index.ts');
  });
  assert.ok(
    unassignedMod.findings.some(
      (f) =>
        f.rule === 'unassigned-server-module' &&
        f.message.includes('serverModules.modules["new-mod"]'),
    ),
  );

  const strayMod = makeSynthFixture(({ observations }) => {
    observations.trackedPaths.push('apps/platform-api/src/modules/stray.ts');
  });
  assert.ok(strayMod.findings.some((f) => f.rule === 'stray-server-module'));

  const missingName = makeSynthFixture(({ observations }) => {
    observations.workspaceMembers.find((m) => m.dir === 'menus/alpha/one').name = '';
  });
  assert.ok(missingName.findings.some((f) => f.rule === 'missing-workspace-name'));

  const dupName = makeSynthFixture(({ observations }) => {
    observations.workspaceMembers.find((m) => m.dir === 'menus/alpha/two').name =
      observations.workspaceMembers.find((m) => m.dir === 'menus/alpha/one').name;
  });
  assert.ok(dupName.findings.some((f) => f.rule === 'duplicate-workspace-name'));

  const unexpectedOwner = makeSynthFixture(({ policy }) => {
    policy.owners['menus/alpha/deleted'] = 'menu';
  });
  assert.ok(
    unexpectedOwner.findings.some(
      (f) => f.rule === 'unexpected-owner' && f.context === 'menus/alpha/deleted',
    ),
  );

  const unownedRoot = makeSynthFixture(({ observations }) => {
    observations.trackedPaths.push('extra/file.ts');
  });
  assert.ok(
    unownedRoot.findings.some((f) => f.rule === 'unowned-candidate' && f.context === 'extra'),
  );

  const unregisteredManifest = makeSynthFixture(({ observations }) => {
    observations.trackedPaths.push('menus/alpha/unlisted/package.json');
    observations.manifests['menus/alpha/unlisted'] = { name: '@synth/unlisted' };
  });
  assert.ok(unregisteredManifest.findings.some((f) => f.rule === 'unregistered-manifest'));
});

test('a spec folder before its package exists passes; source in the same folder fails', () => {
  const spec = makeSynthFixture(({ observations }) => {
    observations.trackedPaths.push('menus/alpha/draft/docs/menu-spec.md');
  });
  assert.deepEqual(spec.findings, []);
  const source = makeSynthFixture(({ observations }) => {
    observations.trackedPaths.push('menus/alpha/draft/docs/sample.ts');
  });
  assert.deepEqual(
    source.findings.map((f) => `${f.rule} ${f.context}`),
    ['manifestless-package menus/alpha/draft'],
  );
});

test('declaration faults fail: peer-menu dep, EQV order, disguised local alias, forbidden peer, disallowed manifest field and public entry', () => {
  const peerMenu = makeSynthFixture(({ observations }) => {
    observations.manifests['menus/alpha/one'].dependencies = {
      '@synth/menus-alpha-two': 'workspace:*',
    };
  });
  assert.ok(
    peerMenu.findings.some(
      (f) => f.rule === 'disallowed-dependency' && f.message.includes('(menu)'),
    ),
  );

  const eqvOrder = makeSynthFixture(({ observations }) => {
    observations.manifests['packages/eqv/renderer'].dependencies = {
      '@synth/packages-eqv-ui': 'workspace:*',
    };
    observations.manifests['packages/eqv/editor'].dependencies = {
      '@synth/packages-eqv-views': 'workspace:*',
    };
  });
  assert.equal(eqvOrder.findings.filter((f) => f.rule === 'disallowed-dependency').length, 2);

  const localAliases = makeSynthFixture(({ observations }) => {
    observations.manifests['menus/alpha/one'].dependencies = {
      sneaky: 'npm:@synth/menus-alpha-two@1.0.0',
      rel: 'file:../two',
      ws: 'workspace:^',
      range: '@synth/packages-sdk-ui',
      '@synth/packages-sdk-contracts': '^1.0.0',
    };
  });
  assert.equal(localAliases.findings.filter((f) => f.rule === 'disallowed-local-alias').length, 4);

  const forbiddenPeer = makeSynthFixture(({ observations }) => {
    observations.manifests['menus/alpha/one'].peerDependencies = {
      '@synth/packages-sdk-ui': 'workspace:*',
      fastify: '^5.0.0',
    };
  });
  assert.equal(
    forbiddenPeer.findings.filter((f) => f.rule === 'disallowed-peer-dependency').length,
    2,
  );

  const badFieldAndEntry = makeSynthFixture(({ observations }) => {
    observations.manifests['menus/alpha/one'].main = './src/index.ts';
    observations.manifests['menus/alpha/one'].exports = {
      '.': './src/index.ts',
      './internal': './src/internal.ts',
    };
  });
  assert.ok(
    badFieldAndEntry.findings.some(
      (f) => f.rule === 'disallowed-manifest-field' && f.message.includes("field 'main'"),
    ),
  );
  assert.ok(
    badFieldAndEntry.findings.some(
      (f) => f.rule === 'disallowed-public-entry' && f.message.includes("entry './internal'"),
    ),
  );

  // C5: root manifest disposition rejects peer/runtime deps without covering child directories.
  const rootPeer = makeSynthFixture(({ observations }) => {
    observations.manifests['.'].peerDependencies = {
      '@synth/menus-alpha-one': 'workspace:*',
    };
    observations.manifests['.'].dependencies = {
      lodash: '^4.17.21',
    };
    observations.trackedPaths.push('unowned-root-child/file.ts');
  });
  assert.ok(
    rootPeer.findings.some(
      (f) =>
        f.rule === 'disallowed-peer-dependency' &&
        f.context === 'package.json' &&
        f.message.includes("'@synth/menus-alpha-one'"),
    ),
  );
  assert.ok(
    rootPeer.findings.some(
      (f) =>
        f.rule === 'disallowed-manifest-field' &&
        f.context === 'package.json' &&
        f.message.includes("field 'dependencies'"),
    ),
  );
  assert.ok(
    rootPeer.findings.some(
      (f) => f.rule === 'unowned-candidate' && f.context === 'unowned-root-child',
    ),
  );
});

test('decoder rejects a second owner for one directory or module, and unknown roles', () => {
  const text = JSON.stringify(SYNTH_POLICY);
  for (const row of ['"menus/alpha/one":"menu"', '"platform-entity-read":"server-platform"'])
    assert.throws(
      () => decodeOwnersPolicy(text.replace(row, `${row},${row}`)),
      /duplicate JSON key/,
    );
  const badRole = structuredClone(SYNTH_POLICY);
  badRole.owners['menus/alpha/one'] = 'no-such-role';
  assert.throws(() => decodeOwnersPolicy(JSON.stringify(badRole)), /unknown role/);
});

test('check-boundaries.mjs enforces owners.json (exit 1), with repaired twins', () => {
  const repo = cloneTpl();

  // Named positives through the public CLI (using actual EQV peer direction).
  write(repo, 'packages/host/app-host/package.json', {
    name: '@synth/packages-host-app-host',
    private: true,
    dependencies: { '@synth/packages-sdk-components': 'workspace:*' },
  });
  write(repo, 'packages/eqv/ui/package.json', {
    name: '@synth/packages-eqv-ui',
    private: true,
    peerDependencies: { '@synth/packages-sdk-ui': 'workspace:*', react: '^19.0.0' },
  });
  write(repo, 'menus/alpha/one/package.json', {
    name: '@synth/menus-alpha-one',
    private: true,
    dependencies: { '@synth/packages-sdk-ui': 'workspace:*' },
  });
  const posRes = runCheck(repo);
  assert.equal(posRes.status, 0, posRes.output);

  // Red faults through the public CLI (exit 1, expected rule and operands) + repaired green twins.
  const menuOneBase = { name: '@synth/menus-alpha-one', private: true };
  const menuTwoBase = { name: '@synth/menus-alpha-two', private: true };
  const rootPkgBase = { name: 'owners-gate-test', private: true };
  const cases = [
    [
      'manifestless menu',
      (r) => write(r, 'menus/alpha/orphan/src/index.ts', 'export {};\n'),
      (r) => rmSync(join(r, 'menus/alpha/orphan'), { recursive: true, force: true }),
      [/\[manifestless-package\]/, /menus\/alpha\/orphan/, /menus\/alpha\/orphan\/src\/index\.ts/],
    ],
    [
      'unassigned module',
      (r) => write(r, 'apps/platform-api/src/modules/stray-mod/index.ts', 'export {};\n'),
      (r) =>
        rmSync(join(r, 'apps/platform-api/src/modules/stray-mod'), {
          recursive: true,
          force: true,
        }),
      [
        /\[unassigned-server-module\]/,
        /apps\/platform-api\/src\/modules\/stray-mod/,
        /serverModules\.modules\["stray-mod"\]/,
      ],
    ],
    [
      'peer-menu dep',
      (r) =>
        write(r, 'menus/alpha/one/package.json', {
          ...menuOneBase,
          dependencies: { '@synth/menus-alpha-two': 'workspace:*' },
        }),
      (r) =>
        write(r, 'menus/alpha/one/package.json', {
          ...menuOneBase,
          dependencies: { '@synth/packages-sdk-ui': 'workspace:*' },
        }),
      [
        /\[disallowed-dependency\]/,
        /menus\/alpha\/one\/package\.json \(dependencies\)/,
        /@synth\/menus-alpha-two/,
        /\(menu\)/,
      ],
    ],
    [
      'disguised local alias',
      (r) =>
        write(r, 'menus/alpha/one/package.json', {
          ...menuOneBase,
          dependencies: { alias: 'npm:@synth/menus-alpha-two@0.0.1' },
        }),
      (r) =>
        write(r, 'menus/alpha/one/package.json', {
          ...menuOneBase,
          dependencies: { '@synth/packages-sdk-ui': 'workspace:*' },
        }),
      [
        /\[disallowed-local-alias\]/,
        /menus\/alpha\/one\/package\.json \(dependencies\)/,
        /'alias'/,
        /npm:@synth\/menus-alpha-two@0\.0\.1/,
        /menus\/alpha\/two/,
      ],
    ],
    [
      'forbidden peer declaration',
      (r) =>
        write(r, 'menus/alpha/one/package.json', {
          ...menuOneBase,
          peerDependencies: { '@synth/packages-sdk-ui': 'workspace:*' },
        }),
      (r) =>
        write(r, 'menus/alpha/one/package.json', {
          ...menuOneBase,
          dependencies: { '@synth/packages-sdk-ui': 'workspace:*' },
        }),
      [
        /\[disallowed-peer-dependency\]/,
        /menus\/alpha\/one\/package\.json \(peerDependencies\)/,
        /@synth\/packages-sdk-ui/,
        /\(sdk-ui\)/,
      ],
    ],
    [
      'missing workspace name',
      (r) => write(r, 'menus/alpha/one/package.json', { private: true }),
      (r) => write(r, 'menus/alpha/one/package.json', menuOneBase),
      [/\[missing-workspace-name\]/, /menus\/alpha\/one/],
    ],
    [
      'duplicate workspace name',
      (r) =>
        write(r, 'menus/alpha/two/package.json', { name: '@synth/menus-alpha-one', private: true }),
      (r) => write(r, 'menus/alpha/two/package.json', menuTwoBase),
      [
        /\[duplicate-workspace-name\]/,
        /menus\/alpha\/two/,
        /@synth\/menus-alpha-one/,
        /menus\/alpha\/one/,
      ],
    ],
    [
      'root manifest peer dependency',
      (r) =>
        write(r, 'package.json', {
          ...rootPkgBase,
          peerDependencies: { '@synth/menus-alpha-one': 'workspace:*' },
        }),
      (r) => write(r, 'package.json', rootPkgBase),
      [
        /\[disallowed-peer-dependency\]/,
        /package\.json \(peerDependencies\)/,
        /@synth\/menus-alpha-one/,
        /\[disallowed-manifest-field\]/,
      ],
    ],
    [
      'menu runtime dependency on root',
      (r) =>
        write(r, 'menus/alpha/one/package.json', {
          ...menuOneBase,
          dependencies: { 'owners-gate-test': 'workspace:*' },
        }),
      (r) =>
        write(r, 'menus/alpha/one/package.json', {
          ...menuOneBase,
          dependencies: { '@synth/packages-sdk-ui': 'workspace:*' },
        }),
      [
        /\[disallowed-dependency\]/,
        /menus\/alpha\/one\/package\.json \(dependencies\)/,
        /owners-gate-test/,
        /\(tooling\)/,
      ],
    ],
  ];
  cases.push([
    'unexpected owner',
    (r) => {
      const extra = structuredClone(SYNTH_POLICY);
      extra.owners['menus/alpha/deleted'] = 'menu';
      write(r, OWNERS_REL, extra);
    },
    (r) => write(r, OWNERS_REL, SYNTH_POLICY),
    [/\[unexpected-owner\]/, /menus\/alpha\/deleted/, /'menu'/],
  ]);
  for (const [label, mutate, repair, expectedPatterns] of cases) {
    const faulty = cloneTpl();
    mutate(faulty);
    const res = runCheck(faulty);
    assert.equal(res.status, 1, `${label}:\n${res.output}`);
    for (const pat of expectedPatterns) assert.match(res.output, pat, `${label} pattern ${pat}`);

    repair(faulty);
    const fixedRes = runCheck(faulty);
    assert.equal(fixedRes.status, 0, `${label} repaired:\n${fixedRes.output}`);
  }

  // Missing ownership evidence (invalid pnpm output) fails.
  const fakeBin = tmp('owners-bin-');
  writeFileSync(join(fakeBin, 'pnpm'), '#!/bin/sh\necho "not-json"\n', { mode: 0o755 });
  const evRes = runCheck(repo, { PATH: `${fakeBin}:${process.env.PATH ?? ''}` });
  assert.equal(evRes.status, 1, evRes.output);
  assert.match(evRes.output, /\[owners-unreadable\]/);
});
