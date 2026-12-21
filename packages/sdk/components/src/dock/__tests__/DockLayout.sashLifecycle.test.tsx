import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { flushSync } from 'react-dom';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { DockLayoutBase } from '../DockLayout';
import type { DockEdit, DockPanel, DockRows } from '../dockTypes';
import type { DockNode } from '../schema';
import { RESIZE_END, observeDockPanelGeometry } from '../panelGeometry';
import { PanelWorkspace } from '../../workspace/PanelWorkspace';
import { standaloneWorkspaceKeys } from '../../workspace/state/storage';
import { seedWorkspacePreference } from '../../workspace/__tests__/workspacePreferenceSeed';
import { column, fitFixture, group, installResizeObserver, row, stackFixture } from './harness';

const observer = installResizeObserver();
beforeEach(() => { observer.resize(900, 600); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
afterAll(observer.restore);

const label = () => 'Divider';
const minPanelSize = { width: 20, height: 20 };
const makePanels = (ids: string[]): DockPanel[] => ids.map(id => ({ id, title: id, render: () => <div data-body={id}>{id}</div> }));

function dispatchPointer(
  type: string,
  target: EventTarget,
  x: number,
  y: number,
  { id = 1, button = 0, primary = true, kind = 'mouse' } = {},
) {
  act(() => {
    target.dispatchEvent(Object.assign(new MouseEvent(type, {
      bubbles: true, cancelable: true, button, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: y,
    }), { pointerId: id, isPrimary: primary, pointerType: kind }));
  });
}

function spyCapture(element: HTMLElement) {
  let held = false;
  const set = vi.fn((_id: number) => { held = true; });
  const has = vi.fn((_id: number) => held);
  const release = vi.fn((_id: number) => { held = false; });
  Object.defineProperties(element, {
    setPointerCapture: { configurable: true, value: set },
    hasPointerCapture: { configurable: true, value: has },
    releasePointerCapture: { configurable: true, value: release },
  });
  return { set, has, release, isHeld: () => held };
}

const nextFrame = () => act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); });
const flushTasks = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });

describe('C5 · target resolution after settling the previous drag', () => {
  it('refuses a rapid second press on a split rotated during the first settlement', async () => {
    const edits: DockEdit[] = [];
    const panels = makePanels(['a', 'b']);
    function Host() {
      const [layout, setLayout] = useState<DockNode>(row([50, 50], group(['a']), group(['b'])));
      return <I18nProvider>
        <button type="button" onClick={() => setLayout(column([50, 50], group(['a']), group(['b'])))}>rotate</button>
        <DockLayoutBase label="Split" layout={fitFixture(layout)} panels={panels}
          onEdit={edit => {
            edits.push(edit);
            if (edit.kind === 'resize') {
              setLayout(current => current.type === 'branch'
                ? { ...current, sizes: edit.px }
                : current);
            }
          }}
          separatorLabel={label} minPanelSize={minPanelSize} />
      </I18nProvider>;
    }
    const { container } = render(<Host />);
    await screen.findAllByRole('tab');
    const root = container.querySelector<HTMLElement>('[data-dock-layout]')!;
    const sash = container.querySelector<HTMLElement>('[data-dock-sash-index]')!;
    const rotate = screen.getByRole('button', { name: 'rotate' });
    root.addEventListener(RESIZE_END, () => { flushSync(() => { rotate.click(); }); }, { once: true });

    dispatchPointer('pointerdown', sash, 450, 100);
    dispatchPointer('pointermove', document, 510, 100);
    await nextFrame();
    dispatchPointer('pointerup', window, 510, 100);
    expect(edits).toHaveLength(0);

    dispatchPointer('pointerdown', sash, 510, 100);
    dispatchPointer('pointermove', document, 550, 100);
    await nextFrame();
    dispatchPointer('pointerup', window, 550, 100);
    await flushTasks();

    const rotated = container.querySelector<HTMLElement>('[data-dock-sash-index]')!;
    expect(rotated).toHaveAttribute('aria-orientation', 'horizontal');
    expect(edits.filter(edit => edit.kind === 'resize')).toHaveLength(0);
  });

  it('refuses a rapid second press on a Stack row separator reused after reordering rows A and C', async () => {
    const edits: DockEdit[] = [];
    const panels = makePanels(['a', 'b', 'c']);
    function Host() {
      const [order, setOrder] = useState<'ac' | 'ca'>('ac');
      const [heights, setHeights] = useState([300, 300]);
      const layout = order === 'ac'
        ? stackFixture(column([50, 50], group(['a']), group(['c'])))
        : stackFixture(column([50, 50], group(['c']), group(['a'])));
      return <I18nProvider>
        <button type="button" onClick={() => setOrder('ca')}>reorder</button>
        <DockLayoutBase label="Stack" layout={layout} panels={panels}
          rows={{ heights, minimums: [150, 150], maximum: 700 }}
          onEdit={edit => {
            edits.push(edit);
            if (edit.kind === 'resizeRow') setHeights(edit.heights);
          }}
          separatorLabel={label} minPanelSize={minPanelSize} />
      </I18nProvider>;
    }
    const { container } = render(<Host />);
    await screen.findAllByRole('tab');
    const root = container.querySelector<HTMLElement>('[data-dock-layout]')!;
    const rowSash = container.querySelector<HTMLElement>('[data-dock-row-separator="0"]')!;
    const reorder = screen.getByRole('button', { name: 'reorder' });
    root.addEventListener(RESIZE_END, () => { flushSync(() => { reorder.click(); }); }, { once: true });

    dispatchPointer('pointerdown', rowSash, 100, 300);
    dispatchPointer('pointermove', rowSash, 100, 340);
    await nextFrame();
    dispatchPointer('pointerup', window, 100, 340);
    expect(edits).toHaveLength(0);

    dispatchPointer('pointerdown', rowSash, 100, 340);
    expect(container.querySelector('[data-dock-row-separator="0"]')).toBe(rowSash);
    dispatchPointer('pointermove', rowSash, 100, 390);
    await nextFrame();
    dispatchPointer('pointerup', window, 100, 390);
    await flushTasks();

    expect(edits.filter(edit => edit.kind === 'resizeRow')).toHaveLength(0);
  });

  it('refuses a rapid second press on a split whose generation changed, and permits an unchanged split', async () => {
    const edits: DockEdit[] = [];
    const panels = makePanels(['a', 'b']);
    function Host() {
      const [layout, setLayout] = useState<DockNode>(row([50, 50], group(['a']), group(['b'])));
      return <I18nProvider>
        <DockLayoutBase label="Split" layout={fitFixture(layout)} panels={panels}
          onEdit={edit => {
            edits.push(edit);
            if (edit.kind === 'resize' && layout.type === 'branch') {
              setLayout({ ...layout, sizes: edit.px });
            }
          }}
          separatorLabel={label} minPanelSize={minPanelSize} />
      </I18nProvider>;
    }
    const { container } = render(<Host />);
    await screen.findAllByRole('tab');
    const sash = container.querySelector<HTMLElement>('[data-dock-sash-index]')!;

    // First drag changes nothing -> rapid second press is permitted.
    dispatchPointer('pointerdown', sash, 450, 100);
    dispatchPointer('pointerup', window, 450, 100);
    dispatchPointer('pointerdown', sash, 450, 100);
    dispatchPointer('pointermove', document, 510, 100);
    await nextFrame();
    dispatchPointer('pointerup', window, 510, 100);
    expect(edits).toHaveLength(0);

    // Second drag changed sizes -> rapid third press sees a new generation and is refused.
    dispatchPointer('pointerdown', sash, 510, 100);
    expect(edits).toHaveLength(1);
    dispatchPointer('pointermove', document, 570, 100);
    await nextFrame();
    dispatchPointer('pointerup', window, 570, 100);
    await flushTasks();
    expect(edits).toHaveLength(1);
  });

  it('allows two consecutive Stack row drags on the same boundary using successive committed heights', async () => {
    const edits: DockEdit[] = [];
    const panels = makePanels(['a', 'b']);
    function Host() {
      const [heights, setHeights] = useState([300, 300]);
      return <I18nProvider>
        <DockLayoutBase label="Stack" layout={stackFixture(column([50, 50], group(['a']), group(['b'])))}
          panels={panels} rows={{ heights, minimums: [150, 150], maximum: 700 }}
          onEdit={edit => {
            edits.push(edit);
            if (edit.kind === 'resizeRow') setHeights(edit.heights);
          }}
          separatorLabel={label} minPanelSize={minPanelSize} />
      </I18nProvider>;
    }
    const { container } = render(<Host />);
    await screen.findAllByRole('tab');
    const rowSash = container.querySelector<HTMLElement>('[data-dock-row-separator="0"]')!;

    dispatchPointer('pointerdown', rowSash, 100, 300);
    dispatchPointer('pointermove', rowSash, 100, 360);
    await nextFrame();
    dispatchPointer('pointerup', window, 100, 360);
    expect(edits).toHaveLength(0);

    // Second press settles first (360) and starts from 360.
    dispatchPointer('pointerdown', rowSash, 100, 360);
    expect(edits).toHaveLength(1);
    expect(edits[0]).toEqual({ kind: 'resizeRow', index: 0, heights: [360, 300] });
    dispatchPointer('pointermove', rowSash, 100, 390);
    await nextFrame();
    dispatchPointer('pointerup', window, 100, 390);
    await waitFor(() => expect(edits).toHaveLength(2));
    expect(edits[1]).toEqual({ kind: 'resizeRow', index: 0, heights: [390, 300] });
  });
});

