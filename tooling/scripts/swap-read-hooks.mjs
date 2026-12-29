#!/usr/bin/env node
/**
 * Re-runnable codemod for #5016 PR 1: swaps direct `@tanstack/react-query` read-hook imports
 * (`useQuery`, `useInfiniteQuery`, `useQueries`) in `@ap/feature-screens` and `@ap/feature-bridge`
 * to the shared two-name read hooks (`useContent*` / `useCheck*`).
 *
 * Classification rule: every file and every call site in mixed files must be explicitly classified
 * (no unlisted default to content). Unsupported syntax (aliases, namespace/default imports, multiple
 * `@tanstack/react-query` import declarations, or re-exports) fails naming the file, and nothing is
 * written to disk if any file fails validation.
 *
 * Usage:
 *   node tooling/scripts/swap-read-hooks.mjs
 *   node tooling/scripts/swap-read-hooks.mjs --check
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const USE_READ_REL = 'packages/feature/screens/src/lib/query/use-read.ts';
const BRIDGE_CORE_SPEC = '@ap/feature-screens/global-screens/core';

export const DEFAULT_ROOTS = [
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
export const CHECK_ONLY_FILES = new Set([
  'packages/feature/bridge/src/access-request-slot.tsx',
  'packages/feature/bridge/src/nav-counts.tsx',
  'packages/feature/screens/src/components/request-access-button.tsx',
  'packages/feature/screens/src/features/admin/managed-systems/useVocPermissions.ts',
  'packages/feature/screens/src/features/admin/permissions/department-rule-create.tsx',
  'packages/feature/screens/src/features/admin/permissions/permission-direct-grant-form.tsx',
  'packages/feature/screens/src/features/admin/permissions/permission-grants-screen.tsx',
  'packages/feature/screens/src/features/admin/permissions/permission-request-batch-detail.tsx',
  'packages/feature/screens/src/features/admin/permissions/selected-permission-request-detail.tsx',
  'packages/feature/screens/src/features/home/inboxReadState.ts',
  'packages/feature/screens/src/features/tasks/routes/task-requests/taskRequestReadState.ts',
  'packages/feature/screens/src/features/tasks/routes/task-requests/useTaskRequestConversion.ts',
  'packages/feature/screens/src/features/tasks/routes/task-requests/useTaskRequestDecision.ts',
  'packages/feature/screens/src/features/tasks/useTaskAssigneeCandidates.ts',
  'packages/feature/screens/src/features/voc-cluster/components/detail/VocClusterListShell.tsx',
  'packages/feature/screens/src/features/voc-cluster/hooks/useCandidatePeers.ts',
  'packages/feature/screens/src/features/voc/hooks/usePublicUpdateReviewCandidates.ts',
  'packages/feature/screens/src/features/voc/hooks/useTriageGate.ts',
  'packages/feature/screens/src/lib/api/permission-scope-candidates.ts',
  'packages/feature/screens/src/lib/cross-system/usePermissionCheck.ts',
  'packages/feature/screens/src/lib/cross-system/usePermissionCheckBridge.ts',
  'packages/feature/screens/src/lib/cross-system/useUnreadNotificationCount.ts',
]);

/** Files where EVERY read hook call is a display-only content read (`useContent*`). */
export const CONTENT_ONLY_FILES = new Set([
  'packages/feature/bridge/src/feature/systems-overview.ts',
  'packages/feature/bridge/src/pages/SavedViews.tsx',
  'packages/feature/screens/src/components/PermissionDeniedCard.tsx',
  'packages/feature/screens/src/features/admin/analytics-areas/useAnalyticsAreasQueries.ts',
  'packages/feature/screens/src/features/admin/permissions/department-rules-screen.tsx',
  'packages/feature/screens/src/features/admin/permissions/permission-groups-screen.tsx',
  'packages/feature/screens/src/features/admin/permissions/use-permission-grants-console.ts',
  'packages/feature/screens/src/features/admin/permissions/use-permission-requests-console.ts',
  'packages/feature/screens/src/features/admin/settings/use-workspace-settings.ts',
  'packages/feature/screens/src/features/api-tokens/SystemActorGrantStatus.tsx',
  'packages/feature/screens/src/features/cross-system/create-finding/CreateFindingModal.tsx',
  'packages/feature/screens/src/features/cross-system/progress-notes/useProgressNotes.ts',
  'packages/feature/screens/src/features/cross-system/request-task/TaskRequestDraftCard.tsx',
  'packages/feature/screens/src/features/findings/components/FindingDetail/FindingExecutionSection.tsx',
  'packages/feature/screens/src/features/findings/components/FindingDetail/LinkTaskModal.tsx',
  'packages/feature/screens/src/features/findings/components/FindingDetail/VocSourcePicker.tsx',
  'packages/feature/screens/src/features/findings/components/FindingDetail/useFindingDetailController.ts',
  'packages/feature/screens/src/features/findings/hooks/useEvidenceHighlights.ts',
  'packages/feature/screens/src/features/findings/hooks/useFindingDetail.ts',
  'packages/feature/screens/src/features/findings/hooks/useFindingEvidenceVocs.ts',
  'packages/feature/screens/src/features/findings/hooks/useFindingsList.ts',
  'packages/feature/screens/src/features/findings/routes/FindingsScreen.tsx',
  'packages/feature/screens/src/features/home/DashboardScreen.tsx',
  'packages/feature/screens/src/features/home/InboxPanel.tsx',
  'packages/feature/screens/src/features/home/permission-requests/PermissionGroupCatalog.tsx',
  'packages/feature/screens/src/features/home/todo/HomeTodoPanel.tsx',
  'packages/feature/screens/src/features/integration/components/AnalyticsAreaReportPanel.tsx',
  'packages/feature/screens/src/features/integration/hooks/useEntityLinkInventory.ts',
  'packages/feature/screens/src/features/integration/recovery/useRecoveryQueueCore.tsx',
  'packages/feature/screens/src/features/integration/routes/CoverageScreen.tsx',
  'packages/feature/screens/src/features/integration/routes/EvidenceScreen.tsx',
  'packages/feature/screens/src/features/integration/routes/IntegrationDashboardScreen.tsx',
  'packages/feature/screens/src/features/integration/routes/LinksScreen.tsx',
  'packages/feature/screens/src/features/tasks/adapters/taskDisplayAdapters.ts',
  'packages/feature/screens/src/features/tasks/components/ResponsibilityEditor.tsx',
  'packages/feature/screens/src/features/tasks/components/TaskDetailParts.tsx',
  'packages/feature/screens/src/features/tasks/components/TaskMilestoneEditor.tsx',
  'packages/feature/screens/src/features/tasks/components/TaskOutcomeSurveysSection.tsx',
  'packages/feature/screens/src/features/tasks/components/milestone-detail/useMilestoneChildTasks.ts',
  'packages/feature/screens/src/features/tasks/components/milestone-detail/useMilestoneDetailParts.tsx',
  'packages/feature/screens/src/features/tasks/hooks/useTaskBoardData.ts',
  'packages/feature/screens/src/features/tasks/routes/MilestonesScreen.tsx',
  'packages/feature/screens/src/features/tasks/routes/TaskBoardScreen.tsx',
  'packages/feature/screens/src/features/tasks/routes/TaskListScreen.tsx',
  'packages/feature/screens/src/features/tasks/routes/task-requests/useTaskRequestConvertedTaskLink.ts',
  'packages/feature/screens/src/features/tasks/routes/task-requests/useTaskRequestsQueue.ts',
  'packages/feature/screens/src/features/voc-cluster/hooks/useClusterSuggestions.ts',
  'packages/feature/screens/src/features/voc-cluster/hooks/useVocClusterDetail.ts',
  'packages/feature/screens/src/features/voc-cluster/hooks/useVocClusterList.ts',
  'packages/feature/screens/src/features/voc/components/detail/useVocDetailPanelController.ts',
  'packages/feature/screens/src/features/voc/components/list/VocList.tsx',
  'packages/feature/screens/src/features/voc/components/public/PublicVocListScreen.tsx',
  'packages/feature/screens/src/features/voc/components/public/VocReadingPane.tsx',
  'packages/feature/screens/src/features/voc/components/triage/TriageScreen.tsx',
  'packages/feature/screens/src/features/voc/hooks/useTriagePages.ts',
  'packages/feature/screens/src/features/voc/hooks/useVocConversation.ts',
  'packages/feature/screens/src/features/voc/hooks/useVocList.ts',
  'packages/feature/screens/src/features/voc/hooks/useVocRecommendations.ts',
  'packages/feature/screens/src/lib/api/declared-capabilities.ts',
  'packages/feature/screens/src/lib/api/department-rules.ts',
  'packages/feature/screens/src/lib/api/me.ts',
  'packages/feature/screens/src/lib/api/permission-groups.ts',
  'packages/feature/screens/src/lib/auth/useMe.ts',
  'packages/feature/screens/src/lib/cross-system/useIsArchivedSystem.ts',
  'packages/feature/screens/src/lib/cross-system/useManagedSystem.ts',
  'packages/feature/screens/src/lib/cross-system/useManagedSystemNames.ts',
  'packages/feature/screens/src/lib/cross-system/useSignedInActor.ts',
  'packages/feature/screens/src/lib/cross-system/useVocDetail.ts',
  'packages/feature/screens/src/lib/cross-system/useWorkspaceActors.ts',
  'packages/feature/screens/src/lib/useAnalyticsAreaFilterLabel.ts',
]);

