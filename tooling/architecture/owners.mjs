// Owner reconciliation and manifest role evaluator (#4464 PR 3). Node builtins only.
// Pure evaluation: `evaluateOwnership({ policy, observations })` performs no I/O and consults no exception ledger.
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { posix, relative, resolve, sep } from 'node:path';
import { FEATURE_BACKEND } from '../../ops/platform-api/paths.mjs';
import { GateIntakeError, isNormalizedPosixPath, parseJsonObject } from './snapshot.mjs';

export const OWNERS_REL = 'tooling/architecture/owners.json';
export const SERVER_MODULES_ROOT = `${FEATURE_BACKEND}/src/modules`;
export const DEPENDENCY_FIELDS = Object.freeze([
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
]);
export const CONTROLLED_ENTRY_FIELDS = Object.freeze([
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
]);
const ALLOWED_DISPOSITIONS = new Set([
  'non-package-root',
  'asset-dir',
  'fixture-dir',
  'changelog-dir',
]);
const ALLOWED_MANIFEST_DISPOSITIONS = new Set(['fixture-manifest']);
const ALLOWED_ROOT_DISPOSITIONS = new Set(['workspace-root']);
const DOC_NAMES = new Set(['AGENTS.md', 'CLAUDE.md', 'CHANGELOG.md', 'README.md']);
const TOP_KEYS = new Set([
  'schemaVersion',
  'devToolRoles',
  'roles',
  'ownerPublicEntries',
  'owners',
  'rootManifest',
  'supportedContexts',
  'nonWorkspaceManifestDispositions',
  'ignoredTopLevelDirs',
  'packageShapedPrefixes',
  'devMockRoots',
  'allowedExternalAliases',
  'serverModules',
]);
const ROOT_MANIFEST_KEYS = new Set(['role', 'disposition', 'allowedFields']);
const ROLE_KEYS = new Set([
  'description',
  'allow',
  'allowDev',
  'allowPeer',
  'allowedPeerExternals',
  'allowedEntryFields',
  'allowedExports',
]);
const CONTEXT_KEYS = new Set(['owner', 'disposition', 'reason']);
const ALIAS_KEYS = new Set(['importer', 'dep', 'spec', 'reason']);
const DEV_MOCK_KEYS = new Set(['directories', 'menuMockSubdir', 'reason']);
const SERVER_KEYS = new Set(['root', 'roles', 'modules']);
const SERVER_ROLE_KEYS = new Set(['description', 'allow']);
const ENTRY_FIELD_SET = new Set(CONTROLLED_ENTRY_FIELDS);

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const isRec = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isLine = (v) => typeof v === 'string' && v.trim().length > 0 && !/[\r\n]/.test(v);
const toPosix = (p) => p.split(sep).join('/');
const bad = (code, msg) => {
  throw new GateIntakeError(code, msg);
};
const checkKeys = (obj, allowed, label) => {
  for (const k of Object.keys(obj))
    if (!allowed.has(k)) bad('invalid-policy', `${label}: unknown key '${k}'`);
};

function decodeStringList(val, label, { sorted = true } = {}) {
  if (!Array.isArray(val)) bad('invalid-policy', `${label}: expected array of strings`);
  const seen = new Set();
  const out = [];
  for (const item of val) {
    if (!isLine(item)) bad('invalid-policy', `${label}: entries must be non-empty single lines`);
    if (seen.has(item)) bad('invalid-policy', `${label}: duplicate entry '${item}'`);
    seen.add(item);
    out.push(item);
  }
  return sorted ? out.sort(cmp) : out;
}

function parseNpmAliasTarget(spec) {
  if (!spec.startsWith('npm:')) return null;
  const rest = spec.slice(4);
  if (!rest) return null;
  if (rest.startsWith('@')) {
    const at = rest.indexOf('@', 1);
    return at === -1 ? rest : rest.slice(0, at);
  }
  const at = rest.indexOf('@');
  return at === -1 ? rest : rest.slice(0, at);
}

function extractExportKeys(exportsField) {
  if (exportsField === undefined) return [];
  if (typeof exportsField === 'string') return ['.'];
  if (!isRec(exportsField)) return null;
  const keys = Object.keys(exportsField);
  // Package exports are either a subpath map (keys start with '.') or a single condition object for '.'.
  if (keys.length === 0) return [];
  if (keys.every((k) => k.startsWith('.'))) return keys.sort(cmp);
  if (keys.every((k) => !k.startsWith('.'))) return ['.'];
  return null;
}

