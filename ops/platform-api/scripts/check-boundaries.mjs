#!/usr/bin/env node
// Boundary enforcement per apps/platform-api/docs/00-architecture.md and FO ADR-0016.
// Rule text below names the places by their package folder (packages/shared, apps/backend, ...); the places themselves
// are read from the path map, ops/platform-api/paths.mjs.
// Rules:
//   1. packages/shared MUST NOT import from apps/* or packages/ui.
//   2. packages/ui MUST NOT import from apps/* or packages/shared, MUST NOT call fetch/axios.
//   3. apps/frontend MUST NOT import from @radix-ui/* directly (shadcn primitives come from @ap/ui).
//   4. apps/frontend MUST NOT import from apps/backend.
//   5. apps/backend MUST NOT import from apps/frontend or packages/ui.
//   6. apps/backend/src/modules/* MUST NOT import another top-level module's repo*.js.
//   7. Files outside modules/voc MUST NOT import from modules/voc/jobs/.
//   8. Non-VOC frontend features and src/lib MUST NOT import VOC hooks/lib internals.
//   9. Backend modules MUST NOT import another module's __tests__/_seed-helpers.
//  10. Modules outside Core owners/tests MUST NOT use owner tables in raw SQL or import owner symbols;
//      src/test-support also MUST NOT import owner symbols from db/schema/core.
//  11. Source outside tests (apps/*, packages/*) MUST NOT import a platform package `@ap/*` other than
//      `@ap/ui`, own feature identities, and core-server-only `@ap/contract-schemas` (ADR-0097). Tests (__tests__/, tests/, test-support/, *.test.*) may import
//      `@ap/contracts`, `@ap/server-conformance` and `@ap/http-adapter` as devDependencies.
//      The manifests say the same: no feature manifest (ops, apps/*, packages/*) lists an `@ap/*` package
//      outside these runtime allowances under dependencies, peerDependencies or optionalDependencies.
//      One lint-only exception (#1102): the exact root `eslint.config.js` of a package whose lint runs on ESLint may import
//      exactly `@ap/eslint-config` (a devDependency). Runtime files, nested lookalikes, subpaths and other `@ap/*` stay denied.
//  12. Non-test source in apps/platform-api/src/modules/<A>/** importing modules/<B>/** (A != B) must land on an entry
//      explicitly listed in check-boundaries.surfaces.json (each entry = module-relative target without extension +
//      one-line reason, plus optional `typeOnly: true`; docs/02-domain-module-boundaries.md «Approved cross-module
//      surfaces»). File names and `core/*` do not auto-approve anything. A directory import qualifies only when it
//      resolves to a listed conventional index barrel. A stale surface entry (target file missing on
//      disk, or not imported by any other module) fails the check.
//      Existing off-surface pairs are frozen in check-boundaries.baseline.json (exact `importing file -> target file`
//      pairs). A pair not in the baseline fails; a baseline pair that no longer exists also fails, so the baseline only
//      shrinks. `--shrink-baseline` rewrites the file with the stale pairs removed (never adds); `--init-baseline`
//      writes it once when it does not exist yet. Growth is checked against the merge-base's baseline file (see
//      checkBaselineGrowth): a pair the branch adds, or a baseline file the merge-base has and the tree lacks, fails
//      unless a commit in <merge-base>..HEAD carries `Boundary-Baseline-Growth: #<issue> <reason>`.
//  13. Non-test module source may import its own tables and explicit shared reads. Writes require ownership.
//      Existing off-owner file/table/access triples are frozen in a separate, strictly shrink-only baseline.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

import { isFeaturePackage } from '../../../tooling/eslint/src/feature-packages.js';

import {
  FEATURE_BACKEND,
  FEATURE_FRONTEND,
  FEATURE_OPS,
  FEATURE_SHARED,
  FEATURE_UI,
} from '../paths.mjs';
import { collectSchemaAccess } from './check-schema-ownership.mjs';

