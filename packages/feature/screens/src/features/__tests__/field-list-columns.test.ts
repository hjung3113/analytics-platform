import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const screens: ReadonlyArray<readonly [name: string, path: string, rowComponents?: readonly string[]]> = [
  ['Analytics Areas', 'admin/analytics-areas/AnalyticsAreaDetail'],
  ['Department Rules', 'admin/permissions/department-rule-parts'],
  ['Grants', 'admin/permissions/permission-grant-detail', ['GrantFields', 'DenyFields']],
  ['Permission Groups', 'admin/permissions/permission-groups-screen'],
  ['Permission Request Review details', 'admin/permissions/permission-request-detail'],
  ['Permission Request Review approval', 'admin/permissions/permission-request-decision-form'],
  ['Findings', 'findings/components/FindingDetail/FullFindingDetail', ['FindingExecutionRequestRow']],
  ['Findings owner', 'findings/components/FindingDetail/FindingOwnerField'],
  ['Evidence', 'integration/components/EvidenceContent'],
  ['Task Board, Task List and My Tasks', 'tasks/components/TaskDetailParts'],
  ['Milestones create', 'tasks/components/milestone-detail/useMilestoneCreateParts', ['MilestoneCreateField']],
  ['Milestones detail', 'tasks/components/milestone-detail/MilestonePropertiesPresenter'],
  ['Task Requests', 'tasks/routes/task-requests/TaskRequestPropertiesSection'],
  ['VOC Inbox', 'voc/components/detail/TriageBlock'],
  ['VOC Triage', 'voc/components/triage/TriageSummaryCard', ['DiffRow']],
  ['Recurring VOC', 'voc-cluster/components/detail/VocClusterDetailPanel'],
];

// Check the whole composition, including JSX branches that need distinct API fixtures to render.
describe('feature detail field lists (#4085)', () => {
  it.each(screens)('%s places field rows in lists with columns', (_name, path, rowComponents = []) => {
    const filename = `../${path}.tsx`;
    const source = ts.createSourceFile(filename, readFileSync(new URL(filename, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true);
    const delegated = new Set<string>(rowComponents);
    const ungrouped: string[] = [];
    let rows = 0;

    function visit(node: ts.Node, parentInColumns = false, parentIsRowComponent = false) {
      let inColumns = parentInColumns;
      const inRowComponent = parentIsRowComponent ||
        (ts.isFunctionDeclaration(node) && node.name !== undefined && delegated.has(node.name.text));
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
        const opening = ts.isJsxElement(node) ? node.openingElement : node;
        const tag = opening.tagName.getText(source);
        if (tag === 'FieldList') {
          inColumns = opening.attributes.properties.some(attr => {
            if (!ts.isJsxAttribute(attr) || attr.name.getText(source) !== 'columns') return false;
            const value = attr.initializer;
            return !value || (ts.isJsxExpression(value) && value.expression?.kind === ts.SyntaxKind.TrueKeyword);
          });
        }
        if ((tag === 'FieldRow' && !inRowComponent) || delegated.has(tag)) {
          rows += 1;
          if (!inColumns) {
            const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
            ungrouped.push(`${tag} at line ${line + 1}`);
          }
        }
      }
      ts.forEachChild(node, child => visit(child, inColumns, inRowComponent));
    }

    visit(source);
    expect(rows).toBeGreaterThan(0);
    expect(ungrouped).toEqual([]);
  });
});