describe('C6 · measure and freeze visible bodies after Stack focus', () => {
  it('freezes tab B when focusing the row separator synchronously selects B in the same row', async () => {
    const panels = makePanels(['a', 'b', 'c']);
    function Host() {
      const [active, setActive] = useState('a');
      const layout = stackFixture(column([50, 50], group(['a', 'b'], active), group(['c'])));
      return <I18nProvider>
        <button type="button" onClick={() => setActive('b')}>select-b</button>
        <DockLayoutBase label="Stack" layout={layout} panels={panels}
          rows={{ heights: [300, 300], minimums: [150, 150], maximum: 700 }}
          onEdit={edit => { if (edit.kind === 'activate') setActive(edit.panelId); }}
          separatorLabel={label} minPanelSize={minPanelSize} />
      </I18nProvider>;
    }
    const { container } = render(<Host />);
    await screen.findAllByRole('tab');
    const rowSash = container.querySelector<HTMLElement>('[data-dock-row-separator="0"]')!;
    const selectB = screen.getByRole('button', { name: 'select-b' });
    rowSash.addEventListener('focus', () => { flushSync(() => { selectB.click(); }); }, { once: true });

    dispatchPointer('pointerdown', rowSash, 100, 300);
    expect(rowSash).toHaveFocus();
    const panelA = container.querySelector<HTMLElement>('[data-dock-panel="a"]')!;
    const panelB = container.querySelector<HTMLElement>('[data-dock-panel="b"]')!;
    expect(panelB).toHaveAttribute('data-dock-visible', 'true');
    expect(panelB).toHaveAttribute('data-dock-frozen');
    expect(panelA).not.toHaveAttribute('data-dock-frozen');
  });

  it('invalidates a held Stack row drag if a later commit changes the frozen body set', async () => {
    const edit = vi.fn();
    const panels = makePanels(['a', 'b', 'c']);
    function Host() {
      const [active, setActive] = useState('a');
      const layout = stackFixture(column([50, 50], group(['a', 'b'], active), group(['c'])));
      return <I18nProvider>
        <button type="button" onClick={() => setActive('b')}>select-b</button>
        <DockLayoutBase label="Stack" layout={layout} panels={panels}
          rows={{ heights: [300, 300], minimums: [150, 150], maximum: 700 }}
          onEdit={edit} separatorLabel={label} minPanelSize={minPanelSize} />
      </I18nProvider>;
    }
    const { container } = render(<Host />);
    await screen.findAllByRole('tab');
    const rowSash = container.querySelector<HTMLElement>('[data-dock-row-separator="0"]')!;
    dispatchPointer('pointerdown', rowSash, 100, 300);
    dispatchPointer('pointermove', rowSash, 100, 350);
    await nextFrame();
    expect(rowSash).toHaveAttribute('aria-valuenow', '350');
    fireEvent.click(screen.getByRole('button', { name: 'select-b' }));
    expect(rowSash).toHaveAttribute('aria-valuenow', '300');
    dispatchPointer('pointerup', rowSash, 100, 350);
    await flushTasks();
    expect(edit).not.toHaveBeenCalled();
  });

  it.each(['remove', 'unmount'] as const)('refuses without capture or freeze when focus triggers %s', async action => {
    const edit = vi.fn();
    const panels = makePanels(['a', 'b']);
    const view = render(<I18nProvider>
      <DockLayoutBase label="Stack" layout={stackFixture(column([50, 50], group(['a']), group(['b'])))}
        panels={panels} rows={{ heights: [300, 300], minimums: [150, 150], maximum: 700 }}
        onEdit={edit} separatorLabel={label} minPanelSize={minPanelSize} />
    </I18nProvider>);
    await screen.findAllByRole('tab');
    const root = view.container.querySelector<HTMLElement>('[data-dock-layout]')!;
    const rowSash = view.container.querySelector<HTMLElement>('[data-dock-row-separator="0"]')!;
    const capture = spyCapture(rowSash);
    let ended = 0;
    root.addEventListener(RESIZE_END, () => { ended += 1; });
    rowSash.addEventListener('focus', () => {
      if (action === 'remove') rowSash.remove();
      else view.unmount();
    }, { once: true });

    dispatchPointer('pointerdown', rowSash, 100, 300);
    expect(capture.set).not.toHaveBeenCalled();
    expect(root).not.toHaveAttribute('data-dock-resizing');
    expect(document.querySelector('[data-dock-frozen]')).toBeNull();
    expect(ended).toBe(0);
    dispatchPointer('pointermove', window, 100, 360);
    dispatchPointer('pointerup', window, 100, 360);
    await flushTasks();
    expect(edit).not.toHaveBeenCalled();
  });
});

