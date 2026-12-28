import { render, within } from '@testing-library/react';
import type { VocListItem } from '@ap/feature-shared';
import { expect, it } from 'vitest';
import { VocInboxRow, VocInboxRowSkeleton, VocInboxTable } from '../VocInboxTable';

const voc: VocListItem = {
  id: 'example-1', display_id: 'VOC-001', title: '범례가 겹칩니다',
  primary_managed_system_id: 'system', analytics_area_id: null, reporter_id: 'reporter',
  owner_user_id: null, owner_team_id: null, severity: 'high', reporter_facing_status: 'reopened',
  triage_state: 'untriaged', source_context: 'direct_use', created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z', similar_count: 0, attachment_count: 2, review_postponed_at: null,
};

function capture(width: number, busy: boolean) {
  const view = render(
    <div style={{ width }}>
      <VocInboxTable busy={busy}>
        {busy ? <><VocInboxRowSkeleton /><VocInboxRowSkeleton /></> : (
          <>
            <VocInboxRow
              voc={{ ...voc, title: '아주 긴 제목 '.repeat(15).trim() }}
              selected onSelect={() => {}} managedSystem={{ name: '예제 시스템', archived: false }}
              areaName="예제 영역" owner={null} ownerTeamName={null} reporter={null} actorsPending={false}
            />
            <VocInboxRow
              voc={{
                ...voc, id: 'example-2', display_id: 'VOC-002', severity: null,
                owner_team_id: 'team', reporter_facing_status: 'received', attachment_count: 0,
              }}
              selected={false} onSelect={() => {}} managedSystem={null}
              areaName={null} owner={null} ownerTeamName="예제 팀" reporter={null} actorsPending
            />
          </>
        )}
      </VocInboxTable>
    </div>,
  );
  try {
    const table = view.getByRole('table', { name: 'VOC 목록' });
    const rows = within(table).getAllByRole('row');
    const expectedNames = busy
      ? ['', '']
      : [
          /^아주 긴 제목.* 심각도 높음 상태 다시 처리 중 담당자 없음 VOC-001 예제 시스템 예제 영역 list:2026-01-01T00:00:00Z 신고 이름 확인 불가 첨부 2개$/,
          /^범례가 겹칩니다 상태 접수됨 담당자 팀 · 예제 팀 VOC-002 list:2026-01-01T00:00:00Z 신고 …$/,
        ];
    rows.slice(1).forEach((row, index) => {
      expect(row).toHaveAccessibleName(expectedNames[index]);
      const references = row.getAttribute('aria-labelledby')?.split(' ') ?? [];
      const targets = references.map((id) => table.querySelectorAll(`[id="${CSS.escape(id)}"]`).length);
      expect(targets).toEqual(references.map(() => 1));
    });

    // jsdom does not apply container queries. Keep the DOM and complete class set for all regimes.
    // Normalizing the React ID seed preserves which header and cell each IDREF resolves to.
    const copy = table.cloneNode(true) as HTMLElement;
    const bar = copy.querySelector('[data-testid="voc-row-left-bar"]');
    // Both placements position the aria-hidden bar against the same relative row box.
    if (bar?.parentElement?.getAttribute('role') === 'row') {
      bar.parentElement.querySelector('[role="cell"]')?.prepend(bar);
    }
    const ids = [...copy.querySelectorAll('[id]')].map((element) => element.id);
    const seeds = [...new Set(ids.map((id) => id.slice(0, id.lastIndexOf('-'))))];
    const columnNames = ['title', 'severity', 'status', 'facts', 'owner'];
    return seeds.reduce((html, seed, index) => html.replaceAll(seed, `scope-${index}`), copy.outerHTML)
      .replaceAll(/\b(scope-\d+)-(\d+)\b/g, (_, scope: string, col: string) => `${scope}-${columnNames[Number(col)] ?? col}`)
      .replaceAll(/class="([^"]*)"/g, (_, classes: string) => (
        `class="${classes.replaceAll('/list-table', '/voc-inbox').split(' ').sort().join(' ')}"`
      ))
      .replaceAll(/(<\/[^>]+>)(?=<)/g, '$1\n');
  } finally {
    view.unmount();
  }
}

it.each([false, true])('preserves the inbox DOM and container-query classes (loading=%s)', (busy) => {
  const narrow = capture(600, busy);
  expect(capture(760, busy)).toBe(narrow);
  expect(capture(1024, busy)).toBe(narrow);
  expect(narrow).toMatchSnapshot();
});
