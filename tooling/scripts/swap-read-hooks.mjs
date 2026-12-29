#!/usr/bin/env node
/**
 * Re-runnable codemod for #5016 PR 1: swaps direct `@tanstack/react-query` read-hook imports
 * (`useQuery`, `useInfiniteQuery`, `useQueries`) in `@ap/feature-screens` and `@ap/feature-bridge`
 * to the shared two-name read hooks (`useContent*` / `useCheck*`).
 *
 * Usage:
 *   node tooling/scripts/swap-read-hooks.mjs
 *   node tooling/scripts/swap-read-hooks.mjs --check
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const USE_READ_ABS = path.join(ROOT, 'packages/feature/screens/src/lib/query/use-read.ts');
const BRIDGE_CORE_SPEC = '@ap/feature-screens/global-screens/core';

const ROOTS = [
  'packages/feature/screens/src',
  'packages/feature/bridge/src',
];

const EXCLUDED_EXACT = new Set([
  'packages/feature/screens/src/lib/query/use-read.ts',
  // Excluded in PR 1 while parallel work edits this file.
  'packages/feature/screens/src/lib/query/useConfirmedQueryValue.ts',
]);

const EXCLUDED_PREFIXES = [
  'packages/feature/screens/src/test/',
  // Excluded in PR 1 while parallel work edits surveys.
  'packages/feature/screens/src/features/surveys/',
];

/** Files where EVERY read hook call is a check read (`useCheck*`). */
const CHECK_ONLY_FILES = new Set([
  'packages/feature/bridge/src/access-request-slot.tsx',
  'packages/feature/bridge/src/nav-counts.tsx',
  'packages/feature/screens/src/components/request-access-button.tsx',
  'packages/feature/screens/src/lib/cross-system/usePermissionCheck.ts',
  'packages/feature/screens/src/lib/cross-system/usePermissionCheckBridge.ts',
  'packages/feature/screens/src/lib/cross-system/useUnreadNotificationCount.ts',
  'packages/feature/screens/src/features/tasks/useTaskAssigneeCandidates.ts',
  'packages/feature/screens/src/features/tasks/routes/task-requests/useTaskRequestConversion.ts',
  'packages/feature/screens/src/features/admin/permissions/permission-direct-grant-form.tsx',
  'packages/feature/screens/src/features/admin/permissions/permission-grants-screen.tsx',
  'packages/feature/screens/src/features/admin/permissions/department-rule-create.tsx',
  'packages/feature/screens/src/features/voc-cluster/components/detail/VocClusterListShell.tsx',
]);

/**
 * Mixed files where specific call sites are check reads (`useCheck*`) and the rest are content reads (`useContent*`).
 * Each entry lists regexes matched against the text immediately preceding the hook call (or the hook name itself).
 */
const MIXED_CHECK_PATTERNS = {
  'packages/feature/screens/src/features/findings/components/FindingDetail/FindingOwnerField.tsx': [
    /\b(?:managePermission|candidates)\s*=\s*$/,
  ],
  'packages/feature/screens/src/features/findings/hooks/useSurveyEvidence.ts': [
    /^useInfiniteQuery$/,
  ],
  'packages/feature/screens/src/features/home/permission-requests/PermissionRequestsScreen.tsx': [
    /\bmembership\s*=\s*$/,
  ],
};

const HOOK_MAP = {
  content: {
    useQuery: 'useContentQuery',
    useInfiniteQuery: 'useContentInfiniteQuery',
    useQueries: 'useContentQueries',
  },
  check: {
    useQuery: 'useCheckQuery',
    useInfiniteQuery: 'useCheckInfiniteQuery',
    useQueries: 'useCheckQueries',
  },
};

const TARGET_HOOKS = new Set(['useQuery', 'useInfiniteQuery', 'useQueries']);

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules' || entry.name === 'dist') continue;
      walk(full, out);
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function isExcluded(relPath) {
  if (EXCLUDED_EXACT.has(relPath)) return true;
  return EXCLUDED_PREFIXES.some((prefix) => relPath.startsWith(prefix));
}

function hookImportPathFor(absFile, relPath) {
  if (relPath.startsWith('packages/feature/bridge/')) {
    return BRIDGE_CORE_SPEC;
  }
  let rel = path.relative(path.dirname(absFile), USE_READ_ABS).replace(/\.ts$/, '').split(path.sep).join('/');
  if (!rel.startsWith('.')) rel = `./${rel}`;
  return rel;
}

