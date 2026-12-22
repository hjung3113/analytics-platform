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
import { openSnapshot } from './snapshot.mjs';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const ARCH_DIR = fileURLToPath(new URL('./', import.meta.url));
const GATE_FILES = ['check-gate.mjs', 'snapshot.mjs', 'policy-approval.mjs', 'owners.mjs'];
const SURFACES_REL = 'tooling/architecture/check-boundaries.surfaces.json';
const BASELINE_REL = 'tooling/architecture/check-boundaries.baseline.json';
const SCHEMA_OWNERS_REL = 'tooling/architecture/check-boundaries.schema-owners.json';
const SCHEMA_BASELINE_REL = 'tooling/architecture/check-boundaries.schema-baseline.json';
const FIXTURE_SCRIPT = 'tooling/architecture/check-gate.test.mjs';
const TRAILER_KEY = 'Architecture-Policy-Growth';
const NODE_PIN = process.versions.node;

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
const runGate = (cwd, args) => {
  const res = spawnSync(process.execPath, [join(ARCH_DIR, 'check-gate.mjs'), ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ARCH_GATE_TEST_ALLOW_EXTERNAL_ROOT: '1' },
  });
  return { ...res, output: `${res.stdout ?? ''}${res.stderr ?? ''}` };
};
const printDigest = (cwd, base, head) => {
  const res = runGate(cwd, [
    '--root',
    cwd,
    '--event',
    'pull_request',
    '--base',
    base,
    '--head',
    head,
    '--print-digest',
  ]);
  assert.equal(res.status, 0, res.output);
  const m = /digest:\s*([0-9a-f]{64})/.exec(res.output);
  assert.ok(m, res.output);
  return m[1];
};

const SYNTH_POLICY = {
  schemaVersion: 1,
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
  nonWorkspaceManifestDispositions: {},
  ignoredTopLevelDirs: [],
  packageShapedPrefixes: ['apps/', 'menus/', 'packages/', 'platform/'],
  devMockRoots: {
    directories: ['apps/platform-web/src/dev'],
    menuMockSubdir: 'src/mock',
    reason: 'Dev and mock roots.',
  },
  allowedExternalAliases: [
    {
      importer: 'tooling',
      dep: 'typescript7',
      spec: 'npm:typescript@7.0.2',
      reason: 'Pinned compiler alias.',
    },
  ],
  serverModules: {
    root: 'apps/platform-api/src/modules',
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
  const policy = decodeOwnersPolicy(JSON.stringify(SYNTH_POLICY), OWNERS_REL);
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
  const observations = {
    trackedPaths,
    trackedManifests: trackedPaths.filter(
      (p) => p === 'package.json' || p.endsWith('/package.json'),
    ),
    workspaceMembers,
    manifests,
  };
  mutate({ policy, observations });
  return evaluateOwnership({ policy, observations });
}

before(() => {
  TPL = tmp('owners-tpl-');
  git(TPL, 'init', '-b', 'main');
  git(TPL, 'config', 'core.autocrlf', 'false');
  write(TPL, '.nvmrc', `${NODE_PIN}\n`);
  write(TPL, 'package.json', { name: 'owners-gate-test', private: true });
  write(TPL, 'pnpm-workspace.yaml', 'packages:\n  - apps/*\n  - menus/*/*\n  - packages/*/*\n');
  write(TPL, 'ops/platform-api/paths.mjs', "export const FEATURE_BACKEND = 'apps/platform-api';\n");
  write(TPL, SURFACES_REL, { surfaces: [] });
  write(TPL, BASELINE_REL, { total: 0, pairs: [] });
  write(TPL, SCHEMA_OWNERS_REL, { owners: [], sharedReads: {} });
  write(TPL, SCHEMA_BASELINE_REL, { total: 0, pairs: [] });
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
  for (const f of GATE_FILES)
    write(TPL, `tooling/architecture/${f}`, readFileSync(join(ARCH_DIR, f), 'utf8'));
  write(TPL, FIXTURE_SCRIPT, "import { test } from 'node:test';\ntest('ok', () => {});\n");
  commit(TPL, 'template');
});

after(() => {
  for (const d of TEMPS) rmSync(d, { recursive: true, force: true });
});

test('live repository satisfies owners.json with platform-entity-read as server-platform and separate dev/mock roots', () => {
  const snapshot = openSnapshot({
    root: REPO_ROOT,
    headSha: 'HEAD',
    mode: 'push',
    allowWorkingTree: true,
  });
  const policy = decodeOwnersPolicy(readFileSync(join(REPO_ROOT, OWNERS_REL), 'utf8'), OWNERS_REL);
  assert.equal(policy.serverModules.modules['platform-entity-read'], 'server-platform');
  const observations = collectOwnershipObservations(snapshot);
  const res = evaluateOwnership({ policy, observations });
  assert.deepEqual(res.findings, []);
  assert.ok(res.devMockRoots.some((r) => r.path === 'apps/platform-web/src/dev'));
  assert.ok(res.devMockRoots.some((r) => r.kind === 'menu-mock'));
  assert.equal(res.summary.workspaceMembers, 63);
  assert.equal(res.summary.serverModules, 35);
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
  assert.deepEqual(res.devMockRoots, [
    { path: 'menus/alpha/one/src/mock', kind: 'menu-mock', owner: 'menus/alpha/one' },
  ]);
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
        f.operands.suggestedKey === 'serverModules.modules.new-mod',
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
    observations.trackedManifests.push('menus/alpha/unlisted/package.json');
    observations.manifests['menus/alpha/unlisted'] = { name: '@synth/unlisted' };
  });
  assert.ok(unregisteredManifest.findings.some((f) => f.rule === 'unregistered-manifest'));
});

