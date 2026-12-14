import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry, usePlatformQuery } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { groupId, groupPage, spaceId, type ApiResponse, type GroupedPageResult, type TableQuery } from '@ap/contracts';
import { QueryView } from '../../StateView';
import { stubCompactTableGeometry } from '../../testing';
import { PlatformDataTable, type PlatformColumn, type PlatformDataTableProps } from '../PlatformDataTable';

type Row = { id: string; line: string; qty: number };
const rows: Row[] = [{ id: 'a', line: 'Line A', qty: 2 }, { id: 'b', line: 'Line A', qty: 3 }];
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{
    id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' },
    description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view',
    requiresScope: false, context: noContext, pageType: 'management',
    features: { export: true, savedView: false, annotate: false, compare: false }, pageKeys: [],
  }],
});
const session = testSession(['platform:view'], { user: { id: 'parity-user' } });
const adapter = testAdapter({ session: () => session });
const noRows: Row[] = [];
const columns: PlatformColumn<Row>[] = [{ id: 'line', header: 'Line' }, { id: 'qty', header: 'Quantity' }];
const groupedColumns: PlatformColumn<Row>[] = [{ ...columns[0]!, groupable: true }, columns[1]!];
const nestedColumns = columns.map(column => ({ ...column, columnGroup: ['metrics'] }));
const columnGroups = { metrics: 'Metrics' };
const ok = <T,>(data: T): ApiResponse<T> => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'parity-ok' });
const empty: ApiResponse<never> = { outcome: 'empty', data: null, assessments: [], trust: null, correlationId: 'parity-empty' };
const exportRows = async () => ok(rows);
const sourceFailure = new DOMException('Parity read failed', 'NetworkError');
const ignoreCell = () => {};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

type Case = 'server-paged' | 'given rows' | 'external pagination' | 'grouped' | 'grid' | 'pinned rows' | 'grouped columns';
const cases: Case[] = ['server-paged', 'given rows', 'external pagination', 'grouped', 'grid', 'pinned rows', 'grouped columns'];

function tableProps(kind: Case, context: number) {
  return {
    title: 'Parity', ariaLabel: 'parity-table', preferenceKey: 'default-parity', filterKey: String(context),
    columns: kind === 'grouped' ? groupedColumns : kind === 'grouped columns' ? nestedColumns : columns,
    columnGroups: kind === 'grouped columns' ? columnGroups : undefined,
    pageSize: kind === 'grouped columns' ? 16 : 4,
    height: 300, getRowId: (row: Row) => row.id,
    rowAction: (row: Row) => <button type="button">Open {row.id}</button>,
    bulkActions: (ids: string[]) => <button type="button">Apply to {ids.join(', ')}</button>,
    export: { rows: exportRows },
    onSelectCell: kind === 'grid' ? ignoreCell : undefined,
    pinnedRowId: kind === 'pinned rows' ? 'a' : undefined,
    externalPagination: kind === 'external pagination'
      ? { summary: 'Caller count', controls: <button type="button">Caller next</button> } : undefined,
  } satisfies Partial<PlatformDataTableProps<Row>>;
}

function GivenRows({ kind, context, refresh, read }: {
  kind: Case; context: number; refresh: number; read: () => Promise<ApiResponse<Row[]>>;
}) {
  const query = usePlatformQuery(read, { pageInputs: context, refreshEpoch: refresh });
  const props = tableProps(kind, context);
  if (!query.response) return <PlatformDataTable {...props} rows={noRows} rowsLoading />;
  return <QueryView query={query}>{data => <PlatformDataTable {...props} rows={data} rowsLoading={query.status === 'refreshing'} />}</QueryView>;
}

const controlled = 'button, input, select, textarea, a[href], summary, [role="button"], [role="checkbox"], [role^="menuitem"]';
const semanticName = /^(role$|aria-|data-|hidden$|inert$|disabled$|tabindex$)/;
const idReferences = new Set(['aria-activedescendant', 'aria-controls', 'aria-describedby', 'aria-details', 'aria-errormessage', 'aria-flowto', 'aria-labelledby', 'aria-owns', 'for']);
const generatedId = /^(?:radix-)?(?:_[rR][\w-]*_|:[rR][\w-]*:)(?:-[\w-]+)?$/;
const clientId = /client-[0-9a-f-]{36}/gi;

