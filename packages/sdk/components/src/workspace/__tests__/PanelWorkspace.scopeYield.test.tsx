import { act, fireEvent, screen } from '@testing-library/react';
import { startTransition } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { WORKSPACE_WRITE_DELAY_MS } from '../state/storage';
import { ScopeProviders, ScopedPane, sizeScopedPanes } from './scope-concurrent/test-support';
import { chooseEdited, indexKey, readScope } from './test-support';

it('C15 publishes a departing edit once when its timer fires after planning', async () => {
  const restoreSize = sizeScopedPanes();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const writes = vi.spyOn(Storage.prototype, 'setItem');
  const indexWrites = () => writes.mock.calls.filter(([key]) => key === indexKey);
  let probed = false;
  function TimerProbe({ scope }: { scope: string }) {
    if (scope === 'B' && !probed) {
      probed = true;
      // This sibling renders after WorkspaceBody has planned and before the layout effects publish it.
      expect(screen.getByRole('radio', { name: 'Edited' })).toBeChecked();
      expect(indexWrites()).toHaveLength(0);
      vi.advanceTimersByTime(WORKSPACE_WRITE_DELAY_MS);
      expect(indexWrites()).toHaveLength(1);
    }
    return null;
  }
  const view = (scope: string) => <ScopeProviders>
    <ScopedPane scope={scope} name="Workspace" />
    <TimerProbe scope={scope} />
  </ScopeProviders>;
  try {
    await act(async () => root.render(view('A')));
    await screen.findByRole('tab', { name: 'a' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    chooseEdited();
    await act(async () => startTransition(() => root.render(view('B'))));
    expect(probed).toBe(true);
    expect(indexWrites()).toHaveLength(1);
    expect(readScope('A')?.preset).toBe('edited');
    expect(screen.getByRole('radio', { name: 'Base' })).toBeChecked();
    fireEvent(window, new Event('pagehide'));
    expect(indexWrites()).toHaveLength(1);
  } finally {
    act(() => root.unmount());
    container.remove();
    restoreSize();
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});
