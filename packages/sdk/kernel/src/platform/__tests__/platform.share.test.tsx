import { act, cleanup, render, waitFor } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { groupId, type Session, type ShareSnapshotStore } from '@ap/contracts';
import { createBasePathLocation } from '../../context/location';
import { I18nProvider } from '../../i18n';
import { buildShareLink, useHostPlatform, useShareArrival } from '../../host';
import { createRegistry } from '../../registry/registry';
import { noContext, testAdapter, testMenu, testSession, testSpace } from '../../testing';
import { PlatformProvider } from '../platform';

const group = groupId('overview');
const menu = testMenu({ id: 'report', path: '/report', context: noContext, pageKeys: ['tag'] });
const space = testSpace({ homeMenuId: menu.id });
const registry = createRegistry({
  spaces: [space],
  groups: [{ id: group, label: { ko: '그룹', en: 'Group' }, icon: House, space: space.id }],
  menus: [menu, testMenu({ id: 'other', path: '/other', primary: false })],
});
const entry = '/share/0123456789AbCdEf';
const href = '/mars/report?v=1&tag=private-conditions';
const payload = { menuId: menu.id, href, issuedAt: 123, expiresAt: 456 };

function mount(options: { allowed?: boolean; opened?: typeof payload; open?: ShareSnapshotStore['open']; startAt?: string; withStore?: boolean } = {}) {
  const location = createBasePathLocation('/platform/');
  window.history.replaceState(null, '', '/platform' + (options.startAt ?? entry));
  const replace = vi.spyOn(location, 'replace');
  let session = testSession(options.allowed === false ? [] : ['platform:view']);
  const listeners = new Set<() => void>();
  const adapter = testAdapter({ session: () => session, subscribe: listener => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  } });
  const open = options.open ?? (async () => ({ ok: true as const, value: options.opened ?? payload }));
  const store: ShareSnapshotStore = {
    open, issue: async () => ({ ok: false, reason: 'unavailable' }), revoke: async () => ({ ok: false, reason: 'unavailable' }),
  };
  const frames: ReturnType<typeof useHostPlatform>[] = [];
  let state: ReturnType<typeof useShareArrival>;
  function Probe() {
    frames.push(useHostPlatform());
    state = useShareArrival();
    return null;
  }
  render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter} location={location} shareSnapshots={options.withStore === false ? undefined : store}><Probe /></PlatformProvider></I18nProvider>);
  const changeSession = (next: Session) => {
    session = next;
    for (const listener of listeners) listener();
  };
  return { location, replace, frames, status: () => state, last: () => frames.at(-1)!, changeSession };
}

afterEach(cleanup);

describe('short share arrival', () => {
  it.each([
    { allowed: false, opened: payload },
    { allowed: true, opened: { ...payload, menuId: 'other' } },
  ])('keeps conditions out of location and every rendered screen on denial ($allowed, $opened.menuId)', async options => {
    const { frames, last, location, replace, status } = mount(options);
    await waitFor(() => expect(status().kind).toBe('unavailable'));
    expect(location.read()).toBe(entry);
    expect(replace).not.toHaveBeenCalled();
    expect(last().platformScreen).toBe('share');
    expect(frames.every(frame => frame.route === null && frame.page.length === 0
      && frame.global.scopeId === null && !frame.appliedUrl.includes('private-conditions'))).toBe(true);
  });

  it('replaces under the base path and shows the notice only for the arrival visit', async () => {
    const { last, location, status } = mount();
    await waitFor(() => expect(status().kind).toBe('done'));
    expect(window.location.pathname).toBe('/platform/mars/report');
    expect(location.read()).toBe(href);
    expect(last().page).toEqual([['tag', 'private-conditions']]);
    expect(last().arrivalNotice).toEqual({ kind: 'share', issuedAt: 123 });
    expect(location.readState?.()).toBeNull();
    act(() => { last().navigate('/mars/other'); });
    act(() => { last().navigate(href); });
    expect(last().arrivalNotice).toBeNull();
  });

  it('does not restore the notice when the destination is loaded afresh', async () => {
    const { status } = mount();
    await waitFor(() => expect(status().kind).toBe('done'));
    cleanup();
    const { last } = mount({ startAt: href });
    expect(last().arrivalNotice).toBeNull();
    expect(last().page).toEqual([['tag', 'private-conditions']]);
  });

  it.each([{ withStore: false }, { startAt: '/share/bad-id' }])('is unavailable without an eligible store request (%j)', options => {
    const open = vi.fn<ShareSnapshotStore['open']>();
    const { status, last } = mount({ ...options, open });
    expect(status().kind).toBe('unavailable');
    expect(last().platformScreen).toBe('share');
    expect(open).not.toHaveBeenCalled();
  });

  it('retries an open transport failure', async () => {
    const open = vi.fn<ShareSnapshotStore['open']>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ok: true, value: payload });
    const { status } = mount({ open });
    await waitFor(() => expect(status().kind).toBe('error'));
    const error = status();
    if (error.kind === 'error') act(error.retry);
    await waitFor(() => expect(status().kind).toBe('done'));
  });

  it.each(['u1', 'u2'])('discards an open that settles after a session notice (next user %s)', async userId => {
    type Open = Awaited<ReturnType<ShareSnapshotStore['open']>>;
    let resolveLate!: (result: Open) => void;
    const late = new Promise<Open>(resolve => { resolveLate = resolve; });
    const open = vi.fn<ShareSnapshotStore['open']>()
      .mockReturnValueOnce(late)
      .mockResolvedValueOnce({ ok: false, reason: 'unavailable' });
    const { changeSession, location, replace, status } = mount({ open });
    await waitFor(() => expect(open).toHaveBeenCalledWith(entry.split('/').at(-1), expect.any(AbortSignal)));
    await act(async () => {
      changeSession(testSession(['platform:view'], { user: { id: userId } }));
      resolveLate({ ok: true, value: payload });
    });
    await waitFor(() => expect(status().kind).toBe('unavailable'));
    expect(open.mock.calls[0]?.[1]?.aborted).toBe(true);
    expect(replace).not.toHaveBeenCalled();
    expect(location.read()).toBe(entry);
  });

  it('keeps the serialized app href when only the copied length exceeds the bound', async () => {
    const { last, status } = mount();
    await waitFor(() => expect(status().kind).toBe('done'));
    const platform = last();
    expect(buildShareLink({
      kind: 'conditions', route: platform.route, global: platform.global, page: platform.page,
      absoluteUrl: platform.absoluteUrl, maxLength: 5,
    })).toEqual({ ok: false, reason: 'too-long', appHref: href });
  });
});
