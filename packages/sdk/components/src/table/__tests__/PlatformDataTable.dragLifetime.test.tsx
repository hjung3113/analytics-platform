import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { useLayoutEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId, type JsonValue, type PlatformAdapter } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, usePreferenceController } from '@ap/kernel';
import { memoryStorage, testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '../../testing';
import { PlatformDataTable, type PlatformColumn } from '../PlatformDataTable';

type Row = { id: string };
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: 'Overview', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [testMenu()],
});
const session = testSession(['platform:view'], { user: { id: 'drag-user' } });
const columns: PlatformColumn<Row>[] = [
  { id: 'a', header: 'First', size: 200 },
  { id: 'b', header: 'Second', size: 200, columnGroup: ['G'] },
  { id: 'c', header: 'Third', size: 200, columnGroup: ['G'] },
  { id: 'd', header: 'Fourth', size: 200 },
];
const groups = { G: { label: 'Group', width: 300 } };
const localKey = 'platform:columns:v1:drag-user:drag';
const firstRow = [{ id: 'first' }];
const secondRow = [{ id: 'second' }];
type Display = { columns?: PlatformColumn<Row>[]; rows?: Row[]; columnVisibility?: Record<string, boolean>; preferenceKey?: string };

function fixture({ serverPreferences = false }: { serverPreferences?: boolean } = {}) {
  const listeners = new Set<() => void>();
  let values: Record<string, JsonValue> = {};
  const snapshot = () => ({ outcome: 'ok' as const, data: { values, importedAt: '2026-11-01T00:00:00Z' }, assessments: [], trust: null, correlationId: 'prefs' });
  const patch = vi.fn<PlatformAdapter['patchPreferences']>(async update => {
    values = { ...values, ...update.set };
    return snapshot();
  });
  const adapter = testAdapter({
    session: () => session,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    readPreferences: async () => snapshot(),
    patchPreferences: patch,
  });
  let controller: ReturnType<typeof usePreferenceController> = null;
  function Probe() {
    const current = usePreferenceController();
    useLayoutEffect(() => { controller = current; }, [current]);
    return null;
  }
  const tree = (display: Display = {}) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry} serverPreferences={serverPreferences}>
    <Probe />
    <PlatformDataTable title="T" ariaLabel="table" columns={display.columns ?? columns} columnGroups={groups}
      editableColumnGroups rows={display.rows ?? firstRow} getRowId={row => row.id} preferenceKey={display.preferenceKey ?? 'drag'}
      pageOwnedToolbar={display.columnVisibility && { columnVisibility: display.columnVisibility }} height={300} rowAction={() => <button>ready</button>} />
  </PlatformProvider></I18nProvider>;
  return {
    tree, patch,
    controller: () => controller!,
    swapController: () => act(() => { listeners.forEach(listener => listener()); }),
  };
}