test('declaration faults fail: peer-menu dep, EQV order, disguised local alias, forbidden peer, disallowed manifest field and public entry', () => {
  const peerMenu = makeSynthFixture(({ observations }) => {
    observations.manifests['menus/alpha/one'].dependencies = {
      '@synth/menus-alpha-two': 'workspace:*',
    };
  });
  assert.ok(
    peerMenu.findings.some(
      (f) => f.rule === 'disallowed-dependency' && f.operands.targetRole === 'menu',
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
      (f) => f.rule === 'disallowed-manifest-field' && f.operands.field === 'main',
    ),
  );
  assert.ok(
    badFieldAndEntry.findings.some(
      (f) => f.rule === 'disallowed-public-entry' && f.operands.entry === './internal',
    ),
  );
});

test('decoder rejects duplicate keys, unknown roles, and wrong serverModules.root', () => {
  assert.throws(
    () => decodeOwnersPolicy('{"schemaVersion":1,"schemaVersion":1}', OWNERS_REL),
    /duplicate JSON key/,
  );
  const badRole = structuredClone(SYNTH_POLICY);
  badRole.owners['menus/alpha/one'] = 'no-such-role';
  assert.throws(() => decodeOwnersPolicy(JSON.stringify(badRole), OWNERS_REL), /unknown role/);

  const badRoot = structuredClone(SYNTH_POLICY);
  badRoot.serverModules.root = 'apps/other/src/modules';
  assert.throws(
    () => decodeOwnersPolicy(JSON.stringify(badRoot), OWNERS_REL),
    /serverModules\.root/,
  );
});

