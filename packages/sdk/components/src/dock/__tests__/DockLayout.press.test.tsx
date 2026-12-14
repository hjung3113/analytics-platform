import { I18nProvider } from '@ap/kernel';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { DockLayoutBase } from '../DockLayout';
import type { DockEdit } from '../dockTypes';
import { fitFixture, group, installResizeObserver } from './harness';

const observer = installResizeObserver();
afterEach(cleanup);
afterAll(() => observer.restore());

const panels = ['a', 'b'].map(id => ({ id, title: id, render: () => <div>{id}</div> }));
const fitA = fitFixture(group(['a', 'b'], 'a'));
const fitB = fitFixture(group(['a', 'b'], 'b'));
const move = { project: () => fitB, scope: {}, stored: fitA };
const label = () => 'Split';

it('commits a user activation before measuring and accepts the same press across the active-tab change', async () => {
  const onEdit = vi.fn();
  function ControlledDock() {
    const [layout, setLayout] = useState(fitA);
    return <DockLayoutBase panels={panels} layout={layout} label="Inner dock" separatorLabel={label} pointerMove={{ ...move, stored: layout }}
      onEdit={edit => {
        onEdit(edit);
        if (edit.kind === 'activate') setLayout(fitB);
      }} />;
  }
  render(<I18nProvider><ControlledDock /></I18nProvider>);
  const source = await screen.findByRole('tab', { name: 'b' });
  expect(source).toHaveAttribute('aria-selected', 'false');
  const down = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 });
  Object.assign(down, { pointerId: 1, pointerType: 'mouse', isPrimary: true });
  fireEvent(source, down);
  expect(onEdit).toHaveBeenCalledExactlyOnceWith({ kind: 'activate', panelId: 'b', user: true });
  expect(screen.getByRole('tab', { name: 'b' })).toHaveAttribute('aria-selected', 'true');
  expect(down.defaultPrevented).toBe(true);
});

it('keeps a nested mouse press on the inner dock edit channel', async () => {
  const onOuterEdit = vi.fn<(edit: DockEdit) => void>();
  const onInnerEdit = vi.fn<(edit: DockEdit) => void>();
  const outer = [{ id: 'outer', title: 'Outer', render: () =>
    <DockLayoutBase panels={panels} layout={fitA} label="Inner dock" separatorLabel={label} pointerMove={move} onEdit={onInnerEdit} />,
  }];
  render(<I18nProvider><DockLayoutBase panels={outer} layout={fitFixture(group(['outer']))}
    label="Outer dock" separatorLabel={label} onEdit={onOuterEdit} /></I18nProvider>);
  const source = await screen.findByRole('tab', { name: 'a' });
  await userEvent.setup().pointer({ keys: '[MouseLeft>]', target: source });
  expect(onInnerEdit).toHaveBeenCalledWith({ kind: 'activate', panelId: 'a', user: true });
  expect(onOuterEdit).not.toHaveBeenCalled();
});
