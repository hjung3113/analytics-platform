import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Attempt, DiagnosticItem, DiagnosticList, Project, RequestDetail, RoundDetail, RuleResult, ScreenProps } from '../contracts';
import { fakeUi, RoundScreen } from './presentation';
const project = { id: 'project', model: { code: 'ETCH-300' }, softwareLabel: '3.2.1' } as Project;
const attempt: Attempt = { id: 'attempt-1', attemptNo: 1, outcome: 'succeeded', verdict: 'incomplete', workerActorId: 'worker-1', manifestMatches: true, counts: { ERROR: 1, NOT_CHECKED: 1, PASS: 1 }, requiredUnchecked: 2, ruleCount: 3, startedAt: '', endedAt: '', ruleSetRevision: null, inputManifestDigest: '' };
const request = { id: 'request-1', roundId: 'round-1', projectId: project.id, state: 'succeeded', attempts: [attempt] } as RequestDetail;
const rule: RuleResult = { id: 'rule-1', ruleId: 'TIME-001', result: 'ERROR', required: true, expected: '기대', observed: '관측', evidence: [], hasExcerpt: false };
const round: RoundDetail = { id: 'round-1', projectId: 'project', seq: 3, stage: 'alpha', status: 'open', version: '1', createdAt: '', specPin: null, sampleManifestDigest: '', note: null, sampleSet: { sourceOwner: 'synthetic-team', files: [{ fileRef: 'synthetic.log', order: 1, sha256: 'a'.repeat(64) }] }, gateDecisions: [], gateAvailability: { targetStage: 'beta', projectVersion: '1', reasons: [], decisions: { approved: { allowed: false, reasons: ['verdict_not_pass'] }, rejected: { allowed: true, reasons: [] }, exception: { allowed: true, reasons: [] } }, basis: { decisiveAttemptId: 'attempt-1', decisiveVerdict: 'incomplete', attempts: [{ attemptId: 'attempt-1', requestId: 'request-1', attemptNo: 1, verdict: 'incomplete' }] } } };

const listData: DiagnosticList = {
  access: 'granted',
  documents: [{ producer: 'synthetic-validator', producerVersion: '1.0.0', schemaVersion: 1, itemCount: 4, createdAt: '' }],
  total: 4,
  rows: [
    { producer: 'synthetic-validator', itemKey: 'synthetic-timing', origin: 'rule', ruleResultId: 'rule-1', bodyState: 'live', title: '이벤트 간격 차이', evidenceCount: 1, tableCount: 2, rowCounts: [3, 2] },
    { producer: 'synthetic-validator', itemKey: 'synthetic-long', origin: 'analysis', ruleResultId: null, bodyState: 'live', title: '시도 전체 분석 · 긴 설명', evidenceCount: 1, tableCount: 1, rowCounts: [3] },
    { producer: 'synthetic-validator', itemKey: 'synthetic-erased_retention', origin: 'analysis', ruleResultId: null, bodyState: 'erased_retention', title: null, evidenceCount: 1, tableCount: 1, rowCounts: [3] },
    { producer: 'synthetic-validator', itemKey: 'synthetic-erased_admin', origin: 'analysis', ruleResultId: null, bodyState: 'erased_admin', title: null, evidenceCount: 1, tableCount: 1, rowCounts: [3] },
  ],
};

const timingItem: DiagnosticItem = {
  producer: 'synthetic-validator',
  itemKey: 'synthetic-timing',
  origin: 'rule',
  ruleResultId: 'rule-1',
  bodyState: 'live',
  title: '이벤트 간격 차이',
  explanation: '<b>해석하지 않는 HTML</b>\n=SUM(A1:A2) https://example.invalid',
  evidenceRefs: [{ fileRef: 'synthetic.log', line: 184, fileSha256: 'a'.repeat(64) }],
  tables: [
    {
      tableKey: 'timing',
      title: '합성 이벤트 간격',
      columns: [
        { key: 'event', label: '이벤트', type: 'string' },
        { key: 'expected', label: '기대 (밀리초)', type: 'number' },
        { key: 'observed', label: '관측 (밀리초)', type: 'number' },
      ],
      totalRows: 1,
      rowOffset: 0,
      rows: [{ event: '<b>시작</b> **강조 아님**', expected: 120, observed: 182.5 }],
    },
    {
      tableKey: 'summary',
      title: '합성 구간 요약',
      columns: [
        { key: 'segment', label: '구간', type: 'string' },
        { key: 'count', label: '이벤트 수', type: 'number' },
        { key: 'matched', label: '일치', type: 'boolean' },
      ],
      totalRows: 2,
      rowOffset: 0,
      rows: [
        { segment: '구간 A', count: 1280, matched: false },
        { segment: '구간 B', count: 32, matched: true },
      ],
    },
  ],
};