let restoreGeometry: () => void;
beforeEach(() => {
  restoreGeometry = stubCompactTableGeometry(700);
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('PointerEvent', MouseEvent);
});
afterEach(() => { cleanup(); restoreGeometry(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const columnHandle = () => document.querySelector<HTMLElement>('[role=columnheader][data-column=a] [data-column-resizer]')!;
const groupHandle = () => screen.getByRole('separator');
const groupWidth = () => Number(groupHandle().getAttribute('aria-valuenow'));
const colWidth = () => parseFloat(columnHandle().parentElement!.style.width);
const clip = () => document.querySelector<HTMLElement>('[role=cell][data-column=b]')!.closest('[data-column-group-clip]')!;
const pointer = (clientX: number, clientY = 100) => ({ button: 0, clientX, clientY });
const flush = () => fireEvent(window, new Event('pagehide'));
const read = () => JSON.parse(localStorage.getItem(localKey) ?? 'null');
const orderRows = () => [...screen.getByRole('dialog').querySelectorAll<HTMLElement>('[data-column-pref-row]')];
async function startOrder() {
  await userEvent.click(screen.getByRole('button', { name: '컬럼' }));
  const [row] = orderRows();
  const handle = row.querySelector<HTMLElement>('[role=presentation]')!;
  expect(row).toHaveTextContent('First');
  fireEvent.pointerDown(handle, pointer(250));
  expect(row).toHaveClass('opacity-60');
  return { row, handle };
}
function continueOrder(handle: HTMLElement) {
  // The geometry fixture gives rows bottom=800, so y=900 hits the last reorder unit.
  fireEvent.pointerMove(handle, pointer(100, 900));
  fireEvent.pointerUp(handle, pointer(100, 900));
}
async function ready(f: ReturnType<typeof fixture>) {
  await screen.findByRole('button', { name: 'ready' });
  if (f.controller()) await waitFor(() => expect(f.controller().state().status).toBe('ready'));
}

describe('table drag lifetime (#3650)', () => {
  it.each(['window blur', 'handle removal', 'pointer cancellation', 'lost pointer capture'] as const)('column resize ends on %s and stores the last width', async boundary => {
    const f = fixture();
    const view = render(f.tree());
    await ready(f);
    const handle = columnHandle();
    const width = colWidth() + 20;
    fireEvent.mouseDown(handle, { button: 0, clientX: 250 });
    fireEvent.mouseMove(document, { clientX: 270, buttons: 1 });
    expect(colWidth()).toBe(width);
    if (boundary === 'window blur') fireEvent.blur(window);
    else if (boundary === 'pointer cancellation') fireEvent.pointerCancel(document);
    else if (boundary === 'lost pointer capture') fireEvent.lostPointerCapture(handle);
    else {
      view.rerender(f.tree({ columnVisibility: { a: false } }));
      expect(handle.isConnected).toBe(false);
    }
    flush();
    expect(read().sizing).toEqual({ a: width });
    const write = vi.spyOn(localStorage, 'setItem');
    fireEvent.mouseMove(document, { clientX: 350, buttons: 0 });
    fireEvent.mouseUp(document, { clientX: 350 });
    flush();
    expect(write).not.toHaveBeenCalled();
    if (boundary !== 'handle removal') {
      expect(colWidth()).toBe(width);
      expect(handle.firstElementChild).not.toHaveClass('bg-accent-primary');
    }
  });

  it.each(['window blur', 'handle removal', 'lost pointer capture'] as const)('group resize ends on %s and stores the last width', async boundary => {
    const f = fixture();
    const view = render(f.tree());
    await ready(f);
    const handle = groupHandle();
    fireEvent.pointerDown(handle, pointer(250));
    fireEvent.pointerMove(window, pointer(270));
    expect(groupWidth()).toBe(320);
    if (boundary === 'window blur') fireEvent.blur(window);
    else if (boundary === 'lost pointer capture') fireEvent.lostPointerCapture(handle);
    else {
      view.rerender(f.tree({ columnVisibility: { b: false, c: false } }));
      expect(handle.isConnected).toBe(false);
    }
    flush();
    expect(read().groups.items).toEqual([expect.objectContaining({ id: 'G', width: 320 })]);
    const write = vi.spyOn(localStorage, 'setItem');
    fireEvent.pointerMove(window, { ...pointer(350), buttons: 0 });
    fireEvent.pointerUp(window, pointer(350));
    flush();
    expect(write).not.toHaveBeenCalled();
    if (boundary !== 'handle removal') expect(groupWidth()).toBe(320);
  });

  it.each(['window blur', 'handle removal', 'lost pointer capture'] as const)('column reorder ends on %s without committing the drop', async boundary => {
    const f = fixture();
    const view = render(f.tree());
    await ready(f);
    const { handle, row } = await startOrder();
    fireEvent.pointerMove(handle, pointer(100, 900));
    if (boundary === 'window blur') fireEvent.blur(window);
    else if (boundary === 'lost pointer capture') fireEvent.lostPointerCapture(handle);
    else {
      view.rerender(f.tree({ columns: columns.slice(1) }));
      expect(handle.isConnected).toBe(false);
    }
    continueOrder(handle);
    expect(row.isConnected && row.classList.contains('opacity-60')).toBe(false);
    expect(orderRows().some(item => item.classList.contains('border-t-border-control'))).toBe(false);
    expect(read()).toBeNull();
  });

  it.each(['window blur', 'handle removal', 'preference key change'] as const)('armed group pan ends on %s before capturing', async boundary => {
    const f = fixture();
    const view = render(f.tree());
    await ready(f);
    const target = clip();
    fireEvent.pointerDown(target, pointer(250));
    if (boundary === 'window blur') fireEvent.blur(window);
    else if (boundary === 'preference key change') view.rerender(f.tree({ preferenceKey: 'other-drag' }));
    else {
      view.rerender(f.tree({ rows: secondRow }));
      expect(target.isConnected).toBe(false);
    }
    fireEvent.pointerMove(document, { ...pointer(70), buttons: 0 });
    expect(screen.getByRole('table')).not.toHaveAttribute('data-column-group-panning');
    fireEvent.pointerUp(document, pointer(70));
    expect(clip()).toHaveAttribute('data-pan-left', 'false');
    expect(read()).toBeNull();
  });

  it.each(['column', 'group'] as const)('%s resize ends on controller swap and flushes its scheduled width through the original controller', async site => {
    const f = fixture({ serverPreferences: true });
    render(f.tree());
    await ready(f);
    const old = vi.spyOn(f.controller(), 'setTable');
    const width = site === 'column' ? colWidth() + 20 : 320;
    if (site === 'column') {
      fireEvent.mouseDown(columnHandle(), { button: 0, clientX: 250 });
      fireEvent.mouseMove(document, { clientX: 270, buttons: 1 });
      expect(colWidth()).toBe(width);
    } else {
      fireEvent.pointerDown(groupHandle(), pointer(250));
      fireEvent.pointerMove(window, pointer(270));
      expect(groupWidth()).toBe(width);
    }
    expect(old).not.toHaveBeenCalled();
    f.swapController();
    const next = vi.spyOn(f.controller(), 'setTable');
    expect(next).not.toBe(old);
    if (site === 'column') {
      fireEvent.mouseMove(document, { clientX: 350 });
      fireEvent.mouseUp(document, { clientX: 350 });
    } else {
      fireEvent.pointerMove(window, pointer(350));
      fireEvent.pointerUp(window, pointer(350));
    }
    flush();
    expect(next).not.toHaveBeenCalled();
    expect(old).toHaveBeenCalledExactlyOnceWith('drag', expect.objectContaining(site === 'column'
      ? { sizing: { a: width } }
      : { groups: expect.objectContaining({ items: [expect.objectContaining({ id: 'G', width })] }) }));
    await waitFor(() => expect(f.patch).toHaveBeenCalledTimes(1));
  });

  it('column reorder ends on controller swap without writing an order', async () => {
    const f = fixture({ serverPreferences: true });
    render(f.tree());
    await ready(f);
    const { handle, row } = await startOrder();
    const old = vi.spyOn(f.controller(), 'setTable');
    f.swapController();
    const next = vi.spyOn(f.controller(), 'setTable');
    expect(next).not.toBe(old);
    continueOrder(handle);
    flush();
    expect(old).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
    expect(row).not.toHaveClass('opacity-60');
  });

  it('armed group pan ends on controller swap without capturing or writing', async () => {
    const f = fixture({ serverPreferences: true });
    render(f.tree());
    await ready(f);
    fireEvent.pointerDown(clip(), pointer(250));
    const previous = f.controller();
    f.swapController();
    expect(f.controller()).not.toBe(previous);
    fireEvent.pointerMove(document, pointer(70));
    expect(screen.getByRole('table')).not.toHaveAttribute('data-column-group-panning');
    fireEvent.pointerUp(document, pointer(70));
    expect(clip()).toHaveAttribute('data-pan-left', 'false');
    expect(f.patch).not.toHaveBeenCalled();
  });
});