function signature(root: HTMLElement) {
  const tokens = new Map<string, string>();
  const normalize = (value: string) => {
    if (!tokens.has(value)) tokens.set(value, `generated-${tokens.size + 1}`);
    return tokens.get(value)!;
  };
  const lines: string[] = [];
  function visit(element: Element, depth: number) {
    const control = element.matches(controlled);
    const attributes = [...element.attributes].filter(({ name }) => semanticName.test(name) || name === 'id'
      || (control && ['type', 'title', 'href', 'for'].includes(name)));
    const include = control || attributes.length > 0;
    if (include) {
      const attributesText = attributes.sort((a, b) => a.name.localeCompare(b.name)).map(({ name, value }) => {
        const normalized = name === 'id' || idReferences.has(name)
          ? value.split(/\s+/).map(id => generatedId.test(id) ? normalize(id) : id).join(' ')
          : value.replace(clientId, normalize);
        return `${name}=${JSON.stringify(normalized)}`;
      });
      if (control) attributesText.push(`text=${JSON.stringify(element.textContent?.trim())}`);
      lines.push(`${'  '.repeat(depth)}${[element.localName, ...attributesText].join(' ')}`);
    }
    for (const child of element.children) visit(child, depth + Number(include));
  }
  for (const child of root.children) visit(child, 0);
  return lines.join('\n');
}

let restore: (() => void) | undefined;
beforeEach(() => {
  restore = stubCompactTableGeometry(800);
  vi.stubGlobal('localStorage', memoryStorage());
  window.history.replaceState(null, '', '/');
});
afterEach(() => { cleanup(); restore?.(); vi.unstubAllGlobals(); });

describe('PlatformDataTable default parity on main', () => {
  it.each(cases)('%s preserves the full semantic signature across real reads', async kind => {
    const remote = kind === 'server-paged' || kind === 'grouped';
    let server = deferred<ApiResponse<GroupedPageResult<Row>>>();
    let query = deferred<ApiResponse<Row[]>>();
    const loadPage = vi.fn((request: TableQuery) => {
      if (request.groupBy) expect(request.groupBy).toBe('line');
      return server.promise;
    });
    const read = vi.fn(() => query.promise);

    const ui = (context = 0, refresh = 0) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
      {remote
        ? <PlatformDataTable {...tableProps(kind, context)} loadPage={loadPage} cacheKey={`parity-${refresh}`} />
        : <GivenRows kind={kind} context={context} refresh={refresh} read={read} />}
    </PlatformProvider></I18nProvider>;
    const view = render(ui());
    const table = () => screen.getByRole(kind === 'grid' ? 'grid' : 'table', { name: 'parity-table' });
    const snapshot = (phase: string) => expect(signature(view.container)).toMatchSnapshot(phase);
    const answer = async () => {
      await act(async () => {
        if (kind === 'grouped') server.resolve(ok(groupPage(rows, { groupBy: 'line', sorting: [], subtotalColumns: [], page: 0, pageSize: 4 })));
        else if (remote) server.resolve(ok({ rows, total: 6 }));
        else query.resolve(ok(rows));
      });
      await screen.findByRole('button', { name: 'Open a' });
    };
    const begin = async (context: number, refresh: number) => {
      const reader = remote ? loadPage : read;
      const readsBefore = reader.mock.calls.length;
      server = deferred();
      query = deferred();
      view.rerender(ui(context, refresh));
      await waitFor(() => expect(reader.mock.calls.length).toBeGreaterThan(readsBefore));
      expect(table()).toHaveAttribute('aria-busy', 'true');
    };

    expect(table()).toHaveAttribute('aria-busy', 'true');
    snapshot('first load');
    if (kind === 'grouped') {
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: /^그룹: / }));
      await user.click(await screen.findByRole('menuitemradio', { name: 'Line' }));
      expect(loadPage.mock.lastCall?.[0].groupBy).toBe('line');
      snapshot('waiting for the first grouped answer');
    }
    await answer();
    if (kind === 'grouped') expect(view.container.querySelector('[data-group-row]')).toBeInTheDocument();
    snapshot('loaded');
    await userEvent.click(screen.getByRole('checkbox', { name: '선택 a' }));
    expect(screen.getByRole('button', { name: 'Apply to a' })).toBeInTheDocument();
    snapshot('selected');
    await begin(0, 1);
    expect(screen.getByRole('button', { name: 'Open a' })).toBeInTheDocument();
    snapshot('refreshing over rows');
    await act(async () => {
      if (remote) server.resolve(empty);
      else query.resolve(ok([]));
    });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Open a' })).toBeNull());
    snapshot('empty');
    await begin(1, 1);
    snapshot('new context loading');
    await act(async () => {
      if (remote) server.reject(sourceFailure);
      else query.reject(sourceFailure);
    });
    await screen.findByRole('button', { name: '다시 시도' });
    expect(screen.queryByRole('button', { name: 'Open a' })).toBeNull();
    if (!remote) expect(screen.queryByRole('heading', { name: 'Parity' })).toBeNull();
    snapshot(remote ? 'error' : 'error at the owning QueryView');
  });
});