describe('C7 · revocation during resize-end notification', () => {
  it('invokes zero edits when resize-end synchronously unmounts a Stack dock', async () => {
    const edit = vi.fn();
    const panels = makePanels(['a', 'b']);
    const view = render(<I18nProvider>
      <DockLayoutBase label="Stack" layout={stackFixture(column([50, 50], group(['a']), group(['b'])))}
        panels={panels} rows={{ heights: [300, 300], minimums: [150, 150], maximum: 700 }}
        onEdit={edit} separatorLabel={label} minPanelSize={minPanelSize} />
    </I18nProvider>);
    await screen.findAllByRole('tab');
    const root = view.container.querySelector<HTMLElement>('[data-dock-layout]')!;
    const rowSash = view.container.querySelector<HTMLElement>('[data-dock-row-separator="0"]')!;
    let notified = 0;
    root.addEventListener(RESIZE_END, () => { notified += 1; view.unmount(); });

    dispatchPointer('pointerdown', rowSash, 100, 300);
    dispatchPointer('pointermove', rowSash, 100, 360);
    await nextFrame();
    dispatchPointer('pointerup', window, 100, 360);
    await flushTasks();

    expect(notified).toBe(1);
    expect(edit).not.toHaveBeenCalled();
  });

  it('invokes zero edits when resize-end synchronously unmounts a Fit dock', async () => {
    const edit = vi.fn();
    const panels = makePanels(['a', 'b']);
    const view = render(<I18nProvider>
      <DockLayoutBase label="Split" layout={fitFixture(row([50, 50], group(['a']), group(['b'])))}
        panels={panels} onEdit={edit} separatorLabel={label} minPanelSize={minPanelSize} />
    </I18nProvider>);
    await screen.findAllByRole('tab');
    const root = view.container.querySelector<HTMLElement>('[data-dock-layout]')!;
    const sash = view.container.querySelector<HTMLElement>('[data-dock-sash-index]')!;
    let notified = 0;
    root.addEventListener(RESIZE_END, () => { notified += 1; view.unmount(); });

    dispatchPointer('pointerdown', sash, 450, 100);
    dispatchPointer('pointermove', document, 510, 100);
    await nextFrame();
    dispatchPointer('pointerup', window, 510, 100);
    await flushTasks();

    expect(notified).toBe(1);
    expect(edit).not.toHaveBeenCalled();
  });

  it('invokes zero edits when resize-end detaches the source or issues an ordinary batched setState', async () => {
    const edits: DockEdit[] = [];
    const panels = makePanels(['a', 'b']);
    function Host() {
      const [heights, setHeights] = useState([300, 300]);
      return <I18nProvider>
        <button type="button" onClick={() => setHeights([500, 300])}>reset</button>
        <DockLayoutBase label="Stack" layout={stackFixture(column([50, 50], group(['a']), group(['b'])))}
          panels={panels} rows={{ heights, minimums: [150, 150], maximum: 700 }}
          onEdit={edit => { edits.push(edit); }} separatorLabel={label} minPanelSize={minPanelSize} />
      </I18nProvider>;
    }
    const { container } = render(<Host />);
    await screen.findAllByRole('tab');
    const root = container.querySelector<HTMLElement>('[data-dock-layout]')!;
    const rowSash = container.querySelector<HTMLElement>('[data-dock-row-separator="0"]')!;
    const reset = screen.getByRole('button', { name: 'reset' });
    let notified = 0;
    root.addEventListener(RESIZE_END, () => { notified += 1; reset.click(); }, { once: true });

    dispatchPointer('pointerdown', rowSash, 100, 300);
    dispatchPointer('pointermove', rowSash, 100, 360);
    await nextFrame();
    dispatchPointer('pointerup', window, 100, 360);
    await flushTasks();

    expect(notified).toBe(1);
    expect(edits).toHaveLength(0);
    expect(rowSash).toHaveAttribute('aria-valuenow', '500');

    // Second check: detach source during resize-end.
    root.addEventListener(RESIZE_END, () => { rowSash.remove(); }, { once: true });
    dispatchPointer('pointerdown', rowSash, 100, 500);
    dispatchPointer('pointermove', rowSash, 100, 560);
    await nextFrame();
    dispatchPointer('pointerup', window, 100, 560);
    await flushTasks();
    expect(edits).toHaveLength(0);
  });
});

