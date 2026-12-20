import { useMemo } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, expect, it, vi } from 'vitest';
import { groupId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, usePlatform } from '@ap/kernel';
import { noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { PlatformDataTable } from '../PlatformDataTable';
import { stubCompactTableGeometry } from '../../testing';

const space = testSpace({ homeMenuId: 'table' });
const group = groupId('fanout');
const label = { ko: 'Table', en: 'Table' };
const registry = createRegistry({
  spaces: [space],
  groups: [{ id: group, label, icon: House, space: space.id }],
  menus: [{
    id: 'table', group, label, description: label, icon: House, path: '/table',
    primary: true, permission: 'platform:view', requiresScope: false, context: noContext,
    pageType: 'management', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: ['focus'],
  }],
});
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });
afterEach(cleanup);

it('keeps equal table inputs when a whole-platform parent memoizes the table element', async () => {
  const restore = stubCompactTableGeometry(800);
  const cell = vi.fn((row: { id: string }) => row.id);
  const columns = [{ id: 'id', header: 'ID', cell }];
  const rows = [{ id: 'synthetic-row' }];
  const getRowId = (row: { id: string }) => row.id;
  let write: ReturnType<typeof usePlatform>['setPage'] | undefined;
  function Page() {
    const platform = usePlatform();
    write = platform.setPage;
    const table = useMemo(() => (
      <PlatformDataTable ariaLabel="Rows" title="Table" columns={columns} rows={rows} getRowId={getRowId} preferenceKey="fanout" />
    ), []);
    return <>
      {table}
      {platform.pageParam('focus') && <aside>Drawer open</aside>}
    </>;
  }
  window.history.replaceState(null, '', '/mars/table?v=1');
  try {
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Page /></PlatformProvider></I18nProvider>);
    await screen.findByText('synthetic-row');
    expect(cell).toHaveBeenCalled();
    cell.mockClear();
    act(() => write?.({ focus: 'synthetic-row' }));
    expect(screen.getByText('Drawer open')).toBeInTheDocument();
    expect(cell).not.toHaveBeenCalled();
  } finally {
    cleanup();
    restore();
  }
});

it('only renders the newly active row when opening a drawer on a grid table', async () => {
  const restore = stubCompactTableGeometry(800);
  const rowAction = vi.fn((row: { id: string }) => <span>{row.id} action</span>);
  const columns = [{ id: 'id', header: 'ID', cell: (row: { id: string }) => row.id }];
  const rows = [{ id: 'synthetic-one' }, { id: 'synthetic-two' }];
  const getRowId = (row: { id: string }) => row.id;
  const onSelectCell = () => {};
  let write: ReturnType<typeof usePlatform>['setPage'] | undefined;
  function Page() {
    const platform = usePlatform();
    write = platform.setPage;
    return <PlatformDataTable ariaLabel="Rows" title="Table" columns={columns} rows={rows} getRowId={getRowId}
      preferenceKey="fanout" rowAction={rowAction} onSelectCell={onSelectCell} activeRowId={platform.pageParam('focus')} />;
  }
  window.history.replaceState(null, '', '/mars/table?v=1');
  try {
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Page /></PlatformProvider></I18nProvider>);
    await screen.findByText('synthetic-two');
    rowAction.mockClear();
    act(() => write?.({ focus: 'synthetic-one' }));
    expect(screen.getByText('synthetic-one').closest('[role=row]')).toHaveAttribute('aria-current', 'true');
    expect(rowAction.mock.calls.map(([row]) => row.id)).toEqual(['synthetic-one']);
  } finally {
    cleanup();
    restore();
  }
});