/**
 * Mixed files where BOTH check and content patterns are listed explicitly.
 * Any call site in a mixed file that matches neither (or both) fails validation.
 * Patterns are tested against `${linePrefix}${hookName}${callSnippet}`.
 */
export const MIXED_FILE_RULES = {
  'packages/feature/screens/src/features/admin/managed-systems/useManagedSystemsRegistry.ts': {
    check: [/managed-system-default-candidates/],
    content: [
      /\b(?:systemsQuery|areasQuery|actorsQuery|requestsQuery|teamQuery)\s*=\s*useQuery/,
      /managed-system-default-diagnostics/,
    ],
  },
  'packages/feature/screens/src/features/api-tokens/ApiTokensScreen.tsx': {
    check: [/\bactors\s*=\s*useQuery/],
    content: [/\b(?:tokens|statusTokens|owners)\s*=\s*useQuery/],
  },
  'packages/feature/screens/src/features/findings/components/FindingDetail/FindingOwnerField.tsx': {
    check: [/\b(?:managePermission|candidates)\s*=\s*useQuery/],
    content: [/\bknownOwner\s*=\s*useQuery/],
  },
  'packages/feature/screens/src/features/findings/hooks/useSurveyEvidence.ts': {
    check: [/\buseInfiniteQuery\b/],
    content: [/\buseQuery\b/],
  },
  'packages/feature/screens/src/features/home/OwnerPermissionRequestDialog.tsx': {
    check: [/\bquery\s*=\s*useQuery/],
    content: [/\bmanagedSystems\s*=\s*useQuery/],
  },
  'packages/feature/screens/src/features/home/permission-requests/PermissionRequestsScreen.tsx': {
    check: [/\bmembership\s*=\s*useQuery/],
    content: [/\b(?:requests|systemsQuery|groupsQuery|catalogQuery)\s*=\s*useQuery/],
  },
  'packages/feature/screens/src/features/tasks/routes/task-requests/useTaskRequestLink.ts': {
    check: [/\bmanageCheck\s*=\s*useQuery/],
    content: [/\btasksQuery\s*=\s*useQuery/],
  },
  'packages/feature/screens/src/features/voc-cluster/components/modals/CreateClusterModal.tsx': {
    check: [/\bscopeQuery\s*=\s*useQuery/],
    content: [/\bsystemsQuery\s*=\s*useQuery/],
  },
  'packages/feature/screens/src/features/voc/components/VocAreaFilterSelect.tsx': {
    check: [/\bcapabilityScope\s*=\s*useQuery/],
    content: [/\b(?:systems|areas)\s*=\s*useQuery/],
  },
  'packages/feature/screens/src/features/voc/components/compose/useVocComposeController.ts': {
    check: [/\btargetsQuery\s*=\s*useQuery/],
    content: [/\b(?:systemsQuery|areasQuery)\s*=\s*useQuery/],
  },
  'packages/feature/screens/src/features/voc/components/triage/useTriagePanelController.tsx': {
    check: [/\bownerCandidatesQuery\s*=\s*useQuery/],
    content: [/\bareasQuery\s*=\s*useQuery/],
  },
  'packages/feature/screens/src/features/voc/hooks/useVocListPages.ts': {
    check: [/\bcheck\s*=\s*useQuery/],
    content: [/\blist\s*=\s*useInfiniteQuery/],
  },
  'packages/feature/screens/src/operator-screens/scope-picker/ManagedSystemScopeControl.tsx': {
    check: [/\bgrantsQuery\s*=\s*useQuery/],
    content: [/\b(?:systemsQuery|catalogQuery)\s*=\s*useQuery/],
  },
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
  if (!fs.existsSync(dir)) return out;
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

function hookImportPathFor(absFile, relPath, rootDir) {
  if (relPath.startsWith('packages/feature/bridge/')) {
    return BRIDGE_CORE_SPEC;
  }
  const useReadAbs = path.join(rootDir, USE_READ_REL);
  let rel = path.relative(path.dirname(absFile), useReadAbs).replace(/\.ts$/, '').split(path.sep).join('/');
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

function parseSpecifier(spec) {
  const isType = /^type\s+/.test(spec);
  const cleaned = spec.replace(/^type\s+/, '').trim();
  const aliasMatch = /^(\S+)\s+as\s+(\S+)$/.exec(cleaned);
  if (aliasMatch) {
    return { isType, imported: aliasMatch[1], local: aliasMatch[2], aliased: true };
  }
  return { isType, imported: cleaned, local: cleaned, aliased: false };
}

/**
 * Find all static import/export declarations referencing `@tanstack/react-query`.
 */
function findTanstackDeclarations(source) {
  const imports = [];
  const importRe = /^[ \t]*import\b([\s\S]*?)\bfrom\s*(['"])@tanstack\/react-query\2;?[ \t]*\r?\n?/gm;
  let m;
  while ((m = importRe.exec(source)) !== null) {
    imports.push({ full: m[0], clause: m[1].trim(), quote: m[2], index: m.index, end: m.index + m[0].length });
  }
  const reexports = [];
  const exportRe = /^[ \t]*export\b([\s\S]*?)\bfrom\s*(['"])@tanstack\/react-query\2;?[ \t]*\r?\n?/gm;
  while ((m = exportRe.exec(source)) !== null) {
    reexports.push({ full: m[0], clause: m[1].trim(), index: m.index });
  }
  return { imports, reexports };
}

/**
 * Computes masked ranges for comments and string/template literals so call replacement never edits
 * comments or strings.
 */
function buildNonCodeMask(source) {
  const mask = new Uint8Array(source.length);
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && next === '/') {
      const start = i;
      i += 2;
      while (i < source.length && source[i] !== '\n') i += 1;
      mask.fill(1, start, i);
      continue;
    }
    if (ch === '/' && next === '*') {
      const start = i;
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i += 1;
      i = Math.min(source.length, i + 2);
      mask.fill(1, start, i);
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      const start = i;
      i += 1;
      while (i < source.length) {
        if (source[i] === '\\') {
          i += 2;
          continue;
        }
        if (quote === '`' && source[i] === '$' && source[i + 1] === '{') {
          // Leave template expressions unmasked; mark the string part before `${`.
          mask.fill(1, start, i + 2);
          i += 2;
          break;
        }
        if (source[i] === quote) {
          i += 1;
          mask.fill(1, start, i);
          break;
        }
        i += 1;
      }
      continue;
    }
    i += 1;
  }
  return mask;
}

function classifyCall(relPath, linePrefix, hookName, callSnippet, rules) {
  if (rules.checkOnly.has(relPath)) return { kind: 'check' };
  if (rules.contentOnly.has(relPath)) return { kind: 'content' };
  const mixed = rules.mixed[relPath];
  if (!mixed) {
    return { error: `${relPath}: unclassified file containing direct '${hookName}' call (add it to CHECK_ONLY_FILES, CONTENT_ONLY_FILES, or MIXED_FILE_RULES)` };
  }
  const context = `${linePrefix}${hookName}${callSnippet}`;
  const isCheck = mixed.check.some((re) => re.test(context));
  const isContent = mixed.content.some((re) => re.test(context));
  if (isCheck && isContent) {
    return { error: `${relPath}: ambiguous classification for '${hookName}' (matched both check and content rules)` };
  }
  if (!isCheck && !isContent) {
    return { error: `${relPath}: unclassified '${hookName}' call in mixed file (update MIXED_FILE_RULES)` };
  }
  return { kind: isCheck ? 'check' : 'content' };
}

export function transformSource(absFile, relPath, source, opts = {}) {
  const rootDir = opts.rootDir ?? DEFAULT_ROOT;
  const rules = opts.rules ?? {
    checkOnly: CHECK_ONLY_FILES,
    contentOnly: CONTENT_ONLY_FILES,
    mixed: MIXED_FILE_RULES,
  };

  const { imports, reexports } = findTanstackDeclarations(source);

  for (const exp of reexports) {
    if (!/^type\b/.test(exp.clause)) {
      if (exp.clause.startsWith('*') || /\b(useQuery|useInfiniteQuery|useQueries|useSuspense\w*)\b/.test(exp.clause)) {
        return { error: `${relPath}: unsupported '@tanstack/react-query' re-export (${exp.clause})` };
      }
    }
  }

  if (imports.length === 0) return { changed: false, updated: source };

  // Filter out pure `import type ...` declarations when counting value imports,
  // while still rejecting multiple value import declarations from `@tanstack/react-query`.
  const valueImports = imports.filter((imp) => !/^type\b/.test(imp.clause));
  if (valueImports.length === 0) return { changed: false, updated: source };

  if (valueImports.length > 1) {
    return { error: `${relPath}: unsupported multiple '@tanstack/react-query' import declarations (${valueImports.length})` };
  }

  const imp = valueImports[0];
  const namedMatch = /^\{([\s\S]*)\}$/.exec(imp.clause);
  if (!namedMatch) {
    return { error: `${relPath}: unsupported '@tanstack/react-query' import syntax (namespace or default import)` };
  }

  const specs = parseImportSpecifiers(namedMatch[1]);
  const keptSpecs = [];
  const swappedHooks = [];

  for (const spec of specs) {
    const parsed = parseSpecifier(spec);
    if (!parsed.isType && (TARGET_HOOKS.has(parsed.imported) || parsed.imported.startsWith('useSuspense'))) {
      if (parsed.imported.startsWith('useSuspense')) {
        return { error: `${relPath}: unsupported '${parsed.imported}' import from '@tanstack/react-query'` };
      }
      if (parsed.aliased) {
        return { error: `${relPath}: unsupported aliased read-hook import '${parsed.imported} as ${parsed.local}'` };
      }
      swappedHooks.push(parsed.imported);
    } else {
      keptSpecs.push(spec);
    }
  }

  if (swappedHooks.length === 0) return { changed: false, updated: source };

  const swappedSet = new Set(swappedHooks);
  const usedNewHooks = new Set();
  const mask = buildNonCodeMask(source);

  const replaceSegment = (text, baseOffset) => {
    const callRegex = /(?<![.\w$])(useQuery|useInfiniteQuery|useQueries)(?=\s*(?:<|\())/g;
    let error = null;
    const replaced = text.replace(callRegex, (full, hookName, offset) => {
      if (error) return full;
      if (!swappedSet.has(hookName)) return full;
      if (mask[baseOffset + offset] === 1) return full;
      const lineStart = text.lastIndexOf('\n', offset) + 1;
      const linePrefix = text.slice(lineStart, offset);
      const rawSnippet = text.slice(offset + hookName.length, offset + hookName.length + 180);
      const nextStmt = rawSnippet.search(/\n[ \t]*(?:const|let|var|function|export|return)\b/);
      const callSnippet = nextStmt === -1 ? rawSnippet : rawSnippet.slice(0, nextStmt);
      const res = classifyCall(relPath, linePrefix, hookName, callSnippet, rules);
      if (res.error) {
        error = res.error;
        return full;
      }
      const replacement = HOOK_MAP[res.kind][hookName];
      usedNewHooks.add(replacement);
      return replacement;
    });
    return { replaced, error };
  };

  const beforeImport = source.slice(0, imp.index);
  const afterImport = source.slice(imp.end);

  const resBefore = replaceSegment(beforeImport, 0);
  if (resBefore.error) return { error: resBefore.error };
  const resAfter = replaceSegment(afterImport, imp.end);
  if (resAfter.error) return { error: resAfter.error };

  if (usedNewHooks.size === 0) {
    return { error: `${relPath}: imported ${swappedHooks.join(', ')} from '@tanstack/react-query' without a direct call site` };
  }

  const sortedNewHooks = [...usedNewHooks].sort();
  const targetImportPath = hookImportPathFor(absFile, relPath, rootDir);

  const lines = [];
  if (keptSpecs.length > 0) {
    const isMultiline = namedMatch[1].includes('\n');
    if (isMultiline) {
      lines.push(`import {\n${keptSpecs.map((s) => `  ${s},`).join('\n')}\n} from ${imp.quote}@tanstack/react-query${imp.quote};\n`);
    } else {
      lines.push(`import { ${keptSpecs.join(', ')} } from ${imp.quote}@tanstack/react-query${imp.quote};\n`);
    }
  }

  let combined = resBefore.replaced + lines.join('') + resAfter.replaced;

  // If the file already imports from targetImportPath, merge into it; otherwise insert a new import line.
  const escapedTarget = targetImportPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const existingTargetImport = new RegExp(`^import\\s*\\{([^}]*)\\}\\s*from\\s*(['"])${escapedTarget}\\2;?[ \\t]*\\r?\\n?`, 'm');
  const existingMatch = existingTargetImport.exec(combined);
  if (existingMatch) {
    const existingSpecs = parseImportSpecifiers(existingMatch[1]);
    const existingNames = new Set(existingSpecs.map((s) => parseSpecifier(s).imported));
    const toAdd = sortedNewHooks.filter((h) => !existingNames.has(h));
    if (toAdd.length > 0) {
      const merged = [...existingSpecs, ...toAdd].sort();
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
    const insertAt = resBefore.replaced.length + lines.join('').length;
    const newImportLine = `import { ${sortedNewHooks.join(', ')} } from ${imp.quote}${targetImportPath}${imp.quote};\n`;
    combined = combined.slice(0, insertAt) + newImportLine + combined.slice(insertAt);
  }

  return { changed: combined !== source, updated: combined };
}

export function runSwap({ rootDir = DEFAULT_ROOT, roots = DEFAULT_ROOTS, checkOnly = false, rules } = {}) {
  const files = roots.flatMap((root) => walk(path.join(rootDir, root))).sort();
  const planned = [];
  const errors = [];

  for (const absFile of files) {
    const relPath = path.relative(rootDir, absFile).split(path.sep).join('/');
    if (isExcluded(relPath)) continue;
    const source = fs.readFileSync(absFile, 'utf8');
    const result = transformSource(absFile, relPath, source, { rootDir, ...(rules ? { rules } : {}) });
    if (result.error) {
      errors.push(result.error);
    } else if (result.changed) {
      planned.push({ absFile, relPath, updated: result.updated });
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors, changed: [] };
  }

  if (!checkOnly) {
    for (const item of planned) {
      fs.writeFileSync(item.absFile, item.updated, 'utf8');
    }
  }

  return { ok: true, errors: [], changed: planned.map((item) => item.relPath) };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const checkOnly = process.argv.includes('--check');
  const result = runSwap({ checkOnly });
  if (!result.ok) {
    process.stderr.write(`swap-read-hooks: aborted (0 files written) due to ${result.errors.length} error(s):\n${result.errors.join('\n')}\n`);
    process.exit(1);
  }
  if (checkOnly) {
    if (result.changed.length > 0) {
      process.stderr.write(`swap-read-hooks: ${result.changed.length} file(s) need import swap:\n${result.changed.join('\n')}\n`);
      process.exit(1);
    }
    process.stdout.write('swap-read-hooks: clean (0 files need import swap)\n');
  } else {
    process.stdout.write(`swap-read-hooks: updated ${result.changed.length} file(s)\n`);
  }
}
