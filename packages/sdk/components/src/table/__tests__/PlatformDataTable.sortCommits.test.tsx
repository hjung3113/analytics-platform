import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { House } from 'lucide-react';
import { Profiler, StrictMode, useState, type ProfilerOnRenderCallback } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import * as contracts from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '../../testing';
import { PlatformDataTable, type PlatformColumn, type TableLoadPage, type TableUrlState } from '../PlatformDataTable';

type Row = { id: string; rank: number };
const rows: Row[] = [{ id: 'one', rank: 1 }, { id: 'two', rank: 2 }];
const columns: PlatformColumn<Row>[] = [{ id: 'rank', header: 'Rank', value: row => row.rank }];
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: contracts.groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: contracts.spaceId('mars') }],
  menus: [{ id: 'home', group: contracts.groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'management', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
});
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

// An extra commit can repeat the reads and URL writes caused by one sort gesture.
it.each(['uncontrolled', 'URL-controlled', 'keyboard grid'])('commits once for a local sort (%s)', async mode => {
  const restore = stubCompactTableGeometry(800);
  const onRender = vi.fn<ProfilerOnRenderCallback>();
  function Table() {
    const [state, setState] = useState<Pick<TableUrlState, 'page' | 'sorting'>>({ page: null, sorting: [] });
    return <Profiler id="table" onRender={onRender}>
      <PlatformDataTable title="Equipment" ariaLabel="Equipment table" columns={columns} rows={rows}
        getRowId={row => row.id} preferenceKey="sort-commits" height={300}
        urlState={mode === 'URL-controlled' ? { ...state, onChange: setState } : undefined}
        onSelectCell={mode === 'keyboard grid' ? () => {} : undefined} />
    </Profiler>;
  }
  try {
    await act(async () => {
      render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Table /></PlatformProvider></I18nProvider>);
    });
    const cellRole = mode === 'keyboard grid' ? 'gridcell' : 'cell';
    expect(screen.getAllByRole(cellRole).map(cell => cell.textContent)).toEqual(['1', '2']);
    onRender.mockClear();
    const header = screen.getByRole('columnheader', { name: /Rank/ });
    await act(async () => { fireEvent.click(header.querySelector('button')!); });
    expect(header).toHaveAttribute('aria-sort', 'descending');
    expect(screen.getAllByRole(cellRole).map(cell => cell.textContent)).toEqual(['2', '1']);
    expect(onRender.mock.calls.map(([, phase]) => phase)).toEqual(['update']);
  } finally {
    cleanup();
    restore();
  }
});

it.each(['rows', 'empty'] as const)('commits the pending sort and its server result once each (%s)', async resultKind => {
  const empty = resultKind === 'empty';
  const restore = stubCompactTableGeometry(800);
  const onRender = vi.fn<ProfilerOnRenderCallback>();
  const response = (pageRows: Row[]): Awaited<ReturnType<TableLoadPage<Row>>> => ({
    outcome: pageRows.length ? 'ok' : 'empty', data: { rows: pageRows, total: pageRows.length }, trust: null, assessments: [], correlationId: 'sort',
  });
  let resolveSort!: (result: ReturnType<typeof response>) => void;
  const sorted = new Promise<ReturnType<typeof response>>(resolve => { resolveSort = resolve; });
  const loadPage = vi.fn<TableLoadPage<Row>>()
    .mockResolvedValueOnce(response(rows))
    .mockReturnValueOnce(sorted);
  try {
    await act(async () => {
      render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
        <Profiler id="table" onRender={onRender}>
          <PlatformDataTable title="Equipment" ariaLabel="Equipment table" columns={columns} loadPage={loadPage}
            getRowId={row => row.id} preferenceKey="server-sort-commits" height={300} onSelectCell={empty ? undefined : () => {}} />
        </Profiler>
      </PlatformProvider></I18nProvider>);
    });
    const cellRole = empty ? 'cell' : 'gridcell';
    const tableRole = empty ? 'table' : 'grid';
    expect(screen.getAllByRole(cellRole).map(cell => cell.textContent)).toEqual(['1', '2']);
    onRender.mockClear();
    const header = screen.getByRole('columnheader', { name: /Rank/ });
    await act(async () => { fireEvent.click(header.querySelector('button')!); });
    expect(loadPage).toHaveBeenCalledTimes(2);
    expect(loadPage.mock.lastCall?.[0].sorting).toEqual([{ id: 'rank', desc: true }]);
    expect(screen.getByRole(tableRole)).toHaveAttribute('aria-busy', 'true');
    expect(screen.getAllByRole(cellRole).map(cell => cell.textContent)).toEqual(['1', '2']);
    const pendingCommits = onRender.mock.calls.map(([, phase]) => phase);
    onRender.mockClear();
    await act(async () => { resolveSort(response(empty ? [] : [...rows].reverse())); });
    if (empty) {
      expect(screen.queryByRole(tableRole)).not.toBeInTheDocument();
      expect(screen.getByText('조건에 맞는 결과가 없습니다')).toBeInTheDocument();
    } else {
      expect(screen.getByRole(tableRole)).toHaveAttribute('aria-busy', 'false');
      expect(screen.getAllByRole(cellRole).map(cell => cell.textContent)).toEqual(['2', '1']);
    }
    expect({ pending: pendingCommits, resolved: onRender.mock.calls.map(([, phase]) => phase) })
      .toEqual({ pending: ['update'], resolved: ['update'] });
  } finally {
    cleanup();
    restore();
  }
});

