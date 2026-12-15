import { act, cleanup, render, screen, within } from '@testing-library/react';
import { I18nProvider } from '@ap/kernel';
import { getPanelData, LocalSelectionTransfer, PanelTransfer, type DockviewApi, type DockviewWillDropEvent, type GroupDragEvent } from 'dockview-react';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DockLayoutBase } from '../DockLayout';
import { fitFixture, group, groupsOnScreen, installResizeObserver, mountDock, mounts, resetMounts, row } from './harness';

const engines = vi.hoisted(() => [] as DockviewApi[]);
vi.mock('dockview-react', async importOriginal => {
  const actual = await importOriginal<typeof import('dockview-react')>();
  return {
    ...actual,
    DockviewReact: (props: React.ComponentProps<typeof actual.DockviewReact>) => (
      <actual.DockviewReact {...props} onReady={event => { props.onReady(event); engines.push(event.api); }} />
    ),
  };
});

const center = { x: 150, y: 150 };
const preview = '.dv-drop-target-dropzone';

function requireElement(root: ParentNode, selector: string): HTMLElement {
  const element = root.querySelector(selector);
  if (!(element instanceof HTMLElement)) throw new Error(`Missing Dockview element ${selector}`);
  return element;
}

function soleEngine() {
  const [api] = engines;
  if (engines.length !== 1 || !api) throw new Error('Expected one Dockview instance');
  return api;
}

function pointer(type: string, target: EventTarget, x: number, y: number, pointerType = 'touch') {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
  Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: pointerType } });
  act(() => { target.dispatchEvent(event); });
}

type Target = 'content' | 'header_space' | 'edge';

function aimAt(api: DockviewApi, panelId: string, kind: Target = 'content') {
  const group = api.getPanel(panelId)?.group;
  if (!group) throw new Error(`Missing Dockview group for ${panelId}`);
  const target = kind === 'edge' ? group.element.closest('.dv-dockview')?.parentElement
    : requireElement(group.element, kind === 'content' ? '.dv-content-container' : '.dv-void-container');
  if (!(target instanceof HTMLElement)) throw new Error('Missing Dockview root');
  const outline = kind === 'content' ? group.element : target;
  const size = 300;
  Object.defineProperties(outline, {
    offsetWidth: { configurable: true, value: size },
    offsetHeight: { configurable: true, value: size },
  });
  vi.spyOn(outline, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, size, size));
  Object.defineProperties(document, {
    elementsFromPoint: { configurable: true, value: () => [target] },
    elementFromPoint: { configurable: true, value: () => target },
  });
  return target;
}

async function startPointerDrag(handle: HTMLElement) {
  pointer('pointerdown', handle, 350, 10);
  pointer('pointermove', window, 330, 10);
  await Promise.resolve();
}

const observer = installResizeObserver();
const hitTestMethods = ['elementsFromPoint', 'elementFromPoint'];
const originalHitTests = hitTestMethods.map(key => Object.getOwnPropertyDescriptor(document, key));
beforeEach(() => {
  resetMounts();
  if (typeof PointerEvent === 'undefined') vi.stubGlobal('PointerEvent', class extends MouseEvent {});
});
afterEach(async () => {
  pointer('pointercancel', window, center.x, center.y);
  await new Promise(resolve => setTimeout(resolve, 0));
  cleanup();
  hitTestMethods.forEach((key, index) => {
    const original = originalHitTests[index];
    if (original) Object.defineProperty(document, key, original);
    else Reflect.deleteProperty(document, key);
  });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  engines.length = 0;
});
afterAll(() => { observer.restore(); });

