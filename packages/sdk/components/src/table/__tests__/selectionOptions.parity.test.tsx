/**
 * #4694: a table and a bulk bar that set none of the optional selection props keep their exact markup, class names included.
 * The snapshots were recorded on the source before those props existed.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { House } from 'lucide-react';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { groupId, spaceId } from '@ap/contracts';
import { stubCompactTableGeometry } from '../../testing';
import { BatchActionBar, type BatchAction, type BatchRowOutcome } from '../BatchActionBar';
import { PlatformDataTable, type PlatformColumn } from '../PlatformDataTable';

type Row = { id: string; name: string };
const rows: Row[] = [{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }, { id: 'c', name: 'Gamma' }];
const columns: PlatformColumn<Row>[] = [{ id: 'name', header: 'Name', filter: { kind: 'text' } }];
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'management', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
});
const session = testSession(['platform:view'], { user: { id: 'selection-parity' } });
const adapter = testAdapter({ session: () => session });

/** React's generated ids shift when a component adds a hook, so number them by appearance. */
function markup(root: HTMLElement) {
  const seen = new Map<string, string>();
  return root.innerHTML.replace(/_r_\w+_/g, id => seen.get(id) ?? seen.set(id, `id${seen.size + 1}`).get(id)!).replaceAll('><', '>\n<');
}

let restore: (() => void) | undefined;
beforeEach(() => { restore = stubCompactTableGeometry(800); vi.stubGlobal('localStorage', memoryStorage()); });
afterEach(() => { cleanup(); restore?.(); vi.unstubAllGlobals(); });

it('keeps the table markup: header, select column and the bar above the rows', async () => {
  const view = render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
    <PlatformDataTable<Row> title="T" ariaLabel="table" columns={columns} getRowId={row => row.id} rows={rows} preferenceKey="selection-parity" height={300}
      bulkActions={ids => <button type="button">Apply {ids.join(',')}</button>} />
  </PlatformProvider></I18nProvider>);
  await screen.findByRole('checkbox', { name: '선택 a' });
  expect(markup(view.container)).toMatchSnapshot('nothing selected');
  fireEvent.click(screen.getByRole('checkbox', { name: '선택 a' }));
  expect(markup(view.container)).toMatchSnapshot('one selected');
  fireEvent.click(screen.getByRole('checkbox', { name: '현재 페이지 전체 선택' }));
  expect(markup(view.container)).toMatchSnapshot('page selected');
});

it.each([{ toolbar: false }, { toolbar: true }])('keeps the bulk bar markup through a partly failed run (toolbar: $toolbar)', async ({ toolbar }) => {
  let settle: ((outcome: BatchRowOutcome) => void) | undefined;
  const action: BatchAction<Row, Row> = {
    id: 'apply', label: 'Apply', reason: 'optional', canSend: () => null, prepare: row => row,
    send: row => row.id === 'a' ? Promise.resolve({ kind: 'done' }) : new Promise(resolve => { settle = resolve; }),
  };
  function Harness() {
    const [ids, setIds] = useState(['a', 'b']);
    return <BatchActionBar rows={rows} selectedIds={ids} getRowId={row => row.id} getRowLabel={row => row.name} actions={[action]}
      onRowsSucceeded={done => setIds(current => current.filter(id => !done.includes(id)))} onClear={() => setIds([])}
      renderToolbar={toolbar ? controls => <div>{controls}</div> : undefined} />;
  }
  const view = render(<Harness />, { wrapper: I18nProvider });
  expect(markup(view.container)).toMatchSnapshot('selected');
  fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
  await waitFor(() => expect(settle).toBeDefined());
  expect(markup(view.container)).toMatchSnapshot('running');
  settle?.({ kind: 'refused', message: 'Changed by someone else' });
  await screen.findByRole('button', { name: '실패한 행만 다시 시도' });
  expect(markup(view.container)).toMatchSnapshot('partly failed');
  fireEvent.click(screen.getByRole('button', { name: '선택 해제' }));
  expect(markup(view.container)).toMatchSnapshot('cleared');
});