it('reads a replacement rows reference once in StrictMode', async () => {
  const restore = stubCompactTableGeometry(800);
  const read = vi.spyOn(contracts, 'sortAndPage');
  function Table({ rank }: { rank: number }) {
    return <PlatformDataTable title="Equipment" ariaLabel="Equipment table" columns={columns}
      rows={[{ id: 'one', rank }]} getRowId={row => row.id} preferenceKey="strict-rows-reference" height={300} />;
  }
  const fixture = (rank: number) => <StrictMode><I18nProvider>
    <PlatformProvider adapter={adapter} registry={registry}><Table rank={rank} /></PlatformProvider>
  </I18nProvider></StrictMode>;
  try {
    const view = render(fixture(1));
    expect(await screen.findByRole('cell', { name: '1' })).toBeInTheDocument();
    read.mockClear();
    view.rerender(fixture(2));
    expect(screen.getByRole('cell', { name: '2' })).toBeInTheDocument();
    expect(read).toHaveBeenCalledTimes(1);
  } finally {
    cleanup();
    restore();
  }
});

it('notifies a controlled local clamp once per out-of-range episode with inline columns', async () => {
  const restore = stubCompactTableGeometry(800);
  const onChange = vi.fn();
  function Table({ page }: { page: number }) {
    const [notifications, setNotifications] = useState(0);
    return <PlatformDataTable title="Equipment" ariaLabel="Equipment table"
      columns={[{ id: 'rank', header: 'Rank', value: row => row.rank }]} rows={rows}
      getRowId={row => row.id} preferenceKey="local-clamp-episode" height={300} pageSize={1}
      urlState={{ page, sorting: [], onChange: (next, reason) => {
        onChange(next, reason);
        // The parent records the notification without accepting the page. Bound the faulty loop.
        if (notifications < 2) setNotifications(notifications + 1);
      } }} />;
  }
  const fixture = (page: number) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
    <Table page={page} />
  </PlatformProvider></I18nProvider>;
  try {
    const view = render(fixture(9));
    await act(async () => {});
    const firstEpisode = onChange.mock.calls.slice();
    view.rerender(fixture(2));
    view.rerender(fixture(9));
    expect(firstEpisode).toEqual([[{ page: 2, sorting: [] }, 'clamp']]);
    expect(onChange.mock.calls).toEqual([
      [{ page: 2, sorting: [] }, 'clamp'],
      [{ page: 2, sorting: [] }, 'clamp'],
    ]);
  } finally {
    cleanup();
    restore();
  }
});

it.each(['empty', 'error'] as const)('commits a server sort result once when Trust detaches (%s)', async outcome => {
  const restore = stubCompactTableGeometry(800);
  const onRender = vi.fn<ProfilerOnRenderCallback>();
  type Result = Awaited<ReturnType<TableLoadPage<Row>>>;
  let resolveSort!: (result: Result) => void;
  const sorted = new Promise<Result>(resolve => { resolveSort = resolve; });
  const loadPage = vi.fn<TableLoadPage<Row>>().mockResolvedValueOnce({
    outcome: 'ok', data: { rows, total: rows.length }, assessments: [], correlationId: 'trusted',
    trust: { updatedAt: '2026-10-16T09:00:00+09:00', dataThrough: '2026-10-16T08:00:00+09:00', coverage: 0.98, source: 'fixture', provisional: false },
  }).mockReturnValueOnce(sorted);
  try {
    const view = render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
      <Profiler id="table" onRender={onRender}>
        <PlatformDataTable title="Equipment" ariaLabel="Equipment table" columns={columns} loadPage={loadPage}
          getRowId={row => row.id} preferenceKey="trusted-server-sort-commits" height={300} />
      </Profiler>
    </PlatformProvider></I18nProvider>);
    await act(async () => {});
    const header = screen.getByRole('columnheader', { name: /Rank/ });
    expect(view.container.querySelector('[data-trust-probe]')).toBeInTheDocument();
    await act(async () => { fireEvent.click(header.querySelector('button')!); });
    expect(screen.getByRole('table')).toHaveAttribute('aria-busy', 'true');
    expect(view.container.querySelector('[data-trust-probe]')).toBeInTheDocument();
    onRender.mockClear();

    await act(async () => {
      resolveSort({ outcome, data: outcome === 'empty' ? { rows: [], total: 0 } : null, trust: null, assessments: [], correlationId: 'sort' });
    });
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(view.container.querySelector('[data-trust-probe]')).not.toBeInTheDocument();
    expect(onRender.mock.calls.map(([, phase]) => phase)).toEqual(['update']);
  } finally {
    cleanup();
    restore();
  }
});
