/**
 * #173 review P3-8: an export aborted while the XLSX chunk is building must not produce a file or a toast.
 * `write-excel-file/browser` is mocked so the blob resolve is held until the test chooses — the real library
 * is exercised by tableExport.test.ts / PlatformDataTable.test.tsx (separate files, separate module graphs).
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { PlatformDataTable, type PlatformDataTableProps } from '../PlatformDataTable';
import { noContext, testAdapter, testSession, testSpace , useToastsForTest } from '@ap/kernel/testing';
import { groupId, spaceId, type ApiResponse } from '@ap/contracts';
import { itemAt } from '../../itemAt';

const mockBlobResolvers: ((blob: Blob) => void)[] = [];
vi.mock('write-excel-file/browser', () => ({
  default: () => ({ toBlob: () => new Promise<Blob>(resolve => { mockBlobResolvers.push(resolve); }) }),
}));

afterEach(cleanup);

const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'export-menu' })],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'export-menu', group: groupId('overview'), primary: true, label: { ko: '내보내기', en: 'Export' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'management', features: { export: true, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
});

const session = testSession(['platform:view'], { user: { id: 'user-a' } });
const adapter = testAdapter({ session: () => session });

type Row = { id: string; status: string };
const columns: PlatformDataTableProps<Row>['columns'] = [{ id: 'status', header: 'Status', cell: row => String(row.status) }];

function ToastProbe() {
  const toasts = useToastsForTest();
  return <div data-testid="toast-probe">{toasts.map(toast => <p key={toast.id}>{toast.text}</p>)}</div>;
}

const downloads: string[] = [];

describe('PlatformDataTable export aborted while the XLSX chunk is building (#173 P3-8)', () => {
  it('builds no file and toasts nothing when the filterKey changes mid-build', async () => {
    const originalCreateObjectURL = URL.createObjectURL;
    URL.createObjectURL = () => { downloads.push('blob'); return 'blob:test'; };
    try {
      const loadPage = vi.fn(async (): Promise<ApiResponse<{ rows: Row[]; total: number }>> => ({
        outcome: 'ok', data: { rows: [{ id: 'r1', status: 'a' }], total: 1 }, assessments: [], trust: null, correlationId: 'c',
      }));
      const exportRows = vi.fn(async (): Promise<ApiResponse<Row[]>> => ({ outcome: 'ok', data: [{ id: 'r1', status: 'a' }], assessments: [], trust: null, correlationId: 'c' }));
      const view = render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
        <PlatformDataTable<Row> title="T" ariaLabel="table" columns={columns} getRowId={r => r.id}
          loadPage={loadPage} filterKey="f" preferenceKey="test-export-abort" pageSize={25} height={200} export={{ rows: exportRows }} />
        <ToastProbe />
      </PlatformProvider></I18nProvider>);
      await screen.findByText(/1\/1/);
      fireEvent.keyDown(screen.getByRole('button', { name: /^내보내기/ }), { key: 'Enter' });
      fireEvent.click(await screen.findByRole('menuitem', { name: '필터 결과 전체 1행을 Excel(.xlsx)로 내보내기' }));
      await waitFor(() => expect(mockBlobResolvers.length).toBe(1)); // rows read, chunk building

      view.rerender(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
        <PlatformDataTable<Row> title="T" ariaLabel="table" columns={columns} getRowId={r => r.id}
          loadPage={loadPage} filterKey="g" preferenceKey="test-export-abort" pageSize={25} height={200} export={{ rows: exportRows }} />
        <ToastProbe />
      </PlatformProvider></I18nProvider>);

      itemAt(mockBlobResolvers, 0)(new Blob(['x'], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
      await waitFor(() => expect(screen.getByRole('button', { name: /^내보내기/ }).getAttribute('aria-disabled')).toBeNull());
      expect(downloads).toEqual([]); // aborted after the build: no file for the old result set
      expect(screen.getByTestId('toast-probe').textContent).toBe('');
    } finally {
      URL.createObjectURL = originalCreateObjectURL;
      mockBlobResolvers.length = 0;
    }
  });

  it('keeps Export trigger as a pointer target without opening by pointer while exporting or withholding, while keyboard still opens (#4819)', async () => {
    const loadPage = vi.fn(async (): Promise<ApiResponse<{ rows: Row[]; total: number }>> => ({
      outcome: 'ok', data: { rows: [{ id: 'r1', status: 'a' }], total: 1 }, assessments: [], trust: null, correlationId: 'c',
    }));
    const exportRows = vi.fn(async (): Promise<ApiResponse<Row[]>> => ({ outcome: 'ok', data: [{ id: 'r1', status: 'a' }], assessments: [], trust: null, correlationId: 'c' }));
    const view = render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
      <PlatformDataTable<Row> title="T" ariaLabel="table" columns={columns} getRowId={r => r.id}
        loadPage={loadPage} filterKey="f" preferenceKey="test-export-busy-pointer" pageSize={25} height={200} export={{ rows: exportRows }} />
    </PlatformProvider></I18nProvider>);
    await screen.findByText(/1\/1/);

    const trigger = screen.getByRole('button', { name: /^내보내기/ });
    expect(trigger.className).not.toContain('aria-disabled:pointer-events-none');

    // Start an export -> exporting state
    fireEvent.keyDown(trigger, { key: 'Enter' });
    fireEvent.click(await screen.findByRole('menuitem', { name: '필터 결과 전체 1행을 Excel(.xlsx)로 내보내기' }));
    await waitFor(() => expect(trigger.getAttribute('aria-disabled')).toBe('true'));

    // Pointer press while exporting must NOT open the menu.
    const user = userEvent.setup();
    await user.click(trigger);
    expect(screen.queryByRole('menu')).toBeNull();

    // Keyboard press while exporting may still open the menu with disabled items.
    fireEvent.keyDown(trigger, { key: 'Enter' });
    expect(await screen.findByRole('menu')).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });

    // Clean up pending blob
    itemAt(mockBlobResolvers, 0)(new Blob(['x'], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    await waitFor(() => expect(trigger.getAttribute('aria-disabled')).toBeNull());
    mockBlobResolvers.length = 0;

    // Withholding state (rowsLoading + withholdRowsWhileLoading)
    view.rerender(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
      <PlatformDataTable<Row> title="T" ariaLabel="table" columns={columns} getRowId={r => r.id}
        rows={[{ id: 'r1', status: 'a' }]} rowsLoading withholdRowsWhileLoading filterKey="f2" preferenceKey="test-export-busy-pointer" pageSize={25} height={200} export={{ rows: exportRows }} />
    </PlatformProvider></I18nProvider>);
    const withheldTrigger = screen.getByRole('button', { name: /^내보내기/ });
    expect(withheldTrigger.getAttribute('aria-disabled')).toBe('true');
    expect(withheldTrigger.className).not.toContain('aria-disabled:pointer-events-none');
    await user.click(withheldTrigger);
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
