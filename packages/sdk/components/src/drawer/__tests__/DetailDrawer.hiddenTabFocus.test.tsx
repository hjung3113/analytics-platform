import { act, cleanup, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { DetailDrawer } from '../DetailDrawer';

function installLeakCounter() {
  const listeners = new Set<string>();
  const fnIds = new WeakMap<EventListenerOrEventListenerObject, number>();
  let nextFnId = 0;
  const listenerKey = (type: string, fn: EventListenerOrEventListenerObject | null, opts?: boolean | AddEventListenerOptions) => {
    const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
    const id = fn ? (fnIds.get(fn) ?? (() => { const next = ++nextFnId; fnIds.set(fn, next); return next; })()) : 0;
    return `${type}:${id}:${capture}`;
  };

  const origAdd = document.addEventListener.bind(document);
  const origRemove = document.removeEventListener.bind(document);
  const isTrackerStack = () => /useFocusFrame\.ts[:)]/.test(new Error().stack ?? '');
  const trackerEventTypes = new Set(['blur', 'focusin', 'pointerdown', 'pointerup', 'pointercancel']);
  const trackerListeners = new Set<string>();
  vi.spyOn(document, 'addEventListener').mockImplementation((type, listener, options) => {
    const key = listenerKey(type, listener, options);
    if (trackerEventTypes.has(type) && isTrackerStack()) {
      listeners.add(key);
      trackerListeners.add(key);
    }
    return origAdd(type, listener, options);
  });
  vi.spyOn(document, 'removeEventListener').mockImplementation((type, listener, options) => {
    const key = listenerKey(type, listener, options);
    if (trackerListeners.has(key)) {
      listeners.delete(key);
      trackerListeners.delete(key);
    }
    return origRemove(type, listener, options);
  });

  const activeObservers = new Set<MutationObserver>();
  const OrigMO = globalThis.MutationObserver;
  class TrackedMutationObserver extends OrigMO {
    private readonly tracked = isTrackerStack();
    override observe(target: Node, options?: MutationObserverInit) {
      if (this.tracked) activeObservers.add(this);
      super.observe(target, options);
    }
    override disconnect() {
      activeObservers.delete(this);
      super.disconnect();
    }
  }
  vi.stubGlobal('MutationObserver', TrackedMutationObserver);

  const pendingTimers = new Set<ReturnType<typeof setTimeout>>();
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
    const tracked = isTrackerStack();
    const id = origSetTimeout((...cbArgs: unknown[]) => {
      pendingTimers.delete(id);
      if (typeof handler === 'function') handler(...cbArgs);
    }, timeout, ...args);
    if (tracked) pendingTimers.add(id);
    return id;
  }) as unknown as typeof setTimeout);
  vi.spyOn(globalThis, 'clearTimeout').mockImplementation(((id?: ReturnType<typeof setTimeout>) => {
    if (id !== undefined) pendingTimers.delete(id);
    return origClearTimeout(id);
  }) as unknown as typeof clearTimeout);

  return {
    counts: () => ({
      listeners: listeners.size,
      observers: activeObservers.size,
      timers: pendingTimers.size,
    }),
  };
}

const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'home' })],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{
    id: 'home', primary: true, group: groupId('overview'), label: { ko: 'home', en: 'home' }, description: { ko: '', en: '' }, path: '/', icon: House,
    permission: 'platform:view' as const, requiresScope: false, context: noContext, pageType: 'overview' as const,
    features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [],
  }],
});
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });

let leakCounter: ReturnType<typeof installLeakCounter>;

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  leakCounter = installLeakCounter();
});

afterEach(() => {
  cleanup();
  const counts = leakCounter.counts();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  expect(counts).toEqual({ listeners: 0, observers: 0, timers: 0 });
});

function SlotHost() {
  const slot = useDetailPanelSlotHost();
  return <aside ref={slot.ref} aria-label="상세 패널" />;
}

const tree = (ui: ReactNode) => (
  <I18nProvider>
    <PlatformProvider adapter={adapter} registry={registry}>
      <DetailPanelSlotProvider>{ui}<SlotHost /></DetailPanelSlotProvider>
    </PlatformProvider>
  </I18nProvider>
);

describe('DetailDrawer hidden tabpanel focus recovery (#4819)', () => {
  it('6. tabpanel focused, controlled tab changes by address, native blur (React silent): selected tab takes focus', async () => {
    const tabs = [
      { id: 'a', label: '속성', content: <p>속성 본문</p> },
      { id: 'b', label: '이력', content: <p>이력 본문</p> },
    ];
    const scene = (tab: string) => tree(
      <DetailDrawer title="상세" onClose={() => {}} tab={tab} tabs={tabs} />,
    );

    const view = render(scene('b'));
    const dialog = await screen.findByRole('dialog');
    const tabpanelB = within(dialog).getByRole('tabpanel');
    tabpanelB.focus();
    expect(document.activeElement).toBe(tabpanelB);

    // Controlled tab changes (e.g. history Back): Radix TabsContent keeps the div connected and sets `hidden`.
    view.rerender(scene('a'));
    expect(tabpanelB.isConnected).toBe(true);
    expect(tabpanelB.closest('[hidden]')).not.toBeNull();

    // Chrome sends native blur (relatedTarget null, activeElement BODY, React silent) in its own task after commit.
    const origDesc = Object.getOwnPropertyDescriptor(Document.prototype, 'activeElement')!;
    let dropped = true;
    vi.spyOn(document, 'activeElement', 'get').mockImplementation(() => {
      const real = origDesc.get!.call(document);
      if (real !== tabpanelB) dropped = false;
      return dropped ? document.body : real;
    });
    act(() => {
      tabpanelB.dispatchEvent(new FocusEvent('blur', { bubbles: false, relatedTarget: null }));
    });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });

    const tabA = within(dialog).getByRole('tab', { name: '속성', selected: true });
    expect(document.activeElement).toBe(tabA);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  });
});
