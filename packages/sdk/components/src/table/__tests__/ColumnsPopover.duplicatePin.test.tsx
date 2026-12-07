import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { groupId, spaceId } from '@ap/contracts';
import { stubCompactTableGeometry } from '../../testing';
import { PlatformDataTable, type PlatformColumn } from '../PlatformDataTable';

type Row = { id: string; a: string; b: string; c: string };
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: 'Overview', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'home', group: groupId('overview'), primary: true, label: { ko: 'Home', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'management', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
});
const session = testSession(['platform:view'], { user: { id: 'pin-user' } });
const adapter = testAdapter({ session: () => session });
const columns: PlatformColumn<Row>[] = [
  { id: 'a', header: 'Alpha', size: 100 },
  { id: 'b', header: 'Beta', size: 100 },
  { id: 'c', header: 'Gamma', size: 100 },
];
const rows: Row[] = [{ id: 'r1', a: 'A', b: 'B', c: 'C' }];
let restore: () => void;
beforeEach(() => { restore = stubCompactTableGeometry(800); vi.stubGlobal('localStorage', memoryStorage()); });
afterEach(() => { cleanup(); restore(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('ColumnsPopover move with a duplicate saved pin (#3705)', () => {
  it('moves a column after reading duplicate saved pins and saves the repaired order', async () => {
    localStorage.setItem('platform:columns:v1:pin-user:dup-pin', JSON.stringify({ sizing: {}, visibility: {}, pinning: { left: ['a', 'b', 'a'], right: [] }, order: [] }));
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
      <PlatformDataTable title="Pins" ariaLabel="pin table" columns={columns} rows={rows} getRowId={row => row.id} preferenceKey="dup-pin" height={300} />
    </PlatformProvider></I18nProvider>);
    fireEvent.click(await screen.findByRole('button', { name: '컬럼' }));
    const [moveDown] = screen.getAllByRole('button', { name: 'Alpha 아래로' });
    if (!moveDown) throw new Error('no «Alpha 아래로» button');
    const errors: unknown[] = [];
    const onError = (event: ErrorEvent) => { errors.push(event.error); event.preventDefault(); };
    window.addEventListener('error', onError);
    try {
      fireEvent.click(moveDown);
    } catch (error) {
      errors.push(error);
    } finally {
      window.removeEventListener('error', onError);
    }
    expect.soft(errors).toEqual([]);
    expect(JSON.parse(localStorage.getItem('platform:columns:v1:pin-user:dup-pin') ?? '{}')).toMatchObject({ order: ['b', 'a', 'c'], pinning: { left: ['a', 'b'], right: [] } });
  });
});
