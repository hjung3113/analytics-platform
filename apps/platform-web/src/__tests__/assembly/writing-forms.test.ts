import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');
const SOURCES = ['packages', 'menus', 'platform', 'apps/platform-web/src'];
const SKIPPED = new Set(['node_modules', 'dist', '__tests__', '__fixtures__', 'test', 'dev', 'demo']);

/** Pieces that take a sentence or more. One in a file is enough. */
const LONG_TEXT = new Set([
  'Textarea', 'textarea', 'RichEditor', 'EditorContent', 'RichCommentComposer', 'DecisionReasonField', 'DecisionReasonDialog', 'SpecField', 'PastedRowsInput',
]);
/** `type` values of an input that take no free text. */
const NOT_TEXT = new Set([
  'button', 'checkbox', 'color', 'date', 'datetime-local', 'file', 'hidden', 'month', 'number', 'radio', 'range', 'search', 'submit', 'time', 'week',
]);

type Entry =
  /** Asks before the text is lost. `by` is the file that holds the guard when the form's own file does not. */
  | { state: 'asks'; by?: string }
  /** Keeps the text, so leaving loses nothing. */
  | { state: 'keeps'; how: string }
  | { state: 'exception'; reason: string }
  /** Still loses text. The issue that fixes it removes the entry. */
  | { state: 'temporary'; issue: string };

const asks = (by?: string): Entry => ({ state: 'asks', ...(by === undefined ? {} : { by }) });
const keeps = (how: string): Entry => ({ state: 'keeps', how });
const exception = (reason: string): Entry => ({ state: 'exception', reason });
const TO_FIX: Entry = { state: 'temporary', issue: '#4801' };

