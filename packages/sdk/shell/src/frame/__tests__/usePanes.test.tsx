import { act, renderHook } from '@testing-library/react';
import type { FocusEvent } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { useMainTab } from '@ap/kernel/host';
import { usePanes } from '../usePanes';

/** A control of the shell, outside the screens, has the focus and goes away. Whoever takes a loss has acted at the end. */
async function losesFocus({ onFocus }: ReturnType<typeof usePanes>) {
  const control = document.createElement('button');
  document.body.append(control);
  control.addEventListener('focus', event => { onFocus({ target: control, nativeEvent: event } as unknown as FocusEvent); });
  await act(async () => { control.focus(); });
  await act(async () => { control.remove(); await new Promise(done => { setTimeout(done, 5); }); });
}
const area = { current: document.createElement('div') };

vi.mock('../TabDock', () => new Promise(() => {}));
afterEach(() => { document.body.replaceChildren(); });

it.each([[false, 'platform-main'], [true, '']])('a lost focus waits for the list and the dock only at the address of a menu (%s)', async (page, id) => {
  document.body.innerHTML = '<main id="platform-main" tabindex="-1"></main>';
  const mainTab = { tab: 't', sides: [{ id: 'x' }, { id: 'y' }], focusRequest: null } as unknown as ReturnType<typeof useMainTab>;
  const { result } = renderHook(() => usePanes({ area, working: 'main', mainTab, owner: "owner", arranged: { tab: null, sides: null, share: 50, dock: null }, covered: false, gaveUp: false, page }));
  await losesFocus(result.current);
  expect(document.activeElement?.id).toBe(id);

  const { shown } = result.current;
  if (shown?.kind === 'pair' || shown === null) {
    // @ts-expect-error A concealed pair has no splitter.
    void (() => shown.splitter);
    // @ts-expect-error A concealed pair cannot stack.
    void (() => shown.stacked);
  }
});

it('waits for the requested pair before giving up a lost focus', async () => {
  document.body.innerHTML = '<main id="platform-main" tabindex="-1"></main>';
  const address = (sides: { id: string }[]) => ({ tab: 't', sides, focusRequest: null }) as unknown as ReturnType<typeof useMainTab>;
  const { result, rerender } = renderHook(({ mainTab, confirmed }) => usePanes({ area, working: 'main',
    mainTab, owner: "owner", arranged: { tab: 't', sides: confirmed ? JSON.stringify(['x']) : '[]', share: 30, dock: null },
    covered: false, gaveUp: false, page: true,
  }), { initialProps: { mainTab: address([]), confirmed: false } });
  rerender({ mainTab: address([{ id: 'x' }]), confirmed: false });
  expect(Object.keys(result.current.shown?.places ?? {}).filter(pane => result.current.shown?.places[pane]?.visible)).toEqual(['']);
  await losesFocus(result.current);
  expect(document.activeElement?.id).toBe('');
  rerender({ mainTab: address([{ id: 'x' }]), confirmed: true });
  await act(async () => {});
  expect(document.activeElement?.id).toBe('platform-main');
});
