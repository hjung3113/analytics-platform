import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { DockLayout } from '../DockLayout';
import { group, installResizeObserver, mountDock, row } from './harness';

const observer = installResizeObserver();
afterEach(cleanup);
afterAll(observer.restore);

it('restores focus inside a nested dock when its outer panel moves to another group', async () => {
  const innerPanels = [{ id: 'inner', title: 'Inner tab', render: () => <input aria-label="Nested field" defaultValue="retained" /> }];
  const { controls } = mountDock({
    layout: row([50, 50], group(['a']), group(['b'])),
    ids: ['a', 'b'],
    inner: id => id === 'a' && <DockLayout label="Nested dock" layout={group(['inner'])} panels={innerPanels}
      onLayoutChange={vi.fn()} separatorLabel={() => ''} />,
  });
  const field = await screen.findByRole('textbox', { name: 'Nested field' });
  act(() => { field.focus(); });
  fireEvent.change(field, { target: { value: 'edited' } });
  expect(field).toHaveFocus();

  controls.setLayout(group(['b', 'a'], 'a'));

  expect(screen.getByRole('textbox', { name: 'Nested field' })).toBe(field);
  expect(field).toHaveValue('edited');
  expect(field).toHaveFocus();
});

it('selects, reveals and focuses the chosen tab from the public overflow menu', async () => {
  const { calls, controls } = mountDock({ layout: group(['a', 'b', 'c']), ids: ['a', 'b', 'c'] });
  const list = await screen.findByRole('tablist');
  const tab = screen.getByRole('tab', { name: '패널 c' });
  Object.defineProperties(list, {
    clientWidth: { value: 120 },
    scrollWidth: { value: 240 },
    scrollLeft: { value: 0, writable: true },
  });
  Object.defineProperties(tab, { offsetLeft: { value: 160 }, offsetWidth: { value: 80 } });
  observer.touch(target => target === list, 120);
  expect(tab).toHaveAttribute('aria-selected', 'false');

  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: /탭 더 보기|More tabs/ }));
  await user.click(screen.getByRole('menuitem', { name: '패널 c' }));

  expect(calls.activate).toEqual(['c']);
  expect(calls.layout).toEqual([group(['a', 'b', 'c'], 'c')]);
  expect(controls.current().layout).toEqual(group(['a', 'b', 'c'], 'c'));
  expect(tab).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByRole('tabpanel', { name: '패널 c' })).toBeVisible();
  expect(list.scrollLeft).toBe(120);
  await waitFor(() => expect(tab).toHaveFocus());
});