function parseImportSpecifiers(specBlock) {
  const specs = [];
  let current = '';
  for (const ch of specBlock) {
    if (ch === ',') {
      if (current.trim()) specs.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) specs.push(current.trim());
  return specs;
}

function specifierImportedName(spec) {
  const cleaned = spec.replace(/^type\s+/, '').trim();
  const [imported] = cleaned.split(/\s+as\s+/);
  return { isType: /^type\s+/.test(spec), imported: imported.trim() };
}

function transformFile(absFile, relPath, source) {
  // Match static import from '@tanstack/react-query'
  const importRegex = /^import\s*\{([^}]*)\}\s*from\s*(['"])@tanstack\/react-query\2;?[ \t]*\r?\n?/m;
  const match = importRegex.exec(source);
  if (!match) return null;

  const quote = match[2];
  const specs = parseImportSpecifiers(match[1]);
  const keptSpecs = [];
  const swappedHooks = [];

  for (const spec of specs) {
    const { isType, imported } = specifierImportedName(spec);
    if (!isType && TARGET_HOOKS.has(imported)) {
      swappedHooks.push(imported);
    } else {
      keptSpecs.push(spec);
    }
  }

  if (swappedHooks.length === 0) return null;

  const isCheckOnly = CHECK_ONLY_FILES.has(relPath);
  const mixedPatterns = MIXED_CHECK_PATTERNS[relPath];
  const usedNewHooks = new Set();

  // Replace hook call sites in the body (after removing/rewriting the import block).
  const beforeImport = source.slice(0, match.index);
  const afterImport = source.slice(match.index + match[0].length);

  const callRegex = /\b(useQuery|useInfiniteQuery|useQueries)(?=\s*(?:<|\())/g;
  const replaceCalls = (text) =>
    text.replace(callRegex, (full, hookName, offset) => {
      if (!swappedHooks.includes(hookName)) return full;
      let kind = isCheckOnly ? 'check' : 'content';
      if (mixedPatterns) {
        const lineStart = text.lastIndexOf('\n', offset) + 1;
        const prefix = text.slice(lineStart, offset);
        const isCheck = mixedPatterns.some((re) => re.test(prefix) || re.test(hookName));
        kind = isCheck ? 'check' : 'content';
      }
      const replacement = HOOK_MAP[kind][hookName];
      usedNewHooks.add(replacement);
      return replacement;
    });

  const newBefore = replaceCalls(beforeImport);
  const newAfter = replaceCalls(afterImport);

  if (usedNewHooks.size === 0) return null;

  const sortedNewHooks = [...usedNewHooks].sort();
  const targetImportPath = hookImportPathFor(absFile, relPath);

  const lines = [];
  if (keptSpecs.length > 0) {
    const isMultiline = match[1].includes('\n');
    if (isMultiline) {
      lines.push(`import {\n${keptSpecs.map((s) => `  ${s},`).join('\n')}\n} from ${quote}@tanstack/react-query${quote};\n`);
    } else {
      lines.push(`import { ${keptSpecs.join(', ')} } from ${quote}@tanstack/react-query${quote};\n`);
    }
  }

  let combined = newBefore + lines.join('') + newAfter;

  // If the file already imports from targetImportPath, merge into it; otherwise insert a new import line.
  const escapedTarget = targetImportPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const existingTargetImport = new RegExp(`^import\\s*\\{([^}]*)\\}\\s*from\\s*(['"])${escapedTarget}\\2;?[ \\t]*\\r?\\n?`, 'm');
  const existingMatch = existingTargetImport.exec(combined);
  if (existingMatch) {
    const existingSpecs = parseImportSpecifiers(existingMatch[1]);
    const existingNames = new Set(existingSpecs.map((s) => specifierImportedName(s).imported));
    const toAdd = sortedNewHooks.filter((h) => !existingNames.has(h));
    if (toAdd.length > 0) {
      const merged = [...existingSpecs, ...toAdd];
      const existingQuote = existingMatch[2];
      const replacement = existingMatch[1].includes('\n')
        ? `import {\n${merged.map((s) => `  ${s},`).join('\n')}\n} from ${existingQuote}${targetImportPath}${existingQuote};\n`
        : `import { ${merged.join(', ')} } from ${existingQuote}${targetImportPath}${existingQuote};\n`;
      combined =
        combined.slice(0, existingMatch.index) +
        replacement +
        combined.slice(existingMatch.index + existingMatch[0].length);
    }
  } else {
    const insertAt = newBefore.length + lines.join('').length;
    const newImportLine = `import { ${sortedNewHooks.join(', ')} } from ${quote}${targetImportPath}${quote};\n`;
    combined = combined.slice(0, insertAt) + newImportLine + combined.slice(insertAt);
  }

  return combined === source ? null : combined;
}

const checkOnly = process.argv.includes('--check');
const files = ROOTS.flatMap((root) => walk(path.join(ROOT, root))).sort();
const changed = [];

for (const absFile of files) {
  const relPath = path.relative(ROOT, absFile).split(path.sep).join('/');
  if (isExcluded(relPath)) continue;
  const source = fs.readFileSync(absFile, 'utf8');
  const updated = transformFile(absFile, relPath, source);
  if (updated !== null) {
    changed.push(relPath);
    if (!checkOnly) {
      fs.writeFileSync(absFile, updated, 'utf8');
    }
  }
}

if (checkOnly) {
  if (changed.length > 0) {
    process.stderr.write(`swap-read-hooks: ${changed.length} file(s) need import swap:\n${changed.join('\n')}\n`);
    process.exit(1);
  }
  process.stdout.write('swap-read-hooks: clean (0 files need import swap)\n');
} else {
  process.stdout.write(`swap-read-hooks: updated ${changed.length} file(s)\n`);
}
