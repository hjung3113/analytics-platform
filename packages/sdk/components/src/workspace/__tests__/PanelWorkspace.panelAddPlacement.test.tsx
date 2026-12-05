import { useState } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { column, group, groupsOnScreen, installResizeObserver, row } from '../../dock/__tests__/harness';
import { PanelAddMenu, PanelWorkspace, type PanelWorkspaceProps } from '../../index';
import type { WorkspaceState } from '../state/types';
import { storedPercent } from '../../../../../../tooling/test-support/storedPercent'; // O-1 owner decision

const observer = installResizeObserver();
beforeAll(() => { observer.resize(1200, 600); });
afterAll(() => { observer.restore(); });
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(document, 'elementFromPoint');
});

const label = (ko: string) => ({ ko, en: ko });
const basePanels: PanelWorkspaceProps['panels'] = [
  { id: 'trend', title: label('추세'), primary: true, render: () => null },
  { id: 'detail', title: label('상세'), render: () => null },
];
const distribution = { id: 'distribution', title: label('분포'), render: () => null };
const items = [...basePanels, distribution];
const baseLayout = row([50, 50], group(['trend']), group(['detail']));
const placedLayout = row([50, 50], group(['trend']), column([50, 50], group(['detail']), group(['distribution'])));
const presets = [{ id: 'base', label: label('기본'), layout: baseLayout }];
const storageKey = 'test:panel-add-placement';
const preferenceKey = `${storageKey}:v2`; // O-1 owner decision

function pointer(type: string, target: EventTarget, clientX: number, clientY: number) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { clientX, clientY, pointerId: 1, button: 0 });
  act(() => { target.dispatchEvent(event); });
}

it.each([
  { mode: 'fit', gesture: 'drop' },
  { mode: 'fit', gesture: 'keyboard' },
  { mode: 'stack', gesture: 'drop' },
  { mode: 'stack', gesture: 'keyboard' },
] as const)('keeps placement from panel-add $gesture across stages in $mode', async ({ mode, gesture }) => {
  const storage = memoryStorage();
  const persistence = { key: storageKey, storage };
  function Stage({ away }: { away?: boolean }) {
    const [added, setAdded] = useState(false);
    const panels = added && !away ? items : basePanels;
    return <I18nProvider>
      <PanelWorkspace panels={panels} label={label('작업 영역')} presets={presets}
        initialPreset="base" initialMode={mode} persistKey="panel-add-placement" persistence={persistence}
        panelAddDrag toolbarActions={<PanelAddMenu items={items} shown={panels.map(panel => panel.id)}
          pinByDefault={false} onAdd={() => { setAdded(true); }} />} />
    </I18nProvider>;
  }
  const saved = () => {
    // Use the workspace's persistence flush without unmounting between stages.
    window.dispatchEvent(new Event('pagehide'));
    return storedPercent(storage, preferenceKey)!; // O-1 owner decision
  };
  const view = render(<Stage />);
  const detail = await screen.findByRole('tab', { name: '상세' });
  const user = userEvent.setup();
  screen.getByRole('button', { name: '패널 추가' }).focus();
  await user.keyboard('{Enter}');
  const item = await screen.findByRole('menuitem', { name: '분포' });

  if (gesture === 'drop') {
    const target = detail.closest('.dv-groupview')!;
    vi.spyOn(target, 'getBoundingClientRect').mockReturnValue(new DOMRect(300, 100, 300, 300));
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => detail });
    pointer('pointerdown', item, 700, 45);
    pointer('pointermove', window, 420, 350);
    expect(document.querySelector('[data-panel-add-preview]')).toHaveAttribute('data-panel-add-preview', 'bottom');
    pointer('pointerup', window, 420, 350);
  } else {
    item.focus();
    await user.keyboard('{Enter}');
    (await screen.findByRole('tab', { name: '분포' })).focus();
    await user.keyboard('{Shift>}{F10}{/Shift}');
    (await screen.findByRole('menuitem', { name: '상세 묶음 아래로 옮기기' })).focus();
    await user.keyboard('{Enter}');
  }

  await screen.findByRole('tab', { name: '분포' });
  const placed = saved();
  expect(placed.mode ?? 'fit').toBe(mode);
  expect(placed.layout).toEqual(placedLayout);
  const preference = JSON.parse(storage.getItem(preferenceKey)!) as WorkspaceState; // O-1 owner decision
  const receivers = Object.fromEntries(Object.entries(preference.memory?.receivers ?? {}).map(([id, [target]]) => [id, target]));
  expect.soft(receivers).toEqual({ distribution: 'detail' });

  view.rerender(<Stage away />);
  expect(screen.queryByRole('tab', { name: '분포' })).toBeNull();
  expect(groupsOnScreen()).toEqual([['trend'], ['detail']]);
  expect(saved().layout).toEqual(baseLayout);

  view.rerender(<Stage />);
  await screen.findByRole('tab', { name: '분포' });
  expect(groupsOnScreen()).toEqual([['trend'], ['detail'], ['distribution']]);
  expect(saved().layout).toEqual(placedLayout);
});
