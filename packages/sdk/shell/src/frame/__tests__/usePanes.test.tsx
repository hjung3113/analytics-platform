import { renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { useMainTab } from '@ap/kernel/host';
import { usePanes } from '../usePanes';

vi.mock('../TabDock', () => new Promise(() => {}));
afterEach(() => { document.body.replaceChildren(); });

it.each([[false, 'platform-main'], [true, '']])('a focus that a card has left waits for the dock only where one can be drawn (%s)', (dockable, id) => {
  document.body.innerHTML = '<main id="platform-main" tabindex="-1"></main>';
  const mainTab = { tab: 't', sides: [{ id: 'x' }, { id: 'y' }], focusRequest: null } as unknown as ReturnType<typeof useMainTab>;
  const { result, rerender } = renderHook(() => usePanes({ mainTab, arranged: { tab: null, share: 50, dock: null }, covered: false, gaveUp: false, dockable }));
  result.current.onFocusLeft();
  rerender();
  expect(document.activeElement?.id).toBe(id);
});
