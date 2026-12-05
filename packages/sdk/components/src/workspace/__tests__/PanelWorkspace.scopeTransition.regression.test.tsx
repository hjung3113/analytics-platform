import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { DockviewApi } from 'dockview-react';
import { expect, it, vi } from 'vitest';
import { groupsOnScreen } from '../../dock/__tests__/harness';
import { chooseEdited, drawIds, fit, indexKey, keys, mountScopes, pagehide, placeAdded, readScope, tab } from './test-support';
import { scopedWorkspaceStorage, writeWorkspacePreference } from '../state/storage';
import { editedFit, ScopeProviders, ScopedPane, sizeScopedPanes } from './scope-concurrent/test-support';

vi.mock(import('../PanelAddDrag'), async importOriginal => {
  const original = await importOriginal();
  return { ...original, usePanelAddDrag: vi.fn(original.usePanelAddDrag) };
});

it('C12 applies a reveal in the same update as a scope switch', async () => {
  const hidden = fit(['a', 'b'], 'b');
  const workspace = await mountScopes(false, [['A', hidden], ['B', fit()]]);
  try {
    workspace.update({ scope: 'B', ids: ['a', 'b'], revealRequest: { panelId: 'b', seq: 1 } });
    expect(tab('b')).toHaveAttribute('aria-selected', 'true');
    pagehide();
    expect(readScope('B')?.layout).toMatchObject({ root: { active: 'b' } });
    expect(readScope('A')).toEqual(hidden);
  } finally {
    workspace.dispose();
  }
});

it('C13 draws only the incoming panel set in a single fit draw', async () => {
  const workspace = await mountScopes(false, [['A', fit()], ['B', fit(['a'])]]);
  try {
    workspace.update({ scope: 'B', ids: ['a'] });
    expect(workspace.draws.mock.calls.map(([data]) => drawIds(data))).toEqual([['a']]);
  } finally {
    workspace.dispose();
  }
});

it('places a panel added in the same update as a scope switch once in the incoming layout', async () => {
  const workspace = await mountScopes(false, [['A', fit()], ['B', fit()]]);
  try {
    workspace.update({ scope: 'B', ids: ['a', 'b', 'c'] }, placeAdded);
    expect(groupsOnScreen()).toEqual([['a', 'b'], ['c']]);
    pagehide();
    expect(readScope('A')).toEqual(fit());
    expect(readScope('B')?.layout).toMatchObject({ root: { dir: 'column' } });
    expect(workspace.writes()).toHaveLength(1);
  } finally {
    workspace.dispose();
  }
});

it('writes an edit batched with a scope switch to the departing scope', async () => {
  const workspace = await mountScopes(false, [['A', fit()], ['B', fit()]]);
  try {
    workspace.update({ scope: 'B', ids: ['a', 'b'] }, chooseEdited);
    expect(screen.getByRole('radio', { name: 'Base' })).toBeChecked();
    expect(readScope('A')?.preset).toBe('edited');
    expect(readScope('B')).toEqual(fit());
  } finally {
    workspace.dispose();
  }
});

it('clears maximize on a scope switch before consuming a reveal', async () => {
  const workspace = await mountScopes(false, [['A', fit()], ['B', fit()]]);
  try {
    fireEvent.click(screen.getByRole('button', { name: 'a 최대화' }));
    workspace.update({ scope: 'B', ids: ['a', 'b'], revealRequest: { panelId: 'b', seq: 1 } });
    expect(tab('b')).toHaveAttribute('aria-selected', 'true');
  } finally {
    workspace.dispose();
  }
});

it('C16a keeps a refused departure through eviction and folds later edits into storage', async () => {
  const older = editedFit();
  const workspace = await mountScopes(false, [...'ABCDEFGH'].map(scope => [scope, older]));
  try {
    writeWorkspacePreference(keys, fit());
    workspace.update({ scope: 'X', ids: ['a', 'b'] });
    const nativeSetItem = Storage.prototype.setItem;
    const setItem = vi.mocked(nativeSetItem);
    setItem.mockImplementation(() => { throw new Error('quota'); });
    chooseEdited();
    workspace.draws.mockClear();
    workspace.update({ scope: 'H', ids: ['a', 'b'] });
    expect(screen.getByRole('radio', { name: 'Base' })).toBeChecked();
    expect(workspace.draws).toHaveBeenCalledTimes(1);
    expect(tab('a')).toHaveAttribute('aria-selected', 'true');
    expect(readScope('H')).toEqual(fit());
    workspace.update({ scope: 'X', ids: ['a', 'b'] });
    expect(screen.getByRole('radio', { name: 'Edited' })).toBeChecked();
    expect(readScope('X')?.preset).toBe('edited');

    setItem.mockReset();
    tab('a').focus();
    fireEvent.keyDown(tab('a'), { key: 'Enter' });
    pagehide();
    expect(readScope('X')).toMatchObject({ preset: 'edited', layout: { root: { active: 'a' } } });
    expect(JSON.parse(localStorage.getItem(indexKey) ?? '[]').map(([scope]: [string]) => scope)).not.toContain('H');
  } finally {
    workspace.dispose();
  }
});

