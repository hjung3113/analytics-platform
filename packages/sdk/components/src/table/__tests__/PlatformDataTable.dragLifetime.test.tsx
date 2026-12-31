import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { startTransition, Suspense, useLayoutEffect, useState } from 'react';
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
});
afterEach(() => { cleanup(); restoreGeometry(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const columnHandle = () => document.querySelector<HTMLElement>('[role=columnheader][data-column=a] [data-column-resizer]')!;
const groupHandle = () => screen.getByRole('separator');
const groupWidth = () => Number(groupHandle().getAttribute('aria-valuenow'));
const colWidth = () => parseFloat(columnHandle().parentElement!.style.width);
const clip = () => document.querySelector<HTMLElement>('[role=cell][data-column=b]')!.closest('[data-column-group-clip]')!;
const pointer = (clientX: number, clientY = 100) => ({ button: 0, clientX, clientY, pointerId: 1, pointerType: 'mouse', isPrimary: true });
const flush = () => fireEvent(window, new Event('pagehide'));
const read = () => JSON.parse(localStorage.getItem(localKey) ?? 'null');
const orderRows = () => [...screen.getByRole('dialog').querySelectorAll<HTMLElement>('[data-column-pref-row]')];
async function startOrder() {
  await userEvent.click(screen.getByRole('button', { name: '컬럼' }));
  const [row] = orderRows();
  const handle = row?.querySelector<HTMLElement>('[role=presentation]')!;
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
    fireEvent.pointerDown(handle, { ...pointer(250), buttons: 1 });
    fireEvent.mouseDown(handle, { button: 0, clientX: 250 });
    fireEvent.pointerMove(document, { ...pointer(270), buttons: 1 });
    expect(colWidth()).toBe(width);
    if (boundary === 'window blur') fireEvent.blur(window);
    else if (boundary === 'pointer cancellation') fireEvent.pointerCancel(document, pointer(270));
    else if (boundary === 'lost pointer capture') fireEvent.lostPointerCapture(handle, pointer(270));
    else {
      view.rerender(f.tree({ columnVisibility: { a: false } }));
      expect(handle.isConnected).toBe(false);
    }
    flush();
    expect(read().sizing).toEqual({ a: width });
    const write = vi.spyOn(localStorage, 'setItem');
    fireEvent.pointerMove(document, { ...pointer(350), buttons: 0 });
    fireEvent.pointerUp(document, pointer(350));
    flush();
    expect(write).not.toHaveBeenCalled();
    if (boundary !== 'handle removal') {
      expect(colWidth()).toBe(width);
      expect(handle.firstElementChild).not.toHaveClass('bg-accent-primary');
    }
  });

  it.each(['window blur', 'handle removal'] as const)('mouse column resize ends on %s and stores the last width', async boundary => {
    const f = fixture();
    const view = render(f.tree());
    await ready(f);
    const handle = columnHandle();
    const width = colWidth() + 20;
    fireEvent.mouseDown(handle, { button: 0, clientX: 250 });
    fireEvent.mouseMove(document, { clientX: 270, buttons: 1 });
    expect(colWidth()).toBe(width);
    if (boundary === 'window blur') fireEvent.blur(window);
    else {
      view.rerender(f.tree({ columnVisibility: { a: false } }));
      expect(handle.isConnected).toBe(false);
    }
    flush();
    expect(read().sizing).toEqual({ a: width });
    const write = vi.spyOn(localStorage, 'setItem');
    fireEvent.mouseMove(document, { clientX: 350, buttons: 0 });
    fireEvent.mouseUp(document, { button: 0, clientX: 350 });
    flush();
    expect(write).not.toHaveBeenCalled();
    if (boundary === 'window blur') {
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
    else if (boundary === 'lost pointer capture') fireEvent.lostPointerCapture(handle, pointer(270));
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
    else if (boundary === 'lost pointer capture') fireEvent.lostPointerCapture(handle, pointer(100, 900));
    else {
      view.rerender(f.tree({ columns: columns.slice(1) }));
      expect(handle.isConnected).toBe(false);
    }
    continueOrder(handle);
    expect(row?.isConnected && row?.classList.contains('opacity-60')).toBe(false);
    expect(orderRows().some(item => /border-[tb]-border-control/.test(item.className))).toBe(false);
    expect(read()).toBeNull();
  });

  it('draws the drop line under the row that a downward drag will follow', async () => {
    const f = fixture();
    render(f.tree());
    await ready(f);
    const { handle } = await startOrder();
    fireEvent.pointerMove(handle, pointer(100, 900));
    const lines = orderRows().map(item => /border-([tb])-border-control/.exec(item.className)?.[1] ?? '');
    expect(lines).toEqual([...lines.slice(1).map(() => ''), 'b']);
  });

  it('column reorder ends on Escape without committing the drop or closing the popover', async () => {
    const f = fixture();
    render(f.tree());
    await ready(f);
    const { handle, row } = await startOrder();
    fireEvent.pointerMove(handle, pointer(100, 900));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeVisible();
    expect(row).not.toHaveClass('opacity-60');
    expect(orderRows().some(item => /border-[tb]-border-control/.test(item.className))).toBe(false);
    continueOrder(handle);
    expect(read()).toBeNull();
  });

  it('cancels an active column drag when sibling order changes before release', async () => {
    const f = fixture();
    render(f.tree());
    await ready(f);
    await userEvent.click(screen.getByRole('button', { name: '컬럼' }));
    const dialog = screen.getByRole('dialog');
    const [firstRow] = orderRows();
    const groupBlock = dialog.querySelector<HTMLElement>('[data-column-pref-block]')!;
    const fourthRow = orderRows().find(row => row.textContent?.includes('Fourth'))!;
    const rect = (top: number, bottom: number) => ({
      top, bottom, left: 0, right: 200, width: 200, height: bottom - top, x: 0, y: top, toJSON: () => ({}),
    });
    firstRow!.getBoundingClientRect = () => rect(0, 30);
    groupBlock.getBoundingClientRect = () => rect(30, 120);
    fourthRow.getBoundingClientRect = () => rect(120, 150);

    const groupDown = screen.getByRole('button', { name: 'Group 아래로' });
    groupDown.focus();
    const firstHandle = firstRow!.querySelector<HTMLElement>('[role=presentation]')!;
    fireEvent.pointerDown(firstHandle, pointer(20, 15));
    fireEvent.pointerMove(window, pointer(20, 60));
    expect(firstRow).toHaveClass('opacity-60');

    // Reorder Group below Fourth while the pointer stays inside the Group block
    fireEvent.keyDown(groupDown, { key: 'ArrowDown', altKey: true });
    expect(read()?.order).toEqual(['a', 'd', 'b', 'c']);

    // Release at the same coordinate must not commit against the stale target index
    fireEvent.pointerUp(window, pointer(20, 60));
    expect(read()?.order).toEqual(['a', 'd', 'b', 'c']);
  });

  it('ignores Alt+Arrow on a column group menu trigger and its portaled items while keeping checkbox Alt+Arrow', async () => {
    const f = fixture();
    render(f.tree());
    await ready(f);
    await userEvent.click(screen.getByRole('button', { name: '컬럼' }));

    const menuTrigger = screen.getByRole('button', { name: 'Group 메뉴' });
    menuTrigger.focus();
    fireEvent.keyDown(menuTrigger, { key: 'ArrowDown', altKey: true });
    expect(read()).toBeNull();

    const firstItem = await screen.findByRole('menuitem', { name: '이름 바꾸기' });
    fireEvent.keyDown(firstItem, { key: 'ArrowUp', altKey: true });
    expect(read()).toBeNull();

    // Close menu and verify Alt+Arrow on a row checkbox still reorders once
    fireEvent.keyDown(firstItem, { key: 'Escape' });
    const firstCheck = screen.getByRole('checkbox', { name: 'First' });
    firstCheck.focus();
    fireEvent.keyDown(firstCheck, { key: 'ArrowDown', altKey: true });
    expect(read()?.order).toEqual(['b', 'c', 'a', 'd']);
    expect(document.activeElement).toBe(firstCheck);
  });

  it('restores move-button focus when a column changes parent in the same commit', async () => {
    const reparented: PlatformColumn<Row>[] = [
      { id: 'a', header: 'First', size: 200 },
      { id: 'b', header: 'Second', size: 200 },
      { id: 'c', header: 'Third', size: 200, columnGroup: ['G'] },
      { id: 'd', header: 'Fourth', size: 200 },
    ];
    const adapter = testAdapter({ session: () => session });
    function ReparentHarness() {
      const [cols, setCols] = useState<PlatformColumn<Row>[]>(columns);
      return (
        <div onClick={event => {
          if (event.target instanceof HTMLElement && event.target.closest('button')?.getAttribute('aria-label') === 'Second 아래로') {
            setCols(reparented);
          }
        }}>
          <I18nProvider>
            <PlatformProvider adapter={adapter} registry={registry}>
              <PlatformDataTable title="T" ariaLabel="table" columns={cols} columnGroups={groups}
                editableColumnGroups rows={firstRow} getRowId={row => row.id} preferenceKey="drag"
                height={300} rowAction={() => <button>ready</button>} />
            </PlatformProvider>
          </I18nProvider>
        </div>
      );
    }

    render(<ReparentHarness />);
    await screen.findByRole('button', { name: 'ready' });
    await userEvent.click(screen.getByRole('button', { name: '컬럼' }));

    const oldDown = screen.getByRole('button', { name: 'Second 아래로' });
    oldDown.focus();
    expect(document.activeElement).toBe(oldDown);

    await userEvent.keyboard('{Enter}');
    expect(oldDown.isConnected).toBe(false);
    const newDown = screen.getByRole('button', { name: 'Second 아래로' });
    expect(newDown).toBeEnabled();
    expect(document.activeElement).toBe(newDown);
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
    const old = vi.spyOn(f.controller(), 'updateTable');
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
    const next = vi.spyOn(f.controller(), 'updateTable');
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
    expect(old).toHaveBeenCalledExactlyOnceWith('drag', expect.any(Function));
    expect(old.mock.calls[0]![1](undefined)).toEqual(expect.objectContaining(site === 'column'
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

const dragPointerId = 17;
const otherPointerId = 29;
const touchInput = (clientX: number, pointerId = dragPointerId) => ({
  ...pointer(clientX), pointerId, pointerType: 'touch', isPrimary: true,
});

class TestPointerEvent extends MouseEvent {
  readonly pointerId: number | undefined;
  readonly pointerType: string;
  readonly isPrimary: boolean;

  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerId = init.pointerId;
    this.pointerType = init.pointerType ?? '';
    this.isPrimary = init.isPrimary ?? false;
  }
}

function observePointerCapture() {
  vi.stubGlobal('PointerEvent', TestPointerEvent);
  const owners = new Map<number, HTMLElement>();
  const install = (node: HTMLElement) => {
    node.setPointerCapture = id => { owners.set(id, node); };
    node.hasPointerCapture = id => owners.get(id) === node;
    node.releasePointerCapture = vi.fn((id: number) => {
      if (node.hasPointerCapture(id)) owners.delete(id);
    });
  };
  return { install };
}

function WidthlessGroup({ hide = false }: { hide?: boolean }) {
  return <I18nProvider><PlatformProvider adapter={widthlessAdapter} registry={registry}>
    <PlatformDataTable title="T" ariaLabel="table" columns={columns} columnGroups={{ G: 'Group' }}
      editableColumnGroups rows={firstRow} getRowId={row => row.id} preferenceKey="drag" height={300}
      pageOwnedToolbar={hide ? { columnVisibility: { b: false, c: false } } : undefined}
      rowAction={() => <button>ready</button>} />
  </PlatformProvider></I18nProvider>;
}
const widthlessAdapter = testAdapter({ session: () => session });

function startTouchGroupResize(capture: ReturnType<typeof observePointerCapture>) {
  const handle = groupHandle();
  const child = handle.firstElementChild as HTMLElement;
  const table = screen.getByRole('table');
  capture.install(child);
  capture.install(table);
  child.setPointerCapture(dragPointerId);
  const initialWidth = groupWidth();
  fireEvent.pointerDown(child, touchInput(250));
  fireEvent.pointerMove(table, touchInput(270));
  expect(handle.isConnected).toBe(false);
  expect(groupWidth()).toBe(initialWidth + 20);
  return { child, table, initialWidth };
}

describe('table drag input ownership (#3650 review)', () => {
  it('writes a leaf move to the committed key while the next key suspends', async () => {
    const f = fixture();
    const blocked = new Promise<never>(() => {});
    const attempted = vi.fn();
    function CommitGate({ hold }: { hold: boolean }) {
      if (hold) {
        attempted();
        throw blocked;
      }
      return null;
    }
    const tree = (key: string, hold = false) => <Suspense fallback={<p>Waiting</p>}>
      {f.tree({ preferenceKey: key })}
      <CommitGate hold={hold} />
    </Suspense>;
    const view = render(tree('drag'));
    await ready(f);
    const handle = columnHandle();
    const width = colWidth() + 20;
    const nextKey = 'platform:columns:v1:drag-user:next-drag';
    fireEvent.mouseDown(handle, { button: 0, clientX: 250 });

    await act(async () => {
      startTransition(() => view.rerender(tree('next-drag', true)));
    });
    expect(attempted).toHaveBeenCalled();
    expect(handle).toBeVisible();
    expect(columnHandle()).toBe(handle);
    fireEvent.mouseMove(document, { clientX: 270, buttons: 1 });
    flush();
    expect(localStorage.getItem(nextKey)).toBeNull();
    expect(read()?.sizing).toEqual({ a: width });

    view.rerender(tree('next-drag'));
    fireEvent.mouseMove(document, { clientX: 350, buttons: 1 });
    fireEvent.mouseUp(document, { clientX: 350 });
    flush();
    expect(localStorage.getItem(nextKey)).toBeNull();
    expect(read()?.sizing).toEqual({ a: width });
  });

  it('continues group resize across first-width remount and releases capture on up', async () => {
    const capture = observePointerCapture();
    render(<WidthlessGroup />);
    await screen.findByRole('button', { name: 'ready' });
    const { child, table, initialWidth } = startTouchGroupResize(capture);
    child.releasePointerCapture(dragPointerId);
    // A disconnected capture target's loss is delivered to its document.
    fireEvent.lostPointerCapture(child.ownerDocument, touchInput(270));
    fireEvent.pointerMove(table, touchInput(290));
    expect(groupWidth()).toBe(initialWidth + 40);
    expect(table.hasPointerCapture(dragPointerId)).toBe(true);
    fireEvent.pointerUp(table, touchInput(290));
    expect(table.hasPointerCapture(dragPointerId)).toBe(false);
  });

  it('ends group resize and releases capture when the replacement separator disappears', async () => {
    const capture = observePointerCapture();
    const view = render(<WidthlessGroup />);
    await screen.findByRole('button', { name: 'ready' });
    const { table, initialWidth } = startTouchGroupResize(capture);
    const replacement = groupHandle();
    view.rerender(<WidthlessGroup hide />);
    expect(replacement.isConnected).toBe(false);
    expect(screen.queryByRole('separator')).toBeNull();
    fireEvent.pointerMove(table, touchInput(310));
    flush();
    expect(read().groups.items).toEqual([expect.objectContaining({ id: 'G', width: initialWidth + 20 })]);
    expect(table.hasPointerCapture(dragPointerId)).toBe(false);
    // The stable table must have owned capture before removal.
    expect(table.releasePointerCapture).toHaveBeenCalledWith(dragPointerId);
  });

  it('ends group resize on loss from the stable capture owner', async () => {
    const capture = observePointerCapture();
    render(<WidthlessGroup />);
    await screen.findByRole('button', { name: 'ready' });
    const { table, initialWidth } = startTouchGroupResize(capture);
    expect(table.hasPointerCapture(dragPointerId)).toBe(true);
    table.releasePointerCapture(dragPointerId);
    fireEvent.lostPointerCapture(table, touchInput(270));
    fireEvent.pointerMove(table, touchInput(310));
    expect(groupWidth()).toBe(initialWidth + 20);
  });

  it('continues group pan through the child-to-table capture handoff and snaps on up', async () => {
    const capture = observePointerCapture();
    const f = fixture();
    render(f.tree());
    await ready(f);
    const target = clip().querySelector<HTMLElement>('[data-column=b]')!;
    const table = screen.getByRole('table');
    capture.install(target);
    capture.install(table);
    target.setPointerCapture(dragPointerId);
    fireEvent.pointerDown(target, touchInput(250));
    fireEvent.pointerMove(target, touchInput(230));
    expect(table.hasPointerCapture(dragPointerId)).toBe(true);
    expect(target.hasPointerCapture(dragPointerId)).toBe(false);
    fireEvent.lostPointerCapture(target, touchInput(230));
    expect(table).toHaveAttribute('data-column-group-panning', 'true');
    fireEvent.pointerMove(table, touchInput(70));
    fireEvent.pointerUp(table, touchInput(70));
    expect(table).not.toHaveAttribute('data-column-group-panning');
    expect(table.hasPointerCapture(dragPointerId)).toBe(false);
    expect(clip()).toHaveAttribute('data-pan-left', 'true');
    expect(clip()).toHaveAttribute('data-pan-right', 'false');
  });

  it('releases implicit child capture when an armed group pan blurs', async () => {
    const capture = observePointerCapture();
    const f = fixture();
    render(f.tree());
    await ready(f);
    const target = clip().querySelector<HTMLElement>('[data-column=b]')!;
    capture.install(target);
    target.setPointerCapture(dragPointerId);
    fireEvent.pointerDown(target, touchInput(250));
    fireEvent.blur(window);
    expect(target.hasPointerCapture(dragPointerId)).toBe(false);
    fireEvent.pointerMove(document, touchInput(70));
    expect(screen.getByRole('table')).not.toHaveAttribute('data-column-group-panning');
  });

  it('keeps leaf resize through a foreign pointer cancel and ends on its own pointer cancel', async () => {
    observePointerCapture();
    const f = fixture();
    render(f.tree());
    await ready(f);
    const handle = columnHandle();
    const width = colWidth() + 20;
    const mouseInput = { ...pointer(250), pointerId: dragPointerId, pointerType: 'mouse', isPrimary: true };
    fireEvent.pointerDown(handle, mouseInput);
    fireEvent.mouseDown(handle, mouseInput);
    fireEvent.pointerCancel(document, touchInput(250, otherPointerId));
    fireEvent.pointerMove(document, { clientX: 270, buttons: 1, pointerId: mouseInput.pointerId });
    expect(colWidth()).toBe(width);
    fireEvent.pointerCancel(handle, mouseInput);
    fireEvent.pointerMove(document, { clientX: 350, buttons: 1, pointerId: mouseInput.pointerId });
    expect(colWidth()).toBe(width);
  });

  it('ignores foreign pen and compatibility mouse events during leaf resize', async () => {
    vi.stubGlobal('PointerEvent', TestPointerEvent);
    const f = fixture();
    render(f.tree());
    await ready(f);
    const handle = columnHandle();
    const divider = handle.firstElementChild;
    const width = colWidth();
    const mouseInput = { ...pointer(250), pointerId: 1, pointerType: 'mouse', isPrimary: true };
    const penInput = { ...pointer(290), pointerId: 2, pointerType: 'pen', isPrimary: true };
    fireEvent.pointerDown(handle, { ...mouseInput, buttons: 1 });
    fireEvent.mouseDown(handle, { ...mouseInput, buttons: 1 });
    expect(divider).toHaveClass('bg-accent-primary');

    fireEvent.pointerMove(document, { ...penInput, buttons: 1 });
    fireEvent.mouseMove(document, { clientX: 290, buttons: 1 });
    expect(colWidth()).toBe(width);
    fireEvent.pointerUp(document, { ...penInput, clientX: 300 });
    fireEvent.mouseUp(document, { clientX: 300 });
    expect(colWidth()).toBe(width);
    expect(divider).toHaveClass('bg-accent-primary');

    fireEvent.pointerMove(document, { ...mouseInput, clientX: 270, buttons: 1 });
    expect(colWidth()).toBe(width + 20);
    fireEvent.pointerUp(document, { ...mouseInput, clientX: 280 });
    expect(colWidth()).toBe(width + 30);
    expect(divider).not.toHaveClass('bg-accent-primary');
    fireEvent.pointerMove(document, { ...mouseInput, clientX: 350 });
    expect(colWidth()).toBe(width + 30);
  });

  it('ends leaf resize when the primary button is released while the secondary stays held', async () => {
    vi.stubGlobal('PointerEvent', TestPointerEvent);
    const f = fixture();
    render(f.tree());
    await ready(f);
    const handle = columnHandle();
    const divider = handle.firstElementChild;
    const width = colWidth();
    const mouse = { pointerId: 1, pointerType: 'mouse', isPrimary: true };
    fireEvent.pointerDown(handle, { ...mouse, clientX: 250, button: 0, buttons: 1 });
    fireEvent.mouseDown(handle, { clientX: 250, button: 0, buttons: 1 });
    expect(divider).toHaveClass('bg-accent-primary');

    fireEvent.pointerMove(document, { ...mouse, clientX: 270, button: 2, buttons: 3 });
    expect(colWidth()).toBe(width + 20);
    expect(divider).toHaveClass('bg-accent-primary');

    fireEvent.pointerMove(document, { ...mouse, clientX: 280, button: 0, buttons: 2 });
    expect(colWidth()).toBe(width + 30);
    expect(divider).not.toHaveClass('bg-accent-primary');

    fireEvent.pointerMove(document, { ...mouse, clientX: 350, button: -1, buttons: 2 });
    expect(colWidth()).toBe(width + 30);
    fireEvent.pointerUp(document, { ...mouse, clientX: 360, button: 2, buttons: 0 });
    expect(colWidth()).toBe(width + 30);
  });

  it('keeps leaf resize through a foreign touch cancel and ends on the starting touch cancel', async () => {
    const f = fixture();
    render(f.tree());
    await ready(f);
    const handle = columnHandle();
    const width = colWidth() + 20;
    const touch = { identifier: 7, target: handle, clientX: 250 };
    const other = { identifier: 9, target: handle, clientX: 350 };
    fireEvent.touchStart(handle, { touches: [touch], changedTouches: [touch] });
    fireEvent.touchCancel(document, { touches: [touch], changedTouches: [other] });
    fireEvent.touchMove(document, { touches: [other, { ...touch, clientX: 270 }] });
    expect(colWidth()).toBe(width);
    fireEvent.touchCancel(document, { touches: [other], changedTouches: [touch] });
    fireEvent.touchMove(document, { touches: [{ ...touch, clientX: 350 }] });
    expect(colWidth()).toBe(width);
  });

  it('releases implicit leaf touch capture on blur and ignores later moves', async () => {
    const capture = observePointerCapture();
    const f = fixture();
    render(f.tree());
    await ready(f);
    const child = columnHandle().firstElementChild as HTMLElement;
    const width = colWidth() + 20;
    const touch = { identifier: 7, target: child, clientX: 250 };
    capture.install(child);
    child.setPointerCapture(dragPointerId);
    fireEvent.pointerDown(child, touchInput(250));
    fireEvent.touchStart(child, { touches: [touch], changedTouches: [touch] });
    fireEvent.touchMove(document, { touches: [{ ...touch, clientX: 270 }] });
    expect(colWidth()).toBe(width);
    fireEvent.blur(window);
    expect(child.hasPointerCapture(dragPointerId)).toBe(false);
    fireEvent.touchMove(document, { touches: [{ ...touch, clientX: 350 }] });
    expect(colWidth()).toBe(width);
  });
});