test('check-gate.mjs enforces owners policy (exit 1) and Architecture-Policy-Growth v2 approval on owners.json', () => {
  const repo = cloneTpl();
  const base = commit(repo, 'base');

  // Permitted positive run.
  const ok = runGate(repo, ['--root', repo, '--event', 'push', '--head', base]);
  assert.equal(ok.status, 0, ok.output);
  assert.match(ok.output, /devMockRoots=1/);

  // Red faults through the public CLI (exit 1, expected rule & operands).
  const cases = [
    [
      'manifestless menu',
      (r) => write(r, 'menus/alpha/orphan/src/index.ts', 'export {};\n'),
      /\[manifestless-package\]/,
    ],
    [
      'unassigned module',
      (r) => write(r, 'apps/platform-api/src/modules/stray-mod/index.ts', 'export {};\n'),
      /\[unassigned-server-module\]/,
    ],
    [
      'peer-menu dep',
      (r) =>
        write(r, 'menus/alpha/one/package.json', {
          name: '@synth/menus-alpha-one',
          private: true,
          dependencies: { '@synth/menus-alpha-two': 'workspace:*' },
        }),
      /\[disallowed-dependency\]/,
    ],
    [
      'disguised local alias',
      (r) =>
        write(r, 'menus/alpha/one/package.json', {
          name: '@synth/menus-alpha-one',
          private: true,
          dependencies: { alias: 'npm:@synth/menus-alpha-two@0.0.1' },
        }),
      /\[disallowed-local-alias\]/,
    ],
    [
      'forbidden peer declaration',
      (r) =>
        write(r, 'menus/alpha/one/package.json', {
          name: '@synth/menus-alpha-one',
          private: true,
          peerDependencies: { '@synth/packages-sdk-ui': 'workspace:*' },
        }),
      /\[disallowed-peer-dependency\]/,
    ],
  ];
  for (const [label, mutate, expected] of cases) {
    const r = cloneTpl();
    const b = commit(r, `base ${label}`);
    git(r, 'checkout', '-b', 'fault');
    mutate(r);
    const h = commit(r, `fault ${label}`);
    const res = runGate(r, ['--root', r, '--event', 'pull_request', '--base', b, '--head', h]);
    assert.equal(res.status, 1, `${label}:\n${res.output}`);
    assert.match(res.output, expected, label);
  }

  // Growth in owners.json requires v2 approval trailer; formatting and shrink stay free.
  const gRepo = cloneTpl();
  const gBase = commit(gRepo, 'g base');
  git(gRepo, 'checkout', '-b', 'fmt');
  write(gRepo, OWNERS_REL, `${JSON.stringify(SYNTH_POLICY)}\n`);
  const fmtHead = commit(gRepo, 'reformat owners');
  assert.equal(
    runGate(gRepo, ['--root', gRepo, '--event', 'pull_request', '--base', gBase, '--head', fmtHead])
      .status,
    0,
  );

  git(gRepo, 'checkout', '-b', 'grow', gBase);
  const grown = structuredClone(SYNTH_POLICY);
  grown.roles.menu.allow.push('eqv-core');
  write(gRepo, OWNERS_REL, grown);
  const gHead = commit(gRepo, 'widen menu role');
  const unapproved = runGate(gRepo, [
    '--root',
    gRepo,
    '--event',
    'pull_request',
    '--base',
    gBase,
    '--head',
    gHead,
  ]);
  assert.equal(unapproved.status, 1, unapproved.output);
  assert.match(unapproved.output, /missing-trailer/);
  const digest = printDigest(gRepo, gBase, gHead);
  git(
    gRepo,
    'commit',
    '--amend',
    '--allow-empty',
    '-m',
    `widen\n\n${TRAILER_KEY}: #4464 v2 ${digest} test`,
  );
  const approvedHead = git(gRepo, 'rev-parse', 'HEAD');
  const approved = runGate(gRepo, [
    '--root',
    gRepo,
    '--event',
    'pull_request',
    '--base',
    gBase,
    '--head',
    approvedHead,
  ]);
  assert.equal(approved.status, 0, approved.output);

  // Shrink back is free (no trailer needed).
  git(gRepo, 'checkout', '-b', 'shrink', approvedHead);
  write(gRepo, OWNERS_REL, SYNTH_POLICY);
  const sHead = commit(gRepo, 'shrink menu role');
  assert.equal(
    runGate(gRepo, [
      '--root',
      gRepo,
      '--event',
      'pull_request',
      '--base',
      approvedHead,
      '--head',
      sHead,
    ]).status,
    0,
  );
});
