import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nProvider } from '@ap/kernel';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DockLayout, DockLayoutBase } from '../DockLayout';
import { fitFixture, group, installResizeObserver, mountDock, row } from './harness';
import { mockNativeBounds, nativeBody } from './nativeDragHarness';

const observer = installResizeObserver();
beforeEach(() => { observer.resize(900, 600); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
afterAll(observer.restore);

it.each(['touch', 'pen'])('rechecks the current placement policy for a held %s', async pointerType => {
  const { rerender, save, begin, move, release } = await pointerTransfer(pointerType);
  begin();
  move();
  expect(document.querySelector('[data-dock-native-target]')).toBeVisible();
  rerender(false);
  move();
  expect(document.querySelector('[data-dock-native-target]')).not.toBeVisible();
  release();
  expect(save).not.toHaveBeenCalled();
});

it.each(['Escape', 'blur', 'lostpointercapture'])('clears a held tab on %s and ignores its release', async reason => {
  const { save, tab, begin, move, release } = await pointerTransfer('touch');
  begin();
  move();
  expect(document.querySelector('[data-dock-native-target]')).toBeVisible();
  act(() => {
    if (reason === 'Escape') tab.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    else if (reason === 'blur') window.dispatchEvent(new Event('blur'));
    else tab.dispatchEvent(Object.assign(new Event(reason, { bubbles: true }), { pointerId: 7 }));
  });
  expect(document.querySelector('[data-dock-native-target]')).not.toBeVisible();
  release();
  expect(save).not.toHaveBeenCalled();
});

async function pointerTransfer(pointerType: string) {
  const save = vi.fn();
  const layout = row([50, 50], group(['a']), group(['b']));
  const panels = ['a', 'b'].map(id => ({ id, title: `패널 ${id}`, render: () => id }));
  const app = (allowed: boolean) => <I18nProvider><DockLayout label="Layout" layout={layout} panels={panels} onLayoutChange={save}
    minPanelSize={{ width: 20, height: 20 }} separatorLabel={() => 'Divider'} canDropAt={() => allowed} /></I18nProvider>;
  const view = render(app(true));
  const tab = await screen.findByRole('tab', { name: '패널 a' });
  mockNativeBounds();
  const destination = nativeBody('b');
  const original = document.elementFromPoint;
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => destination });
  const dispatch = (type: string, target: EventTarget, x: number) => act(() => {
    target.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 120 }),
      { pointerId: 7, pointerType, isPrimary: true }));
  });
  return {
    save, tab,
    rerender: (allowed: boolean) => view.rerender(app(allowed)),
    begin: () => dispatch('pointerdown', tab, 70),
    move: () => dispatch('pointermove', window, 430),
    release: () => {
      dispatch('pointerup', window, 430);
      Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: original });
    },
  };
}

it('preserves focus and field identity when its panel moves into a different group', async () => {
  const { controls } = mountDock({
    layout: row([50, 50], group(['a']), group(['b'])), ids: ['a', 'b'],
    inner: id => <input aria-label={id} defaultValue="retained" />,
  });
  const field = await screen.findByRole('textbox', { name: 'a' });
  act(() => { field.focus(); });
  fireEvent.change(field, { target: { value: 'edited' } });
  controls.setLayout(group(['b', 'a'], 'a'));
  expect(screen.getByRole('textbox', { name: 'a' })).toBe(field);
  expect(field).toHaveValue('edited');
  expect(field).toHaveFocus();
});

it('connects every tab to its labelled panel, including the hidden tab', async () => {
  mountDock({ layout: group(['a', 'b']), ids: ['a', 'b'] });
  for (const tab of await screen.findAllByRole('tab')) {
    const panel = document.getElementById(tab.getAttribute('aria-controls')!);
    expect(panel).toHaveAttribute('role', 'tabpanel');
    expect(panel).toHaveAttribute('aria-labelledby', tab.id);
    expect(panel?.closest('[data-dock-visible]')).toHaveAttribute('data-dock-visible', tab.getAttribute('aria-selected'));
  }
});

