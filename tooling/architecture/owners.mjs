// Owner reconciliation and manifest roles from owners.json (#4464), run by check-boundaries.mjs.
// `evaluateOwnership` is pure: it performs no I/O and consults no exception ledger.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, posix, relative, sep } from 'node:path';
import { FEATURE_BACKEND } from '../../ops/platform-api/paths.mjs';

export const OWNERS_REL = 'tooling/architecture/owners.json';
const SERVER_MODULES_ROOT = `${FEATURE_BACKEND}/src/modules`;
const DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
];
const ENTRY_FIELDS = [
  'exports',
  'main',
  'module',
  'types',
  'typings',
  'imports',
  'bin',
  'files',
  'publishConfig',
  'sideEffects',
  'ap',
  'peerDependenciesMeta',
];
const DOC_NAMES = new Set(['AGENTS.md', 'CLAUDE.md', 'CHANGELOG.md', 'README.md']);
// A menu or platform page may hold its spec folder before its package exists (menu-dev writes it first).
const SPEC_DOC = /^(?:menus\/[^/]+\/[^/]+|platform\/[^/]+)\/docs\/.*\.md$/;

// JSON.parse keeps the last of two equal keys, which would hide a second owner for one directory.
function assertUniqueKeys(text) {
  const stack = [];
  for (const [token, colon] of text.matchAll(/"(?:[^"\\]|\\.)*"(\s*:)?|[{}]/g)) {
    if (token === '{') stack.push(new Set());
    else if (token === '}') stack.pop();
    else if (colon !== undefined) {
      const key = JSON.parse(token.slice(0, -colon.length));
      if (stack.at(-1).has(key)) throw new Error(`${OWNERS_REL}: duplicate JSON key '${key}'`);
      stack.at(-1).add(key);
    }
  }
}

export function decodeOwnersPolicy(text) {
  const policy = JSON.parse(text);
  assertUniqueKeys(text);
  const known = (roles, role, label) => {
    if (!Object.hasOwn(roles, role))
      throw new Error(`${OWNERS_REL}: ${label}: unknown role '${role}'`);
  };
  for (const [dir, role] of Object.entries(policy.owners))
    known(policy.roles, role, `owners.${dir}`);
  known(policy.roles, policy.rootManifest.role, 'rootManifest.role');
  for (const [name, role] of Object.entries(policy.serverModules.modules))
    known(policy.serverModules.roles, role, `serverModules.modules.${name}`);
  return policy;
}