// Paths come from ops/platform-api/paths.mjs (the feature path map); the rules below name the same places by the
// map's constants, and messages print repository-relative paths.
const CHECKOUT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const BACKEND_MODULES = `${FEATURE_BACKEND}/src/modules`;
// An app reaches its sibling app as `../../<folder>/…` (both live under apps/), so the pattern names the sibling by its
// folder in the path map.
const siblingImport = (dir) => new RegExp(`from\\s+['"](?:\\.\\./)+${dir.replaceAll('/', '\\/')}/`);
const RULES = [
  {
    scope: FEATURE_SHARED,
    forbid: [/from\s+['"]\.\.\/\.\.\/apps\//],
    msg: 'packages/shared must not import apps/*',
  },
  {
    scope: FEATURE_UI,
    forbid: [
      /from\s+['"]@ap\/feature-shared/,
      /from\s+['"]\.\.\/\.\.\/apps\//,
      /\bfetch\s*\(/,
      /from\s+['"]axios['"]/,
    ],
    msg: 'packages/ui must not call APIs or import apps/* or @ap/feature-shared',
  },
  {
    scope: FEATURE_FRONTEND,
    forbid: [/from\s+['"]@radix-ui\//, siblingImport(FEATURE_BACKEND)],
    msg: 'apps/frontend must import primitives via @ap/ui, not @radix-ui/*; must not import apps/platform-api',
  },
  {
    scope: FEATURE_BACKEND,
    forbid: [siblingImport(FEATURE_FRONTEND)],
    msg: 'apps/backend must not import packages/feature/screens',
  },
  {
    scope: BACKEND_MODULES,
    kind: 'cross-module-repo-import',
    targetBasename: /^repo[^/]*\.js$/,
    msg: 'backend modules must import another module through its approved public seam, not repo*.js or repositories/',
  },
  {
    scope: FEATURE_BACKEND,
    kind: 'outside-voc-imports-voc-jobs',
    msg: 'files outside the VOC module must import job behavior through the VOC public seam',
  },
  {
    scope: `${FEATURE_FRONTEND}/src`,
    kind: 'feature-imports-voc-internals',
    msg: 'non-VOC frontend features and src/lib must not import VOC hooks or lib internals',
  },
  {
    scope: BACKEND_MODULES,
    kind: 'foreign-test-seed-helpers',
    msg: "backend modules must not import another module's __tests__/_seed-helpers; shared helpers live in src/test-support",
  },
  {
    scope: `${FEATURE_BACKEND}/src`,
    kind: 'foreign-core-owner-table-access',
    msg: 'backend code must access Managed Systems and Analytics Areas through their owner surfaces',
  },
  ...[FEATURE_BACKEND, FEATURE_FRONTEND, FEATURE_SHARED, FEATURE_OPS].map((scope) => ({
    scope,
    kind: 'platform-package-imports',
    msg: 'Feature source may import only @ap/ui from the platform; core-server also permits @ap/contract-schemas; other SDK packages remain test-only (ADR-0097)',
  })),
];

// Lint-only exception to rule 11: these exact files (never nested lookalikes) may import exactly `@ap/eslint-config`.
const LINT_CONFIG_PACKAGE = '@ap/eslint-config';
const LINT_CONFIG_FILES = new Set(
  [FEATURE_BACKEND, FEATURE_FRONTEND, FEATURE_SHARED].map((dir) => join(dir, 'eslint.config.js')),
);

const EXT = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx']);

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name === '.turbo' || name === 'build')
      continue;
    const p = join(dir, name);
    const s = statSync(p);
    if (s.isDirectory()) out.push(...walk(p));
    else if ([...EXT].some((e) => p.endsWith(e))) out.push(p);
  }
  return out;
}

function moduleSegment(root, file) {
  const rel = relative(join(root, BACKEND_MODULES), file);
  if (rel.startsWith('..')) return null;
  return rel.split(sep)[0];
}

function isInRepositoriesDir(root, file) {
  const rel = relative(join(root, BACKEND_MODULES), file);
  return rel.split(sep)[1] === 'repositories';
}

function isWithinPath(directory, file) {
  const rel = relative(directory, file);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`));
}

// `import type`, `export type`, or a named list whose every element is marked `type`. A default or namespace binding
// beside inline types, and an empty list, load the module at runtime.
function isTypeOnlyDeclaration(node) {
  if (ts.isImportDeclaration(node)) {
    const clause = node.importClause;
    if (!clause) return false;
    if (clause.isTypeOnly) return true;
    const named = clause.namedBindings;
    return (
      !clause.name &&
      named !== undefined &&
      ts.isNamedImports(named) &&
      named.elements.length > 0 &&
      named.elements.every((element) => element.isTypeOnly)
    );
  }
  if (ts.isExportDeclaration(node)) {
    if (node.isTypeOnly) return true;
    const named = node.exportClause;
    return (
      named !== undefined &&
      ts.isNamedExports(named) &&
      named.elements.length > 0 &&
      named.elements.every((element) => element.isTypeOnly)
    );
  }
  return false;
}

const BACKEND_RESOLUTION = {
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
};
// A declaration or package.json types field must not hide the implementation used by a runtime import.
const BACKEND_RUNTIME_RESOLUTION = { ...BACKEND_RESOLUTION, noDtsResolution: true };

function collectImportSpecifiers(file, content, resolutionCache) {
  const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true);
  if (resolutionCache) {
    source.impliedNodeFormat = ts.getImpliedNodeFormatForFile(
      file,
      resolutionCache.getPackageJsonInfoCache(),
      ts.sys,
      BACKEND_RESOLUTION,
    );
  }
  const out = [];
  const record = (literal, typeOnly = false) => {
    out.push({
      specifier: literal.text,
      line: source.getLineAndCharacterOfPosition(literal.getStart(source)).line + 1,
      typeOnly,
      mode: resolutionCache && ts.getModeForUsageLocation(source, literal, BACKEND_RESOLUTION),
    });
  };
  const visit = (node) => {
    if (
      (ts.isImportDeclaration(node) ||
        ts.isExportDeclaration(node) ||
        ts.isImportEqualsDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      record(node.moduleSpecifier, isTypeOnlyDeclaration(node));
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      record(node.moduleReference.expression, node.isTypeOnly);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require')) &&
      node.arguments.length >= 1 &&
      (ts.isStringLiteral(node.arguments[0]) ||
        ts.isNoSubstitutionTemplateLiteral(node.arguments[0]))
    ) {
      record(node.arguments[0]);
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    ) {
      record(node.argument.literal, true);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

function isTestPath(root, file) {
  const parts = relative(root, file).split(sep);
  return (
    parts.some((part) => part === '__tests__' || part === 'tests' || part === 'test-support') ||
    /\.(test|spec)\.[^.]+$/.test(basename(file))
  );
}

function collectCoreOwnerTableImports(file, content) {
  const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true);
  const out = [];
  const coreSchemaPath = /(?:^|\/)db\/schema\/core(?:\.js)?$/;
  const ownerTables = new Set(['managedSystems', 'analyticsAreas']);
  const visit = (node) => {
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      coreSchemaPath.test(node.moduleSpecifier.text.replaceAll('\\', '/'))
    ) {
      const namedBindings = node.importClause?.namedBindings;
      if (namedBindings && ts.isNamedImports(namedBindings)) {
        for (const element of namedBindings.elements) {
          const importedName = (element.propertyName ?? element.name).text;
          if (ownerTables.has(importedName)) {
            out.push({
              name: importedName,
              line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
            });
          }
        }
      }
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      coreSchemaPath.test(node.moduleSpecifier.text.replaceAll('\\', '/')) &&
      node.exportClause &&
      ts.isNamedExports(node.exportClause)
    ) {
      for (const element of node.exportClause.elements) {
        const importedName = (element.propertyName ?? element.name).text;
        if (ownerTables.has(importedName)) {
          out.push({
            name: importedName,
            line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

function checkRule(root, rule) {
  let violations = 0;
  const base = join(root, rule.scope);
  try {
    statSync(base);
  } catch {
    return 0;
  }
  for (const file of walk(base)) {
    const content = readFileSync(file, 'utf8');
    if (rule.kind === 'cross-module-repo-import') {
      const srcSegment = moduleSegment(root, file);
      for (const { specifier, line } of collectImportSpecifiers(file, content)) {
        if (!specifier.startsWith('.')) continue;
        const target = resolve(dirname(file), specifier);
        const targetSegment = moduleSegment(root, target);
        if (
          srcSegment &&
          targetSegment &&
          srcSegment !== targetSegment &&
          (rule.targetBasename.test(basename(target)) || isInRepositoriesDir(root, target))
        ) {
          violations++;
          console.error(
            `[boundary] ${relative(root, file)}:${line}: ${rule.msg} (imports ${relative(root, target)})`,
          );
        }
      }
      continue;
    }
    if (rule.kind === 'outside-voc-imports-voc-jobs') {
      const vocModuleDir = join(root, BACKEND_MODULES, 'voc');
      const vocJobsDir = join(vocModuleDir, 'jobs');
      if (isWithinPath(vocModuleDir, file)) continue;
      for (const { specifier, line } of collectImportSpecifiers(file, content)) {
        const normalizedSpecifier = specifier.replaceAll('\\', '/');
        const pathNamesVocJobs = /(^|\/)voc\/jobs(?:\/|$)/.test(normalizedSpecifier);
        const resolvedTarget = specifier.startsWith('.') ? resolve(dirname(file), specifier) : null;
        const targetsVocJobs =
          (resolvedTarget !== null && isWithinPath(vocJobsDir, resolvedTarget)) || pathNamesVocJobs;
        if (targetsVocJobs) {
          violations++;
          console.error(
            `[boundary] ${relative(root, file)}:${line}: ${rule.msg} (imports ${specifier})`,
          );
        }
      }
      continue;
    }
    if (rule.kind === 'feature-imports-voc-internals') {
      const frontendSrc = join(root, FEATURE_FRONTEND, 'src');
      const featureRoot = join(frontendSrc, 'features');
      const libRoot = join(frontendSrc, 'lib');
      const vocHooksDir = join(featureRoot, 'voc/hooks');
      const vocLibDir = join(featureRoot, 'voc/lib');
      const frontendParts = relative(frontendSrc, file).split(sep);
      const featureParts = relative(featureRoot, file).split(sep);
      const isNonVocFeature =
        isWithinPath(featureRoot, file) && featureParts.length > 1 && featureParts[0] !== 'voc';
      const isLibFile = isWithinPath(libRoot, file);
      const isTestFile = frontendParts.includes('__tests__') || /\.test\./.test(basename(file));
      if ((!isNonVocFeature && !isLibFile) || isTestFile) continue;

      for (const { specifier, line } of collectImportSpecifiers(file, content)) {
        const normalizedSpecifier = specifier.replaceAll('\\', '/');
        const isVocAlias = /^@\/features\/voc\/(?:hooks|lib)(?:\/|$)/.test(normalizedSpecifier);
        const resolvedTarget = normalizedSpecifier.startsWith('.')
          ? resolve(dirname(file), normalizedSpecifier)
          : null;
        const targetsVocInternals =
          isVocAlias ||
          (resolvedTarget !== null &&
            (isWithinPath(vocHooksDir, resolvedTarget) || isWithinPath(vocLibDir, resolvedTarget)));
        if (targetsVocInternals) {
          violations++;
          console.error(
            `[boundary] ${relative(root, file)}:${line}: ${rule.msg} (imports ${specifier})`,
          );
        }
      }
      continue;
    }
    if (rule.kind === 'foreign-test-seed-helpers') {
      const moduleRoot = join(root, BACKEND_MODULES);
      const srcSegment = moduleSegment(root, file);
      for (const { specifier, line } of collectImportSpecifiers(file, content)) {
        const normalizedSpecifier = specifier.replaceAll('\\', '/');
        let targetModule = null;
        let resolvedTarget = null;
        if (normalizedSpecifier.startsWith('.')) {
          resolvedTarget = resolve(dirname(file), normalizedSpecifier);
          const targetRel = relative(moduleRoot, resolvedTarget);
          if (targetRel !== '..' && !targetRel.startsWith(`..${sep}`)) {
            const targetParts = targetRel.split(sep);
            if (
              targetParts[1] === '__tests__' &&
              /^_seed-helpers(?:$|[./])/.test(targetParts[2] ?? '')
            ) {
              targetModule = targetParts[0];
            }
          }
        } else {
          const match = normalizedSpecifier.match(
            /(?:^|\/)modules\/([^/]+)\/__tests__\/_seed-helpers(?:\/|\.|$)/,
          );
          targetModule = match?.[1] ?? null;
        }
        if (srcSegment && targetModule && srcSegment !== targetModule) {
          violations++;
          const displayTarget = resolvedTarget ? relative(root, resolvedTarget) : specifier;
          console.error(
            `[boundary] ${relative(root, file)}:${line}: ${rule.msg} (imports ${displayTarget})`,
          );
        }
      }
      continue;
    }
    if (rule.kind === 'platform-package-imports') {
      if (isTestPath(root, file)) continue;
      const isLintConfig = LINT_CONFIG_FILES.has(relative(root, file));
      for (const { specifier, line } of collectImportSpecifiers(file, content)) {
        if (isLintConfig && specifier === LINT_CONFIG_PACKAGE) continue;
        if (
          /^@ap\//.test(specifier) &&
          !isFeaturePackage(specifier) &&
          !/^@ap\/ui(?:\/|$)/.test(specifier) &&
          !(rule.scope === FEATURE_BACKEND && /^@ap\/contract-schemas(?:\/|$)/.test(specifier))
        ) {
          violations++;
          console.error(
            `[boundary] ${relative(root, file)}:${line}: ${rule.msg} (imports ${specifier})`,
          );
        }
      }
      continue;
    }
    if (rule.kind === 'foreign-core-owner-table-access') {
      const srcSegment = moduleSegment(root, file);
      const modulesRoot = join(root, BACKEND_MODULES);
      const testSupportRoot = join(root, FEATURE_BACKEND, 'src/test-support');
      const isModuleFile = isWithinPath(modulesRoot, file);
      const isTestSupportFile = isWithinPath(testSupportRoot, file);
      const relativeParts = relative(isModuleFile ? modulesRoot : testSupportRoot, file).split(sep);
      if (
        (!isModuleFile && !isTestSupportFile) ||
        (isModuleFile && (srcSegment === 'managed-systems' || srcSegment === 'analytics-areas')) ||
        relativeParts.includes('__tests__') ||
        /\.test\./.test(basename(file))
      ) {
        continue;
      }
      for (const { name, line } of collectCoreOwnerTableImports(file, content)) {
        violations++;
        console.error(`[boundary] ${relative(root, file)}:${line}: ${rule.msg} (imports ${name})`);
      }
      if (isModuleFile) {
        const tableReference = new RegExp(
          String.raw`\b(?:(?:from|join|update|into|using|delete\s+from|` +
            String.raw`truncate(?:\s+table)?|references|alter\s+table|create\s+table|drop\s+table)\s+|,\s*)` +
            String.raw`["']?core["']?\s*\.\s*["']?(managed_systems|analytics_areas)\b["']?`,
          'gi',
        );
        for (const match of content.matchAll(tableReference)) {
          const line = content.slice(0, match.index).split('\n').length;
          violations++;
          console.error(
            `[boundary] ${relative(root, file)}:${line}: ${rule.msg} (references core.${match[1]})`,
          );
        }
      }
      continue;
    }
    for (const pat of rule.forbid) {
      if (pat.test(content)) {
        violations++;
        console.error(`[boundary] ${relative(root, file)}: ${rule.msg} (matched ${pat})`);
      }
    }
  }
  return violations;
}

// Rule 12: explicit list of approved cross-module surfaces (ops/platform-api/scripts/check-boundaries.surfaces.json;
// docs/02-domain-module-boundaries.md «Approved cross-module surfaces»).
const SURFACE_TARGET_PATTERN = /^[a-z0-9][a-z0-9_-]*\/.+$/;
const DISALLOWED_SURFACE_EXTENSION = /\.(?:[jt]sx?|mts|cts)$/;
const SURFACE_SOURCE_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs'];

function baselineTargetKey(modulesRoot, target) {
  const rel = relative(modulesRoot, target).split(sep).join('/');
  // `.js` names its `.ts` source, so both are one file. `.mjs`/`.mts` and `.cjs`/`.cts` stay distinct targets.
  return rel
    .replace(/\.[jt]sx?$/, '')
    .replace(/\.mts$/, '.mjs')
    .replace(/\.cts$/, '.cjs');
}

function surfaceCandidates(target) {
  // Keep accepting the runtime suffixes for existing entries.
  if (target.endsWith('.mjs')) return [`${target.slice(0, -4)}.mts`, target];
  if (target.endsWith('.cjs')) return [`${target.slice(0, -4)}.cts`, target];
  return SURFACE_SOURCE_EXTENSIONS.map((ext) => `${target}${ext}`);
}

function findSurfaceFiles(modulesRoot, target) {
  return surfaceCandidates(target)
    .map((rel) => join(modulesRoot, rel))
    .filter((file) => {
      try {
        return statSync(file).isFile();
      } catch {
        return false;
      }
    });
}

function loadSurfaces(root, requireSurfaceList) {
  const path = join(root, FEATURE_OPS, 'scripts', 'check-boundaries.surfaces.json');
  const rel = relative(root, path).split(sep).join('/');
  if (!existsSync(path)) {
    if (requireSurfaceList) {
      console.error(`[boundary] ${rel} is missing; the cross-module surface list is required`);
      return { rel, surfaces: new Map(), loadErrors: 1 };
    }
    return { rel, surfaces: new Map(), loadErrors: 0 };
  }
  const parsed = JSON.parse(readFileSync(path, 'utf8'));
  const surfaces = new Map();
  let loadErrors = 0;
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.surfaces)) {
    console.error(`[boundary] ${rel}: expected { "surfaces": [...] }`);
    return { rel, surfaces, loadErrors: 1 };
  }
  for (const [index, entry] of parsed.surfaces.entries()) {
    if (!entry || typeof entry !== 'object') {
      loadErrors++;
      console.error(`[boundary] ${rel}: entry #${index + 1} must be an object`);
      continue;
    }
    const { target, reason, typeOnly } = entry;
    const hasInvalidTarget =
      typeof target !== 'string' ||
      !SURFACE_TARGET_PATTERN.test(target) ||
      DISALLOWED_SURFACE_EXTENSION.test(target) ||
      target.split('/').some((part) => part === '' || part === '.' || part === '..');
    if (hasInvalidTarget) {
      loadErrors++;
      console.error(
        `[boundary] ${rel}: entry #${index + 1} has invalid module-relative target (${String(target)})`,
      );
      continue;
    }
    if (
      typeof reason !== 'string' ||
      reason.trim().length === 0 ||
      reason.includes('\n') ||
      reason.includes('\r')
    ) {
      loadErrors++;
      console.error(
        `[boundary] ${rel}: surface entry (${target}) must carry a non-empty one-line reason`,
      );
      continue;
    }
    if (typeOnly !== undefined && typeof typeOnly !== 'boolean') {
      loadErrors++;
      console.error(`[boundary] ${rel}: surface entry (${target}) typeOnly must be a boolean`);
      continue;
    }
    const files = findSurfaceFiles(join(root, BACKEND_MODULES), target);
    if (files.length !== 1) {
      loadErrors++;
      const message =
        files.length === 0
          ? `surface entry no longer exists (${target}); remove it from the surface list`
          : `surface entry names multiple source files (${target})`;
      console.error(`[boundary] ${rel}: ${message}`);
      continue;
    }
    const [file] = files;
    if (surfaces.has(file)) {
      loadErrors++;
      console.error(`[boundary] ${rel}: duplicate surface entry (${target})`);
      continue;
    }
    surfaces.set(file, { target, typeOnly: typeOnly === true });
  }
  return { rel, surfaces, loadErrors };
}

