import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { useMainTab } from '@ap/kernel/host';
import { usePanes } from '../usePanes';

vi.mock('../TabDock', () => new Promise(() => {}));
afterEach(() => { document.body.replaceChildren(); });

it.each([[false, 'platform-main'], [true, '']])('a lost focus waits for the list and the dock only at the address of a menu (%s)', (page, id) => {
  document.body.innerHTML = '<main id="platform-main" tabindex="-1"></main>';
  const mainTab = { tab: 't', sides: [{ id: 'x' }, { id: 'y' }], focusRequest: null } as unknown as ReturnType<typeof useMainTab>;
  const { result } = renderHook(() => usePanes({ mainTab, arranged: { tab: null, sides: null, share: 50, dock: null }, covered: false, gaveUp: false, page }));
  act(() => { result.current.loseFocus(); });
  expect(document.activeElement?.id).toBe(id);
});