it.each([
  { name: 'missing group ID', reused: false },
  { name: 'reused group ID', reused: true },
])('rejects a stale whole-group pointer drag after reconciliation ($name) and accepts the next drag', async ({ reused }) => {
  const remaining = reused ? 'c' : 'd';
  const initial = reused ? row([34, 33, 33], group(['a']), group(['b']), group(['c'])) : row([50, 50], group(['a']), group(['b']));
  const { calls, container, controls } = mountDock({ layout: initial, ids: ['a', 'b', remaining] });
  await screen.findAllByRole('tab');
  const api = soleEngine();
  const original = api.getPanel('b');
  const survivor = api.getPanel('a');
  const replacement = api.getPanel(remaining);
  if (!original || !survivor) throw new Error('Expected both source and target panels');
  const origin = original.group;
  const handle = requireElement(origin.element, '.dv-void-container');
  const start = vi.fn(({ group, nativeEvent }: GroupDragEvent) => ({ group, origin: nativeEvent.target, transfer: getPanelData() }));
  const subscription = api.onWillDragGroup(start);
  const errors: unknown[] = [];
  const onError = (event: ErrorEvent) => { errors.push(event.error); event.preventDefault(); };
  window.addEventListener('error', onError);
  try {
    aimAt(api, 'a');
    await startPointerDrag(handle);
    expect(start).toHaveBeenCalledTimes(1);
    expect(start.mock.results[0]?.value).toEqual({ group: origin, origin: handle, transfer: undefined });
    expect(getPanelData()).toMatchObject({ viewId: api.id, groupId: origin.id, panelId: null });
    pointer('pointermove', window, center.x, center.y);
    expect(container.querySelector(preview)).toBeInTheDocument();

    controls.setLayout(reused ? row([50, 50], group(['a']), group([remaining])) : group(['a']));
    expect(handle.isConnected).toBe(false);
    expect(origin.element.isConnected).toBe(false);
    expect(api.getPanel('b')).toBeUndefined();
    expect(api.getPanel('a')).toBe(survivor);
    const resolved = api.getGroup(origin.id);
    if (reused) {
      expect(resolved).toBe(api.getPanel(remaining)?.group);
      expect(resolved).not.toBe(origin);
      expect(api.getPanel(remaining)).toBe(replacement);
    } else {
      expect(resolved).toBeUndefined();
    }

    aimAt(api, 'a');
    pointer('pointermove', window, center.x, center.y);
    expect.soft(container.querySelector(preview)).toBeNull();
    pointer('pointerup', window, center.x, center.y);
    expect.soft(errors).toEqual([]);
    expect.soft(calls.layout).toEqual([]);
    expect(container.querySelector(preview)).toBeNull();
    expect.soft(groupsOnScreen(container)).toEqual(reused ? [['a'], [remaining]] : [['a']]);
    if (errors.length || calls.layout.length) return;
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(getPanelData()).toBeUndefined();

    if (!reused) controls.setLayout(row([50, 50], group(['a']), group([remaining])));
    const current = api.getPanel(remaining);
    if (!current) throw new Error('Expected the current source panel');
    const focus = within(container).getByRole('tab', { name: '패널 a' });
    act(() => { focus.focus(); });
    aimAt(api, 'a');
    await startPointerDrag(requireElement(current.group.element, '.dv-void-container'));
    pointer('pointermove', window, center.x, center.y);
    expect(container.querySelector(preview)).toBeInTheDocument();
    pointer('pointerup', window, center.x, center.y);
    expect(errors).toEqual([]);
    expect(calls.layout).toEqual([group(['a', remaining], remaining)]);
    expect(groupsOnScreen(container)).toEqual([['a', remaining]]);
    expect(api.getPanel('a')).toBe(survivor);
    expect(api.getPanel(remaining)).toBe(current);
    expect(mounts).toEqual({ a: 1, b: 1, [remaining]: 1 });
    expect(within(container).getByRole('tab', { name: '패널 a' })).toHaveFocus();
    expect(container.querySelector(preview)).toBeNull();
  } finally {
    subscription.dispose();
    window.removeEventListener('error', onError);
  }
});

it.each<Target>(['content', 'header_space', 'edge'])('refuses a release over %s when the whole-group handle disconnects after a valid preview', async kind => {
  const { calls, container } = mountDock({ layout: row([50, 50], group(['a']), group(['b'])), ids: ['a', 'b'] });
  await screen.findAllByRole('tab');
  const api = soleEngine();
  const source = api.getPanel('b')?.group;
  if (!source) throw new Error('Expected a source group');
  const handle = requireElement(source.element, '.dv-void-container');
  const release = vi.fn((event: DockviewWillDropEvent) => ({ kind: event.kind, prevented: event.defaultPrevented }));
  const subscription = api.onWillDrop(release);
  try {
    aimAt(api, 'a', kind);
    const x = kind === 'edge' ? 10 : center.x;
    await startPointerDrag(handle);
    pointer('pointermove', window, x, center.y);
    expect(container.querySelector(preview)).toBeInTheDocument();
    handle.remove();
    expect(api.getGroup(source.id)).toBe(source);

    pointer('pointerup', window, x, center.y);
    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveReturnedWith({ kind: kind === 'header_space' ? 'tab' : kind, prevented: true });
    expect(calls.layout).toEqual([]);
    expect(groupsOnScreen(container)).toEqual([['a'], ['b']]);
    expect(container.querySelector(preview)).toBeNull();
  } finally {
    subscription.dispose();
  }
});