// Off-surface pair keys keep the historic specifier spelling. Only surface approval and liveness use the resolved file.
function collectCrossModuleImports(root, surfaces) {
  const pairs = new Map();
  const usedSurfaces = new Set();
  const modulesRoot = join(root, BACKEND_MODULES);
  const resolutionCache = ts.createModuleResolutionCache(root, (path) => path, BACKEND_RESOLUTION);
  const runtimeCache = ts.createModuleResolutionCache(
    root,
    (path) => path,
    BACKEND_RUNTIME_RESOLUTION,
  );
  try {
    statSync(modulesRoot);
  } catch {
    return { pairs, usedSurfaces };
  }
  for (const file of walk(modulesRoot)) {
    if (isTestPath(root, file)) continue;
    const srcSegment = moduleSegment(root, file);
    for (const { specifier, line, typeOnly, mode } of collectImportSpecifiers(
      file,
      readFileSync(file, 'utf8'),
      resolutionCache,
    )) {
      if (!specifier.startsWith('.')) continue;
      const target = resolve(dirname(file), specifier);
      const targetSegment = moduleSegment(root, target);
      if (!srcSegment || !targetSegment || srcSegment === targetSegment) continue;
      const key = baselineTargetKey(modulesRoot, target);
      const { resolvedModule } = ts.resolveModuleName(
        specifier,
        file,
        typeOnly ? BACKEND_RESOLUTION : BACKEND_RUNTIME_RESOLUTION,
        ts.sys,
        typeOnly ? resolutionCache : runtimeCache,
        undefined,
        mode,
      );
      const resolvedFile = resolvedModule && resolve(resolvedModule.resolvedFileName);
      const resolvedKey = resolvedFile && baselineTargetKey(modulesRoot, resolvedFile);
      // A package.json main can redirect a directory import. Only direct targets and conventional index barrels qualify.
      const surface =
        resolvedKey === key || resolvedKey === baselineTargetKey(modulesRoot, join(target, 'index'))
          ? surfaces.get(resolvedFile)
          : undefined;
      if (surface && (!surface.typeOnly || typeOnly)) {
        usedSurfaces.add(resolvedFile);
        continue;
      }
      const pair = `${relative(root, file).split(sep).join('/')} -> ${key}`;
      if (!pairs.has(pair)) pairs.set(pair, line);
    }
  }
  return { pairs, usedSurfaces };
}