export function decodeOwnersPolicy(text, label = OWNERS_REL) {
  const p = parseJsonObject(text, label);
  checkKeys(p, TOP_KEYS, label);
  if (p.schemaVersion !== 1)
    bad(
      'invalid-policy',
      `${label}.schemaVersion: expected 1, got ${JSON.stringify(p.schemaVersion)}`,
    );

  if (!isRec(p.roles)) bad('invalid-policy', `${label}.roles: expected object`);
  const roles = Object.create(null);
  for (const name of Object.keys(p.roles).sort(cmp)) {
    const raw = p.roles[name];
    const el = `${label}.roles.${name}`;
    if (!isRec(raw)) bad('invalid-policy', `${el}: expected object`);
    checkKeys(raw, ROLE_KEYS, el);
    if (!isLine(raw.description))
      bad('invalid-policy', `${el}.description: required one-line string`);
    const allowedEntryFields = decodeStringList(raw.allowedEntryFields, `${el}.allowedEntryFields`);
    for (const f of allowedEntryFields)
      if (!ENTRY_FIELD_SET.has(f))
        bad('invalid-policy', `${el}.allowedEntryFields: unknown field '${f}'`);
    roles[name] = {
      description: raw.description,
      allow: decodeStringList(raw.allow, `${el}.allow`),
      allowDev: decodeStringList(raw.allowDev, `${el}.allowDev`),
      allowPeer: decodeStringList(raw.allowPeer, `${el}.allowPeer`),
      allowedPeerExternals: decodeStringList(
        raw.allowedPeerExternals,
        `${el}.allowedPeerExternals`,
      ),
      allowedEntryFields,
      allowedExports: decodeStringList(raw.allowedExports, `${el}.allowedExports`),
    };
  }

  const devToolRoles = decodeStringList(p.devToolRoles, `${label}.devToolRoles`);
  for (const r of devToolRoles)
    if (!Object.hasOwn(roles, r))
      bad('invalid-policy', `${label}.devToolRoles: unknown role '${r}'`);

  for (const [roleName, cfg] of Object.entries(roles)) {
    for (const field of ['allow', 'allowDev', 'allowPeer']) {
      for (const target of cfg[field]) {
        if (!Object.hasOwn(roles, target))
          bad('invalid-policy', `${label}.roles.${roleName}.${field}: unknown role '${target}'`);
      }
    }
  }

  if (!isRec(p.owners)) bad('invalid-policy', `${label}.owners: expected object`);
  const owners = Object.create(null);
  for (const dir of Object.keys(p.owners).sort(cmp)) {
    if (!isNormalizedPosixPath(dir))
      bad('invalid-policy', `${label}.owners: invalid path '${dir}'`);
    const role = p.owners[dir];
    if (!isLine(role) || !Object.hasOwn(roles, role))
      bad('invalid-policy', `${label}.owners.${dir}: unknown role '${String(role)}'`);
    owners[dir] = role;
  }

  if (!isRec(p.ownerPublicEntries))
    bad('invalid-policy', `${label}.ownerPublicEntries: expected object`);
  const ownerPublicEntries = Object.create(null);
  for (const dir of Object.keys(p.ownerPublicEntries).sort(cmp)) {
    if (!Object.hasOwn(owners, dir))
      bad('invalid-policy', `${label}.ownerPublicEntries.${dir}: not in owners`);
    ownerPublicEntries[dir] = decodeStringList(
      p.ownerPublicEntries[dir],
      `${label}.ownerPublicEntries.${dir}`,
    );
  }

  if (!isRec(p.rootManifest)) bad('invalid-policy', `${label}.rootManifest: expected object`);
  checkKeys(p.rootManifest, ROOT_MANIFEST_KEYS, `${label}.rootManifest`);
  if (!isLine(p.rootManifest.role) || !Object.hasOwn(roles, p.rootManifest.role))
    bad(
      'invalid-policy',
      `${label}.rootManifest.role: unknown role '${String(p.rootManifest.role)}'`,
    );
  if (!ALLOWED_ROOT_DISPOSITIONS.has(p.rootManifest.disposition))
    bad(
      'invalid-policy',
      `${label}.rootManifest.disposition: invalid disposition '${String(p.rootManifest.disposition)}'`,
    );
  const rootManifest = {
    role: p.rootManifest.role,
    disposition: p.rootManifest.disposition,
    allowedFields: decodeStringList(
      p.rootManifest.allowedFields,
      `${label}.rootManifest.allowedFields`,
    ),
  };

  if (!isRec(p.supportedContexts))
    bad('invalid-policy', `${label}.supportedContexts: expected object`);
  const supportedContexts = Object.create(null);
  for (const dir of Object.keys(p.supportedContexts).sort(cmp)) {
    if (!isNormalizedPosixPath(dir))
      bad('invalid-policy', `${label}.supportedContexts: invalid path '${dir}'`);
    const raw = p.supportedContexts[dir];
    const el = `${label}.supportedContexts.${dir}`;
    if (!isRec(raw)) bad('invalid-policy', `${el}: expected object`);
    checkKeys(raw, CONTEXT_KEYS, el);
    if (!isLine(raw.owner) || !Object.hasOwn(owners, raw.owner))
      bad('invalid-policy', `${el}.owner: unknown owner '${String(raw.owner)}'`);
    if (!ALLOWED_DISPOSITIONS.has(raw.disposition))
      bad('invalid-policy', `${el}.disposition: invalid disposition '${String(raw.disposition)}'`);
    if (!isLine(raw.reason)) bad('invalid-policy', `${el}.reason: required one-line string`);
    supportedContexts[dir] = { owner: raw.owner, disposition: raw.disposition, reason: raw.reason };
  }

  if (!isRec(p.nonWorkspaceManifestDispositions))
    bad('invalid-policy', `${label}.nonWorkspaceManifestDispositions: expected object`);
  const nonWorkspaceManifestDispositions = Object.create(null);
  for (const dir of Object.keys(p.nonWorkspaceManifestDispositions).sort(cmp)) {
    if (!isNormalizedPosixPath(dir))
      bad('invalid-policy', `${label}.nonWorkspaceManifestDispositions: invalid path '${dir}'`);
    const disp = p.nonWorkspaceManifestDispositions[dir];
    if (!ALLOWED_MANIFEST_DISPOSITIONS.has(disp))
      bad(
        'invalid-policy',
        `${label}.nonWorkspaceManifestDispositions.${dir}: invalid disposition '${String(disp)}'`,
      );
    nonWorkspaceManifestDispositions[dir] = disp;
  }

  const ignoredTopLevelDirs = decodeStringList(
    p.ignoredTopLevelDirs,
    `${label}.ignoredTopLevelDirs`,
  );
  const packageShapedPrefixes = decodeStringList(
    p.packageShapedPrefixes,
    `${label}.packageShapedPrefixes`,
  );
  for (const pref of packageShapedPrefixes) {
    if (!pref.endsWith('/') || !isNormalizedPosixPath(pref.slice(0, -1)))
      bad('invalid-policy', `${label}.packageShapedPrefixes: invalid prefix '${pref}'`);
  }

  if (!isRec(p.devMockRoots)) bad('invalid-policy', `${label}.devMockRoots: expected object`);
  checkKeys(p.devMockRoots, DEV_MOCK_KEYS, `${label}.devMockRoots`);
  const devDirs = decodeStringList(p.devMockRoots.directories, `${label}.devMockRoots.directories`);
  for (const d of devDirs)
    if (!isNormalizedPosixPath(d))
      bad('invalid-policy', `${label}.devMockRoots.directories: invalid path '${d}'`);
  if (!isNormalizedPosixPath(p.devMockRoots.menuMockSubdir))
    bad('invalid-policy', `${label}.devMockRoots.menuMockSubdir: invalid path`);
  if (!isLine(p.devMockRoots.reason))
    bad('invalid-policy', `${label}.devMockRoots.reason: required one-line string`);
  const devMockRoots = {
    directories: devDirs,
    menuMockSubdir: p.devMockRoots.menuMockSubdir,
    reason: p.devMockRoots.reason,
  };

  if (!Array.isArray(p.allowedExternalAliases))
    bad('invalid-policy', `${label}.allowedExternalAliases: expected array`);
  const aliasSeen = new Set();
  const allowedExternalAliases = p.allowedExternalAliases
    .map((raw, i) => {
      const el = `${label}.allowedExternalAliases[${i}]`;
      if (!isRec(raw)) bad('invalid-policy', `${el}: expected object`);
      checkKeys(raw, ALIAS_KEYS, el);
      if (!isNormalizedPosixPath(raw.importer))
        bad('invalid-policy', `${el}.importer: invalid path '${String(raw.importer)}'`);
      if (!isLine(raw.dep)) bad('invalid-policy', `${el}.dep: required non-empty string`);
      if (!isLine(raw.spec) || !raw.spec.startsWith('npm:'))
        bad('invalid-policy', `${el}.spec: expected npm: alias specifier`);
      if (!isLine(raw.reason)) bad('invalid-policy', `${el}.reason: required one-line string`);
      const k = `${raw.importer}|${raw.dep}`;
      if (aliasSeen.has(k)) bad('invalid-policy', `${el}: duplicate alias '${k}'`);
      aliasSeen.add(k);
      return { importer: raw.importer, dep: raw.dep, spec: raw.spec, reason: raw.reason };
    })
    .sort((a, b) => cmp(`${a.importer}|${a.dep}`, `${b.importer}|${b.dep}`));

  if (!isRec(p.serverModules)) bad('invalid-policy', `${label}.serverModules: expected object`);
  checkKeys(p.serverModules, SERVER_KEYS, `${label}.serverModules`);
  if (!isNormalizedPosixPath(p.serverModules.root))
    bad(
      'invalid-policy',
      `${label}.serverModules.root: invalid path '${String(p.serverModules.root)}'`,
    );
  if (p.serverModules.root !== SERVER_MODULES_ROOT)
    bad(
      'invalid-policy',
      `${label}.serverModules.root: expected '${SERVER_MODULES_ROOT}', got '${p.serverModules.root}'`,
    );
  if (!isRec(p.serverModules.roles))
    bad('invalid-policy', `${label}.serverModules.roles: expected object`);
  const sRoles = Object.create(null);
  for (const name of Object.keys(p.serverModules.roles).sort(cmp)) {
    const raw = p.serverModules.roles[name];
    const el = `${label}.serverModules.roles.${name}`;
    if (!isRec(raw)) bad('invalid-policy', `${el}: expected object`);
    checkKeys(raw, SERVER_ROLE_KEYS, el);
    if (!isLine(raw.description))
      bad('invalid-policy', `${el}.description: required one-line string`);
    sRoles[name] = {
      description: raw.description,
      allow: decodeStringList(raw.allow, `${el}.allow`),
    };
  }
  for (const [name, cfg] of Object.entries(sRoles)) {
    for (const target of cfg.allow) {
      if (!Object.hasOwn(sRoles, target))
        bad(
          'invalid-policy',
          `${label}.serverModules.roles.${name}.allow: unknown role '${target}'`,
        );
    }
  }
  if (!isRec(p.serverModules.modules))
    bad('invalid-policy', `${label}.serverModules.modules: expected object`);
  const sModules = Object.create(null);
  for (const mod of Object.keys(p.serverModules.modules).sort(cmp)) {
    if (!isLine(mod) || mod.includes('/'))
      bad('invalid-policy', `${label}.serverModules.modules: invalid module name '${mod}'`);
    const role = p.serverModules.modules[mod];
    if (!isLine(role) || !Object.hasOwn(sRoles, role))
      bad(
        'invalid-policy',
        `${label}.serverModules.modules.${mod}: unknown role '${String(role)}'`,
      );
    sModules[mod] = role;
  }

  return {
    schemaVersion: 1,
    devToolRoles,
    roles,
    ownerPublicEntries,
    owners,
    rootManifest,
    supportedContexts,
    nonWorkspaceManifestDispositions,
    ignoredTopLevelDirs,
    packageShapedPrefixes,
    devMockRoots,
    allowedExternalAliases,
    serverModules: {
      root: p.serverModules.root,
      roles: sRoles,
      modules: sModules,
    },
  };
}

