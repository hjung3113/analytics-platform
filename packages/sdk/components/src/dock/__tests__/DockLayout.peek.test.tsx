import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nProvider } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DockLayout, DockLayoutBase } from '../DockLayout';
import { PanelWorkspace } from '../../workspace/PanelWorkspace';
import type { WorkspaceState } from '../../workspace/state/types';
import { fitFixture, group, installResizeObserver, row } from './harness';

import { nativeAt } from './nativeDragHarness';

const peek = () => document.querySelector<HTMLElement>('[data-dock-floating="b"]')!;

const observer = installResizeObserver();
beforeAll(() => observer.resize(1000, 700));
afterAll(() => observer.restore());
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

async function mount({ workspace = true, floor = 360 } = {}) {
  const layout = group(['a']);
  const panels = ['a', 'b'].map(id => ({ id, title: id, render: () => <div>{id}</div> }));
  const onEdit = vi.fn();
  render(<I18nProvider>{workspace
    ? <DockLayoutBase label="배치" panels={panels} layout={fitFixture(layout)} onEdit={onEdit} separatorLabel={() => '경계'}
        floating={{ panels: [{ panelId: 'b', x: 0, y: 48, width: 500, height: 440 }], peekId: 'b', peekHeightFloor: floor, onDismissPeek: vi.fn() }} />
    : <DockLayout label="배치" panels={panels} layout={layout} onLayoutChange={vi.fn()} separatorLabel={() => '경계'} />}
  </I18nProvider>);
  await screen.findAllByRole('tab');
  if (workspace) await waitFor(() => expect(peek()).toBeInTheDocument());
  return onEdit;
}

/** The content's natural height shows only while its height is released; otherwise it reads as the allocated height, as `h-full` does in a browser. */
function contentHeight(natural: () => number, allocated = 398) {
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
    if (!this.hasAttribute('data-dock-panel-content')) return 0;
    return this.style.height === 'auto' ? natural() : Math.max(natural(), allocated);
  });
}