function loadBaseline(path) {
  if (!existsSync(path)) return { pairs: null };
  const { total, pairs } = JSON.parse(readFileSync(path, 'utf8'));
  return { total, pairs: new Set(pairs) };
}

function writeBaseline(path, pairs) {
  const sorted = [...pairs].sort();
  writeFileSync(path, `${JSON.stringify({ total: sorted.length, pairs: sorted }, null, 2)}\n`);
}

// Baseline growth against the merge-base (#1675). Skipped on a main push and a manual release run: PRs are the gate, and
// a squash commit has lost the PR commits' trailers. Base: FEATURE_LINT_BASE, as lint-root.mjs.
const GROWTH_TRAILER_KEY = 'Boundary-Baseline-Growth';
const GROWTH_TRAILER_VALUE = /^#\d+[ \t]+\S/;
// Events that run after the PR gate. Any other event compares, so a future trigger is not exempt by default.
const GROWTH_SKIPPED_EVENTS = new Set(['push', 'workflow_dispatch']);

function checkBaselineGrowth(root, path, headPairs, { strict = false } = {}) {
  if (GROWTH_SKIPPED_EVENTS.has(process.env.GITHUB_EVENT_NAME)) return 0;
  const base = process.env.FEATURE_LINT_BASE || 'origin/main';
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  let mergeBase;
  try {
    mergeBase = git('merge-base', base, 'HEAD').trim();
  } catch {
    if (process.env.CI) {
      console.error(
        `[boundary] cannot compare the baseline: no merge-base between ${base} and HEAD (fetch the base ref with full history)`,
      );
      return 1;
    }
    console.log(`boundaries: baseline growth check skipped (no merge-base with ${base})`);
    return 0;
  }
  const rel = relative(root, path).split(sep).join('/');
  let baseText;
  try {
    baseText = git('show', `${mergeBase}:${rel}`);
  } catch {
    return 0; // the merge-base has no baseline file: nothing to compare with
  }
  if (headPairs === null) {
    console.error(
      `[boundary] ${rel} exists at the merge-base but is missing here; deleting it would re-freeze every off-surface pair`,
    );
    return 1;
  }
  const basePairs = new Set(JSON.parse(baseText).pairs);
  const added = [...headPairs].filter((pair) => !basePairs.has(pair));
  if (added.length === 0) return 0;
  if (strict) {
    for (const pair of added) {
      console.error(
        `[boundary] ${rel}: schema baseline pair added since the merge-base (${pair}); the schema baseline may only shrink`,
      );
    }
    return added.length;
  }
  // git parses the trailer block, so a matching line in the message body does not count.
  const trailers = git(
    'log',
    `--format=%(trailers:key=${GROWTH_TRAILER_KEY},valueonly,unfold)`,
    `${mergeBase}..HEAD`,
  );
  if (trailers.split('\n').some((value) => GROWTH_TRAILER_VALUE.test(value.trim()))) {
    console.log(
      `boundaries: ${added.length} baseline pair(s) added, approved by a Boundary-Baseline-Growth trailer`,
    );
    return 0;
  }
  for (const pair of added) {
    console.error(
      `[boundary] ${rel}: pair added since the merge-base (${pair}); the baseline may only shrink. Import an approved surface instead, or add a commit trailer \`Boundary-Baseline-Growth: #<issue> <reason>\`.`,
    );
  }
  return added.length;
}

