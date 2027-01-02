import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * #5016: `listView` (`lib/query/list-view.ts`) alone decides what a list shows, and `ListFrame`/`ListSection` alone place it. Three
 * checks over the text of every file under `features` that names one of these parts:
 * - a field such as `isError` read as `name.isError`, or taken out of a `use…()` result, belongs to a name listed below with its reason;
 * - a file that draws a frame calls `listView`, or names the file that does;
 * - a file that draws the notice, the next page control or `ListShell` by itself is listed below with its reason.
 * It reads text, not meaning. It does not see a query passed on under another name, a field read through `status` or `error`, a list
 * that uses none of these parts, or a visible read that is missing from `listView`. What a list does with each read it shows is
 * checked by behaviour, in `features/__tests__/list-retention.test.tsx`, for the lists in its table.
 */
const SRC = path.resolve(__dirname, '..');
const DRAWS_LIST = /<(?:ListFrame|ListSection|ListShell|ListStateMessage|ListLoadMore|ListNotice)\b|\b(?:listView|permissionListView)\(/;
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
    create: 'write', scope: 'form options', source: 'record', systems: 'form options', templates: 'picker',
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
/** Draws a frame around a view that another file makes. */
const VIEW_FROM: Record<string, string> = {
  'features/admin/analytics-areas/AnalyticsAreasList.tsx': 'features/admin/analytics-areas/AnalyticsAreasContainer.tsx',
  'features/voc/components/triage/TriageQueue.tsx': 'features/voc/components/triage/VocTriageScreen.tsx',
  'features/tasks/routes/TaskRequestsScreen.tsx': 'features/tasks/routes/task-requests/useTaskRequestsQueue.ts',
  'features/voc/routes/InboxScreen.tsx': 'features/voc/routes/useInboxState.ts',
};
/** Draws a part without the frame. */
const PLACED_BY_HAND: Record<string, string> = {
  'features/cross-system/progress-notes/ProgressNotesSection.tsx': 'a feed in a record: its older page stands above the notes',
  'features/findings/components/FindingDetail/SurveyEvidencePicker.tsx': 'a field of a form',
  'features/integration/routes/EvidenceScreen.tsx': 'the frame before the session is known, which has no list yet',
  'features/surveys/components/create/CreateSurveyDialog.tsx': 'a field of a form',
  'features/surveys/components/results/OutcomeFollowUpReview.tsx': 'the review of one outcome, drawn from the answer its caller holds',
  'features/tasks/components/task-board/TaskBoardColumn.tsx': 'a column: the board tells one notice for all of them',
  'features/voc-cluster/components/modals/AddVocModal.tsx': 'a picker in a dialog',
  'features/voc/components/triage/TriageScreen.tsx': 'hands the control to `TriageQueue`, which places it last',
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
const frames = lists.filter((file) => /<(?:ListFrame|ListSection)\b/.test(read(file)));
const byHand = lists.filter((file) => /<(?:ListShell|ListLoadMore|ListNotice)\b/.test(read(file)));

describe('one rule decides what a list shows (#5016)', () => {
  it('finds the lists it guards', () => {
    expect(lists.length).toBeGreaterThanOrEqual(40);
    expect(frames.length).toBeGreaterThanOrEqual(25);
  });

  it.each(lists)('%s reads no failure or placeholder of its list', (file) => {
    const text = read(file);
    const named = [...new Set(Array.from(text.matchAll(OWN_DECISION), ([, name]) => name))].sort();
    expect(named).toEqual(Object.keys(NOT_THE_LIST[file] ?? {}).sort());
    expect(text).not.toMatch(TAKEN_APART);
  });

  it.each(frames)('%s frames what the classifier decided', (file) => {
    expect(read(VIEW_FROM[file] ?? file)).toMatch(/\b(?:listView|permissionListView)\(/);
  });

  it('leaves the place of the notice and the next page to the frame', () => {
    expect(byHand.sort()).toEqual(Object.keys(PLACED_BY_HAND).sort());
  });
});