describe('workspace peek regressions (#2435)', () => {
  it.each(['content', 'edge'])('whole peek group cannot preview or drop onto %s', async kind => {
    const onEdit = await mount();
    const root = document.querySelector<HTMLElement>('[data-dock-layout]')!;
    const target = root.querySelector<HTMLElement>('[data-dock-group]:not([data-dock-floating]) > .dv-content-container')!;
    vi.spyOn(root, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1000, 700));
    vi.spyOn(target, 'getBoundingClientRect').mockReturnValue(new DOMRect(40, 40, 800, 600));
    fireEvent(peek().querySelector('.dv-void-container')!, new MouseEvent('dragstart', { bubbles: true, cancelable: true, shiftKey: true }));
    const x = kind === 'edge' ? 1 : 400;
    expect(nativeAt(target, 'dragover', x, 300)).toBe(false);
    expect(root.querySelector('[data-dock-native-target]')).toHaveAttribute('hidden');
    expect(nativeAt(target, 'drop', x, 300)).toBe(false);
    expect(onEdit).not.toHaveBeenCalled();
  });
  it.each([
    { natural: 0, available: 652, floor: 360, expected: 360 },
    { natural: 60, available: 652, floor: 360, expected: 360 },
    { natural: 900, available: 652, floor: 360, expected: 440 },
    { natural: 60, available: 250, floor: 500, expected: 250 },
  ])('fits natural=$natural with floor=$floor inside available=$available', async ({ natural, available, floor, expected }) => {
    const delayed = installResizeObserver({ deferred: true });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const height = available + 48;
      return { x: 0, y: 0, top: 0, left: 0, right: 1000, bottom: height, width: 1000, height, toJSON() {} };
    });
    contentHeight(() => natural);
    try {
      await mount({ floor });
      expect(peek().style.height).toBe(`${expected}px`);
      delayed.deliver();
      expect(peek().style.height).toBe(`${expected}px`);
    } finally {
      cleanup();
      delayed.restore();
    }
  });
  it('content that gets shorter shrinks the peek back to its floor (the measure never echoes the allocated height)', async () => {
    await mount();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ x: 0, y: 0, top: 0, left: 0, right: 1000, bottom: 700, width: 1000, height: 700, toJSON() {} }));
    let natural = 900;
    contentHeight(() => natural);
    act(() => observer.resize(1000, 700));
    expect(peek().style.height).toBe('440px');
    natural = 60;
    act(() => observer.resize(1000, 701));
    expect(peek().style.height).toBe('360px');
  });
  it('a float moved or resized in the compact display is saved with the stored layout unchanged', async () => {
    const storage = memoryStorage();
    const key = 'compact-float';
    const dock = row([65, 35], group(['a']), group(['c']));
    const seed: WorkspaceState = {
      version: 2, preset: 'saved', layout: fitFixture(dock),
      panels: { b: { place: { at: 'float', box: { x: 0, y: 48, width: 500, height: 300 } } } },
    };
    storage.setItem(`${key}:v2`, JSON.stringify(seed));
    const readSaved = (): WorkspaceState => JSON.parse(storage.getItem(`${key}:v2`)!);
    const layout = JSON.stringify(readSaved().layout);
    const definitions = ['a', 'b', 'c'].map(id => ({ id, primary: id === 'a', title: { ko: id, en: id }, render: () => <div>{id}</div> }));
    observer.resize(800);
    try {
      render(<I18nProvider><PanelWorkspace label={{ ko: '배치', en: 'Layout' }} panels={definitions}
        presets={[{ id: 'saved', label: { ko: '저장 배치', en: 'Saved layout' }, layout: dock }]} initialPreset="saved" persistKey={key} persistence={{ key, storage }} /></I18nProvider>);
      await waitFor(() => expect(peek()).toBeInTheDocument());
      const a = document.querySelector('[data-tab-panel-id="a"]');
      const c = document.querySelector('[data-tab-panel-id="c"]');
      expect(a?.closest('[data-dock-group]')).toBe(c?.closest('[data-dock-group]'));
      const frame = peek();
      const canvas = frame.closest<HTMLElement>('[data-panel-workspace-renderer]')!;
      vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 700));
      vi.spyOn(frame, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 48, 500, 300));
      fireEvent(frame.querySelector('[data-dock-float-resize="se"]')!, Object.assign(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 500, clientY: 348 }), { pointerId: 2 }));
      fireEvent(document, Object.assign(new MouseEvent('pointermove', { bubbles: true, cancelable: true, button: 0, clientX: 320, clientY: 248 }), { pointerId: 2 }));
      await waitFor(() => {
        expect(frame.style.width).toBe('320px');
        expect(frame.style.height).toBe('200px');
      });
      fireEvent(document, Object.assign(new MouseEvent('pointerup', { bubbles: true, cancelable: true, button: 0, clientX: 320, clientY: 248 }), { pointerId: 2 }));
      await waitFor(() => expect(readSaved().panels?.b?.place).toMatchObject({
        at: 'float', box: { width: 320, height: 200 },
      }));
      const saved = readSaved();
      const floats = Object.entries(saved.panels ?? {}).flatMap(([panelId, intent]) => intent.place.at === 'float' ? [{ panelId }] : []);
      const [panels, tree] = [floats, JSON.stringify(saved.layout)];
      expect(panels.map((panel: { panelId: string }) => panel.panelId)).toEqual(['b']);
      expect(tree).toBe(layout);
    } finally {
      cleanup();
      observer.resize(1000, 700);
    }
  });
  it('peek content keeps the full height so fill-height bodies (charts) can draw', async () => {
    await mount();
    for (const content of document.querySelectorAll('[data-dock-panel-content]')) expect(content.className).toContain('h-full');
  });
  it('workspace floats use only the panel tabbar as their header', async () => {
    await mount();
    const header = peek().firstElementChild!;
    const grab = header.querySelector('.dv-void-container')!;
    expect(header).toHaveClass('dv-tabs-and-actions-container');
    expect(grab).toHaveAttribute('draggable', 'false');
    expect(grab).not.toHaveAttribute('data-dock-float-handle');
    expect(peek().querySelectorAll('[role=tablist]')).toHaveLength(1);
    expect(peek().querySelectorAll('[role=tab]')).toHaveLength(1);
  });
  it('BoardDock keeps the engine default floating header', async () => {
    await mount({ workspace: false });
    expect(document.querySelector('[data-dock-float-handle], [data-dock-float-resize]')).toBeNull();
  });
});