function checkOffSurfaceBaseline(root, flags, requireSurfaceList) {
  const init = flags.has('--init-baseline');
  const shrink = flags.has('--shrink-baseline');
  const {
    rel: surfacesRel,
    surfaces,
    loadErrors,
  } = loadSurfaces(root, requireSurfaceList || init || shrink);
  const { pairs: found, usedSurfaces } = collectCrossModuleImports(root, surfaces);
  let surfaceErrors = loadErrors;
  for (const [file, { target }] of surfaces) {
    if (!usedSurfaces.has(file)) {
      surfaceErrors++;
      console.error(
        `[boundary] ${surfacesRel}: surface entry is not imported by any other module (${target}); remove it from the surface list`,
      );
    }
  }

  const path = join(root, FEATURE_OPS, 'scripts', 'check-boundaries.baseline.json');
  const { total, pairs: baseline } = loadBaseline(path);
  if (init) {
    if (surfaceErrors > 0) return surfaceErrors;
    if (baseline !== null) {
      console.error(
        '[boundary] --init-baseline only writes a baseline file that does not exist yet',
      );
      return 1;
    }
    writeBaseline(path, found.keys());
    console.log(`boundaries: wrote ${found.size} pairs to ${relative(root, path)}`);
    return 0;
  }
  const known = baseline ?? new Set();
  let count = surfaceErrors + checkBaselineGrowth(root, path, baseline);
  if (baseline !== null && total !== baseline.size) {
    count++;
    console.error(
      `[boundary] ${relative(root, path)}: total is ${total} but the baseline lists ${baseline.size} pairs; set total to the number of pairs`,
    );
  }
  for (const [pair, line] of found) {
    if (known.has(pair)) continue;
    count++;
    console.error(
      [
        `[boundary] ${pair.split(' -> ')[0]}:${line}: cross-module import is not an approved surface (${pair});`,
        'import an entry listed in ops/platform-api/scripts/check-boundaries.surfaces.json',
        '(docs/02-domain-module-boundaries.md «Approved cross-module surfaces»).',
        'The baseline may only shrink: a pair added relative to the merge-base fails unless a commit carries',
        'a `Boundary-Baseline-Growth: #<issue> <reason>` trailer.',
      ].join(' '),
    );
  }
  const stale = [...known].filter((pair) => !found.has(pair));
  if (shrink && surfaceErrors === 0 && stale.length > 0) {
    writeBaseline(
      path,
      [...known].filter((pair) => found.has(pair)),
    );
    console.log(`boundaries: removed ${stale.length} stale pair(s) from ${relative(root, path)}`);
    return count;
  }
  for (const pair of stale) {
    count++;
    console.error(
      [
        `[boundary] ${relative(root, path)}: baseline pair no longer exists (${pair}); delete the line`,
        '(run `pnpm --filter @ap/platform-api-ops check:boundaries -- --shrink-baseline`) so the baseline only shrinks',
      ].join(' '),
    );
  }
  return count;
}

