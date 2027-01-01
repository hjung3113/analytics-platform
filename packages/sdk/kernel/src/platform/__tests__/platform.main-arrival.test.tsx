import { act, render, waitFor } from '@testing-library/react';
import { House } from 'lucide-react';
import { StrictMode, useState, type ComponentType } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { contextCapabilities, groupId, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, useUnsavedGuard } from '../../index';
import { PaneScreenProvider, useHostPlatform, useLeaveRequest, useMainArrival, useMainTab } from '../../host';
import { testAdapter, testSession, testSpace } from '../../testing';

const Page = () => null;
const entry = (id: string, primary = false) => ({
  id, path: `/mars/${id}`, group: groupId('g'), label: { ko: id, en: id }, description: { ko: '', en: '' }, icon: House,
  component: Page as unknown as React.LazyExoticComponent<ComponentType<{ params: Record<string, string> }>>,
  permission: 'platform:view' as const, requiresScope: false, context: contextCapabilities({ time: 'apply' }),
  pageType: 'management' as const, features: { export: false, savedView: false, annotate: false, compare: false, board: true },
  pageKeys: ['part'], primary,
});
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'a' })],
  groups: [{ id: groupId('g'), label: { ko: 'g', en: 'g' }, icon: House, space: spaceId('mars') }],
  menus: [entry('a', true), entry('b')],
});

afterEach(() => { window.history.replaceState(null, '', '/'); });

describe('useMainArrival', () => {
  it('turns false synchronously on navigate, Back, same-URL re-entry, and person change; stays true while a guarded write is held', async () => {
    const sessionA = testSession(['platform:view']);
    const sessionB = { ...sessionA, user: { ...sessionA.user, id: 'user-b' } };
    let arrival: (() => boolean) | null = null;
    let host!: ReturnType<typeof useHostPlatform>;
    let main!: ReturnType<typeof useMainTab>;
    let leave!: ReturnType<typeof useLeaveRequest>;
    let setDirty!: (dirty: boolean) => void;
    let paneArrival: (() => boolean) | null | undefined;

    function Probe() {
      arrival = useMainArrival();
      host = useHostPlatform();
      main = useMainTab();
      leave = useLeaveRequest();
      const [dirty, updateDirty] = useState(false);
      setDirty = updateDirty;
      useUnsavedGuard(dirty);
      return <PaneScreenProvider screen={{ menuId: 'a', params: {}, query: '' }} paneId="p1" paneLabel="p1" onChange={() => {}} onLeave={() => {}}>
        <PaneProbe />
      </PaneScreenProvider>;
    }
    function PaneProbe() {
      paneArrival = useMainArrival();
      return null;
    }

    window.history.replaceState(null, '', '/board?sheet=s1');
    const view = render(
      <StrictMode><I18nProvider><PlatformProvider adapter={testAdapter({ session: () => sessionA })} registry={registry} mainTabs>
        <Probe />
      </PlatformProvider></I18nProvider></StrictMode>,
    );

    expect(paneArrival).toBeNull();
    const first = arrival!;
    expect(first()).toBe(true);

    // Synchronous invalidation before React commits
    let sameTurnAfterNav = true;
    act(() => {
      host.navigate('/mars/a?v=1');
      sameTurnAfterNav = first();
    });
    expect(sameTurnAfterNav).toBe(false);
    const onA = arrival!;
    expect(onA).not.toBe(first);
    expect(onA()).toBe(true);

    // Re-entering the exact same /board?sheet=s1 produces a fresh arrival token
    act(() => { host.navigate('/board?sheet=s1'); });
    const secondBoard = arrival!;
    expect(secondBoard).not.toBe(first);
    expect(secondBoard()).toBe(true);

    // Back synchronously invalidates secondBoard before React commits
    let sameTurnAfterBack = true;
    await act(async () => {
      const popped = new Promise(resolve => { window.addEventListener('popstate', resolve, { once: true }); });
      window.history.back();
      await popped;
      sameTurnAfterBack = secondBoard();
    });
    expect(sameTurnAfterBack).toBe(false);
    await waitFor(() => { expect(window.location.pathname).toBe('/mars/a'); });

    // Held write keeps the arrival current through Stay, and TabWriteOptions.run can cancel on Leave
    act(() => { setDirty(true); });
    const heldArrival = arrival!;
    let allow = false;
    const onRefused = () => { refused += 1; };
    let refused = 0;
    act(() => { main.activate('t2', '/mars/b?v=1', [], { replace: true, run: () => allow, onRefused }); });
    expect(leave).not.toBeNull();
    expect(heldArrival()).toBe(true);
    act(() => { leave!.cancel(); });
    expect(heldArrival()).toBe(true);
    expect(window.location.pathname).toBe('/mars/a');

    // Confirming Leave invokes run(), which cancels the write when it returns false
    act(() => { main.activate('t2', '/mars/b?v=1', [], { replace: true, run: () => allow, onRefused }); });
    act(() => { leave!.confirm(); });
    expect(refused).toBe(1);
    expect(window.location.pathname).toBe('/mars/a');
    expect(heldArrival()).toBe(true);

    // Allowing run() completes the write and retires heldArrival
    allow = true;
    act(() => { main.activate('t2', '/mars/b?v=1', [], { replace: true, run: () => allow }); });
    act(() => { leave!.confirm(); });
    expect(window.location.pathname).toBe('/mars/b');
    expect(heldArrival()).toBe(false);

    // Person change retires the current arrival immediately
    const beforeSwitch = arrival!;
    expect(beforeSwitch()).toBe(true);
    view.rerender(
      <StrictMode><I18nProvider><PlatformProvider adapter={testAdapter({ session: () => sessionB })} registry={registry} mainTabs>
        <Probe />
      </PlatformProvider></I18nProvider></StrictMode>,
    );
    expect(beforeSwitch()).toBe(false);
    expect(arrival).not.toBe(beforeSwitch);
    expect(arrival!()).toBe(true);
  });
});