const WRITING_FILES: Readonly<Record<string, Entry>> = {
  'menus/log-dev/log-analysis/src/pages/ExplorerPanels.tsx': asks(),
  'menus/log-dev/log-analysis/src/pages/KnowledgeHandoffDialog.tsx': asks(),
  'menus/log-dev/log-knowledge/src/pages/CatalogDrawer.tsx': asks(),
  'menus/log-dev/log-knowledge/src/pages/import/ImportWizard.tsx': keeps('importDraft.ts holds the pasted rows for the Scope; close and reload ask in the wizard itself'),
  'menus/log-dev/log-knowledge/src/pages/items/AssessFields.tsx': asks('packages/sdk/components/src/status-change/StatusChangeControl.tsx'),
  'menus/log-dev/log-knowledge/src/pages/items/ItemActivity.tsx': asks('menus/log-dev/log-knowledge/src/pages/items/ItemDetail.tsx'),
  'menus/log-dev/log-knowledge/src/pages/items/ItemFormParts.tsx': asks('menus/log-dev/log-knowledge/src/pages/items/ItemWriteDrawer.tsx'),
  'menus/log-dev/log-knowledge/src/pages/items/ItemWriteDrawer.tsx': asks(),
  'menus/log-dev/log-knowledge/src/pages/spec/ChangeDrawer.tsx': asks('menus/log-dev/log-knowledge/src/pages/spec/SpecScreen.tsx'),
  'menus/log-dev/log-knowledge/src/pages/spec/ConceptReview.tsx': asks(),
  'menus/log-dev/log-knowledge/src/pages/spec/DraftDrawer.tsx': asks('menus/log-dev/log-knowledge/src/pages/spec/SpecScreen.tsx'),
  'menus/log-dev/log-knowledge/src/pages/spec/EventConcepts.tsx': exception('one short concept name'),
  'menus/log-dev/log-knowledge/src/pages/spec/SpecControls.tsx': exception('the field piece itself; the form that shows it is listed'),
  'menus/log-dev/log-models/src/pages/WorkspaceMaterials.tsx': asks(),
  'menus/log-dev/log-models/src/pages/issue/IssueComposer.tsx': asks('menus/log-dev/log-models/src/pages/LifecyclePage.tsx'),
  'menus/log-dev/log-models/src/pages/vf-item/VfDecide.tsx': asks('packages/feature/screens/src/features/log-lifecycle/VfWriteController.ts'),
  'menus/log-dev/log-models/src/pages/vf-item/VfIssueLink.tsx': asks(),
  'menus/tools/topview-studio/src/pages/onboarding/MappingTab.tsx': asks('menus/tools/topview-studio/src/pages/onboarding/EquipmentWorkspace.tsx'),
  'menus/tools/topview-studio/src/pages/onboarding/RegisterEquipment.tsx': asks(),
  'menus/tools/topview-studio/src/parts/Dialogs.tsx': asks(),
  'packages/eqv/editor/src/MappingBoard.tsx': exception('search, filter and a short match pattern'),
  'packages/eqv/views/src/FocusView.tsx': exception('two timestamps of a view range'),
  'packages/feature/screens/src/components/request-access-button.tsx': asks(),
  'packages/feature/screens/src/features/admin/analytics-areas/AnalyticsAreaDialogs.tsx': exception('a one-word slug and a short name'),
  'packages/feature/screens/src/features/admin/managed-systems/ManagedSystemsDialogs.tsx': asks(),
  'packages/feature/screens/src/features/admin/permissions/permission-direct-grant-form.tsx': TO_FIX,
  'packages/feature/screens/src/features/admin/permissions/permission-grant-action-form.tsx': asks(),
  'packages/feature/screens/src/features/admin/permissions/permission-group-parts.tsx': asks(),
  'packages/feature/screens/src/features/admin/permissions/permission-request-decision-form.tsx': asks(),
  'packages/feature/screens/src/features/api-tokens/TokenIssueDrawer.tsx': asks(),
  'packages/feature/screens/src/features/cross-system/create-finding/CreateFindingModal.tsx': asks(),
  'packages/feature/screens/src/features/cross-system/progress-notes/ProgressNotesComposer.tsx': asks(),
  'packages/feature/screens/src/features/cross-system/request-task/TaskRequestDraftCard.tsx': asks(),
  'packages/feature/screens/src/features/findings/components/FindingDetail/AddEvidenceModal.tsx': asks(),
  'packages/feature/screens/src/features/home/OwnerPermissionRequestDialog.tsx': asks(),
  'packages/feature/screens/src/features/home/permission-requests/PermissionRequestsScreen.tsx': asks(),
  'packages/feature/screens/src/features/log-datasets/BaselinePanel.tsx': asks(),
  'packages/feature/screens/src/features/log-datasets/ComparisonPanel.tsx': asks(),
  'packages/feature/screens/src/features/log-lifecycle/Discussion.tsx': asks(),
  'packages/feature/screens/src/features/log-lifecycle/GatePanel.tsx': asks(),
  'packages/feature/screens/src/features/log-lifecycle/RequestsScreen.tsx': exception('a model search and a period filter'),
  'packages/feature/screens/src/features/log-lifecycle/VfFollowupSection.tsx': asks(),
  'packages/feature/screens/src/features/log-lifecycle/forms.tsx': asks(),
  'packages/feature/screens/src/features/surveys/components/builder/QuestionEditor.tsx': asks('packages/feature/screens/src/features/surveys/routes/SurveyBuilderScreen.tsx'),
  'packages/feature/screens/src/features/surveys/components/builder/SurveyBuilder.tsx': asks('packages/feature/screens/src/features/surveys/routes/SurveyBuilderScreen.tsx'),
  'packages/feature/screens/src/features/surveys/components/create/CreateSurveyDialog.tsx': asks(),
  'packages/feature/screens/src/features/surveys/components/respond/RespondentQuestion.tsx': asks('packages/feature/screens/src/features/surveys/components/participation/SurveyParticipationScreens.tsx'),
  'packages/feature/screens/src/features/surveys/components/results/OutcomeFollowUpReview.tsx': asks(),
  'packages/feature/screens/src/features/tasks/components/milestone-detail/useMilestoneCreateParts.tsx': asks(),
  'packages/feature/screens/src/features/tasks/routes/task-requests/TaskRequestDecisionDialog.tsx': asks(),
  'packages/feature/screens/src/features/voc-cluster/components/modals/CreateClusterModal.tsx': asks(),
  'packages/feature/screens/src/features/voc-cluster/components/modals/CreateFindingFromClusterModal.tsx': asks(),
  'packages/feature/screens/src/features/voc/components/compose/VocComposeScreen.tsx': keeps('VocDrawer keeps the compose instance across navigation and asks before closing; reload asks in VocComposeScreen'),
  'packages/feature/screens/src/features/voc/components/detail/EditDescriptionModal.tsx': asks(),
  'packages/feature/screens/src/features/voc/components/detail/InternalCommentComposer.tsx': asks(),
  'packages/feature/screens/src/features/voc/components/detail/NoFollowUpSection.tsx': asks(),
  'packages/feature/screens/src/features/voc/components/detail/PublicUpdateComposer.tsx': asks(),
  'packages/feature/screens/src/features/voc/components/detail/PublicUpdateReviewModal.tsx': asks(),
  'packages/feature/screens/src/features/voc/components/detail/ReporterReplyComposer.tsx': TO_FIX,
  'packages/sdk/components/src/activity/RichCommentComposer.tsx': exception('the composer piece itself; its owner holds the text'),
  'packages/sdk/components/src/file-attach/FileAttachmentRegion.tsx': asks(),
  'packages/sdk/components/src/filters/FacetedSetDialog.tsx': exception('a search and a short filter set name'),
  'packages/sdk/components/src/saved-view/GroupEditor.tsx': exception('a short group name and a people search'),
  'packages/sdk/components/src/saved-view/ShareTargetPicker.tsx': exception('two searches'),
  'packages/sdk/components/src/saved-view/ViewParts.tsx': asks(),
  'packages/sdk/components/src/status-change/StatusChangeControl.tsx': asks(),
  'packages/sdk/components/src/table/BatchActionBar.tsx': TO_FIX,
  'packages/sdk/components/src/table/ColumnGroupEditor.tsx': exception('a short column group name'),
  'packages/sdk/components/src/table/filterEditor.tsx': exception('table filter values'),
  'packages/sdk/shell/src/saved-view/ApprovalReviewFrame.tsx': asks(),
  'packages/sdk/ui/src/components/shadcn/textarea.tsx': exception('the input piece itself'),
  'packages/sdk/ui/src/rich-content/RichEditorImpl.tsx': exception('the input piece itself'),
  'platform/improvement-items/src/pages/CreateDrawer.tsx': asks(),
  'platform/improvement-items/src/pages/StatusMove.tsx': asks(),
  'platform/notice-voc/src/pages/NoticeDialogs.tsx': asks(),
};