export function diffOwnersPolicy(base, head) {
  const out = [];
  const push = (kind, key) => out.push({ file: OWNERS_REL, kind, key });
  if (base && base.schemaVersion !== head.schemaVersion)
    push('schema-version-modify', 'schemaVersion');

  const diffSet = (kind, prevList, nextList) => {
    const prev = new Set(prevList ?? []);
    for (const item of nextList) if (!prev.has(item)) push(kind, item);
  };

  diffSet('dev-tool-role-add', base?.devToolRoles, head.devToolRoles);
  diffSet('ignored-top-dir-add', base?.ignoredTopLevelDirs, head.ignoredTopLevelDirs);
  diffSet('package-shaped-prefix-add', base?.packageShapedPrefixes, head.packageShapedPrefixes);

  const bRoles = base?.roles ?? Object.create(null);
  for (const [name, h] of Object.entries(head.roles)) {
    if (!Object.hasOwn(bRoles, name)) {
      push('role-add', name);
      continue;
    }
    const b = bRoles[name];
    if (b.description !== h.description) push('role-description-modify', name);
    diffSet(`role-allow-add:${name}`, b.allow, h.allow);
    diffSet(`role-allow-dev-add:${name}`, b.allowDev, h.allowDev);
    diffSet(`role-allow-peer-add:${name}`, b.allowPeer, h.allowPeer);
    diffSet(`role-peer-external-add:${name}`, b.allowedPeerExternals, h.allowedPeerExternals);
    diffSet(`role-entry-field-add:${name}`, b.allowedEntryFields, h.allowedEntryFields);
    diffSet(`role-export-add:${name}`, b.allowedExports, h.allowedExports);
  }

  const bOwners = base?.owners ?? Object.create(null);
  const bPub = base?.ownerPublicEntries ?? Object.create(null);
  const effectiveExports = (policy, dir) =>
    Object.hasOwn(policy.ownerPublicEntries, dir)
      ? policy.ownerPublicEntries[dir]
      : (policy.roles[policy.owners[dir]]?.allowedExports ?? []);
  const seenPub = new Set();
  for (const [dir, entries] of Object.entries(head.ownerPublicEntries)) {
    seenPub.add(dir);
    const prev = base && Object.hasOwn(bOwners, dir) ? effectiveExports(base, dir) : bPub[dir];
    diffSet(`public-entry-add:${dir}`, prev, entries);
  }
  if (base) {
    for (const dir of Object.keys(bOwners)) {
      if (seenPub.has(dir) || !Object.hasOwn(head.owners, dir)) continue;
      diffSet(`public-entry-add:${dir}`, effectiveExports(base, dir), effectiveExports(head, dir));
    }
  }

  for (const [dir, role] of Object.entries(head.owners)) {
    if (!Object.hasOwn(bOwners, dir)) push('owner-add', dir);
    else if (bOwners[dir] !== role) push('owner-modify', dir);
  }
  if (base) {
    if (base.rootManifest.role !== head.rootManifest.role)
      push('root-manifest-role-modify', head.rootManifest.role);
    if (base.rootManifest.disposition !== head.rootManifest.disposition)
      push('root-manifest-disposition-modify', head.rootManifest.disposition);
    diffSet(
      'root-manifest-field-add',
      base.rootManifest.allowedFields,
      head.rootManifest.allowedFields,
    );
  }

  const bCtx = base?.supportedContexts ?? Object.create(null);
  for (const [dir, ctx] of Object.entries(head.supportedContexts)) {
    if (!Object.hasOwn(bCtx, dir)) push('context-add', dir);
    else if (
      bCtx[dir].owner !== ctx.owner ||
      bCtx[dir].disposition !== ctx.disposition ||
      bCtx[dir].reason !== ctx.reason
    )
      push('context-modify', dir);
  }

  const bDisp = base?.nonWorkspaceManifestDispositions ?? Object.create(null);
  for (const [dir, disp] of Object.entries(head.nonWorkspaceManifestDispositions)) {
    if (!Object.hasOwn(bDisp, dir)) push('manifest-disposition-add', dir);
    else if (bDisp[dir] !== disp) push('manifest-disposition-modify', dir);
  }

  diffSet('dev-mock-dir-add', base?.devMockRoots.directories, head.devMockRoots.directories);
  if (base && base.devMockRoots.menuMockSubdir !== head.devMockRoots.menuMockSubdir)
    push('dev-mock-subdir-modify', head.devMockRoots.menuMockSubdir);
  if (base && base.devMockRoots.reason !== head.devMockRoots.reason)
    push('dev-mock-reason-modify', 'devMockRoots.reason');

  const bAlias = new Map(
    (base?.allowedExternalAliases ?? []).map((a) => [`${a.importer}|${a.dep}`, a]),
  );
  for (const a of head.allowedExternalAliases) {
    const k = `${a.importer}|${a.dep}`;
    const prev = bAlias.get(k);
    if (!prev) push('external-alias-add', k);
    else if (prev.spec !== a.spec || prev.reason !== a.reason) push('external-alias-modify', k);
  }

  if (base && base.serverModules.root !== head.serverModules.root)
    push('server-root-modify', head.serverModules.root);
  const bSRoles = base?.serverModules.roles ?? Object.create(null);
  for (const [name, h] of Object.entries(head.serverModules.roles)) {
    if (!Object.hasOwn(bSRoles, name)) {
      push('server-role-add', name);
      continue;
    }
    const b = bSRoles[name];
    if (b.description !== h.description) push('server-role-description-modify', name);
    diffSet(`server-role-allow-add:${name}`, b.allow, h.allow);
  }
  const bSMods = base?.serverModules.modules ?? Object.create(null);
  for (const [mod, role] of Object.entries(head.serverModules.modules)) {
    if (!Object.hasOwn(bSMods, mod)) push('server-module-add', mod);
    else if (bSMods[mod] !== role) push('server-module-modify', mod);
  }

  return out.sort((a, b) => cmp(`${a.file}|${a.kind}|${a.key}`, `${b.file}|${b.kind}|${b.key}`));
}

