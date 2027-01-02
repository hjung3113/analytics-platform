import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * #5016: `listView` (`lib/query/list-view.ts`) alone decides what a list shows. A screen that reads `isError` or
 * `isPlaceholderData` of its list query decides a second time, in its own way. Every file that draws a list, or classifies one,
 * is scanned. A read that is no list (the record beside it, a write, a picker, the session) is named below with its reason.
 */
const SRC = path.resolve(__dirname, '..');
const DRAWS_LIST = /<(?:ListShell|ListStateMessage|ListLoadMore|ListNotice)\b|\b(?:listView|permissionListView)\(/;
const OWN_DECISION = /\b([\w$]+)\??\.(?:isError|isPlaceholderData|isRefetchError|isLoadingError)\b/g;
const TAKEN_APART = /\{[^{}]*\b(?:isError|isPlaceholderData|isRefetchError|isLoadingError)\b[^{}]*\}\s*=\s*use\w+/;

const NOT_THE_LIST: Record<string, Record<string, string>> = {
  'features/admin/managed-systems/ManagedSystemsScreen.tsx': { diagnosticsQuery: 'diagnostics section', fresh: 'result of a read before a write' },
  'features/admin/permissions/permission-groups-screen.tsx': { detail: 'record', mutation: 'write' },
  'features/admin/permissions/permission-grants-screen.tsx': { prefillOptions: 'prefill of the grant form' },
  'features/api-tokens/ApiTokensScreen.tsx': { statusTokens: 'grant status column' },
  'features/findings/components/FindingDetail/SurveyEvidencePicker.tsx': { candidates: 'picker', catalog: 'picker' },
  'features/home/permission-requests/PermissionGroupCatalog.tsx': { linked: 'one linked group', pick: 'write', linkedPick: 'write' },
  'features/home/permission-requests/PermissionRequestsScreen.tsx': {
    declaredRead: 'form options', managedSystems: 'form options', membership: 'one batch', detail: 'record', mutation: 'write',
  },
  'features/integration/components/AnalyticsAreaReportPanel.tsx': { query: 'report of counts; the feature guide shows its error apart' },
  'features/integration/recovery/RecoveryPanel.tsx': { mutation: 'write' },
  'features/integration/recovery/useRecoveryQueueCore.tsx': { me: 'session' },
  'features/integration/routes/EvidenceScreen.tsx': { me: 'session', detail: 'record' },
  'features/integration/routes/IntegrationDashboardScreen.tsx': { summary: 'dashboard numbers; the feature guide owns their error state' },
  'features/integration/routes/LinksScreen.tsx': { actorsQuery: 'names' },
  'features/surveys/components/SurveyUnread.tsx': { query: 'record' },
  'features/surveys/components/create/CreateSurveyDialog.tsx': {
    create: 'write', scope: 'form options', source: 'record', sources: 'picker', systems: 'form options', templates: 'picker',
  },
  'features/surveys/components/participation/SurveyParticipationScreens.tsx': { form: 'answer form', submit: 'write' },
  'features/tasks/components/TaskDetailParts.tsx': { statusTransition: 'write' },
  'features/tasks/routes/TaskBoardScreen.tsx': { milestoneChoices: 'filter options' },
  'features/tasks/routes/TaskListScreen.tsx': { tasksQuery: 'the panel selects no row of the previous question' },
  'features/tasks/routes/task-requests/useTaskRequestsQueue.ts': {
    selectedDetail: 'record', taskRequestsQuery: 'the next selection waits for the answer of this question',
  },
  'features/voc-cluster/components/detail/VocClusterListShell.tsx': { scopeQuery: 'scope names' },
  'features/voc/components/public/PublicVocListScreen.tsx': { systems: 'filter options' },
  'features/voc/components/triage/TriagePanel.tsx': { vocDetailQuery: 'record' },
  'features/voc/components/triage/TriageScreen.tsx': { check: 'permission check' },
};
/** Draws a `ListShell` whose body another file classifies, or that holds no list read. */
const SHELL_FED_BY: Record<string, string | null> = {
  'features/tasks/routes/TaskRequestsScreen.tsx': 'features/tasks/routes/task-requests/useTaskRequestsQueue.ts',
  'features/voc/routes/InboxScreen.tsx': 'features/voc/routes/useInboxState.ts',
  // The review of one survey's outcome, drawn from the answer its caller holds.
  'features/surveys/components/results/OutcomeFollowUpReview.tsx': null,
};

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sources(full);
    return /\.tsx?$/.test(entry.name) && !entry.name.includes('.test.') ? [full] : [];
  });
}
/** Comments may name the fields. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\/|(?<!:)\/\/.*$/gm, '');
const read = (file: string) => code(fs.readFileSync(path.join(SRC, file), 'utf8'));
const files = sources(path.join(SRC, 'features')).map((file) => path.relative(SRC, file));
const lists = files.filter((file) => DRAWS_LIST.test(read(file)));
const shells = lists.filter((file) => /<ListShell\b/.test(read(file)));

describe('one rule decides what a list shows (#5016)', () => {
  it('finds the lists it guards', () => {
    expect(lists.length).toBeGreaterThanOrEqual(40);
    expect(shells.length).toBeGreaterThanOrEqual(13);
  });

  it.each(lists)('%s reads no failure or placeholder of its list', (file) => {
    const text = read(file);
    const named = [...new Set(Array.from(text.matchAll(OWN_DECISION), ([, name]) => name))].sort();
    expect(named).toEqual(Object.keys(NOT_THE_LIST[file] ?? {}).sort());
    expect(text).not.toMatch(TAKEN_APART);
  });

  it.each(shells)('%s takes its body from the classifier', (file) => {
    const source = SHELL_FED_BY[file];
    if (source !== null) expect(read(source ?? file)).toMatch(/\b(?:listView|permissionListView)\(/);
  });
});
