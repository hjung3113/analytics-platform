import { renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { useMainTab } from '@ap/kernel/host';
import { usePanes } from '../usePanes';

vi.mock('../TabDock', () => new Promise(() => {}));
afterEach(() => { document.body.replaceChildren(); });

it.each([[false, 'platform-main'], [true, '']])('a focus that a card has left waits for the list and the dock only at the address of a menu (%s)', (page, id) => {
  document.body.innerHTML = '<main id="platform-main" tabindex="-1"></main>';
  const mainTab = { tab: 't', sides: [{ id: 'x' }, { id: 'y' }], focusRequest: null } as unknown as ReturnType<typeof useMainTab>;
  const { result, rerender } = renderHook(() => usePanes({ mainTab, arranged: { tab: null, sides: null, share: 50, dock: null }, covered: false, gaveUp: false, page }));
  result.current.onFocusLeft();
  rerender();
  expect(document.activeElement?.id).toBe(id);
});