function required<T>(value: T | undefined): T { if (value === undefined) throw new Error('Missing synthetic fixture'); return value; }
const ui = fakeUi();
function setup(options: { state?: Record<string, string>; list?: DiagnosticList; item?: DiagnosticItem | null; attempt?: Attempt | null; denied?: boolean } = {}) {
  const reads: { name: string; params: Record<string, unknown> }[] = [];
  const patches = vi.fn();
  function Host() {
    const [state, setState] = useState<Record<string, string>>(options.state ?? { view: 'diagnostics' });
    const selectedAttempt = options.attempt === undefined ? attempt : options.attempt;
    const requestData = { ...request, attempts: selectedAttempt ? [selectedAttempt] : [] };
    const props: ScreenProps = { ui, state, setState: patch => { patches(patch); setState(previous => { const next = { ...previous }; for (const [key, value] of Object.entries(patch)) { if (value === undefined) delete next[key]; else next[key] = value; } return next; }); }, actorId: 'actor', canProject: false, canRound: false, setSelection: vi.fn(), api: {
      useAction: () => ({ pending: false, run: vi.fn() }),
      useRead: <T,>(name: string, params: Record<string, unknown>, enabled = true) => {
        if (enabled) reads.push({ name, params });
        const item = options.item ?? timingItem;
        const detailItem = params.tableKey ? { ...item, tables: item.tables.filter(table => table.tableKey === params.tableKey).map(table => ({ ...table, rowOffset: Number(params.rowOffset), rows: [{ event: '합성 다음 페이지' }] })) } : item;
        return { status: name === 'diagnosticItem' && options.denied ? 'error' : 'done', denied: name === 'diagnosticItem' && !!options.denied, data: ({ roundDetail: round, requests: { rows: [requestData], total: 1 }, requestDetail: requestData, ruleResults: { rows: [rule], total: 1 }, diagnostics: options.list ?? listData, diagnosticItem: options.item === null ? null : { item: detailItem } }[name] ?? null) as T, retry: vi.fn() };
      },
    } };
    return <RoundScreen {...props} project={project} roundId={round.id} />;
  }
  return { ...render(<Host />), reads, patches };
}
afterEach(cleanup);
describe('attempt diagnostics (#1815 B2)', () => {
  it.each([false, true])('shortens diagnostic list labels and preserves exact detail keys and reads (denied: %s)', denied => {
    const itemKey = 'af038e23-68bd-4da9-b2f3-43cbe63a256c';
    const ruleResultId = 'd837a419-1833-4fe3-9e36-058c8730bed9';
    const row = { ...required(listData.rows[0]), itemKey, ruleResultId };
    const t = setup({ denied, state: { view: 'diagnostics', diagnosticRule: ruleResultId, diagnostic: `${row.producer}:${itemKey}` }, list: { ...listData, rows: [row], total: 1 }, item: { ...timingItem, itemKey, ruleResultId } });
    expect(screen.getByText('af038e23…')).toHaveAttribute('title', itemKey);
    expect(screen.getByText(itemKey)).toHaveClass('break-all');
    expect(t.container).not.toHaveTextContent(ruleResultId);
    expect(screen.getByText(/d837a419…/)).toBeVisible();
    expect(t.reads).toContainEqual({ name: 'diagnosticItem', params: { attemptId: attempt.id, producer: row.producer, itemKey } });
    expect(t.reads).toContainEqual({ name: 'diagnostics', params: { attemptId: attempt.id, page: 0, pageSize: 25, ruleResultId } });
  });
  it('makes no diagnostic reads outside its tab, including attempt history', () => {
    const t = setup({ state: {} });
    expect(t.reads.filter(r => r.name.startsWith('diagnostic'))).toEqual([]);
    fireEvent.mouseDown(screen.getByRole('tab', { name: '설정·이력' }), { button: 0 });
    expect(t.reads.filter(r => r.name.startsWith('diagnostic'))).toEqual([]);
  });
  it('opens the first item immediately without writing selection state', () => {
    const t = setup();
    expect(screen.getByText(/<b>해석하지 않는 HTML<\/b>/)).toBeVisible();
    expect(t.reads).toContainEqual({ name: 'diagnosticItem', params: { attemptId: attempt.id, producer: timingItem.producer, itemKey: timingItem.itemKey } });
    expect(new Set(t.reads.filter(r => r.name === 'diagnosticItem').map(r => r.params.itemKey))).toEqual(new Set([timingItem.itemKey]));
    expect(t.patches).not.toHaveBeenCalled();
  });
  it('auto-selects the only rule-filter row and still writes an explicit row click', async () => {
    const t = setup({ state: { view: 'diagnostics', diagnosticRule: rule.id }, list: { ...listData, rows: [required(listData.rows[0])], total: 1 } });
    expect(screen.getByText(/<b>해석하지 않는 HTML<\/b>/)).toBeVisible();
    expect(t.patches).not.toHaveBeenCalled();
    await userEvent.setup().click(screen.getByRole('button', { name: timingItem.title ?? '' }));
    expect(t.patches).toHaveBeenCalledWith({ diagnostic: 'synthetic-validator:synthetic-timing' });
  });
  it('stretches matching list and detail frames and embeds the uncapped list table', () => {
    const table = vi.spyOn(ui, 'table');
    try {
      setup();
      const list = screen.getByTestId('diagnostic-list-frame');
      const detail = screen.getByTestId('diagnostic-detail-frame');
      for (const frame of [list, detail]) expect(frame).toHaveClass('rounded-lg', 'border', 'border-border-subtle', 'bg-surface-card', 'self-stretch');
      expect(list.parentElement).toHaveClass('items-stretch', '@5xl:flex-1');
      expect(list).toHaveClass('flex', 'flex-col');
      expect(table).toHaveBeenCalledWith(expect.objectContaining({ preferenceKey: 'log-lifecycle-diagnostic-list', fill: true, embedded: true, activeRowId: 'synthetic-validator:synthetic-timing' }));
    } finally { table.mockRestore(); }
  });
  it('does not auto-select or read detail from a denied list', () => {
    const t = setup({ list: { ...listData, access: 'no_permission', rows: listData.rows.map(row => ({ ...row, title: null })) } });
    expect(t.reads.some(r => r.name === 'diagnosticItem')).toBe(false);
    expect(t.patches).not.toHaveBeenCalled();
    expect(within(screen.getByTestId('diagnostic-detail-frame')).getByText('본문 열람 권한 없음')).toBeVisible();
    expect(screen.queryByLabelText('형태 요약')).toBeNull();
  });
  it.each(['not-submitted', 'filter-empty'] as const)('shows the %s message inside the detail frame and offers no selection prompt without rows', state => {
    setup({ state: { view: 'diagnostics', ...(state === 'filter-empty' ? { diagnosticRule: rule.id } : {}) }, list: { ...listData, documents: state === 'not-submitted' ? [] : listData.documents, rows: [], total: 0 } });
    expect(within(screen.getByTestId('diagnostic-detail-frame')).getByText(state === 'not-submitted' ? '이 시도에 제출된 진단이 없습니다' : '이 규칙에 연결된 진단이 없습니다')).toBeVisible();
    expect(screen.queryByText('진단 항목을 선택해 주세요.')).toBeNull();
  });
  it('shows plain text, shape, producer slugs and evidence locations with a Source link', async () => {
    const t = setup(); const user = userEvent.setup();
    expect(screen.queryByRole('heading', { name: '시도 진단 · 시도 #1' })).toBeNull();
    expect(screen.queryByRole('heading', { name: '진단 목록' })).toBeNull();
    expect(screen.queryByText('합성 검증기')).toBeNull();
    await user.click(screen.getByRole('button', { name: '이벤트 간격 차이' }));
    expect(screen.getByText(/<b>해석하지 않는 HTML<\/b>/)).toBeVisible();
    expect(screen.getByText('<b>시작</b> **강조 아님**')).toBeVisible();
    expect(document.querySelector('b')).toBeNull();
    expect(document.querySelector('a')).toBeNull();
    expect(screen.getByText('아니오')).toBeVisible();
    expect(screen.getByText('synthetic.log:184')).toBeVisible();
    await user.click(screen.getByRole('button', { name: '원본에서 보기' }));
    expect(t.patches).toHaveBeenLastCalledWith({ view: 'source', sourceTab: undefined, sourceFocus: '1:184', sourceDrawer: 'record' });
  });
  it.each(['erased_retention', 'erased_admin', 'no_permission'] as const)('uses one framed body state with shape metadata for %s', state => {
    const item: DiagnosticItem = { ...timingItem, bodyState: state === 'no_permission' ? 'live' : state, title: null, explanation: null, tables: timingItem.tables.map(table => ({ ...table, title: null, rows: [] })) };
    setup({ state: { view: 'diagnostics', diagnostic: 'synthetic-validator:synthetic-timing' }, item, denied: state === 'no_permission' });
    expect(screen.getByLabelText('형태 요약')).toHaveTextContent('synthetic-timing');
    expect(screen.getByLabelText('형태 요약')).toHaveTextContent('근거 위치1');
    expect(screen.getByLabelText('형태 요약').closest('[role="status"]')).toBeTruthy();
    if (state !== 'no_permission') expect(screen.getByRole('button', { name: '원본에서 보기' })).toBeEnabled();
  });
  it('keeps metadata without making a forbidden detail read when the list denies Source access', async () => {
    const t = setup({ list: { ...listData, access: 'no_permission', rows: listData.rows.map(row => ({ ...row, title: null })) } });
    await userEvent.setup().click(required(screen.getAllByRole('button', { name: '제목 열람 불가' })[0]));
    expect(screen.getByText('본문 열람 권한 없음')).toBeVisible();
    expect(screen.getByLabelText('형태 요약')).toHaveTextContent('synthetic-timing');
    expect(t.reads.some(r => r.name === 'diagnosticItem')).toBe(false);
  });
  it.each([null, { ...timingItem, itemKey: 'wrong-item' }])('shows not found for an unknown or mismatched selection without fallback', item => {
    setup({ state: { view: 'diagnostics', diagnostic: 'synthetic-validator:unknown' }, item });
    expect(screen.getByText(/찾을 수 없음/)).toBeVisible();
    expect(screen.queryByText('<b>해석하지 않는 HTML</b> =SUM(A1:A2) https://example.invalid')).toBeNull();
  });
  it('distinguishes a missing submission from an empty rule filter and allows clearing that filter', async () => {
    const t = setup({ state: { view: 'diagnostics', diagnosticRule: rule.id }, list: { ...listData, rows: [], total: 0 } });
    expect(screen.getByText('이 규칙에 연결된 진단이 없습니다')).toBeVisible();
    await userEvent.setup().click(required(screen.getAllByRole('button', { name: '규칙 필터 해제' })[0]));
    expect(t.patches).toHaveBeenLastCalledWith({ diagnosticRule: undefined, diagnostic: undefined });
  });
  it('shows the not-submitted state for documents: []', () => {
    setup({ list: { ...listData, documents: [], rows: [], total: 0 } });
    expect(screen.getByText('이 시도에 제출된 진단이 없습니다')).toBeVisible();
    expect(screen.queryByRole('table', { name: '진단 목록' })).toBeNull();
  });
  it.each([null, { ...attempt, outcome: 'failed' }])('explains an unavailable attempt without diagnostic reads', selected => {
    const t = setup({ state: { view: 'diagnostics', ...(selected ? { attempt: selected.id } : {}) }, attempt: selected });
    expect(screen.getByText(selected ? /선택한 시도는 결과 저장이 완료되지/ : /선택한 시도가 없습니다/)).toBeVisible();
    expect(t.reads.some(r => r.name.startsWith('diagnostic'))).toBe(false);
  });
  it('contains a 16-column table in a horizontal scroll wrapper without a duplicate region landmark', () => {
    const item = { ...timingItem, tables: [{ ...required(timingItem.tables[0]), columns: Array.from({ length: 16 }, (_, i) => ({ key: `col_${i}`, label: `열 ${i + 1}`, type: 'string' as const })) }] };
    setup({ state: { view: 'diagnostics', diagnostic: 'synthetic-validator:synthetic-timing' }, item });
    expect(screen.queryByRole('region', { name: '합성 이벤트 간격' })).toBeNull();
    const wrapper = required(screen.getByRole('table', { name: '합성 이벤트 간격' }).parentElement ?? undefined);
    expect(wrapper).toHaveClass('min-w-0', 'max-w-full', 'overflow-x-auto');
    expect(within(wrapper).getAllByRole('columnheader')).toHaveLength(16);
  });
  it('reads the next 100-row table page explicitly and returns to all tables on request', async () => {
    const item: DiagnosticItem = { ...timingItem, tables: [{ ...required(timingItem.tables[0]), totalRows: 101 }, required(timingItem.tables[1])] };
    const t = setup({ state: { view: 'diagnostics', diagnostic: 'synthetic-validator:synthetic-timing' }, item });
    const user = userEvent.setup();
    const wrapper = required(screen.getByRole('table', { name: '합성 이벤트 간격' }).parentElement ?? undefined);
    await user.click(within(wrapper).getByRole('button', { name: '다음' }));
    expect(t.reads).toContainEqual({ name: 'diagnosticItem', params: { attemptId: attempt.id, producer: item.producer, itemKey: item.itemKey, tableKey: 'timing', rowOffset: 100 } });
    expect(screen.getByText('합성 다음 페이지')).toBeVisible();
    expect(screen.queryByRole('table', { name: '합성 구간 요약' })).toBeNull();
    const readsBeforeAllTables = t.reads.length;
    await user.click(screen.getByRole('button', { name: '전체 표 보기' }));
    expect(t.reads.slice(readsBeforeAllTables)).toContainEqual({ name: 'diagnosticItem', params: { attemptId: attempt.id, producer: item.producer, itemKey: item.itemKey } });
    expect(screen.getByRole('table', { name: '합성 구간 요약' })).toBeVisible();
  });
  it('starts a new list read on every page transition including revisiting an earlier page', async () => {
    const t = setup({ list: { ...listData, total: 30 } });
    const user = userEvent.setup();
    const readsBeforePaging = t.reads.length;
    const listWrapper = required(screen.getByRole('table', { name: '진단 목록' }).parentElement ?? undefined);
    await user.click(within(listWrapper).getByRole('button', { name: '다음' }));
    const nextWrapper = required(screen.getByRole('table', { name: '진단 목록' }).parentElement ?? undefined);
    await user.click(within(nextWrapper).getByRole('button', { name: '이전' }));
    const listPages = t.reads.slice(readsBeforePaging).filter(r => r.name === 'diagnostics').map(r => r.params.page);
    expect(listPages).toEqual([1, 0]);
  });

  it('hides previously listed Source titles when the selected detail read denies access', () => {
    setup({ state: { view: 'diagnostics', diagnostic: 'synthetic-validator:synthetic-timing' }, denied: true });
    expect(screen.queryByRole('button', { name: '이벤트 간격 차이' })).toBeNull();
    expect(screen.getByText('본문 열람 권한 없음')).toBeVisible();
    expect(screen.getByLabelText('형태 요약')).toHaveTextContent('synthetic-timing');
  });

  it('keeps diagnostic list and table pagers mounted with aria-disabled while loading and at bounds (#4819)', async () => {
    let listPage1Loading = true;
    let tablePage1Loading = true;
    const item: DiagnosticItem = { ...timingItem, tables: [{ ...required(timingItem.tables[0]), totalRows: 101 }, required(timingItem.tables[1])] };
    function Host() {
      const [state, setState] = useState<Record<string, string>>({ view: 'diagnostics', diagnostic: 'synthetic-validator:synthetic-timing' });
      const props: ScreenProps = {
        ui,
        state,
        setState: patch => setState(previous => {
          const next = { ...previous };
          for (const [key, value] of Object.entries(patch)) {
            if (value === undefined) delete next[key]; else next[key] = value;
          }
          return next;
        }),
        actorId: 'actor',
        canProject: false,
        canRound: false,
        setSelection: vi.fn(),
        api: {
          useAction: () => ({ pending: false, run: vi.fn() }),
          useRead: <T,>(name: string, params: Record<string, unknown>) => {
            if (name === 'diagnostics' && params.page === 1 && listPage1Loading) {
              return { status: 'loading', data: null, retry: vi.fn() };
            }
            if (name === 'diagnosticItem' && params.tableKey === 'timing' && params.rowOffset === 100 && tablePage1Loading) {
              return { status: 'loading', data: null, retry: vi.fn() };
            }
            const detailItem = params.tableKey
              ? { ...item, tables: item.tables.filter(t => t.tableKey === params.tableKey).map(t => ({ ...t, rowOffset: Number(params.rowOffset), rows: [{ event: '합성 다음 페이지' }] })) }
              : item;
            return {
              status: 'done',
              data: ({
                roundDetail: round,
                requests: { rows: [request], total: 1 },
                requestDetail: request,
                ruleResults: { rows: [rule], total: 1 },
                diagnostics: { ...listData, total: 30 },
                diagnosticItem: { item: detailItem },
              }[name] ?? null) as T,
              retry: vi.fn(),
            };
          },
        },
      };
      return <RoundScreen {...props} project={project} roundId={round.id} />;
    }
    const view = render(<Host />);
    const user = userEvent.setup();

    // 1. Diagnostic list pager
    const listFrame = screen.getByTestId('diagnostic-list-frame');
    const listNext = within(listFrame).getByRole('button', { name: '다음' });
    listNext.focus();
    await user.keyboard('{Enter}');
    expect(document.activeElement).toBe(listNext);
    expect(listNext).toHaveAttribute('aria-disabled', 'true');
    expect(listNext).not.toBeDisabled();

    listPage1Loading = false;
    view.rerender(<Host />);
    expect(document.activeElement).toBe(listNext);
    expect(listNext).toHaveAttribute('aria-disabled', 'true');
    expect(listNext).not.toBeDisabled();

    // 2. Diagnostic table pager: loading removes protected item content and shows only loading + pager; region holds focus.
    const detailFrame = screen.getByTestId('diagnostic-detail-frame');
    const tableWrapper = required(screen.getByRole('table', { name: '합성 이벤트 간격' }).parentElement ?? undefined);
    const tableNext = within(tableWrapper).getByRole('button', { name: '다음' });
    tableNext.focus();
    await user.keyboard('{Enter}');
    expect(within(detailFrame).queryByRole('table')).toBeNull();
    expect(detailFrame.textContent).toContain('불러오는 중');
    expect(detailFrame.textContent).toContain('2페이지');
    expect(detailFrame.textContent).not.toContain('해석하지 않는 HTML');
    expect(detailFrame.textContent).not.toContain('synthetic.log:184');
    expect(detailFrame.textContent).not.toContain('150건');
    expect(within(detailFrame).getByRole('button', { name: '다음' })).toHaveAttribute('aria-disabled', 'true');
    expect(document.activeElement).toBe(within(detailFrame).getByRole('region', { name: '제목 · 상세' }));

    tablePage1Loading = false;
    view.rerender(<Host />);
    expect(within(detailFrame).getByRole('table', { name: '합성 이벤트 간격' })).toBeVisible();
    expect(within(detailFrame).getByRole('button', { name: '다음' })).toHaveAttribute('aria-disabled', 'true');
    expect(within(detailFrame).getByRole('button', { name: '다음' })).not.toBeDisabled();
  });

  it('hides former totals while loading and removes the table on failed diagnostic reads (#4819)', async () => {
    let listPage1State: 'loading' | 'error' | 'done' = 'loading';
    let tablePage1State: 'loading' | 'error' | 'done' = 'loading';
    const item = {
      ...timingItem,
      tables: [{ ...required(timingItem.tables[0]), totalRows: 150 }],
    };
    function Host() {
      const [state, setState] = useState<Record<string, string>>({ view: 'diagnostics' });
      const props: ScreenProps = {
        ui: fakeUi(),
        state,
        setState: patch => setState(previous => {
          const next = { ...previous };
          for (const [key, value] of Object.entries(patch)) {
            if (value === undefined) delete next[key];
            else next[key] = value;
          }
          return next;
        }),
        actorId: 'actor',
        canProject: false,
        canRound: false,
        setSelection: vi.fn(),
        api: {
          useAction: () => ({ pending: false, run: vi.fn() }),
          useRead: <T,>(name: string, params: Record<string, unknown>) => {
            if (name === 'diagnostics' && params.page === 1 && listPage1State !== 'done') {
              return { status: listPage1State, data: null, retry: vi.fn() };
            }
            if (name === 'diagnosticItem' && params.tableKey === 'timing' && params.rowOffset === 100 && tablePage1State !== 'done') {
              return { status: tablePage1State, data: null, retry: vi.fn() };
            }
            return {
              status: 'done',
              data: ({
                roundDetail: round,
                requests: { rows: [request], total: 1 },
                requestDetail: request,
                ruleResults: { rows: [rule], total: 1 },
                diagnostics: { ...listData, total: 30 },
                diagnosticItem: { item },
              }[name] ?? null) as T,
              retry: vi.fn(),
            };
          },
        },
      };
      return <RoundScreen {...props} project={project} roundId={round.id} />;
    }
    const view = render(<Host />);
    const user = userEvent.setup();

    // 1. Diagnostic list loading hides former total; error removes table and focuses list region.
    const listRegion = screen.getByRole('region', { name: '진단 목록' });
    const listFrame = screen.getByTestId('diagnostic-list-frame');
    const listNext = within(listFrame).getByRole('button', { name: '다음' });
    listNext.focus();
    await user.keyboard('{Enter}');
    expect(listFrame.textContent).toContain('2페이지');
    expect(listFrame.textContent).not.toContain('30건');
    expect(within(listFrame).getByRole('button', { name: '이전' })).toHaveAttribute('aria-disabled', 'true');

    listPage1State = 'error';
    view.rerender(<Host />);
    expect(screen.queryByTestId('diagnostic-list-frame')).toBeNull();
    expect(within(listRegion).queryByRole('table')).toBeNull();
    expect(listRegion.textContent).toContain('데이터를 불러오지 못했습니다.');
    expect(within(listRegion).getByRole('button', { name: '다시 시도' })).toBeVisible();
    await waitFor(() => expect(document.activeElement).toBe(listRegion));

    // Recover list, then fail diagnostic item table page -> no table, no former text, focus on item region.
    listPage1State = 'done';
    view.rerender(<Host />);
    const detailFrame = screen.getByTestId('diagnostic-detail-frame');
    const itemRegion = within(detailFrame).getByRole('region', { name: '제목 · 상세' });
    const tableWrapper = required(screen.getByRole('table', { name: '합성 이벤트 간격' }).parentElement ?? undefined);
    const tableNext = within(tableWrapper).getByRole('button', { name: '다음' });
    tableNext.focus();
    await user.keyboard('{Enter}');
    expect(detailFrame.textContent).toContain('2페이지');
    expect(detailFrame.textContent).not.toContain('150건');

    tablePage1State = 'error';
    view.rerender(<Host />);
    expect(within(itemRegion).queryByRole('table')).toBeNull();
    expect(itemRegion.textContent).toContain('데이터를 불러오지 못했습니다.');
    expect(itemRegion.textContent).not.toContain('해석하지 않는 HTML');
    expect(itemRegion.textContent).not.toContain('synthetic.log:184');
    expect(within(itemRegion).getByRole('button', { name: '다시 시도' })).toBeVisible();
    await waitFor(() => expect(document.activeElement).toBe(itemRegion));
  });

  it('removes former diagnostic text on failure, refusal, and permission change (#4819-R)', async () => {
    let listState: 'done' | 'error' | 'denied' | 'no_permission' = 'done';
    let itemState: 'done' | 'error' | 'denied' = 'done';
    let completedAt = 1;
    const item = {
      ...timingItem,
      tables: [{ ...required(timingItem.tables[0]), totalRows: 150 }],
    };
    function Host() {
      const [state, setState] = useState<Record<string, string>>({ view: 'diagnostics' });
      const props: ScreenProps = {
        ui: fakeUi(),
        state,
        setState: patch => setState(previous => {
          const next = { ...previous };
          for (const [key, value] of Object.entries(patch)) {
            if (value === undefined) delete next[key];
            else next[key] = value;
          }
          return next;
        }),
        actorId: 'actor',
        canProject: false,
        canRound: false,
        setSelection: vi.fn(),
        api: {
          useAction: () => ({ pending: false, run: vi.fn() }),
          useRead: <T,>(name: string) => {
            if (name === 'diagnostics') {
              if (listState === 'error') return { status: 'error', data: null, retry: vi.fn() };
              if (listState === 'denied') return { status: 'error', denied: true, data: null, retry: vi.fn() };
              if (listState === 'no_permission') return { status: 'done', completedAt, data: { ...listData, access: 'no_permission' } as T, retry: vi.fn() };
              return { status: 'done', completedAt, data: { ...listData, total: 30 } as T, retry: vi.fn() };
            }
            if (name === 'diagnosticItem') {
              if (itemState === 'error') return { status: 'error', data: null, retry: vi.fn() };
              if (itemState === 'denied') return { status: 'error', denied: true, data: null, retry: vi.fn() };
              return { status: 'done', completedAt, data: { item } as T, retry: vi.fn() };
            }
            return {
              status: 'done',
              data: ({
                roundDetail: round,
                requests: { rows: [request], total: 1 },
                requestDetail: request,
                ruleResults: { rows: [rule], total: 1 },
              }[name] ?? null) as T,
              retry: vi.fn(),
            };
          },
        },
      };
      return <RoundScreen {...props} project={project} roundId={round.id} />;
    }
    const view = render(<Host />);
    // Former text is on screen.
    expect(screen.getAllByText('이벤트 간격 차이').length).toBeGreaterThan(0);
    expect(screen.getByText(/해석하지 않는 HTML/)).toBeVisible();
    expect(screen.getByText('synthetic.log:184')).toBeVisible();

    // 1. Failure: nothing of former item or list stays, no table drawn.
    itemState = 'error';
    view.rerender(<Host />);
    expect(screen.queryByText(/해석하지 않는 HTML/)).toBeNull();
    expect(screen.queryByText('synthetic.log:184')).toBeNull();
    expect(within(screen.getByTestId('diagnostic-detail-frame')).queryByRole('table')).toBeNull();

    listState = 'error';
    view.rerender(<Host />);
    expect(screen.queryByText('이벤트 간격 차이')).toBeNull();
    expect(within(screen.getByRole('region', { name: '진단 목록' })).queryByRole('table')).toBeNull();

    // 2. Refusal on item: hides item AND latches list titles hidden until fresh list access proves otherwise.
    listState = 'done';
    itemState = 'denied';
    view.rerender(<Host />);
    expect(screen.queryByText('이벤트 간격 차이')).toBeNull();
    expect(screen.queryByText(/해석하지 않는 HTML/)).toBeNull();

    // Fresh list answer with new completedAt clears the denial latch.
    completedAt = 2;
    itemState = 'done';
    view.rerender(<Host />);
    expect(screen.getAllByText('이벤트 간격 차이').length).toBeGreaterThan(0);

    // 3. Permission change on list: hides former titles and item body.
    completedAt = 3;
    listState = 'no_permission';
    view.rerender(<Host />);
    expect(screen.queryByText('이벤트 간격 차이')).toBeNull();
    expect(screen.queryByText(/해석하지 않는 HTML/)).toBeNull();
  });

  it('removes diagnostic item completely on table page denial and drops heldItem for 모든 표 (#4819)', async () => {
    let mode: 'done' | 'denied' | 'loadingAll' | 'loadingPage' = 'done';
    let currentAttemptId = attempt.id;
    const item = {
      ...timingItem,
      tables: [{ ...required(timingItem.tables[0]), totalRows: 150 }],
    };
    function Host() {
      const [state, setState] = useState<Record<string, string>>({ view: 'diagnostics' });
      const activeAttempt = { ...attempt, id: currentAttemptId };
      const activeRequest = { ...request, attempts: [activeAttempt] };
      const props: ScreenProps = {
        ui: fakeUi(),
        state,
        setState: patch => setState(previous => {
          const next = { ...previous };
          for (const [key, value] of Object.entries(patch)) {
            if (value === undefined) delete next[key];
            else next[key] = value;
          }
          return next;
        }),
        actorId: 'actor',
        canProject: false,
        canRound: false,
        setSelection: vi.fn(),
        api: {
          useAction: () => ({ pending: false, run: vi.fn() }),
          useRead: <T,>(name: string, params: Record<string, unknown>) => {
            if (name === 'diagnosticItem') {
              if (params.tableKey === 'timing' && params.rowOffset === 100 && mode === 'denied') {
                return { status: 'error', denied: true, data: null, retry: vi.fn() };
              }
              if (params.tableKey === 'timing' && params.rowOffset === 100 && mode === 'loadingPage') {
                return { status: 'loading', data: null, retry: vi.fn() };
              }
              if (!params.tableKey && mode === 'loadingAll') {
                return { status: 'loading', data: null, retry: vi.fn() };
              }
            }
            return {
              status: 'done',
              data: ({
                roundDetail: round,
                requests: { rows: [activeRequest], total: 1 },
                requestDetail: activeRequest,
                ruleResults: { rows: [rule], total: 1 },
                diagnostics: { ...listData, total: 4 },
                diagnosticItem: { item },
              }[name] ?? null) as T,
              retry: vi.fn(),
            };
          },
        },
      };
      return <RoundScreen {...props} project={project} roundId={round.id} />;
    }
    const view = render(<Host />);
    const user = userEvent.setup();
    const detailFrame = () => screen.getByTestId('diagnostic-detail-frame');

    // Navigate to page 2 (answered), then click «전체 표 보기» while loading -> must NOT keep heldItem.
    await user.click(within(detailFrame()).getByRole('button', { name: '다음' }));
    mode = 'loadingAll';
    await user.click(within(detailFrame()).getByRole('button', { name: '전체 표 보기' }));
    expect(detailFrame().textContent).toContain('불러오는 중');
    expect(detailFrame().textContent).not.toContain('해석하지 않는 HTML');
    expect(detailFrame().textContent).not.toContain('synthetic.log:184');

    // Return to answered, then page read answered with denial -> removes everything at once.
    mode = 'done';
    view.rerender(<Host />);
    expect(detailFrame().textContent).toContain('해석하지 않는 HTML');
    mode = 'denied';
    await user.click(within(detailFrame()).getByRole('button', { name: '다음' }));
    expect(detailFrame().textContent).toContain('본문 열람 권한 없음');
    expect(detailFrame().textContent).not.toContain('해석하지 않는 HTML');
    expect(detailFrame().textContent).not.toContain('synthetic.log:184');
    expect(within(detailFrame()).queryByRole('table')).toBeNull();
    expect(within(detailFrame()).queryByRole('button', { name: '다음' })).toBeNull();
    // List titles are also hidden after denial.
    expect(screen.getByTestId('diagnostic-list-frame').textContent).not.toContain('이벤트 간격 차이');

    // Even if attempt changes while loading, no held item from a previous attempt leaks.
    currentAttemptId = 'attempt-2';
    mode = 'loadingPage';
    view.rerender(<Host />);
    expect(detailFrame().textContent).not.toContain('합성 다음 페이지');
  });

  it('moves focus to a staying list region when clearing the rule filter (#4819)', async () => {
    setup({ state: { view: 'diagnostics', diagnosticRule: rule.id } });
    const user = userEvent.setup();
    const clearButton = screen.getByRole('button', { name: '규칙 필터 해제' });
    clearButton.focus();
    expect(document.activeElement).toBe(clearButton);

    await user.keyboard('{Enter}');
    expect(screen.queryByRole('button', { name: '규칙 필터 해제' })).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBeInstanceOf(HTMLElement);
    expect(document.activeElement?.getAttribute('aria-label')).toBe('진단 목록');
  });

});