// Rule 11, manifest half: own feature identities and @ap/ui are runtime dependencies; only the core server also permits contract-schemas (ADR-0097). Every manifest that can reach the
// product's runtime graph is read: the feature tool package (ops/platform-api) and each feature app and package
// from the path map (never the platform's own apps/* and packages/*); peer and optional dependencies count as runtime.
const RUNTIME_DEP_FIELDS = ['dependencies', 'peerDependencies', 'optionalDependencies'];
const MANIFEST_DIRS = [FEATURE_OPS, FEATURE_BACKEND, FEATURE_FRONTEND, FEATURE_SHARED, FEATURE_OPS];
function checkManifest(root, dir) {
  const manifest = join(root, dir, 'package.json');
  let violations = 0;
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(manifest, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return 0;
    throw err;
  }
  for (const field of RUNTIME_DEP_FIELDS) {
    for (const dep of Object.keys(pkg[field] ?? {})) {
      if (
        /^@ap\//.test(dep) &&
        !isFeaturePackage(dep) &&
        dep !== '@ap/ui' &&
        !(
          manifest === join(root, FEATURE_BACKEND, 'package.json') && dep === '@ap/contract-schemas'
        )
      ) {
        violations++;
        console.error(
          `[boundary] ${relative(root, manifest)}: ${field} may list only @ap/ui from the platform; ${dep} belongs in devDependencies (ADR-0073)`,
        );
      }
    }
  }
  return violations;
}