describe('Pending dispatch barrier, batched updates, invalidation and viewport cap', () => {
  it('refuses a nested press during pointerup dispatch and honors a later batched Scope change', async () => {
    const edits: DockEdit[] = [];
    const panels = makePanels(['a', 'b']);
    function Host() {
      const [scope, setScope] = useState('A');
      return <I18nProvider>
        <button type="button" onClick={() => setScope('B')}>switch</button>
        <DockLayoutBase label="Stack" layout={stackFixture(column([50, 50], group(['a']), group(['b'])))}
          panels={panels} rows={{ heights: [300, 300], minimums: [150, 150], maximum: 700 }}
          layoutScope={scope} onEdit={edit => { edits.push(edit); }}
          separatorLabel={label} minPanelSize={minPanelSize} />
      </I18nProvider>;
    }
    const { container } = render(<Host />);
    await screen.findAllByRole('tab');
    const rowSash = container.querySelector<HTMLElement>('[data-dock-row-separator="0"]')!;
    const root = container.querySelector<HTMLElement>('[data-dock-layout]')!;
    const switchBtn = screen.getByRole('button', { name: 'switch' });
    let nestedAttempted = false;
    let dispatchingUp = false;
    let settledDuringDispatch = false;
    root.addEventListener(RESIZE_END, () => {
      if (dispatchingUp) settledDuringDispatch = true;
    });
    rowSash.addEventListener('pointerup', () => {
      nestedAttempted = true;
      rowSash.dispatchEvent(Object.assign(new MouseEvent('pointerdown', {
        bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: 100, clientY: 360,
      }), { pointerId: 2, isPrimary: true, pointerType: 'mouse' }));
    }, { once: true });
    window.addEventListener('pointerup', () => {
      dispatchingUp = false;
      switchBtn.click();
    }, { once: true });

    dispatchPointer('pointerdown', rowSash, 100, 300);
    dispatchPointer('pointermove', rowSash, 100, 360);
    await nextFrame();
    dispatchingUp = true;
    dispatchPointer('pointerup', rowSash, 100, 360);
    expect(nestedAttempted).toBe(true);
    expect(settledDuringDispatch).toBe(false);
    await flushTasks();
    expect(edits).toHaveLength(0);
    expect(root).not.toHaveAttribute('data-dock-resizing');
  });

  it('refuses a rapid second press when a row separator is detached and replaced during settlement', async () => {
    const edits: DockEdit[] = [];
    const panels = makePanels(['a', 'b', 'c']);
    function Host() {
      const [second, setSecond] = useState<'b' | 'c'>('b');
      const [heights, setHeights] = useState([300, 300]);
      const layout = stackFixture(column([50, 50], group(['a']), group([second])));
      return <I18nProvider>
        <button type="button" onClick={() => setSecond('c')}>replace</button>
        <DockLayoutBase label="Stack" layout={layout} panels={panels}
          rows={{ heights, minimums: [150, 150], maximum: 700 }}
          onEdit={edit => {
            edits.push(edit);
            if (edit.kind === 'resizeRow') setHeights(edit.heights);
          }}
          separatorLabel={label} minPanelSize={minPanelSize} />
      </I18nProvider>;
    }
    const { container } = render(<Host />);
    await screen.findAllByRole('tab');
    const root = container.querySelector<HTMLElement>('[data-dock-layout]')!;
    const rowSash = container.querySelector<HTMLElement>('[data-dock-row-separator="0"]')!;
    const replace = screen.getByRole('button', { name: 'replace' });
    root.addEventListener(RESIZE_END, () => { flushSync(() => { replace.click(); }); }, { once: true });

    dispatchPointer('pointerdown', rowSash, 100, 300);
    dispatchPointer('pointermove', rowSash, 100, 350);
    await nextFrame();
    dispatchPointer('pointerup', window, 100, 350);
    dispatchPointer('pointerdown', rowSash, 100, 350);
    dispatchPointer('pointermove', rowSash, 100, 410);
    await nextFrame();
    dispatchPointer('pointerup', window, 100, 410);
    await flushTasks();

    expect(edits.filter(edit => edit.kind === 'resizeRow')).toHaveLength(0);
  });

  it('keeps another dock independent when resize-end starts a gesture there and revokes the first', async () => {
    const firstEdits: DockEdit[] = [];
    const secondEdits: DockEdit[] = [];
    const panels = makePanels(['a', 'b']);
    function Host() {
      const [scope, setScope] = useState('A');
      return <I18nProvider>
        <button type="button" onClick={() => setScope('B')}>switch</button>
        <div data-first>
          <DockLayoutBase label="First" layout={stackFixture(column([50, 50], group(['a']), group(['b'])))}
            panels={panels} rows={{ heights: [300, 300], minimums: [150, 150], maximum: 700 }}
            layoutScope={scope} onEdit={edit => { firstEdits.push(edit); }}
            separatorLabel={label} minPanelSize={minPanelSize} />
        </div>
        <div data-second>
          <DockLayoutBase label="Second" layout={stackFixture(column([50, 50], group(['a']), group(['b'])))}
            panels={panels} rows={{ heights: [300, 300], minimums: [150, 150], maximum: 700 }}
            layoutScope="independent" onEdit={edit => { secondEdits.push(edit); }}
            separatorLabel={label} minPanelSize={minPanelSize} />
        </div>
      </I18nProvider>;
    }
    const { container } = render(<Host />);
    await screen.findAllByRole('tab');
    const firstRoot = container.querySelector<HTMLElement>('[data-first] [data-dock-layout]')!;
    const firstSash = container.querySelector<HTMLElement>('[data-first] [data-dock-row-separator="0"]')!;
    const secondRoot = container.querySelector<HTMLElement>('[data-second] [data-dock-layout]')!;
    const secondSash = container.querySelector<HTMLElement>('[data-second] [data-dock-row-separator="0"]')!;
    const switchBtn = screen.getByRole('button', { name: 'switch' });
    firstRoot.addEventListener(RESIZE_END, () => {
      secondSash.dispatchEvent(Object.assign(new MouseEvent('pointerdown', {
        bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: 100, clientY: 300,
      }), { pointerId: 2, isPrimary: true, pointerType: 'mouse' }));
      flushSync(() => { switchBtn.click(); });
    }, { once: true });

    dispatchPointer('pointerdown', firstSash, 100, 300);
    dispatchPointer('pointermove', firstSash, 100, 360);
    await nextFrame();
    dispatchPointer('pointerup', window, 100, 360);
    // Let the deferred settlement task run so firstRoot dispatches RESIZE_END.
    await waitFor(() => expect(secondRoot).toHaveAttribute('data-dock-resizing'));
    dispatchPointer('pointermove', secondSash, 100, 350, { id: 2 });
    await nextFrame();
    dispatchPointer('pointerup', window, 100, 350, { id: 2 });
    await flushTasks();

    expect(firstEdits).toHaveLength(0);
    expect(secondEdits).toEqual([{ kind: 'resizeRow', index: 0, heights: [350, 300] }]);
  });

  it('settles split pointercancel and contextmenu once, and ignores duplicate end or remount after revoke', async () => {
    for (const endType of ['pointercancel', 'contextmenu'] as const) {
      const edits: DockEdit[] = [];
      const panels = makePanels(['a', 'b']);
      const { container, unmount } = render(<I18nProvider>
        <DockLayoutBase label="Split" layout={fitFixture(row([50, 50], group(['a']), group(['b'])))}
          panels={panels} onEdit={edit => { edits.push(edit); }} separatorLabel={label} minPanelSize={minPanelSize} />
      </I18nProvider>);
      await screen.findAllByRole('tab');
      const sash = container.querySelector<HTMLElement>('[data-dock-sash-index]')!;
      dispatchPointer('pointerdown', sash, 450, 100);
      dispatchPointer('pointermove', document, 510, 100);
      await nextFrame();
      act(() => {
        window.dispatchEvent(Object.assign(new Event(endType, { bubbles: true, cancelable: true }), { pointerId: 1 }));
        window.dispatchEvent(Object.assign(new Event('pointerup', { bubbles: true, cancelable: true }), { pointerId: 1 }));
      });
      await flushTasks();
      expect(edits, `endType=${endType}`).toHaveLength(1);
      expect(edits[0]).toMatchObject({ kind: 'resize', px: [510, 390] });
      unmount();
    }
  });

  it('refuses a stale record when resize-end remounts the dock with identical inputs', async () => {
    const edits: DockEdit[] = [];
    const panels = makePanels(['a', 'b']);
    const layout = stackFixture(column([50, 50], group(['a']), group(['b'])));
    const rows: DockRows = { heights: [300, 300], minimums: [150, 150], maximum: 700 };
    function Host() {
      const [instance, setInstance] = useState(1);
      return <I18nProvider>
        <button type="button" onClick={() => setInstance(n => n + 1)}>remount</button>
        <DockLayoutBase key={instance} label="Stack" layout={layout} panels={panels}
          rows={rows} onEdit={edit => { edits.push(edit); }} separatorLabel={label} minPanelSize={minPanelSize} />
      </I18nProvider>;
    }
    const { container } = render(<Host />);
    await screen.findAllByRole('tab');
    const root = container.querySelector<HTMLElement>('[data-dock-layout]')!;
    const rowSash = container.querySelector<HTMLElement>('[data-dock-row-separator="0"]')!;
    const remount = screen.getByRole('button', { name: 'remount' });
    let notified = 0;
    root.addEventListener(RESIZE_END, () => { notified += 1; flushSync(() => { remount.click(); }); }, { once: true });

    dispatchPointer('pointerdown', rowSash, 100, 300);
    dispatchPointer('pointermove', rowSash, 100, 360);
    await nextFrame();
    dispatchPointer('pointerup', window, 100, 360);
    await flushTasks();
    expect(notified).toBe(1);
    expect(edits).toHaveLength(0);
  });

  it('does not call resize-end twice when resize-end invokes a competing ArrowDown', async () => {
    const edits: DockEdit[] = [];
    const panels = makePanels(['a', 'b']);
    function Host() {
      const [heights, setHeights] = useState([300, 300]);
      return <I18nProvider>
        <DockLayoutBase label="Stack" layout={stackFixture(column([50, 50], group(['a']), group(['b'])))}
          panels={panels} rows={{ heights, minimums: [150, 150], maximum: 700 }}
          onEdit={edit => {
            edits.push(edit);
            if (edit.kind === 'resizeRow') setHeights(edit.heights);
          }}
          separatorLabel={label} minPanelSize={minPanelSize} />
      </I18nProvider>;
    }
    const { container } = render(<Host />);
    await screen.findAllByRole('tab');
    const root = container.querySelector<HTMLElement>('[data-dock-layout]')!;
    const rowSash = container.querySelector<HTMLElement>('[data-dock-row-separator="0"]')!;
    let notified = 0;
    root.addEventListener(RESIZE_END, () => {
      notified += 1;
      fireEvent.keyDown(rowSash, { key: 'ArrowDown' });
    }, { once: true });

    dispatchPointer('pointerdown', rowSash, 100, 300);
    dispatchPointer('pointermove', rowSash, 100, 360);
    await nextFrame();
    dispatchPointer('pointerup', window, 100, 360);
    await flushTasks();

    expect(notified).toBe(1);
    expect(edits).toEqual([{ kind: 'resizeRow', index: 0, heights: [324, 300] }]);
    expect(rowSash).toHaveAttribute('aria-valuenow', '324');
  });

  it('refuses a press without capture or freeze when focus replaces the same DOM node descriptor', async () => {
    const edits: DockEdit[] = [];
    const panels = makePanels(['a', 'b', 'c']);
    function Host() {
      const [order, setOrder] = useState<'ab' | 'ba'>('ab');
      const layout = order === 'ab'
        ? stackFixture(column([50, 50], group(['a']), group(['b'])))
        : stackFixture(column([50, 50], group(['b']), group(['a'])));
      return <I18nProvider>
        <button type="button" onClick={() => setOrder('ba')}>swap</button>
        <DockLayoutBase label="Stack" layout={layout} panels={panels}
          rows={{ heights: [300, 300], minimums: [150, 150], maximum: 700 }}
          onEdit={edit => { edits.push(edit); }} separatorLabel={label} minPanelSize={minPanelSize} />
      </I18nProvider>;
    }
    const { container } = render(<Host />);
    await screen.findAllByRole('tab');
    const root = container.querySelector<HTMLElement>('[data-dock-layout]')!;
    const rowSash = container.querySelector<HTMLElement>('[data-dock-row-separator="0"]')!;
    const capture = spyCapture(rowSash);
    let ended = 0;
    root.addEventListener(RESIZE_END, () => { ended += 1; });
    const swap = screen.getByRole('button', { name: 'swap' });
    rowSash.addEventListener('focus', () => { flushSync(() => { swap.click(); }); }, { once: true });

    dispatchPointer('pointerdown', rowSash, 100, 300);
    expect(container.querySelector('[data-dock-row-separator="0"]')).toBe(rowSash);
    expect(capture.set).not.toHaveBeenCalled();
    expect(root).not.toHaveAttribute('data-dock-resizing');
    expect(document.querySelector('[data-dock-frozen]')).toBeNull();
    expect(ended).toBe(0);
    dispatchPointer('pointermove', window, 100, 360);
    dispatchPointer('pointerup', window, 100, 360);
    await flushTasks();
    expect(edits).toHaveLength(0);
  });

  it('cancels on Escape, window blur, lostpointercapture, row pointercancel and edit in another row', async () => {
    const cases = ['Escape', 'blur', 'lostpointercapture', 'pointercancel', 'otherRow'] as const;
    for (const reason of cases) {
      const edits: DockEdit[] = [];
      const panels = makePanels(['a', 'b', 'c']);
      function Host() {
        const [heights, setHeights] = useState([300, 300, 300]);
        return <I18nProvider>
          <button type="button" onClick={() => setHeights([300, 340, 300])}>other</button>
          <DockLayoutBase label="Stack" layout={stackFixture(column([33, 33, 34], group(['a']), group(['b']), group(['c'])))}
            panels={panels} rows={{ heights, minimums: [150, 150, 150], maximum: 700 }}
            onEdit={edit => { edits.push(edit); }} separatorLabel={label} minPanelSize={minPanelSize} />
        </I18nProvider>;
      }
      const { container, unmount } = render(<Host />);
      await screen.findAllByRole('tab');
      const rowSash = container.querySelector<HTMLElement>('[data-dock-row-separator="0"]')!;
      dispatchPointer('pointerdown', rowSash, 100, 300);
      dispatchPointer('pointermove', rowSash, 100, 360);
      await nextFrame();
      expect(rowSash).toHaveAttribute('aria-valuenow', '360');
      act(() => {
        if (reason === 'Escape') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        else if (reason === 'blur') window.dispatchEvent(new Event('blur'));
        else if (reason === 'lostpointercapture') rowSash.dispatchEvent(Object.assign(new Event('lostpointercapture', { bubbles: true }), { pointerId: 1 }));
        else if (reason === 'pointercancel') window.dispatchEvent(Object.assign(new Event('pointercancel', { bubbles: true }), { pointerId: 1 }));
        else screen.getByRole('button', { name: 'other' }).click();
      });
      expect(rowSash).toHaveAttribute('aria-valuenow', '300');
      dispatchPointer('pointerup', window, 100, 360);
      await flushTasks();
      expect(edits, `reason=${reason}`).toHaveLength(0);
      unmount();
    }
  });

  it('cancels on A -> B -> A scope transition and never resurrects the old record', async () => {
    const edits: DockEdit[] = [];
    const panels = makePanels(['a', 'b']);
    const tree = stackFixture(column([50, 50], group(['a']), group(['b'])));
    const rows: DockRows = { heights: [300, 300], minimums: [150, 150], maximum: 700 };
    const view = (scope: string) => <I18nProvider>
      <DockLayoutBase label="Stack" layout={tree} panels={panels} rows={rows} layoutScope={scope}
        onEdit={edit => { edits.push(edit); }} separatorLabel={label} minPanelSize={minPanelSize} />
    </I18nProvider>;
    const { container, rerender } = render(view('A'));
    await screen.findAllByRole('tab');
    const rowSash = container.querySelector<HTMLElement>('[data-dock-row-separator="0"]')!;
    dispatchPointer('pointerdown', rowSash, 100, 300);
    dispatchPointer('pointermove', rowSash, 100, 360);
    await nextFrame();
    rerender(view('B'));
    rerender(view('A'));
    dispatchPointer('pointerup', window, 100, 360);
    await flushTasks();
    expect(edits).toHaveLength(0);
  });

  it('rejects right-button press and keeps split unfocused while Stack focuses its separator', async () => {
    const edits: DockEdit[] = [];
    const panels = makePanels(['a', 'b']);
    const { container } = render(<I18nProvider>
      <DockLayoutBase label="Split" layout={fitFixture(row([50, 50], group(['a']), group(['b'])))}
        panels={panels} onEdit={edit => { edits.push(edit); }} separatorLabel={label} minPanelSize={minPanelSize} />
    </I18nProvider>);
    await screen.findAllByRole('tab');
    const sash = container.querySelector<HTMLElement>('[data-dock-sash-index]')!;
    dispatchPointer('pointerdown', sash, 450, 100, { button: 2 });
    expect(sash.closest('[data-dock-layout]')).not.toHaveAttribute('data-dock-resizing');
    dispatchPointer('pointerdown', sash, 450, 100, { button: 0 });
    expect(sash.closest('[data-dock-layout]')).toHaveAttribute('data-dock-resizing');
    expect(sash).not.toHaveFocus();
    dispatchPointer('pointerup', window, 450, 100);
    await flushTasks();
    expect(edits).toHaveLength(0);
  });

  it('uses the last unpainted coalesced move rather than pointerup coordinates', async () => {
    const edits: DockEdit[] = [];
    const panels = makePanels(['a', 'b']);
    const { container } = render(<I18nProvider>
      <DockLayoutBase label="Stack" layout={stackFixture(column([50, 50], group(['a']), group(['b'])))}
        panels={panels} rows={{ heights: [300, 300], minimums: [150, 150], maximum: 700 }}
        onEdit={edit => { edits.push(edit); }} separatorLabel={label} minPanelSize={minPanelSize} />
    </I18nProvider>);
    await screen.findAllByRole('tab');
    const rowSash = container.querySelector<HTMLElement>('[data-dock-row-separator="0"]')!;
    dispatchPointer('pointerdown', rowSash, 100, 300);
    // Coalesced move is not flushed to rAF before pointerup.
    dispatchPointer('pointermove', rowSash, 100, 380);
    dispatchPointer('pointerup', window, 100, 420);
    await waitFor(() => expect(edits).toHaveLength(1));
    expect(edits[0]).toEqual({ kind: 'resizeRow', index: 0, heights: [380, 300] });
  });

  it('keeps a held Stack row drag alive when only rows.maximum changes and clamps against the new cap', async () => {
    const edits: DockEdit[] = [];
    const panels = makePanels(['a', 'b']);
    const tree = stackFixture(column([50, 50], group(['a']), group(['b'])));
    const view = (maximum: number) => <I18nProvider>
      <DockLayoutBase label="Stack" layout={tree} panels={panels}
        rows={{ heights: [300, 300], minimums: [150, 150], maximum }}
        onEdit={edit => { edits.push(edit); }} separatorLabel={label} minPanelSize={minPanelSize} />
    </I18nProvider>;
    const { container, rerender } = render(view(700));
    await screen.findAllByRole('tab');
    const rowSash = container.querySelector<HTMLElement>('[data-dock-row-separator="0"]')!;
    dispatchPointer('pointerdown', rowSash, 100, 300);
    dispatchPointer('pointermove', rowSash, 100, 500);
    await nextFrame();
    expect(rowSash).toHaveAttribute('aria-valuenow', '500');
    rerender(view(420));
    dispatchPointer('pointerup', window, 100, 500);
    await waitFor(() => expect(edits).toHaveLength(1));
    expect(edits[0]).toEqual({ kind: 'resizeRow', index: 0, heights: [420, 300] });
  });

  it('defers workspace rect reads and panel fits during hold, ignoring descendant resize-end', async () => {
    const storage = memoryStorage();
    const layout = column([50, 50], group(['a']), group(['b']));
    const presets = [{ id: 'base', label: { ko: 'Base', en: 'Base' }, layout }];
    seedWorkspacePreference(
      { panelIds: ['a', 'b'], primaryId: 'a', initialPreset: 'base', presets },
      { mode: 'stack', rows: [300, 300] },
      { key: 'c4-check', storage },
    );
    const fits: string[] = [];
    const panels = ['a', 'b'].map(id => ({
      id,
      title: { ko: id, en: id },
      primary: id === 'a',
      render: () => <div ref={node => {
        if (node) observeDockPanelGeometry(node, { measure: () => { fits.push(id); } });
      }}>{id}</div>,
    }));
    const { container } = render(<I18nProvider>
      <PanelWorkspace label={{ ko: 'W', en: 'W' }} persistKey="c4-check"
        persistence={{ key: 'c4-check', storage }} initialMode="stack"
        panels={panels} presets={presets} initialPreset="base" />
    </I18nProvider>);
    await screen.findAllByRole('tab');
    const rowSash = container.querySelector<HTMLElement>('[data-dock-row-separator="0"]')!;
    const workspaceRoot = container.querySelector<HTMLElement>('[data-panel-workspace]')!;
    const rectSpy = vi.spyOn(workspaceRoot, 'getBoundingClientRect');
    rectSpy.mockClear();
    fits.length = 0;

    dispatchPointer('pointerdown', rowSash, 100, 300);
    dispatchPointer('pointermove', rowSash, 100, 340);
    await nextFrame();
    const descendant = document.createElement('div');
    workspaceRoot.appendChild(descendant);
    act(() => { descendant.dispatchEvent(new Event(RESIZE_END)); });
    descendant.remove();
    expect(rectSpy).not.toHaveBeenCalled();
    expect(fits).toHaveLength(0);

    dispatchPointer('pointermove', rowSash, 100, 300);
    await nextFrame();
    dispatchPointer('pointerup', window, 100, 300);
    await flushTasks();
    await nextFrame();
    expect(fits).toHaveLength(0);
  });
});

