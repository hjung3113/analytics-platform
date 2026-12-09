import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { House } from 'lucide-react';
import { useSyncExternalStore, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRegistry, I18nProvider, PlatformProvider, type AccessRequestSlot, type AccessRequestState } from '@ap/kernel';
import { useHostPlatform } from '@ap/kernel/host';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { groupId, spaceId, type PermissionRequestTarget, type ScopeCheck, type ScopeOption, type Session } from '@ap/contracts';
import { ScopeSelector } from '../ScopeSelector';
import { GlobalContextBar } from '../GlobalContextBar';

// Places (b) Scope selector and (d) room field of the blocked-place request (ADR-0154 decision 6). Synthetic names only (ADR-0151).
let pendingTargets: PermissionRequestTarget[] = [];
let pendingAnswer: 'known' | 'unknown' | 'checking' | 'error' = 'known';
const retrySpy = vi.fn();
const dialogs: PermissionRequestTarget[] = [];
const fakeSlot: AccessRequestSlot = {
  Pending: ({ target, children }: { target: PermissionRequestTarget; children: (state: AccessRequestState) => ReactNode }) => {
    if (pendingAnswer === 'checking') return <>{children({ pending: null, statusHref: null, read: 'checking' })}</>;
    if (pendingAnswer === 'error') return <>{children({ pending: null, statusHref: null, read: 'error', retry: retrySpy })}</>;
    const pending = pendingAnswer === 'unknown' ? null : pendingTargets.some(row => JSON.stringify(row) === JSON.stringify(target));
    return <>{children({ pending, statusHref: pending ? '/permission-requests?id=req-1' : null })}</>;
  },
  Dialog: ({ target, open, onOpenChange }) => {
    if (!open) return null;
    dialogs.push(target);
    return <div role="dialog" aria-label="fake request dialog">{JSON.stringify(target)}<button type="button" onClick={() => onOpenChange(false)}>close</button></div>;
  },
};

