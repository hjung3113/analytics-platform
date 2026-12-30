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

it('a focus lost while the first screen goes back beside another one follows that screen to its new card', async () => {
  document.body.innerHTML = '<main id="platform-main" tabindex="-1"></main><section id="platform-side-x" tabindex="-1"></section>';
  const address = (first: string | undefined, sides: { id: string }[]) => ({ tab: 't', first, sides, focusRequest: null }) as unknown as ReturnType<typeof useMainTab>;
  const { result, rerender } = renderHook(({ mainTab, confirmed }) => usePanes({ area, working: 'main',
    mainTab, owner: 'owner', arranged: { tab: 't', sides: confirmed ? JSON.stringify(['x']) : '[]', share: 30, dock: null },
    covered: false, gaveUp: false, page: true,
  }), { initialProps: { mainTab: address('x', []), confirmed: false } });
  const { onFocus } = result.current;
  const control = document.createElement('button');
  document.getElementById('platform-main')!.append(control);
  control.addEventListener('focus', event => { onFocus({ target: control, nativeEvent: event } as unknown as FocusEvent, ''); });
  await act(async () => { control.focus(); });
  rerender({ mainTab: address(undefined, [{ id: 'x' }]), confirmed: false });
  await act(async () => { control.remove(); await new Promise(done => { setTimeout(done, 5); }); });
  expect(document.activeElement).toBe(document.body);
  rerender({ mainTab: address(undefined, [{ id: 'x' }]), confirmed: true });
  await act(async () => {});
  expect(document.activeElement?.id).toBe('platform-side-x');
});

it('a control of the host that takes the focus over from the loading cover at once stays the control of the host', async () => {
  document.body.innerHTML = '<main id="platform-main" tabindex="-1"></main><div id="cover" tabindex="-1"></div><button>host tool</button>';
  const mainTab = { tab: 't', sides: [{ id: 'x' }], focusRequest: null } as unknown as ReturnType<typeof useMainTab>;
  const { result, rerender } = renderHook(({ confirmed }) => usePanes({ area, working: 'main',
    mainTab, owner: 'owner', arranged: { tab: 't', sides: confirmed ? JSON.stringify(['x']) : '[]', share: 30, dock: null },
    covered: false, gaveUp: false, page: true,
  }), { initialProps: { confirmed: false } });
  const cover = document.getElementById('cover')!;
  const tool = document.querySelector('button')!;
  cover.addEventListener('focus', () => { tool.focus(); });
  act(() => { result.current.skipToContent(cover); });
  expect(document.activeElement).toBe(tool);
  await act(async () => { tool.remove(); await new Promise(done => { setTimeout(done, 5); }); });
  rerender({ confirmed: true });
  await act(async () => { await new Promise(done => { setTimeout(done, 5); }); });
  expect(document.activeElement).toBe(document.body);
});
