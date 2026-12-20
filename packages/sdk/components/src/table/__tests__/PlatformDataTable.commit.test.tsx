import { useLayoutEffect } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { groupId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { noContext, testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import { PlatformDataTable } from '../PlatformDataTable';
import { stubCompactTableGeometry } from '../../testing';

const group = groupId('table');
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'table' })],
  groups: [{ id: group, label: { en: 'Table', ko: 'Table' }, icon: House, space: testSpace().id }],
  menus: [testMenu({ id: 'table', group, path: '/table', primary: true, permission: 'platform:view', context: noContext })],
});
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });
const rows = [{ id: 'first' }, { id: 'second' }];
const columns = [{ id: 'id', header: 'ID' }];
const getRowId = (row: { id: string }) => row.id;
let restore: () => void;
beforeEach(() => {
  restore = stubCompactTableGeometry(800);
  window.history.replaceState(null, '', '/mars/table?v=1');
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); restore(); });

function Host({ children }: { children: React.ReactNode }) {
  return <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>{children}</PlatformProvider></I18nProvider>;
}

it('runs the declared cell renderer on a table render with equal rows and columns', async () => {
  let label = 'old label';
  const clicked = vi.fn();
  const declared = [{ id: 'id', header: 'ID', cell: (row: { id: string }) => {
    const displayed = label;
    return <button type="button" onClick={() => clicked(displayed)}>{row.id} {displayed}</button>;
  } }];
  const table = (ariaLabel: string) => <Host>
    <PlatformDataTable title="Table" preferenceKey="commit" ariaLabel={ariaLabel} rows={rows} columns={declared} getRowId={getRowId} />
  </Host>;
  const ui = render(table('old table'));
  await screen.findByRole('button', { name: 'first old label' });
  label = 'new label';
  ui.rerender(table('new table'));
  fireEvent.click(screen.getByRole('button', { name: 'first new label' }));
  expect(clicked).toHaveBeenCalledWith('new label');
});

it('runs the declared cell renderer on equal table props when a live lookup changes', async () => {
  const lookup = new Map([['first', 'old label']]);
  const declared = [{ id: 'id', header: 'ID', cell: (row: { id: string }) => <span>{lookup.get(row.id) ?? row.id}</span> }];
  const table = <Host>
    <PlatformDataTable title="Table" preferenceKey="commit" ariaLabel="Rows" rows={rows} columns={declared} getRowId={getRowId} />
  </Host>;
  const ui = render(table);
  await screen.findByText('old label');
  lookup.set('first', 'new label');
  ui.rerender(<Host>
    <PlatformDataTable title="Table" preferenceKey="commit" ariaLabel="Rows" rows={rows} columns={declared} getRowId={getRowId} />
  </Host>);
  expect(screen.getByText('new label')).toBeDefined();
});

it('skips measuring the scroll fade on an address-independent accessible-name change', async () => {
  const table = (ariaLabel: string) => <Host>
    <PlatformDataTable title="Table" preferenceKey="commit" ariaLabel={ariaLabel} rows={rows} columns={columns} getRowId={getRowId} />
  </Host>;
  const ui = render(table('old table'));
  await screen.findByText('first');
  const port = document.querySelector<HTMLElement>('.scrollbar-panel.overflow-auto')!;
  const read = vi.fn(() => 900);
  Object.defineProperty(port, 'scrollWidth', { configurable: true, get: read });
  ui.rerender(table('new table'));
  expect(read).not.toHaveBeenCalled();
});

it('marks the controlled row before the parent layout effect', async () => {
  const observed: (string | null | undefined)[] = [];
  function Table({ activeRowId }: { activeRowId: string }) {
    useLayoutEffect(() => { observed.push(document.querySelector('[data-row-id][aria-current]')?.getAttribute('data-row-id')); }, [activeRowId]);
    return <PlatformDataTable title="Table" preferenceKey="commit" ariaLabel="Rows" rows={rows} columns={columns} getRowId={getRowId} activeRowId={activeRowId} />;
  }
  const ui = render(<Host><Table activeRowId="first" /></Host>);
  await screen.findByText('second');
  ui.rerender(<Host><Table activeRowId="second" /></Host>);
  expect(observed.at(-1)).toBe('second');
});