function isActorProvisioningWrite(file, table, mutation) {
  if (
    file !== `${BACKEND_MODULES}/auth/session-service.ts` ||
    table !== 'core.actors' ||
    !mutation?.fields?.size
  )
    return false;
  const { method, fields } = mutation;
  const allowed = new Set(['email', 'displayName', 'department']);
  if (method === 'update') allowed.add('updatedAt');
  else if (method === 'insert') {
    if (fields.get('roleLevel') !== 'user' || fields.get('actorType') !== 'internal_member') {
      return false;
    }
    for (const field of ['workspaceId', 'externalId', 'roleLevel', 'actorType']) allowed.add(field);
  } else return false;
  return [...fields.keys()].every((field) => allowed.has(field));
}

function checkSchemaTables(root, requireLists) {
  const scripts = join(root, FEATURE_OPS, 'scripts');
  const ownershipPath = join(scripts, 'check-boundaries.schema-owners.json');
  const baselinePath = join(scripts, 'check-boundaries.schema-baseline.json');
  const backendSource = join(root, FEATURE_BACKEND, 'src');
  const schemaRoot = join(backendSource, 'db/schema');
  const modulesRoot = join(root, BACKEND_MODULES);
  const pathOf = (file) => relative(root, file).split(sep).join('/');
  if (!requireLists && !existsSync(schemaRoot) && !existsSync(ownershipPath)) return 0;
  let errors = 0;
  const error = (message) => {
    errors++;
    console.error(`[boundary] ${message}`);
  };
  for (const file of [ownershipPath, baselinePath]) {
    if (!existsSync(file)) error(`${pathOf(file)}: the schema ownership check requires this file`);
  }
  if (errors) return errors;

  const { owners, sharedReads } = JSON.parse(readFileSync(ownershipPath, 'utf8'));
  const ownerEntries = new Map(owners);
  if (owners.length !== ownerEntries.size)
    error(`${pathOf(ownershipPath)}: duplicate table owner entry`);
  const sharedEntries = new Map(Object.entries(sharedReads));
  const sourceFiles = existsSync(backendSource) ? walk(backendSource) : [];
  const schemaFiles = sourceFiles.filter(
    (file) => isWithinPath(schemaRoot, file) && !isTestPath(root, file),
  );
  const moduleFiles = sourceFiles.filter(
    (file) => isWithinPath(modulesRoot, file) && !isTestPath(root, file),
  );
  const { relations, accesses } = collectSchemaAccess({
    root,
    schemaFiles,
    moduleFiles,
    sourceFiles,
    moduleOf: (file) => moduleSegment(root, file),
    dbClient: join(backendSource, 'db/client.ts'),
    owners: ownerEntries,
    pathOf,
    error,
  });

  const ownershipRel = pathOf(ownershipPath);
  const modules = new Set(moduleFiles.map((file) => moduleSegment(root, file)));
  for (const [table, file] of relations) {
    if (!ownerEntries.has(table)) error(`${pathOf(file)}: table has no owner (${table})`);
  }
  for (const [table, owner] of ownerEntries) {
    if (!relations.has(table))
      error(`${ownershipRel}: owner entry no longer names a table (${table})`);
    if (!modules.has(owner)) error(`${ownershipRel}: unknown module owner (${table} -> ${owner})`);
  }
  for (const [table, reason] of sharedEntries) {
    if (!relations.has(table))
      error(`${ownershipRel}: shared-read entry no longer names a table (${table})`);
    if (typeof reason !== 'string' || !reason.trim() || /[\r\n]/.test(reason)) {
      error(`${ownershipRel}: shared-read entry requires a non-empty one-line reason (${table})`);
    }
  }

  const { total, pairs } = loadBaseline(baselinePath);
  if (total !== pairs.size)
    error(`${pathOf(baselinePath)}: schema baseline total differs from its pairs`);
  const found = new Set();
  for (const { table, module, file, kind, line, mutation } of accesses) {
    const owner = ownerEntries.get(table);
    if (!owner || owner === module) continue;
    if ((kind === 'import' || kind === 'read') && sharedEntries.has(table)) continue;
    if (kind === 'write' && isActorProvisioningWrite(file, table, mutation)) continue;
    const pair = `${file} -> ${kind} ${table}`;
    if (found.has(pair)) continue;
    found.add(pair);
    if (kind === 'use' || kind === 'read') {
      error(
        `${file}:${line}: off-owner table ${kind} for ${table} (owned by ${owner}); use an approved read position or module surface`,
      );
    } else if (!pairs.has(pair))
      error(`${file}:${line}: off-owner table ${kind} for ${table} (owned by ${owner})`);
  }
  for (const pair of pairs) {
    if (!found.has(pair)) {
      error(
        `${pathOf(baselinePath)}: schema baseline pair no longer exists (${pair}); delete the line and update total`,
      );
    }
  }
  return errors + checkBaselineGrowth(root, baselinePath, pairs, { strict: true });
}

function checkBoundaries(root, args, requireSurfaceList) {
  let violations = 0;
  for (const rule of RULES) violations += checkRule(root, rule);
  violations += checkOffSurfaceBaseline(root, new Set(args), requireSurfaceList);
  violations += checkSchemaTables(root, requireSurfaceList);
  for (const dir of MANIFEST_DIRS) violations += checkManifest(root, dir);

  if (violations > 0) {
    console.error(`\n${violations} boundary violation(s)`);
    return 1;
  }
  console.log('boundaries: OK');
  return 0;
}

// Fixture callers must supply their root explicitly. Direct CLI runs always use the script's checkout.
export function checkFixture(root, args) {
  return checkBoundaries(root, args, false);
}

if (import.meta.main) {
  process.exitCode = checkBoundaries(CHECKOUT_ROOT, process.argv.slice(2), true);
}