it('raises a pressed float and clamps it to a narrower canvas before release', async () => {
  const edit = vi.fn();
  const panels = ['a', 'b', 'c', 'd'].map(id => ({ id, title: id, render: () => id }));
  const floats = [
    { panelId: 'c', x: 400, y: 100, width: 260, height: 220 },
    { panelId: 'd', x: 450, y: 130, width: 260, height: 220 },
  ];
  const { container } = render(<I18nProvider><DockLayoutBase
    label="Float stacking" separatorLabel={() => 'Divider'} layout={fitFixture(row([50, 50], group(['a']), group(['b'])))}
    panels={panels} floating={{ panels: floats, onDismissPeek: vi.fn() }} onEdit={edit} />
  </I18nProvider>);
  await screen.findAllByRole('tab');
  const canvas = container.querySelector<HTMLElement>('[data-panel-workspace-renderer]')!;
  const first = container.querySelector<HTMLElement>('[data-dock-floating="c"]')!;
  const second = container.querySelector<HTMLElement>('[data-dock-floating="d"]')!;
  expect(first.parentElement).toHaveAttribute('data-dock-floats');
  expect(first.parentElement).not.toContainElement(screen.getByRole('separator'));
  let width = 900;
  vi.spyOn(canvas, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, width, 600));
  vi.spyOn(first, 'getBoundingClientRect').mockReturnValue(new DOMRect(400, 100, 260, 220));
  const input = (type: string, target: EventTarget, x: number, pointerId = 7) => act(() => {
    target.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 120, buttons: type === 'pointerup' ? 0 : 1 }),
      { pointerId, pointerType: 'pen', isPrimary: true }));
  });
  input('pointerdown', screen.getByRole('tab', { name: 'd' }), 500);
  input('pointerup', window, 500);
  input('pointerdown', first.querySelector('[data-dock-float-handle]')!, 410, 8);
  expect(Number(first.style.zIndex)).toBeGreaterThan(Number(second.style.zIndex));
  input('pointermove', window, 450, 8);
  await waitFor(() => expect(first.style.left).toBe('440px'));
  width = 600;
  observer.resize(width);
  await waitFor(() => expect(first.style.left).toBe('340px'));
  input('pointerup', window, 450, 8);
  expect(edit.mock.calls.filter(([value]) => value.kind === 'float')).toEqual([[{
    kind: 'float', panel: { panelId: 'c', x: 340, y: 100, width: 260, height: 220 },
  }]]);
});

it.each([false, true])('scrolls overflowing tabs with wheel chaining (Board = %s)', async board => {
  const tabs = group(['a', 'b', 'c']);
  const panels = tabs.type === 'group' ? tabs.panels.map(id => ({ id, title: id, render: () => id })) : [];
  render(<I18nProvider><div data-board-dock={board ? '' : undefined}><DockLayout
    label="Crowded tabs" layout={tabs} panels={panels} onLayoutChange={vi.fn()} separatorLabel={() => ''} /></div></I18nProvider>);
  const list = await screen.findByRole('tablist');
  Object.defineProperties(list, {
    clientWidth: { value: 120 },
    scrollWidth: { value: 240 },
    scrollLeft: { value: 0, writable: true },
  });
  Object.defineProperties(list.lastElementChild!, {
    offsetLeft: { value: 160 },
    offsetWidth: { value: 80 },
  });
  observer.touch(target => target === list, 120);
  const wheel = (deltaY: number) => {
    const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY });
    fireEvent(list, event);
    return event.defaultPrevented;
  };
  expect(wheel(35)).toBe(true);
  expect(list.scrollLeft).toBe(35);
  list.scrollLeft = 120;
  expect(wheel(35)).toBe(false);
  expect(screen.queryByRole('button', { name: /탭 더 보기|More tabs/ }) !== null).toBe(!board);
});

it('moves from the outer tab into its own body before a nested header and back again', async () => {
  const inner = [{ id: 'inner', title: 'Inner tab', render: () => <button>Inner body</button> }];
  mountDock({
    layout: group(['outer']), ids: ['outer'],
    inner: () => <>
      <button>First in outer body</button>
      <DockLayout label="Inner" layout={group(['inner'])} panels={inner} onLayoutChange={vi.fn()} separatorLabel={() => ''}
        renderGroupActions={() => <button>Inner actions</button>} />
    </>,
  });
  const tab = await screen.findByRole('tab', { name: '패널 outer' });
  await screen.findByRole('tab', { name: 'Inner tab' });
  const first = screen.getByRole('button', { name: 'First in outer body' });
  act(() => { tab.focus(); });
  fireEvent.keyDown(tab, { key: 'Tab' });
  expect(first).toHaveFocus();
  fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
  expect(tab).toHaveFocus();
});

it('moves from a focused panel into its own controls, and past it only when it has none', async () => {
  const panels = [
    { id: 'full', title: 'Full', render: () => <button>In full</button> },
    { id: 'empty', title: 'Empty', render: () => 'No control' },
    { id: 'last', title: 'Last', render: () => 'Last' },
  ];
  render(<I18nProvider><DockLayout label="Layout" layout={row([30, 30, 40], group(['full']), group(['empty']), group(['last']))} panels={panels}
    onLayoutChange={vi.fn()} separatorLabel={() => ''} /></I18nProvider>);
  const inFull = await screen.findByRole('button', { name: 'In full' });
  const full = inFull.closest<HTMLElement>('[data-dock-panel]')!;
  act(() => { full.focus(); });
  fireEvent.keyDown(full, { key: 'Tab' });
  expect(inFull).toHaveFocus();
  act(() => { full.focus(); });
  fireEvent.keyDown(full, { key: 'Tab', shiftKey: true });
  expect(screen.getByRole('tab', { name: 'Full' })).toHaveFocus();
  const empty = screen.getByText('No control').closest<HTMLElement>('[data-dock-panel]')!;
  act(() => { empty.focus(); });
  fireEvent.keyDown(empty, { key: 'Tab' });
  expect(screen.getByRole('tab', { name: 'Last' })).toHaveFocus();
});