describe('C9 · gesture-scoped layout revision and frozen-body checks', () => {
  it('keeps a held Stack row drag alive when revealRequest activates a tab in another row', async () => {
    const storage = memoryStorage();
    const layout = column([50, 50], group(['a']), group(['b', 'c'], 'b'));
    const presets = [{ id: 'base', label: { ko: 'Base', en: 'Base' }, layout }];
    seedWorkspacePreference(
      { panelIds: ['a', 'b', 'c'], primaryId: 'a', initialPreset: 'base', presets },
      { mode: 'stack', rows: [300, 350] },
      { key: 'c9-tab-reveal', storage },
    );
    const panels = ['a', 'b', 'c'].map(id => ({
      id,
      title: { ko: id, en: id },
      primary: id === 'a',
      render: () => <div>{id}</div>,
    }));
    const view = (reveal: { panelId: string; seq: number } | null) => <I18nProvider>
      <PanelWorkspace label={{ ko: 'W', en: 'W' }} persistKey="c9-tab-reveal"
        persistence={{ key: 'c9-tab-reveal', storage }} initialMode="stack"
        panels={panels} presets={presets} initialPreset="base" revealRequest={reveal} />
    </I18nProvider>;
    const { container, rerender } = render(view(null));
    await screen.findAllByRole('tab');
    const root = container.querySelector<HTMLElement>('[data-dock-layout]')!;
    const rowSash = container.querySelector<HTMLElement>('[data-dock-row-separator="0"]')!;

    dispatchPointer('pointerdown', rowSash, 100, 300);
    dispatchPointer('pointermove', rowSash, 100, 360);
    await nextFrame();
    expect(root).toHaveAttribute('data-dock-resizing');
    expect(rowSash).toHaveAttribute('aria-valuenow', '360');

    rerender(view({ panelId: 'c', seq: 1 }));
    expect(screen.getByRole('tab', { name: 'c' })).toHaveAttribute('aria-selected', 'true');
    expect(root).toHaveAttribute('data-dock-resizing');
    expect(rowSash).toHaveAttribute('aria-valuenow', '360');

    dispatchPointer('pointermove', rowSash, 100, 380);
    await nextFrame();
    dispatchPointer('pointerup', window, 100, 380);
    await flushTasks();
    act(() => { window.dispatchEvent(new Event('pagehide')); });

    const saved = JSON.parse(storage.getItem(standaloneWorkspaceKeys('c9-tab-reveal').current) ?? '{}') as {
      layout?: { mode: string; rows: { px: number; node: { type: string; active?: string } }[] };
    };
    expect(saved.layout?.mode).toBe('stack');
    expect(saved.layout?.rows.map(item => item.px)).toEqual([380, 350]);
    expect(saved.layout?.rows[1]?.node.active).toBe('c');
  });

  it('still cancels a held Stack row drag when revealRequest activates a tab in the dragged row', async () => {
    const storage = memoryStorage();
    const layout = column([50, 50], group(['a', 'b'], 'a'), group(['c']));
    const presets = [{ id: 'base', label: { ko: 'Base', en: 'Base' }, layout }];
    seedWorkspacePreference(
      { panelIds: ['a', 'b', 'c'], primaryId: 'a', initialPreset: 'base', presets },
      { mode: 'stack', rows: [300, 350] },
      { key: 'c9-same-row-reveal', storage },
    );
    const panels = ['a', 'b', 'c'].map(id => ({
      id,
      title: { ko: id, en: id },
      primary: id === 'a',
      render: () => <div>{id}</div>,
    }));
    const view = (reveal: { panelId: string; seq: number } | null) => <I18nProvider>
      <PanelWorkspace label={{ ko: 'W', en: 'W' }} persistKey="c9-same-row-reveal"
        persistence={{ key: 'c9-same-row-reveal', storage }} initialMode="stack"
        panels={panels} presets={presets} initialPreset="base" revealRequest={reveal} />
    </I18nProvider>;
    const { container, rerender } = render(view(null));
    await screen.findAllByRole('tab');
    const root = container.querySelector<HTMLElement>('[data-dock-layout]')!;
    const rowSash = container.querySelector<HTMLElement>('[data-dock-row-separator="0"]')!;

    dispatchPointer('pointerdown', rowSash, 100, 300);
    dispatchPointer('pointermove', rowSash, 100, 360);
    await nextFrame();
    expect(rowSash).toHaveAttribute('aria-valuenow', '360');

    rerender(view({ panelId: 'b', seq: 1 }));
    expect(root).not.toHaveAttribute('data-dock-resizing');
    expect(rowSash).toHaveAttribute('aria-valuenow', '300');
    dispatchPointer('pointerup', window, 100, 360);
    await flushTasks();
    act(() => { window.dispatchEvent(new Event('pagehide')); });

    const saved = JSON.parse(storage.getItem(standaloneWorkspaceKeys('c9-same-row-reveal').current) ?? '{}') as {
      layout?: { mode: string; rows: { px: number }[] };
    };
    expect(saved.layout?.rows.map(item => item.px)).toEqual([300, 350]);
  });
});