/** Files git knows about, committed or not (a freshly generated menu counts), and pnpm's members. */
export function collectOwnershipObservations(root) {
  const run = (command, args) =>
    execFileSync(command, args, {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  const trackedPaths = run('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])
    .split('\0')
    .filter((path) => path && existsSync(join(root, path)));
  const realRoot = realpathSync(root);
  const workspaceMembers = JSON.parse(run('pnpm', ['-r', 'list', '--depth', '-1', '--json'])).map(
    (row) => ({
      dir: relative(realRoot, realpathSync(row.path)).split(sep).join('/') || '.',
      name: row.name ?? '',
    }),
  );
  const manifests = {};
  for (const path of trackedPaths) {
    if (path === 'package.json' || path.endsWith('/package.json'))
      manifests[posix.dirname(path)] = JSON.parse(readFileSync(join(root, path), 'utf8'));
  }
  return { trackedPaths, workspaceMembers, manifests };
}

function findCoveringDir(relPath, dirs) {
  for (let dir = posix.dirname(relPath); dir !== '.'; dir = posix.dirname(dir))
    if (dirs.has(dir)) return dir;
  return null;
}

// A map whose keys all lack a leading '.' is one condition object for the '.' subpath.
function exportKeys(field) {
  if (typeof field === 'string') return ['.'];
  const keys = Object.keys(field ?? {});
  return keys.length && keys.every((key) => !key.startsWith('.')) ? ['.'] : keys;
}

/** `observations = { trackedPaths, workspaceMembers, manifests }`; returns `{ findings }`. */
export function evaluateOwnership({ policy, observations }) {
  const findings = [];
  const add = (rule, context, message) => findings.push({ rule, context, message });

  const { trackedPaths, workspaceMembers, manifests } = observations;
  const trackedSet = new Set(trackedPaths);
  const memberDirs = new Set();
  const memberByName = new Map();

  // 1. Workspace members have a tracked manifest and a unique non-empty name.
  for (const { dir, name } of workspaceMembers) {
    memberDirs.add(dir);
    if (!name.trim())
      add('missing-workspace-name', dir, `${dir}: workspace member is missing a non-empty name`);
    else if (memberByName.has(name))
      add(
        'duplicate-workspace-name',
        dir,
        `${dir}: duplicate workspace name '${name}' (already claimed by ${memberByName.get(name)})`,
      );
    else memberByName.set(name, dir);
    const manifestRel = posix.join(dir, 'package.json');
    if (!trackedSet.has(manifestRel))
      add(
        'untracked-workspace-manifest',
        dir,
        `${dir}: workspace member manifest '${manifestRel}' is not tracked`,
      );
  }

  // 2. Every manifest is a member or a declared fixture.
  const fixtureDirs = Object.keys(policy.nonWorkspaceManifestDispositions);
  for (const dir of Object.keys(manifests)) {
    if (memberDirs.has(dir) || fixtureDirs.some((prefix) => `${dir}/`.startsWith(`${prefix}/`)))
      continue;
    const manifestRel = posix.join(dir, 'package.json');
    add(
      'unregistered-manifest',
      manifestRel,
      `${manifestRel}: tracked manifest is not a pnpm workspace member and has no disposition in nonWorkspaceManifestDispositions`,
    );
  }

  // 3. Members, supported non-package contexts and owners reconcile.
  const nonRootMemberDirs = [...memberDirs].filter((dir) => dir !== '.');
  for (const dir of nonRootMemberDirs) {
    if (!Object.hasOwn(policy.owners, dir))
      add(
        'unassigned-owner',
        dir,
        `${dir}: workspace member has no role assignment (add owners["${dir}"] in ${OWNERS_REL})`,
      );
  }
  const contextDirs = Object.keys(policy.supportedContexts);
  const contextOwners = new Set();
  for (const dir of contextDirs) {
    if (trackedPaths.some((path) => path === dir || path.startsWith(`${dir}/`)))
      contextOwners.add(policy.supportedContexts[dir].owner);
    else add('unexpected-context', dir, `${dir}: declared supported context has no tracked files`);
  }
  for (const [dir, role] of Object.entries(policy.owners)) {
    if (!memberDirs.has(dir) && !contextOwners.has(dir) && !contextDirs.includes(dir))
      add(
        'unexpected-owner',
        dir,
        `${dir}: owner assignment '${role}' matches neither a workspace member nor an active supported context`,
      );
  }

  // 4. Package-shaped directories and top-level roots have an owner.
  const ignoredTop = new Set(policy.ignoredTopLevelDirs);
  const ownedDirs = new Set([...nonRootMemberDirs, ...contextDirs]);
  const reported = new Set();
  for (const relPath of trackedPaths) {
    const parts = relPath.split('/');
    const top = parts[0];
    if (parts.length === 1 || ignoredTop.has(top) || findCoveringDir(relPath, ownedDirs)) continue;
    if (policy.packageShapedPrefixes.some((prefix) => relPath.startsWith(prefix))) {
      // Folder guides directly under the container folders, and spec folders, need no package.
      if ((DOC_NAMES.has(parts.at(-1)) && parts.length <= 3) || SPEC_DOC.test(relPath)) continue;
      const depth = top === 'menus' && parts.length >= 3 ? 3 : Math.min(2, parts.length - 1);
      const dir = parts.slice(0, depth).join('/');
      if (reported.has(dir)) continue;
      reported.add(dir);
      add(
        'manifestless-package',
        dir,
        `${dir}: tracked files under package-shaped directory have no owning workspace member or manifest (sample: ${relPath})`,
      );
    } else if (!reported.has(top)) {
      reported.add(top);
      add(
        'unowned-candidate',
        top,
        `${top}: tracked root has no owner or supportedContext disposition (sample: ${relPath})`,
      );
    }
  }

  // 5. Server module directories and serverModules.modules reconcile.
  const observedModules = new Set();
  for (const relPath of trackedPaths) {
    if (!relPath.startsWith(`${SERVER_MODULES_ROOT}/`)) continue;
    const [name, ...rest] = relPath.slice(SERVER_MODULES_ROOT.length + 1).split('/');
    if (rest.length) observedModules.add(name);
    else if (!DOC_NAMES.has(name))
      add(
        'stray-server-module',
        relPath,
        `${relPath}: stray file directly under ${SERVER_MODULES_ROOT} without a module directory owner`,
      );
  }
  for (const name of observedModules) {
    const dir = `${SERVER_MODULES_ROOT}/${name}`;
    if (!Object.hasOwn(policy.serverModules.modules, name))
      add(
        'unassigned-server-module',
        dir,
        `${dir}: server module has no role assignment (add serverModules.modules["${name}"] in ${OWNERS_REL})`,
      );
  }
  for (const name of Object.keys(policy.serverModules.modules)) {
    const dir = `${SERVER_MODULES_ROOT}/${name}`;
    if (!observedModules.has(name))
      add('unexpected-server-module', dir, `${dir}: assigned server module has no tracked files`);
  }

  // 6. Manifest declarations of every assigned member follow its role.
  const aliases = new Map(
    policy.allowedExternalAliases.map((alias) => [`${alias.importer}|${alias.dep}`, alias.spec]),
  );
  const rootAllowedFields = new Set(policy.rootManifest.allowedFields);
  const roleOf = (dir) => (dir === '.' ? policy.rootManifest.role : policy.owners[dir]);

  for (const dir of memberDirs) {
    const roleName = roleOf(dir);
    const pkg = manifests[dir];
    if (!roleName || !pkg) continue;
    const role = policy.roles[roleName];
    const isRoot = dir === '.';
    const manifestRel = posix.join(dir, 'package.json');
    const allowedEntryFields = new Set(role.allowedEntryFields);
    const allowedExports = new Set(policy.ownerPublicEntries[dir] ?? role.allowedExports);
    const allow = {
      dependencies: new Set(role.allow),
      optionalDependencies: new Set(role.allow),
      devDependencies: new Set([...role.allow, ...role.allowDev, ...policy.devToolRoles]),
      peerDependencies: new Set(role.allowPeer),
    };
    const allowedPeerExternals = new Set(role.allowedPeerExternals);
    const badField = (field, detail) =>
      add('disallowed-manifest-field', manifestRel, `${manifestRel}: field '${field}' ${detail}`);

    // 6a. Entry and exposure fields; the root manifest lists its permitted fields.
    if (isRoot) {
      for (const field of Object.keys(pkg))
        if (!rootAllowedFields.has(field))
          badField(
            field,
            `is not allowed for root manifest (disposition '${policy.rootManifest.disposition}', role '${roleName}')`,
          );
    } else {
      for (const field of ENTRY_FIELDS) {
        if (allowedEntryFields.has(field)) continue;
        const detail = `is not allowed for role '${roleName}'`;
        if (Object.hasOwn(pkg, field)) badField(field, detail);
        if (Object.hasOwn(pkg.publishConfig ?? {}, field))
          badField(`publishConfig.${field}`, detail);
      }
    }

    // 6b. Public export subpaths.
    if (!isRoot || rootAllowedFields.has('exports')) {
      for (const [label, field] of [
        ['exports', pkg.exports],
        ['publishConfig.exports', pkg.publishConfig?.exports],
      ]) {
        if (field === undefined) continue;
        for (const entry of exportKeys(field))
          if (!allowedExports.has(entry))
            add(
              'disallowed-public-entry',
              manifestRel,
              `${manifestRel}: ${label} entry '${entry}' is not allowed for '${dir}' (role '${roleName}')`,
            );
      }
    }

    // 6c. Dependency declarations.
    for (const field of DEPENDENCY_FIELDS) {
      for (const [dep, spec] of Object.entries(pkg[field] ?? {})) {
        const at = `${manifestRel} (${field})`;
        const alias = (message) => add('disallowed-local-alias', manifestRel, `${at}: ${message}`);
        const targetDir = memberByName.get(dep);

        if (/^(?:link|file|portal):/.test(spec)) {
          alias(`local protocol '${spec}' for '${dep}' is disallowed`);
        } else if (spec.startsWith('npm:')) {
          const real = memberByName.get(/^npm:(@?[^@]*)/.exec(spec)[1]);
          if (real) alias(`npm alias '${dep}' -> '${spec}' targets workspace owner '${real}'`);
          else if (aliases.get(`${dir}|${dep}`) !== spec)
            alias(`unapproved npm alias '${dep}' -> '${spec}'`);
        } else if (spec.startsWith('workspace:') && spec !== 'workspace:*') {
          alias(
            `non-canonical workspace specifier '${spec}' for '${dep}' (use same-name 'workspace:*')`,
          );
        } else if (spec === 'workspace:*' && targetDir === undefined) {
          alias(`workspace specifier '${dep}' does not match any workspace member name`);
        } else if (spec !== 'workspace:*' && targetDir !== undefined) {
          alias(`local workspace package '${dep}' must use 'workspace:*', got '${spec}'`);
        } else if (targetDir !== undefined) {
          const targetRole = roleOf(targetDir);
          // A target without a role is already reported as unassigned-owner.
          if (!targetRole || allow[field].has(targetRole)) continue;
          if (field === 'peerDependencies')
            add(
              'disallowed-peer-dependency',
              manifestRel,
              `${at}: '${dir}' (${roleName}) may not declare local peer '${dep}' (${targetRole})`,
            );
          else
            add(
              'disallowed-dependency',
              manifestRel,
              `${at}: '${dir}' (${roleName}) may not depend on '${dep}' (${targetRole})`,
            );
        } else if (field === 'peerDependencies' && !allowedPeerExternals.has(dep)) {
          add(
            'disallowed-peer-dependency',
            manifestRel,
            `${at}: external peer '${dep}' is not allowed for '${dir}' (${roleName})`,
          );
        }
      }
    }
  }

  return { findings };
}

/**
 * The boundary check's owner half: prints findings and returns their count. A tree without the file,
 * or (in fixtures) one that declares server module roles alone, has nothing to reconcile;
 * check-gate.mjs fails a commit of this repository that lacks the file.
 */
export function checkOwners(root, required) {
  const path = join(root, OWNERS_REL);
  if (!existsSync(path)) return 0;
  let findings;
  try {
    const text = readFileSync(path, 'utf8');
    if (!required && !JSON.parse(text).owners) return 0;
    const policy = decodeOwnersPolicy(text);
    const observations = collectOwnershipObservations(root);
    ({ findings } = evaluateOwnership({ policy, observations }));
  } catch (err) {
    findings = [{ rule: 'owners-unreadable', message: err.message }];
  }
  for (const { rule, message } of findings) console.error(`[boundary] [${rule}] ${message}`);
  return findings.length;
}