const partialAndFull: readonly ScopeOption[] = [
  { id: 'SITE-A', label: 'SITE-A', grantedRooms: 3, totalRooms: 3 },
  { id: 'SITE-B', label: 'SITE-B', grantedRooms: 2, totalRooms: 5 },
];
const grantTable = (scopes = partialAndFull): Session => ({ ...testSession(['platform:view'], { scopes }), requestableScopes: [{ id: 'SITE-C', label: 'SITE-C', totalRooms: 4 }] });

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage()); pendingTargets = []; pendingAnswer = 'known'; dialogs.length = 0; retrySpy.mockReset(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('place (b): Scope selector request items', () => {
  const registry = createRegistry({
    spaces: [testSpace()],
    groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
    menus: [{ id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: true, context: noContext, pageType: 'overview', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
  });
  const valid = async (): Promise<ScopeCheck> => ({ status: 'valid', grantedRooms: ['RA1', 'RA2', 'RA3'] });
  let path = '';
  function Path() { path = useHostPlatform().url; return null; }
  const mount = (session: Session, slot?: AccessRequestSlot) => render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session, validateScope: valid })} registry={registry} slots={slot ? { accessRequest: slot } : undefined}><ScopeSelector /><Path /></PlatformProvider></I18nProvider>);
  function openMenu() {
    const trigger = screen.getByRole('button', { name: /^Scope: SITE-A/ });
    act(() => { trigger.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 })); });
    return trigger;
  }

  it.each([
    ['no slot', grantTable(), undefined],
    ['a slot with a session that is not a grant-table source', testSession(['platform:view'], { scopes: partialAndFull }), fakeSlot],
  ] as const)('%s → today\'s menu without request items', async (_, session, slot) => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-A');
    mount(session, slot);
    openMenu();
    expect(await screen.findByRole('menuitemradio', { name: /SITE-B/ })).toBeTruthy();
    expect(screen.queryByText('권한 요청')).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /권한 없음/ })).toBeNull();
  });

  it('lists the partially granted and the requestable sites; a fully granted site gets no item', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-A');
    mount(grantTable(), fakeSlot);
    openMenu();
    expect(await screen.findByRole('menuitem', { name: 'SITE-B · 공정 3개 권한 없음' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'SITE-C · 공정 4개 권한 없음' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: /SITE-A ·/ })).toBeNull();
  });

  it('opens the dialog prefilled with the site after the menu closes, keeps the Scope, and returns focus to the trigger on close', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-A');
    mount(grantTable(), fakeSlot);
    const trigger = openMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'SITE-C · 공정 4개 권한 없음' }));
    // The dialog survives the menu closing: it is rendered outside the menu content.
    const dialog = await screen.findByRole('dialog', { name: 'fake request dialog' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(dialogs.at(-1)).toEqual({ kind: 'site', site: 'SITE-C' });
    expect(path).toContain('scopeId=SITE-A'); // requesting does not change the Context
    fireEvent.click(dialog.querySelector('button')!);
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it('omits the Site request row when the request href is null', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-A');
    mount(grantTable(), { ...fakeSlot, Pending: ({ target, children }) => <>{children({
      pending: false, statusHref: null, requestHref: target.kind === 'site' && target.site === 'SITE-C' ? null : undefined,
    })}</> });
    openMenu();
    expect(await screen.findByRole('menuitem', { name: 'SITE-B · 공정 3개 권한 없음' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: /SITE-C ·/ })).toBeNull();
  });

  it('navigates to a supplied Site request href without opening the dialog', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-A');
    const requestHref = '/permission-requests?site=SITE-C';
    mount(grantTable(), { ...fakeSlot, Pending: ({ children }) => <>{children({
      pending: false, statusHref: '/permission-requests?id=req-1', requestHref,
    })}</> });
    openMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'SITE-C · 공정 4개 권한 없음' }));
    await waitFor(() => expect(path).toBe(requestHref));
    expect(dialogs).toHaveLength(0);
  });

  it('an admin who may grant the site to themself gets a console row that leads to the prefilled grant form (#3764)', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-A');
    const grantHref = '/operations/permission-grants?v=1&grantCapability=scope.read&grantSite=SITE-C';
    mount(grantTable(), { ...fakeSlot, Pending: ({ target, children }) => <>{children({
      pending: false, statusHref: null, ...(target.kind === 'site' && target.site === 'SITE-C' ? { grantHref } : {}),
    })}</> });
    openMenu();
    expect(screen.queryByRole('menuitem', { name: 'SITE-B · 운영 콘솔에서 직접 부여' })).toBeNull();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'SITE-C · 운영 콘솔에서 직접 부여' }));
    await waitFor(() => expect(path).toBe(grantHref));
    expect(dialogs).toHaveLength(0);
  });

  it('a site with a pending request still offers the console row to an admin who may grant it (#3764)', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-A');
    const grantHref = '/operations/permission-grants?v=1&grantCapability=scope.read&grantSite=SITE-C';
    mount(grantTable(), { ...fakeSlot, Pending: ({ target, children }) => <>{children({
      pending: true, statusHref: '/permission-requests?id=req-1', ...(target.kind === 'site' && target.site === 'SITE-C' ? { grantHref } : {}),
    })}</> });
    openMenu();
    expect(await screen.findByRole('menuitem', { name: 'SITE-C · 검토 중' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'SITE-B · 운영 콘솔에서 직접 부여' })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: 'SITE-C · 운영 콘솔에서 직접 부여' }));
    await waitFor(() => expect(path).toBe(grantHref));
  });

  it('an unknown pending state (loading or failed read) lists the plain request items', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-A');
    pendingAnswer = 'unknown';
    mount(grantTable(), fakeSlot);
    openMenu();
    expect(await screen.findByRole('menuitem', { name: 'SITE-C · 공정 4개 권한 없음' })).toBeTruthy();
    expect(screen.queryByText(/검토 중/)).toBeNull();
  });

  it('while the read runs the site row keeps its place, busy and inert (#1933)', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-A');
    pendingAnswer = 'checking';
    mount(grantTable(), fakeSlot);
    openMenu();
    const row = await screen.findByRole('menuitem', { name: 'SITE-C · 요청 상태 확인 중' });
    expect(row.getAttribute('aria-disabled')).toBe('true');
    expect(row.getAttribute('data-access-request')).toBe('checking');
    fireEvent.click(row);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a retry from the menu keeps the failure rows (busy retry row, usable request row) and returns focus to the request row (#1933 review C3)', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-A');
    let phase: 'error' | 'checking' | 'plain' = 'error';
    const listeners = new Set<() => void>();
    const bump = () => { for (const listener of listeners) listener(); };
    const slot: AccessRequestSlot = {
      ...fakeSlot,
      Pending: ({ children }: { target: PermissionRequestTarget; children: (state: AccessRequestState) => ReactNode }) => {
        const current = useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => phase);
        if (current === 'checking') return <>{children({ pending: null, statusHref: null, read: 'checking' })}</>;
        if (current === 'error') return <>{children({ pending: null, statusHref: null, read: 'error', retry: () => { phase = 'checking'; bump(); } })}</>;
        return <>{children({ pending: null, statusHref: null })}</>;
      },
    };
    mount(grantTable(), slot);
    openMenu();
    const retry = (await screen.findAllByRole('menuitem', { name: '요청 상태 다시 확인' }))[0]!;
    fireEvent.click(retry);
    await waitFor(() => expect(screen.getAllByRole('menuitem', { name: '요청 상태 다시 확인' })[0]!.getAttribute('aria-busy')).toBe('true'));
    expect(screen.getAllByRole('menuitem', { name: 'SITE-B · 공정 3개 권한 없음' })[0]!.getAttribute('aria-disabled')).toBeNull();
    screen.getAllByRole('menuitem', { name: '요청 상태 다시 확인' })[0]!.focus();
    act(() => { phase = 'plain'; bump(); });
    await waitFor(() => expect(screen.queryAllByRole('menuitem', { name: '요청 상태 다시 확인' })).toHaveLength(0));
    expect(document.activeElement).toBe(screen.getAllByRole('menuitem', { name: 'SITE-B · 공정 3개 권한 없음' })[0]!);
  });

  it('after a failed read the site row still requests and a row re-reads the state (#1933)', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-A');
    pendingAnswer = 'error';
    mount(grantTable(), fakeSlot);
    openMenu();
    expect((await screen.findAllByRole('menuitem', { name: 'SITE-C · 공정 4개 권한 없음' }))[0]!.getAttribute('data-access-request')).toBe('error');
    fireEvent.click(screen.getAllByRole('menuitem', { name: '요청 상태 다시 확인' })[0]!);
    expect(retrySpy).toHaveBeenCalledTimes(1);
  });

  it('a site with a pending request reads «검토 중» and leads to the request status, the same after a remount', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-A');
    pendingTargets = [{ kind: 'site', site: 'SITE-C' }];
    for (let mount_ = 0; mount_ < 2; mount_++) {
      const view = mount(grantTable(), fakeSlot);
      openMenu();
      expect(await screen.findByRole('menuitem', { name: 'SITE-C · 검토 중' })).toBeTruthy();
      expect(screen.getByRole('menuitem', { name: 'SITE-B · 공정 3개 권한 없음' })).toBeTruthy();
      if (mount_ === 1) {
        fireEvent.click(screen.getByRole('menuitem', { name: 'SITE-C · 검토 중' }));
        await waitFor(() => expect(path).toBe('/permission-requests?id=req-1'));
        expect(dialogs).toHaveLength(0);
      }
      view.unmount();
    }
  });

  // #1876: the slot's components are menu code mounted outside the screen's boundary; a throw must not blank the app.
  it('a throwing Pending drops only its request row: the selector and its other items stay', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-A');
    mount(grantTable(), { ...fakeSlot, Pending: () => { throw new Error('fixture pending failure'); } });
    openMenu();
    expect(await screen.findByRole('menuitemradio', { name: /SITE-B/ })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: /권한 없음/ })).toBeNull();
  });

  it('a throwing Dialog is contained: the Scope selector trigger stays', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-A');
    let attempts = 0;
    mount(grantTable(), { ...fakeSlot, Dialog: () => { attempts += 1; throw new Error('fixture dialog failure'); } });
    openMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'SITE-C · 공정 4개 권한 없음' }));
    await waitFor(() => expect(attempts).toBeGreaterThan(0));
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(screen.getByRole('button', { name: /^Scope: SITE-A/ })).toBeTruthy();
  });
});