it.each(['group', 'panel'] as const)('accepts a mouse %s transfer through Dockview’s HTML5 backend', async sourceType => {
  const sourceTabs = ['b', 'c'];
  const canDropAt = vi.fn(() => true);
  const { calls, container } = mountDock({ layout: row([50, 50], group(['a']), group(sourceTabs)), props: { canDropAt } });
  await screen.findAllByRole('tab');
  const api = soleEngine();
  const source = api.getPanel('b')?.group;
  if (!source) throw new Error('Expected a source group');
  const whole = sourceType === 'group';
  const handle = whole ? requireElement(source.element, '.dv-void-container')
    : within(source.element).getByRole('tab', { name: '패널 b' });
  const target = aimAt(api, 'a');
  htmlDrag('dragstart', handle);
  await Promise.resolve();
  try {
    expect(getPanelData()).toMatchObject({ viewId: api.id, groupId: source.id, panelId: whole ? null : 'b' });
    htmlDrag('dragover', target);
    expect(container.querySelector(preview)).toBeInTheDocument();
    htmlDrag('drop', target);
    expect(calls.layout).toHaveLength(1);
    expect(groupsOnScreen(container)).toEqual(whole ? [['a', ...sourceTabs]] : [['a', 'b'], ['c']]);
    expect(mounts).toEqual({ a: 1, b: 1, c: 1 });
    expect(container.querySelector(preview)).toBeNull();
    if (whole) expect(canDropAt).not.toHaveBeenCalled();
    else expect(canDropAt).toHaveBeenCalledWith({ panelId: 'b', targetGroupPanelIds: ['a'], position: 'center' });
  } finally {
    htmlDrag('dragend', handle);
  }
});

it('refuses a real whole-group pointer drag over a second Dockview instance', async () => {
  const outer = mountDock({ layout: group(['a']), ids: ['a'] });
  const inner = mountDock({ layout: group(['b']), ids: ['b'] });
  await within(inner.container).findByRole('tab', { name: '패널 b' });
  const target = engines.find(api => api.getPanel('a'));
  const source = engines.find(api => api.getPanel('b'));
  if (!target || !source) throw new Error('Expected separate Dockview instances');
  const handle = requireElement(inner.container, '.dv-void-container');
  aimAt(target, 'a');
  await startPointerDrag(handle);
  expect(getPanelData()).toMatchObject({ viewId: source.id, panelId: null });
  pointer('pointermove', window, center.x, center.y);
  expect(outer.container.querySelector(preview)).toBeNull();
  pointer('pointerup', window, center.x, center.y);
  expect(outer.calls.layout).toEqual([]);
  expect(inner.calls.layout).toEqual([]);
  expect(groupsOnScreen(outer.container)).toEqual([['a']]);
  expect(groupsOnScreen(inner.container)).toEqual([['b']]);
});

it('keeps a tracked whole peek group from previewing or moving back into the dock', async () => {
  const onEdit = vi.fn();
  const panels = ['a', 'b'].map(id => ({ id, title: id, render: () => <div>{id}</div> }));
  const { container } = render(<I18nProvider><DockLayoutBase
    panels={panels} layout={fitFixture(group(['a']))} label="Workspace" separatorLabel={() => 'Split'} onEdit={onEdit}
    floating={{ panels: [{ panelId: 'b', x: 8, y: 48, width: 300, height: 300 }], peekId: 'b', onDismissPeek: vi.fn() }}
  /></I18nProvider>);
  await screen.findAllByRole('tab');
  const api = soleEngine();
  const source = api.getPanel('b')?.group;
  if (!source) throw new Error('Expected a floating peek group');
  const handle = requireElement(source.element, '.dv-void-container');
  const target = aimAt(api, 'a');
  // Dockview uses Shift on a floating tab bar to redock instead of moving the floating window.
  htmlDrag('dragstart', handle, { shiftKey: true });
  await Promise.resolve();
  try {
    expect(getPanelData()).toMatchObject({ viewId: api.id, groupId: source.id, panelId: null });
    htmlDrag('dragover', target);
    expect(container.querySelector(preview)).toBeNull();
    htmlDrag('drop', target);
    expect(onEdit).not.toHaveBeenCalled();
    expect(api.getPanel('b')?.group).toBe(source);
  } finally {
    htmlDrag('dragend', handle);
  }
});

it('refuses a whole-group transfer that has no corresponding group drag start', async () => {
  const { calls, container } = mountDock({ layout: row([50, 50], group(['a']), group(['b'])), ids: ['a', 'b'] });
  await screen.findAllByRole('tab');
  const api = soleEngine();
  const source = api.getPanel('b')?.group;
  if (!source) throw new Error('Expected a source group');
  const content = aimAt(api, 'a');
  const transfer = LocalSelectionTransfer.getInstance<PanelTransfer>();
  transfer.setData([new PanelTransfer(api.id, source.id, null)], PanelTransfer.prototype);
  try {
    htmlDrag('dragover', content);
    expect.soft(container.querySelector(preview)).toBeNull();
    htmlDrag('drop', content);
    expect(calls.layout).toEqual([]);
  } finally {
    transfer.clearData(PanelTransfer.prototype);
  }
});

function htmlDrag(type: string, target: HTMLElement, options: MouseEventInit = {}) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: center.x, clientY: center.y, ...options });
  act(() => { target.dispatchEvent(event); });
}