/** Query pnpm workspace membership offline. Throws GateIntakeError (exit 2) on failure or malformed JSON. */
export function queryPnpmMembers(root) {
  let stdout;
  try {
    stdout = execFileSync('pnpm', ['-r', 'list', '--depth', '-1', '--json'], {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    if (err?.code === 'ENOENT') bad('pnpm-missing', 'pnpm executable not found in PATH');
    const stderr = err?.stderr ? String(err.stderr).trim() : err?.message;
    bad('pnpm-list-failed', `pnpm -r list --depth -1 --json failed: ${stderr}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch (err) {
    bad('pnpm-list-invalid', `pnpm -r list returned invalid JSON: ${err.message}`);
  }
  if (!Array.isArray(parsed) || parsed.length === 0)
    bad('pnpm-list-invalid', 'pnpm -r list returned non-array or empty listing');
  return parsed;
}

/** Collect observed sets from a verified Snapshot and live `pnpm -r list --depth -1 --json` output. */
export function collectOwnershipObservations(snapshot, memberRows = null) {
  const rows = memberRows ?? queryPnpmMembers(snapshot.root);
  const absRoot = realpathSync(snapshot.root);
  const trackedPaths = [...snapshot.headEntries.keys()].sort(cmp);
  const trackedManifests = trackedPaths.filter(
    (p) => p === 'package.json' || p.endsWith('/package.json'),
  );

  const workspaceMembers = rows.map((row, i) => {
    if (!isRec(row) || typeof row.path !== 'string' || !row.path)
      bad('pnpm-list-invalid', `pnpm -r list row[${i}] missing path`);
    const absPath = realpathSync(resolve(row.path));
    const relRaw = toPosix(relative(absRoot, absPath));
    const dir = relRaw === '' ? '.' : relRaw;
    if (dir !== '.' && !isNormalizedPosixPath(dir))
      bad('pnpm-list-invalid', `pnpm -r list row[${i}] path '${row.path}' escapes repository root`);
    return { dir, name: typeof row.name === 'string' ? row.name : '' };
  });

  const manifests = Object.create(null);
  for (const manifestRel of trackedManifests) {
    const dir = manifestRel === 'package.json' ? '.' : posix.dirname(manifestRel);
    const blob = snapshot.readHeadBlob(manifestRel);
    if (!blob.exists) continue;
    const parsed = parseJsonObject(blob.text, `${snapshot.headSha}:${manifestRel}`);
    manifests[dir] = parsed;
  }

  return { trackedPaths, trackedManifests, workspaceMembers, manifests };
}

function findCoveringDir(relPath, dirs) {
  let dir = posix.dirname(relPath);
  while (dir && dir !== '.') {
    if (dirs.has(dir)) return dir;
    const next = posix.dirname(dir);
    if (next === dir) break;
    dir = next;
  }
  return null;
}

function isUnderPrefix(relPath, prefixes) {
  return prefixes.some((pref) => relPath === pref || relPath.startsWith(`${pref}/`));
}

/**
 * Pure ownership and manifest-role evaluator.
 * Input: decoded `policy` and `observations = { trackedPaths, trackedManifests, workspaceMembers, manifests }`.
 * Output: `{ findings, devMockRoots, summary }`.
 */
export function evaluateOwnership({ policy, observations }) {
  const findings = [];
  const add = (rule, context, operands, message) => {
    findings.push({ rule, context, operands, message });
  };

  const { trackedPaths, trackedManifests, workspaceMembers, manifests } = observations;
  const trackedSet = new Set(trackedPaths);
  const memberDirs = new Set();
  const memberByName = new Map();
  const memberByDir = new Map();

  // 1. Workspace membership integrity: non-empty unique names and unique dirs.
  for (const m of workspaceMembers) {
    if (!m.name || m.name.trim().length === 0) {
      add(
        'missing-workspace-name',
        m.dir,
        { dir: m.dir },
        `${m.dir}: workspace member is missing a non-empty name`,
      );
    } else if (memberByName.has(m.name)) {
      add(
        'duplicate-workspace-name',
        m.dir,
        { name: m.name, dirs: [memberByName.get(m.name), m.dir].sort(cmp) },
        `${m.dir}: duplicate workspace name '${m.name}' (already claimed by ${memberByName.get(m.name)})`,
      );
    } else {
      memberByName.set(m.name, m.dir);
    }
    if (memberDirs.has(m.dir)) {
      add(
        'duplicate-workspace-dir',
        m.dir,
        { dir: m.dir },
        `${m.dir}: duplicate workspace member directory`,
      );
    } else {
      memberDirs.add(m.dir);
      memberByDir.set(m.dir, m);
    }
    const manifestRel = m.dir === '.' ? 'package.json' : `${m.dir}/package.json`;
    if (!trackedSet.has(manifestRel) || !Object.hasOwn(manifests, m.dir)) {
      add(
        'untracked-workspace-manifest',
        m.dir,
        { dir: m.dir, manifest: manifestRel },
        `${m.dir}: workspace member manifest '${manifestRel}' is not tracked`,
      );
    } else if (m.name && manifests[m.dir].name !== m.name) {
      add(
        'workspace-name-mismatch',
        m.dir,
        { dir: m.dir, pnpmName: m.name, manifestName: manifests[m.dir].name ?? null },
        `${m.dir}: pnpm name '${m.name}' != manifest name '${String(manifests[m.dir].name)}'`,
      );
    }
  }

  // 2. Reconcile tracked manifests against workspace members and fixture dispositions.
  const manifestDispositionDirs = Object.keys(policy.nonWorkspaceManifestDispositions);
  for (const manifestRel of trackedManifests) {
    const dir = manifestRel === 'package.json' ? '.' : posix.dirname(manifestRel);
    if (memberDirs.has(dir)) continue;
    if (isUnderPrefix(manifestRel, manifestDispositionDirs)) continue;
    add(
      'unregistered-manifest',
      manifestRel,
      { dir, manifest: manifestRel },
      `${manifestRel}: tracked manifest is not a pnpm workspace member and has no disposition in nonWorkspaceManifestDispositions`,
    );
  }

  // 3. Reconcile workspace members and supported non-package contexts against `policy.owners`.
  const nonRootMemberDirs = [...memberDirs].filter((d) => d !== '.').sort(cmp);
  const contextDirs = Object.keys(policy.supportedContexts).sort(cmp);
  const contextDirSet = new Set(contextDirs);
  for (const dir of nonRootMemberDirs) {
    if (!Object.hasOwn(policy.owners, dir)) {
      add(
        'unassigned-owner',
        dir,
        { dir, suggestedKey: `owners.${dir}` },
        `${dir}: workspace member has no role assignment (add owners["${dir}"] in ${OWNERS_REL})`,
      );
    }
  }
  const activeContextOwners = new Set();
  for (const dir of contextDirs) {
    const hasTracked = trackedPaths.some((p) => p === dir || p.startsWith(`${dir}/`));
    if (!hasTracked) {
      add(
        'unexpected-context',
        dir,
        { dir, owner: policy.supportedContexts[dir].owner },
        `${dir}: declared supported context has no tracked files`,
      );
      continue;
    }
    activeContextOwners.add(policy.supportedContexts[dir].owner);
  }
  for (const dir of Object.keys(policy.owners).sort(cmp)) {
    const inMembers = memberDirs.has(dir);
    const inContexts = activeContextOwners.has(dir) || contextDirSet.has(dir);
    if (!inMembers && !inContexts) {
      add(
        'unexpected-owner',
        dir,
        { dir, role: policy.owners[dir] },
        `${dir}: owner assignment '${policy.owners[dir]}' matches neither a workspace member nor an active supported context`,
      );
    }
  }

  // 4. Reconcile tracked package-shaped directories and top-level roots.
  const ignoredTop = new Set(policy.ignoredTopLevelDirs);
  const allOwnedDirs = new Set([...nonRootMemberDirs, ...contextDirs]);
  const reportedManifestless = new Set();
  const reportedUnownedTop = new Set();

  for (const relPath of trackedPaths) {
    const slash = relPath.indexOf('/');
    if (slash === -1) continue;
    const top = relPath.slice(0, slash);
    if (ignoredTop.has(top)) continue;

    if (policy.packageShapedPrefixes.some((pref) => relPath.startsWith(pref))) {
      const covering = findCoveringDir(relPath, allOwnedDirs);
      if (covering) continue;
      // Allow folder-level documentation files directly under package-shaped container folders.
      const base = posix.basename(relPath);
      const dir = posix.dirname(relPath);
      const depth = dir.split('/').length;
      if (DOC_NAMES.has(base) && (depth === 1 || depth === 2)) continue;
      // Group candidate by its nearest package-shaped directory (depth 3 for menus/*/*, depth 2 otherwise).
      const parts = relPath.split('/');
      const candidateDir =
        top === 'menus' && parts.length >= 3
          ? parts.slice(0, 3).join('/')
          : parts.slice(0, Math.min(2, parts.length - 1)).join('/');
      if (!reportedManifestless.has(candidateDir)) {
        reportedManifestless.add(candidateDir);
        add(
          'manifestless-package',
          candidateDir,
          {
            dir: candidateDir,
            sampleFile: relPath,
            suggestedAction: `add ${candidateDir}/package.json, workspace membership, and owners["${candidateDir}"]`,
          },
          `${candidateDir}: tracked files under package-shaped directory have no owning workspace member or manifest (sample: ${relPath})`,
        );
      }
      continue;
    }

    if (!findCoveringDir(relPath, allOwnedDirs) && !reportedUnownedTop.has(top)) {
      reportedUnownedTop.add(top);
      add(
        'unowned-candidate',
        top,
        { dir: top, sampleFile: relPath, suggestedKey: `supportedContexts.${top}` },
        `${top}: tracked root has no owner or supportedContext disposition (sample: ${relPath})`,
      );
    }
  }

  // 5. Reconcile server module directories under ops/platform-api/paths.mjs.
  const serverRoot = policy.serverModules.root;
  const serverPrefix = `${serverRoot}/`;
  const observedServerModules = new Set();
  for (const relPath of trackedPaths) {
    if (!relPath.startsWith(serverPrefix)) continue;
    const rest = relPath.slice(serverPrefix.length);
    const slash = rest.indexOf('/');
    if (slash === -1) {
      if (DOC_NAMES.has(rest)) continue;
      add(
        'stray-server-module',
        relPath,
        { path: relPath, root: serverRoot },
        `${relPath}: stray file directly under ${serverRoot} without a module directory owner`,
      );
      continue;
    }
    observedServerModules.add(rest.slice(0, slash));
  }
  for (const mod of [...observedServerModules].sort(cmp)) {
    if (!Object.hasOwn(policy.serverModules.modules, mod)) {
      add(
        'unassigned-server-module',
        `${serverRoot}/${mod}`,
        { module: mod, suggestedKey: `serverModules.modules.${mod}` },
        `${serverRoot}/${mod}: server module has no role assignment (add serverModules.modules["${mod}"] in ${OWNERS_REL})`,
      );
    }
  }
  for (const mod of Object.keys(policy.serverModules.modules).sort(cmp)) {
    if (!observedServerModules.has(mod)) {
      add(
        'unexpected-server-module',
        `${serverRoot}/${mod}`,
        { module: mod, role: policy.serverModules.modules[mod] },
        `${serverRoot}/${mod}: assigned server module has no tracked files`,
      );
    }
  }

  // 6. Identify dev/mock roots separately from production owner checks.
  const devMockRoots = [];
  for (const d of policy.devMockRoots.directories) {
    if (trackedPaths.some((p) => p === d || p.startsWith(`${d}/`))) {
      devMockRoots.push({ path: d, kind: 'dev-assembly' });
    }
  }
  const mockSub = policy.devMockRoots.menuMockSubdir;
  for (const dir of nonRootMemberDirs) {
    const mockDir = `${dir}/${mockSub}`;
    if (trackedPaths.some((p) => p.startsWith(`${mockDir}/`))) {
      devMockRoots.push({ path: mockDir, kind: 'menu-mock', owner: dir });
    }
  }
  devMockRoots.sort((a, b) => cmp(a.path, b.path));

  // 7. Check manifest declarations against the role table for every assigned workspace member.
  const aliasMap = new Map(policy.allowedExternalAliases.map((a) => [`${a.importer}|${a.dep}`, a]));
  const devToolRoles = new Set(policy.devToolRoles);

  const rootAllowedFields = new Set(policy.rootManifest.allowedFields);
  const roleForWorkspaceDir = (dir) => {
    if (dir === '.') return policy.rootManifest.role;
    return Object.hasOwn(policy.owners, dir) ? policy.owners[dir] : null;
  };
  const manifestTargets = [
    ...(Object.hasOwn(manifests, '.') ? ['.'] : []),
    ...nonRootMemberDirs.filter((dir) => Object.hasOwn(manifests, dir)),
  ].flatMap((dir) => {
    const roleName = roleForWorkspaceDir(dir);
    if (!roleName) return [];
    return [
      {
        dir,
        manifestRel: dir === '.' ? 'package.json' : `${dir}/package.json`,
        roleName,
        isRoot: dir === '.',
      },
    ];
  });

  for (const { dir, manifestRel, roleName, isRoot } of manifestTargets) {
    const role = policy.roles[roleName];
    const pkg = manifests[dir];
    const allowedEntryFields = new Set(role.allowedEntryFields);
    const allowedExports = new Set(
      Object.hasOwn(policy.ownerPublicEntries, dir)
        ? policy.ownerPublicEntries[dir]
        : role.allowedExports,
    );
    const allowRuntime = new Set(role.allow);
    const allowDev = new Set([...role.allow, ...role.allowDev, ...devToolRoles]);
    const allowPeer = new Set(role.allowPeer);
    const allowPeerExternals = new Set(role.allowedPeerExternals);

    // 7a. Entry/exposure manifest fields (root manifest uses its explicit permitted field list).
    if (isRoot) {
      for (const field of Object.keys(pkg).sort(cmp)) {
        if (!rootAllowedFields.has(field)) {
          add(
            'disallowed-manifest-field',
            manifestRel,
            { owner: dir, role: roleName, disposition: policy.rootManifest.disposition, field },
            `${manifestRel}: field '${field}' is not allowed for root manifest (disposition '${policy.rootManifest.disposition}', role '${roleName}')`,
          );
        }
      }
    } else {
      for (const field of CONTROLLED_ENTRY_FIELDS) {
        if (Object.hasOwn(pkg, field) && !allowedEntryFields.has(field)) {
          add(
            'disallowed-manifest-field',
            manifestRel,
            { owner: dir, role: roleName, field },
            `${manifestRel}: field '${field}' is not allowed for role '${roleName}'`,
          );
        }
      }
      if (isRec(pkg.publishConfig)) {
        for (const field of CONTROLLED_ENTRY_FIELDS) {
          if (Object.hasOwn(pkg.publishConfig, field) && !allowedEntryFields.has(field)) {
            add(
              'disallowed-manifest-field',
              manifestRel,
              { owner: dir, role: roleName, field: `publishConfig.${field}` },
              `${manifestRel}: field 'publishConfig.${field}' is not allowed for role '${roleName}'`,
            );
          }
        }
      }
    }

    // 7b. Public exports and publishConfig.exports subpaths.
    if (!isRoot || rootAllowedFields.has('exports')) {
      for (const [label, fieldVal] of [
        ['exports', pkg.exports],
        ['publishConfig.exports', isRec(pkg.publishConfig) ? pkg.publishConfig.exports : undefined],
      ]) {
        if (fieldVal === undefined) continue;
        const keys = extractExportKeys(fieldVal);
        if (keys === null) {
          add(
            'disallowed-public-entry',
            manifestRel,
            { owner: dir, role: roleName, field: label, entry: '<malformed>' },
            `${manifestRel}: ${label} has an unsupported shape for role '${roleName}'`,
          );
          continue;
        }
        for (const entry of keys) {
          if (!allowedExports.has(entry)) {
            add(
              'disallowed-public-entry',
              manifestRel,
              { owner: dir, role: roleName, field: label, entry },
              `${manifestRel}: ${label} entry '${entry}' is not allowed for '${dir}' (role '${roleName}')`,
            );
          }
        }
      }
    }

    // 7c. Dependency declarations across all four fields.
    for (const field of DEPENDENCY_FIELDS) {
      const deps = pkg[field];
      if (deps === undefined) continue;
      if (!isRec(deps)) {
        add(
          'invalid-manifest-field',
          manifestRel,
          { owner: dir, field },
          `${manifestRel}: '${field}' must be an object`,
        );
        continue;
      }
      for (const dep of Object.keys(deps).sort(cmp)) {
        const spec = deps[dep];
        if (typeof spec !== 'string' || spec.length === 0) {
          add(
            'invalid-manifest-field',
            manifestRel,
            { owner: dir, field, dep },
            `${manifestRel} (${field}): '${dep}' must have a non-empty string specifier`,
          );
          continue;
        }

        // Disguised local aliases and non-canonical protocols.
        if (spec.startsWith('link:') || spec.startsWith('file:') || spec.startsWith('portal:')) {
          add(
            'disallowed-local-alias',
            manifestRel,
            { owner: dir, role: roleName, field, dep, spec },
            `${manifestRel} (${field}): local protocol '${spec}' for '${dep}' is disallowed`,
          );
          continue;
        }
        if (spec.startsWith('npm:')) {
          const realTarget = parseNpmAliasTarget(spec);
          if (realTarget && memberByName.has(realTarget)) {
            add(
              'disallowed-local-alias',
              manifestRel,
              {
                owner: dir,
                role: roleName,
                field,
                dep,
                spec,
                target: memberByName.get(realTarget),
              },
              `${manifestRel} (${field}): npm alias '${dep}' -> '${spec}' targets workspace owner '${memberByName.get(realTarget)}'`,
            );
            continue;
          }
          const allowed = aliasMap.get(`${dir}|${dep}`);
          if (!allowed || allowed.spec !== spec) {
            add(
              'disallowed-local-alias',
              manifestRel,
              { owner: dir, role: roleName, field, dep, spec },
              `${manifestRel} (${field}): unapproved npm alias '${dep}' -> '${spec}'`,
            );
          }
          continue;
        }

        const isWorkspaceSpec = spec.startsWith('workspace:');
        const isLocalName = memberByName.has(dep);
        if (isWorkspaceSpec && spec !== 'workspace:*') {
          add(
            'disallowed-local-alias',
            manifestRel,
            { owner: dir, role: roleName, field, dep, spec },
            `${manifestRel} (${field}): non-canonical workspace specifier '${spec}' for '${dep}' (use same-name 'workspace:*')`,
          );
          continue;
        }
        if (isWorkspaceSpec && !isLocalName) {
          add(
            'disallowed-local-alias',
            manifestRel,
            { owner: dir, role: roleName, field, dep, spec },
            `${manifestRel} (${field}): workspace specifier '${dep}' does not match any workspace member name`,
          );
          continue;
        }
        if (isLocalName && !isWorkspaceSpec) {
          add(
            'disallowed-local-alias',
            manifestRel,
            { owner: dir, role: roleName, field, dep, spec, target: memberByName.get(dep) },
            `${manifestRel} (${field}): local workspace package '${dep}' must use 'workspace:*', got '${spec}'`,
          );
          continue;
        }

        if (isLocalName) {
          const targetDir = memberByName.get(dep);
          const targetRole = roleForWorkspaceDir(targetDir);
          if (!targetRole) continue; // Already reported as unassigned-owner.
          if (field === 'peerDependencies') {
            if (!allowPeer.has(targetRole)) {
              add(
                'disallowed-peer-dependency',
                manifestRel,
                { owner: dir, role: roleName, field, dep, target: targetDir, targetRole },
                `${manifestRel} (peerDependencies): '${dir}' (${roleName}) may not declare local peer '${dep}' (${targetRole})`,
              );
            }
          } else if (field === 'devDependencies') {
            if (!allowDev.has(targetRole)) {
              add(
                'disallowed-dependency',
                manifestRel,
                { owner: dir, role: roleName, field, dep, target: targetDir, targetRole },
                `${manifestRel} (devDependencies): '${dir}' (${roleName}) may not depend on '${dep}' (${targetRole})`,
              );
            }
          } else if (!allowRuntime.has(targetRole)) {
            add(
              'disallowed-dependency',
              manifestRel,
              { owner: dir, role: roleName, field, dep, target: targetDir, targetRole },
              `${manifestRel} (${field}): '${dir}' (${roleName}) may not depend on '${dep}' (${targetRole})`,
            );
          }
        } else if (field === 'peerDependencies' && !allowPeerExternals.has(dep)) {
          add(
            'disallowed-peer-dependency',
            manifestRel,
            { owner: dir, role: roleName, field, dep, spec },
            `${manifestRel} (peerDependencies): external peer '${dep}' is not allowed for '${dir}' (${roleName})`,
          );
        }
      }
    }
  }

  findings.sort((a, b) =>
    cmp(`${a.rule}|${a.context}|${a.message}`, `${b.rule}|${b.context}|${b.message}`),
  );

  return {
    findings,
    devMockRoots,
    summary: {
      workspaceMembers: workspaceMembers.length,
      nonRootMembers: nonRootMemberDirs.length,
      supportedContexts: contextDirs.length,
      serverModules: observedServerModules.size,
      devMockRoots: devMockRoots.length,
      findings: findings.length,
    },
  };
}