describe('C10 · held Stack separator ARIA range on viewport cap change', () => {
  it('clamps aria-valuenow immediately when rows.maximum drops below the held preview height', async () => {
    const edits: DockEdit[] = [];
    const panels = makePanels(['a', 'b']);
    const tree = stackFixture(column([50, 50], group(['a']), group(['b'])));
    const view = (maximum: number) => <I18nProvider>
      <DockLayoutBase label="Stack" layout={tree} panels={panels}
        rows={{ heights: [300, 300], minimums: [150, 150], maximum }}
        onEdit={edit => { edits.push(edit); }} separatorLabel={label} minPanelSize={minPanelSize} />
    </I18nProvider>;
    const { container, rerender } = render(view(700));
    await screen.findAllByRole('tab');
    const rowSash = container.querySelector<HTMLElement>('[data-dock-row-separator="0"]')!;

    dispatchPointer('pointerdown', rowSash, 100, 300);
    dispatchPointer('pointermove', rowSash, 100, 500);
    await nextFrame();
    expect(rowSash).toHaveAttribute('aria-valuenow', '500');
    expect(rowSash).toHaveAttribute('aria-valuemax', '700');

    // Drop cap while the pointer stays stationary: range must stay valid before any further pointer input.
    rerender(view(420));
    await nextFrame();
    expect(rowSash).toHaveAttribute('aria-valuemin', '150');
    expect(rowSash).toHaveAttribute('aria-valuemax', '420');
    expect(rowSash).toHaveAttribute('aria-valuenow', '420');

    // Cap going back up restores the held preview from the last accepted pointer sample.
    rerender(view(600));
    await nextFrame();
    expect(rowSash).toHaveAttribute('aria-valuemax', '600');
    expect(rowSash).toHaveAttribute('aria-valuenow', '500');

    rerender(view(420));
    await nextFrame();
    expect(rowSash).toHaveAttribute('aria-valuenow', '420');
    expect(rowSash).toHaveAttribute('aria-valuemax', '420');

    dispatchPointer('pointerup', window, 100, 500);
    await waitFor(() => expect(edits).toHaveLength(1));
    expect(edits[0]).toEqual({ kind: 'resizeRow', index: 0, heights: [420, 300] });
    expect(rowSash).toHaveAttribute('aria-valuemin', '150');
    expect(rowSash).toHaveAttribute('aria-valuemax', '420');
    expect(rowSash).toHaveAttribute('aria-valuenow', '300');
  });

  it('keeps aria-valuenow within min/max if rows.maximum drops while settlement is pending', async () => {
    vi.useFakeTimers();
    const edits: DockEdit[] = [];
    const panels = makePanels(['a', 'b']);
    const tree = stackFixture(column([50, 50], group(['a']), group(['b'])));
    const view = (maximum: number) => <I18nProvider>
      <DockLayoutBase label="Stack" layout={tree} panels={panels}
        rows={{ heights: [300, 300], minimums: [150, 150], maximum }}
        onEdit={edit => { edits.push(edit); }} separatorLabel={label} minPanelSize={minPanelSize} />
    </I18nProvider>;
    const { container, rerender } = render(view(700));
    const rowSash = container.querySelector<HTMLElement>('[data-dock-row-separator="0"]')!;

    dispatchPointer('pointerdown', rowSash, 100, 300);
    dispatchPointer('pointermove', rowSash, 100, 500);
    act(() => { vi.runOnlyPendingTimers(); });
    dispatchPointer('pointerup', window, 100, 500);
    expect(edits).toHaveLength(0);

    rerender(view(420));
    expect(Number(rowSash.getAttribute('aria-valuenow'))).toBeLessThanOrEqual(Number(rowSash.getAttribute('aria-valuemax')));
    expect(rowSash).toHaveAttribute('aria-valuemax', '420');
    expect(rowSash).toHaveAttribute('aria-valuenow', '420');

    act(() => { vi.runAllTimers(); });
    expect(edits).toEqual([{ kind: 'resizeRow', index: 0, heights: [420, 300] }]);
  });
});