describe('place (d): room field request entry', () => {
  const registry = createRegistry({ spaces: [testSpace()], groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }], menus: [{ id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: true, context: { ...noContext, time: 'apply', roomNames: 'apply' }, query: { mode: 'apply', required: { context: ['time', 'roomNames'] } }, pageKeys: [], pageType: 'analysis', features: { export: false, savedView: false, annotate: false, compare: false } }] });
  const mount = (query: string, session: Session, slot?: AccessRequestSlot) => {
    window.history.replaceState(null, '', `/?scopeId=SITE-B${query}`);
    return render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => session, validateScope: async () => ({ status: 'valid', grantedRooms: ['RB1', 'RB2'] }), defaultRangeTo: () => '2026-01-01T09:00:00' })} slots={slot ? { accessRequest: slot } : undefined}><GlobalContextBar /></PlatformProvider></I18nProvider>);
  };
  const roomField = () => screen.findByRole('button', { name: /^대상 / });

  it.each([
    ['no slot', grantTable(), undefined],
    ['a session that is not a grant-table source', testSession(['platform:view'], { scopes: partialAndFull }), fakeSlot],
    ['a fully granted Scope', grantTable([{ id: 'SITE-B', label: 'SITE-B', grantedRooms: 2, totalRooms: 2 }]), fakeSlot],
  ] as const)('%s → today\'s field', async (_, session, slot) => {
    mount('', session, slot);
    expect(await roomField()).toBeTruthy();
    expect(screen.queryByRole('button', { name: '공정 전체로 되돌리기' })).toBeNull();
    expect(screen.queryByRole('button', { name: '공정 권한 요청' })).toBeNull();
  });

  it('a partially granted Scope offers the request beside the field, prefilled with the site when no ungranted room is chosen', async () => {
    mount('', grantTable(), fakeSlot);
    const field = (await roomField()).closest('.grid')!;
    expect(within(field as HTMLElement).getByRole('button', { name: '공정 권한 요청' })).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: '공정 권한 요청' }));
    expect(screen.getByRole('dialog', { name: 'fake request dialog' })).toBeTruthy();
    expect(dialogs.at(-1)).toEqual({ kind: 'site', site: 'SITE-B' });
  });

  it('a deep-linked ungranted room is the prefilled target', async () => {
    mount('&roomNames=RB4', grantTable(), fakeSlot);
    fireEvent.click(await screen.findByRole('button', { name: '공정 권한 요청' }));
    expect(dialogs.at(-1)).toEqual({ kind: 'site_room', site: 'SITE-B', room: 'RB4' });
  });

  it('an unknown pending state (loading or failed read) draws the plain request button', async () => {
    pendingAnswer = 'unknown';
    mount('&roomNames=RB4', grantTable(), fakeSlot);
    expect(await screen.findByRole('button', { name: '공정 권한 요청' })).toBeTruthy();
    expect(screen.queryByText('검토 중')).toBeNull();
  });

  it('place (d) while the read runs the request button stays, busy and inert; after a failed read it says so and offers 다시 시도 (#1933)', async () => {
    pendingAnswer = 'checking';
    const view = mount('&roomNames=RB4', grantTable(), fakeSlot);
    const button = await screen.findByRole('button', { name: '공정 권한 요청' });
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.getAttribute('aria-busy')).toBe('true');
    fireEvent.click(button);
    expect(screen.queryByRole('dialog')).toBeNull();
    view.unmount();
    pendingAnswer = 'error';
    mount('&roomNames=RB4', grantTable(), fakeSlot);
    expect(await screen.findByText('요청 상태 확인 실패')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(retrySpy).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: '공정 권한 요청' }));
    expect(screen.getByRole('dialog', { name: 'fake request dialog' })).toBeTruthy();
  });

  it('a pending request for the room reads «검토 중» with the status link, the same after a remount', async () => {
    pendingTargets = [{ kind: 'site_room', site: 'SITE-B', room: 'RB4' }];
    for (let mount_ = 0; mount_ < 2; mount_++) {
      const view = mount('&roomNames=RB4', grantTable(), fakeSlot);
      expect(await screen.findByText('검토 중')).toBeTruthy();
      expect(screen.getByRole('link', { name: '요청 상태' }).getAttribute('href')).toBe('/permission-requests?id=req-1');
      expect(screen.queryByRole('button', { name: '공정 권한 요청' })).toBeNull();
      view.unmount();
    }
  });
});