const GUARD = /\buse(?:FormSurface|UnsavedGuard|HostUnsavedGuard)(?:<[^>]*>)?\(/;

function attribute(node: ts.JsxOpeningLikeElement, name: string): ts.JsxAttribute | undefined {
  return node.attributes.properties.find((item): item is ts.JsxAttribute => ts.isJsxAttribute(item) && item.name.getText() === name);
}

/** True when the source holds a long text piece, or two or more one-line text inputs. */
function writesText(source: string): boolean {
  const file = ts.createSourceFile('source.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let long = false;
  let short = 0;
  function visit(node: ts.Node): void {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText();
      if (LONG_TEXT.has(tag) || attribute(node, 'contentEditable')) long = true;
      if (tag === 'Input' || tag === 'input') {
        const type = attribute(node, 'type')?.initializer;
        if (!type || !ts.isStringLiteral(type) || !NOT_TEXT.has(type.text)) short += 1;
      }
    }
    if (ts.isCallExpression(node) && ['useEditor', 'window.prompt'].includes(node.expression.getText())) long = true;
    ts.forEachChild(node, visit);
  }
  visit(file);
  return long || short > 1;
}

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return SKIPPED.has(entry.name) ? [] : sources(full);
    return entry.name.endsWith('.tsx') && !/\.(test|stories)\.tsx$/.test(entry.name) ? [full] : [];
  });
}

const read = (file: string) => readFileSync(path.join(ROOT, file), 'utf8');

/**
 * Every file with a writing input says what happens to unsent text (#4801). A new file fails until it is listed.
 *
 * This test cannot catch a new field left out of a form that already asks: the file is listed, and nothing here reads which fields its guard watches.
 * It also skips a file whose only input is one short `Input`, and a form that builds its fields from a listed piece without holding an input itself.
 */
describe('files that hold a writing input', () => {
  const found = SOURCES.flatMap(dir => sources(path.join(ROOT, dir)))
    .filter(file => writesText(readFileSync(file, 'utf8'))).map(file => path.relative(ROOT, file).split(path.sep).join('/'));

  it('are all listed with how unsent text is treated', () => {
    expect(found.filter(file => !Object.hasOwn(WRITING_FILES, file)), 'add each file to WRITING_FILES').toEqual([]);
  });

  it('are the only files listed', () => {
    expect(Object.keys(WRITING_FILES).filter(file => !found.includes(file)), 'remove each file from WRITING_FILES').toEqual([]);
  });

  it('hold a guard where the list says they ask', () => {
    const asking = Object.entries(WRITING_FILES).flatMap(([file, entry]) => entry.state === 'asks' ? [entry.by ?? file] : []);
    expect(asking.filter(file => !GUARD.test(read(file)))).toEqual([]);
  });

  it.each([
    ['one long text piece', '<Textarea />', true],
    ['a rich editor call', 'useEditor({})', true],
    ['two one-line inputs', '<><Input /><Input type="text" /></>', true],
    ['one one-line input', '<Input />', false],
    ['a search and a name', '<><Input type="search" /><Input /></>', false],
    ['picks and files', '<><input type="checkbox" /><input type="file" /><Input type="number" /></>', false],
  ])('counts %s', (_name, source, counted) => {
    expect(writesText(`const view = ${source};`)).toBe(counted);
  });
});