it('C16b opens the second pane at its render snapshot and publishes both departures', async () => {
  const restoreSize = sizeScopedPanes();
  for (const scope of [...'ABCDEFGH'].reverse()) {
    writeWorkspacePreference(keys, scope === 'G' ? editedFit('b') : fit(), scopedWorkspaceStorage(scope));
  }
  const view = (left: string, right: string) => <ScopeProviders>
    <ScopedPane scope={left} name="Left" />
    <ScopedPane scope={right} name="Right" />
  </ScopeProviders>;
  const mounted = render(view('X', 'Y'));
  const pane = (name: string) => within(screen.getByRole('region', { name }));
  try {
    await pane('Right').findByRole('tab', { name: 'a' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const draws = vi.spyOn(DockviewApi.prototype, 'fromJSON');
    const writes = vi.spyOn(Storage.prototype, 'setItem');
    fireEvent.click(pane('Left').getByRole('radio', { name: 'Edited' }));
    fireEvent.click(pane('Right').getByRole('radio', { name: 'Edited' }));
    draws.mockClear();
    mounted.rerender(view('A', 'G'));
    expect(pane('Right').getByRole('radio', { name: 'Edited' })).toBeChecked();
    expect(pane('Right').queryByRole('tab', { name: 'b' })).not.toBeInTheDocument();
    expect(draws).toHaveBeenCalledTimes(2);
    expect(new Set(draws.mock.contexts).size).toBe(2);
    expect(readScope('X')?.preset).toBe('edited');
    expect(readScope('Y')?.preset).toBe('edited');
    expect(readScope('G')).toBeNull();
    pagehide();
    const indexWrites = () => writes.mock.calls.filter(([key]) => key === indexKey);
    expect(indexWrites()).toHaveLength(2);
    fireEvent.click(pane('Right').getByRole('radio', { name: 'Base' }));
    pagehide();
    expect(indexWrites()).toHaveLength(3);
    expect(readScope('G')?.preset).toBe('base');
  } finally {
    mounted.unmount();
    restoreSize();
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});

it.each([false, true])('leaves a shared scope after both panes saved without another write (evicted=%s)', async evicted => {
  const restoreSize = sizeScopedPanes();
  const view = (left: string) => <ScopeProviders>
    <ScopedPane scope={left} name="Left" />
    <ScopedPane scope="S" name="Right" />
  </ScopeProviders>;
  const mounted = render(view('S'));
  const pane = (name: string) => within(screen.getByRole('region', { name }));
  try {
    await pane('Right').findByRole('tab', { name: 'a' });
    fireEvent.click(pane('Left').getByRole('radio', { name: 'Edited' }));
    pagehide();
    const rightTab = pane('Right').getByRole('tab', { name: 'b' });
    rightTab.focus();
    fireEvent.keyDown(rightTab, { key: 'Enter' });
    pagehide();
    expect(readScope('S')).toMatchObject({ preset: 'base', layout: { root: { active: 'b' } } });
    for (const scope of evicted ? 'ABCDEFGH' : 'A') {
      writeWorkspacePreference(keys, fit(), scopedWorkspaceStorage(scope));
    }
    const before = localStorage.getItem(indexKey);
    const writes = vi.spyOn(Storage.prototype, 'setItem');
    writes.mockClear();
    mounted.rerender(view('A'));
    expect(localStorage.getItem(indexKey)).toBe(before);
    expect(writes).not.toHaveBeenCalled();
  } finally {
    mounted.unmount();
    restoreSize();
    vi.restoreAllMocks();
  }
});

it('does not save an untouched workspace when declarations change', async () => {
  const workspace = await mountScopes(false, [['A', fit()]]);
  try {
    workspace.update({ scope: 'A', ids: ['a'] });
    act(() => vi.advanceTimersByTime(400));
    workspace.dispose();
    expect(workspace.writes()).toEqual([]);
  } finally {
    workspace.dispose();
  }
});

it('saves a declaration change once after the opening’s local edit has flushed', async () => {
  const workspace = await mountScopes(false, [['A', fit()]]);
  try {
    chooseEdited();
    pagehide();
    expect(workspace.writes()).toHaveLength(1);
    expect(readScope('A')?.preset).toBe('edited');

    workspace.update({ scope: 'A', ids: ['a', 'b', 'c'] });
    act(() => vi.advanceTimersByTime(400));
    expect(workspace.writes()).toHaveLength(2);
    expect(readScope('A')?.layout).toMatchObject({ root: { panels: expect.arrayContaining(['c']) } });
    workspace.dispose();
    expect(workspace.writes()).toHaveLength(2);
  } finally {
    workspace.dispose();
  }
});
