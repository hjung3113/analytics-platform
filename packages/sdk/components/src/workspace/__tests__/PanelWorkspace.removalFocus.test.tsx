import { useState } from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { installResizeObserver } from '../../dock/__tests__/harness';
import { PanelWorkspace, type PanelWorkspaceLayout, type PanelWorkspacePanel } from '../PanelWorkspace';

const observer = installResizeObserver();
beforeAll(() => { observer.resize(1200, 600); });
afterAll(() => { observer.restore(); });
afterEach(cleanup);

const title = (value: string) => ({ ko: value, en: value });
const group = (...panels: string[]): PanelWorkspaceLayout => ({ type: 'group', panels });
const beside = (...children: PanelWorkspaceLayout[]): PanelWorkspaceLayout => ({ type: 'branch', dir: 'row', sizes: children.map(() => 1), children });

/** How the menu answers «삭제»: at once, or through a guard that accepts at once, while the menu is still closing, or once it has closed. */
type Removal = 'plain' | 'guard at once' | 'guard while closing' | 'guard later';
let accept: (() => void) | undefined;
afterEach(() => { accept = undefined; });

function Workspace({ ids, primary, layout, steps, removal, together = [], compactBelow = 0 }: {
  ids: string[]; primary: string; layout: PanelWorkspaceLayout; steps: boolean; removal: Removal;
  /** Panels the menu drops along with the deleted one. */
  together?: string[];
  compactBelow?: number;
}) {
  const [open, setOpen] = useState(ids);
  const panelOf = (id: string): PanelWorkspacePanel => {
    const drop = () => { setOpen(current => current.filter(other => other !== id && !together.includes(other))); };
    const guarded = (remove: (onRemoved: () => void) => void) => {
      const run = () => { remove(drop); };
      if (removal === 'guard at once') run();
      else if (removal === 'guard while closing') queueMicrotask(() => { act(run); });
      else accept = run;
    };
    return { id, title: title(id), primary: id === primary, render: () => <div>{id} body</div>, ...(removal === 'plain' ? { onRemove: drop } : { onRemoveRequest: guarded }) };
  };
  return <I18nProvider>
    <PanelWorkspace label={title('Workspace')} persistKey="removal-focus" panels={open.map(panelOf)} awayPanels={steps ? [] : undefined}
      initialPreset="base" initialMode="fit" compactBelow={compactBelow} presets={[{ id: 'base', label: title('Base'), layout }]} />
  </I18nProvider>;
}

async function choose(id: string, item: '숨기기' | '삭제') {
  await userEvent.click(screen.getByRole('button', { name: `${id} 동작` }));
  await userEvent.click(await screen.findByRole('menuitem', { name: item }));
  await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull(); });
  if (accept) act(accept);
  await waitFor(() => { expect(screen.queryByRole('tab', { name: id })).toBeNull(); });
}
const select = async (id: string) => { await userEvent.click(await screen.findByRole('tab', { name: id })); };
/** `id` is the tab in front of its group, and the one with the focus. */
async function expectInFront(id: string) {
  await waitFor(() => { expect(document.activeElement?.closest('[role="tab"]')).not.toBeNull(); });
  expect({ selected: screen.getByRole('tab', { name: id }).getAttribute('aria-selected'), focused: document.activeElement?.getAttribute('data-tab-panel-id') })
    .toEqual({ selected: 'true', focused: id });
}

const removals: Removal[] = ['plain', 'guard at once', 'guard while closing', 'guard later'];
const apart = { ids: ['main', 'a', 'b', 'c'], primary: 'main', layout: beside(group('main'), group('a', 'b', 'c')) };

describe('focus after a panel leaves its group (#4493)', () => {
  it.each(removals)('goes to the main result in front when the tab shown for a hidden one is deleted (%s)', async removal => {
    render(<Workspace ids={['a', 'b', 'c', 'd']} primary="d" layout={group('a', 'b', 'c', 'd')} steps removal={removal} />);
    await select('c');
    await choose('c', '숨기기');
    await expectInFront('b');
    await choose('b', '삭제');
    await expectInFront('d');
  });

  it.each(removals.flatMap(removal => [true, false].map(steps => ({ removal, steps }))))('goes to the tab in front after a delete ($removal, steps: $steps)', async ({ removal, steps }) => {
    render(<Workspace {...apart} steps={steps} removal={removal} />);
    await select('b');
    await choose('b', '삭제');
    await expectInFront('c');
  });

  it('goes to the tab in front of the one group of a narrow workspace', async () => {
    render(<Workspace {...apart} steps={false} removal="plain" compactBelow={5000} />);
    await select('b');
    await choose('b', '삭제');
    await waitFor(() => { expect(document.activeElement).toHaveAttribute('role', 'tab'); });
    expect(document.activeElement).toHaveAttribute('aria-selected', 'true');
  });

  it('returns to the menu button while the guard has not accepted', async () => {
    render(<Workspace {...apart} steps removal="guard later" />);
    await select('b');
    await userEvent.click(screen.getByRole('button', { name: 'b 동작' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: '삭제' }));
    await waitFor(() => { expect(screen.getByRole('button', { name: 'b 동작' })).toHaveFocus(); });
    expect(screen.getByRole('tab', { name: 'b' })).toHaveAttribute('aria-selected', 'true');
  });

  it.each([[true, 'a'], [false, 'c']] as const)('goes to the tab in front after a hide (steps: %s, front: %s)', async (steps, front) => {
    render(<Workspace {...apart} steps={steps} removal="plain" />);
    await select('b');
    await choose('b', '숨기기');
    await expectInFront(front);
  });

  it.each(['숨기기', '삭제'] as const)('goes to the main result when the last tab of a group leaves (%s)', async item => {
    render(<Workspace ids={['main', 'a']} primary="main" layout={beside(group('main'), group('a'))} steps removal="plain" />);
    await select('a');
    await choose('a', item);
    await expectInFront('main');
  });

  it.each(['plain', 'guard later'] as const)('goes to the main result when the menu drops the rest of the group too (%s)', async removal => {
    render(<Workspace {...apart} steps removal={removal} together={['a', 'c']} />);
    await select('b');
    await choose('b', '삭제');
    await expectInFront('main');
  });
});
