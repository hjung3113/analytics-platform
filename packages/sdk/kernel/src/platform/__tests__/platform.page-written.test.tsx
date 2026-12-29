import { useState } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry, useUnsavedGuard } from '../../index';
import { useHostPlatform, useLeaveRequest, type LeaveRequest } from '../../host';
import { noContext, testAdapter, testSession, testSpace } from '../../testing';
import { groupId, spaceId } from '@ap/contracts';

// `setPage`'s `onWritten` runs once when that very write reaches the address: at once for a free write, after the confirm for a
// held one, and never for a write the person keeps out («머무르기»), a write dropped while another is held, or a no-op write.
// A screen ties what a move does (close a panel, open the next one) to the write, not to an address value it might share.
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'editor' })],
  groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'G' }, icon: House, space: spaceId('mars') }],
  menus: [{
    id: 'editor', path: '/mars/editor', pageKeys: ['q', 't'], primary: true, group: groupId('g'), label: { ko: 'editor', en: 'editor' },
    description: { ko: '', en: '' }, icon: House, permission: 'platform:view' as const, requiresScope: false, context: noContext,
    pageType: 'overview' as const, features: { export: false, savedView: false, annotate: false, compare: false },
  }],
});
const session = testSession(['platform:view']);
let platform: ReturnType<typeof useHostPlatform>;
let request: LeaveRequest | null = null;
let setDirty: (dirty: boolean) => void = () => {};
function Probe() {
  platform = useHostPlatform();
  request = useLeaveRequest();
  const [dirty, update] = useState(false);
  setDirty = update;
  useUnsavedGuard(dirty, { leaves: 'address' });
  return null;
}
const here = () => window.location.pathname + window.location.search;
function mount() {
  window.history.replaceState(null, '', '/mars/editor');
  render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry}><Probe /></PlatformProvider></I18nProvider>);
}
afterEach(() => { cleanup(); request = null; window.history.replaceState(null, '', '/'); });

describe('setPage onWritten', () => {
  it('runs once, after the address holds a free write', () => {
    mount();
    const seen: string[] = [];
    act(() => platform.setPage({ q: 'x' }, { onWritten: () => { seen.push(here()); } }));
    expect(seen).toEqual(['/mars/editor?v=1&q=x']);
  });

  it('never runs for a write that changes nothing', () => {
    mount();
    act(() => platform.setPage({ q: 'x' }));
    const onWritten = vi.fn();
    act(() => platform.setPage({ q: 'x' }, { onWritten }));
    expect(onWritten).not.toHaveBeenCalled();
  });

  it('waits for a held write: never after «머무르기», once after the confirm', () => {
    mount();
    act(() => setDirty(true));
    const kept = vi.fn();
    act(() => platform.setPage({ q: 'kept' }, { onWritten: kept }));
    expect(request).not.toBeNull();
    expect(kept).not.toHaveBeenCalled();
    act(() => request!.cancel());
    expect(kept).not.toHaveBeenCalled();
    // A later write to the same address is its own write: the cancelled one's callback stays gone.
    const later = vi.fn();
    act(() => platform.setPage({ q: 'kept' }, { onWritten: later }));
    act(() => request!.confirm());
    expect(here()).toBe('/mars/editor?v=1&q=kept');
    expect(kept).not.toHaveBeenCalled();
    expect(later).toHaveBeenCalledTimes(1);
  });

  it('a write dropped while another is held never runs; the held one runs on its confirm', () => {
    mount();
    act(() => setDirty(true));
    const first = vi.fn();
    const second = vi.fn();
    act(() => platform.setPage({ q: 'first' }, { onWritten: first }));
    act(() => platform.setPage({ t: 'second' }, { onWritten: second }));
    act(() => request!.confirm());
    expect(here()).toBe('/mars/editor?v=1&q=first');
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
  });

  it('evaluates canWrite before history and onWritten, and writes nothing when it returns false', () => {
    mount();
    const order: string[] = [];
    const push = vi.spyOn(window.history, 'pushState').mockImplementation((...args) => {
      order.push('history');
      return History.prototype.pushState.apply(window.history, args);
    });
    try {
      act(() => platform.setPage({ q: 'allowed' }, {
        canWrite: () => { order.push('canWrite'); return true; },
        onWritten: () => { order.push('onWritten'); },
      }));
      expect(order).toEqual(['canWrite', 'history', 'onWritten']);
      expect(here()).toBe('/mars/editor?v=1&q=allowed');

      // No-op write skips both canWrite and onWritten.
      const noopCanWrite = vi.fn(() => true);
      const noopWritten = vi.fn();
      act(() => platform.setPage({ q: 'allowed' }, { canWrite: noopCanWrite, onWritten: noopWritten }));
      expect(noopCanWrite).not.toHaveBeenCalled();
      expect(noopWritten).not.toHaveBeenCalled();

      // Free write vetoed by canWrite writes nothing and suppresses onWritten.
      order.length = 0;
      const vetoedWritten = vi.fn(() => { order.push('onWritten'); });
      act(() => platform.setPage({ q: 'vetoed' }, {
        canWrite: () => { order.push('canWrite'); return false; },
        onWritten: vetoedWritten,
      }));
      expect(order).toEqual(['canWrite']);
      expect(here()).toBe('/mars/editor?v=1&q=allowed');
      expect(vetoedWritten).not.toHaveBeenCalled();

      // Replace skips the guard but still respects canWrite.
      order.length = 0;
      act(() => setDirty(true));
      act(() => platform.setPage({ q: 'replace-vetoed' }, {
        replace: true,
        canWrite: () => { order.push('canWrite'); return false; },
        onWritten: () => { order.push('onWritten'); },
      }));
      expect(order).toEqual(['canWrite']);
      expect(here()).toBe('/mars/editor?v=1&q=allowed');

      // Guarded push re-evaluates canWrite after confirm; a stale confirm writes nothing.
      let stillValid = true;
      const staleWritten = vi.fn();
      act(() => platform.setPage({ q: 'stale' }, { canWrite: () => stillValid, onWritten: staleWritten }));
      expect(request).not.toBeNull();
      stillValid = false;
      act(() => request!.confirm());
      expect(here()).toBe('/mars/editor?v=1&q=allowed');
      expect(staleWritten).not.toHaveBeenCalled();
    } finally {
      push.mockRestore();
    }
  });
});
