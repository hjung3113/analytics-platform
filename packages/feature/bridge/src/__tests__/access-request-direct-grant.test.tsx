import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { focusManager, onlineManager } from '@tanstack/react-query';
import { House, KeyRound } from 'lucide-react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PlatformPage } from '@ap/components';
import { groupId, spaceId } from '@ap/contracts';
import { permissionGrantOptionsKey } from '@ap/feature-screens/global-screens/core';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { accessRequestSlot } from '../access-request-slot';
import { setFeatureApi } from '../feature-api';
import { featureQueryClient } from '../feature/session';

// The direct-grant link (#3764 owner decision): a blocked place offers «운영 콘솔에서 직접 부여» only to an admin the server lets grant
// the target to themself, and only after those reads settle. Synthetic site names only (ADR-0151).
const SITE = 'SITE-B';
const ME = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const features = { export: false, savedView: false, annotate: false, compare: false };
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), space: spaceId('mars'), icon: House, label: { ko: '개요', en: 'Overview' } }],
  menus: [
    { id: 'home', group: groupId('overview'), primary: true, path: '/', icon: House, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' },
      permission: 'platform:view', requiresScope: true, pageType: 'overview', context: noContext, features, pageKeys: [] },
    { id: 'permission-grants', group: groupId('overview'), path: '/operations/permission-grants', icon: KeyRound, label: { ko: '부여 목록', en: 'Grants' },
      description: { ko: '', en: '' }, permission: 'platform:view', requiresScope: false, pageType: 'management', context: noContext, features,
      pageKeys: ['grantCapability', 'grantSystem', 'grantSite', 'grantRoom'] },
  ],
});

type Reads = { admin: boolean | 'error'; selfPolicy?: 'allowed' | 'forbidden'; options?: 'ok' | 'error' | 'hold' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const optionsBody = (selfPolicy: 'allowed' | 'forbidden') => ({
  recipient: { id: ME, display_name: 'admin', role_level: 'admin' }, self_policy: selfPolicy, self_approval_required: selfPolicy === 'allowed',
  candidates: [{ capability: 'scope.read', managed_system_id: null, scope_kinds: ['site', 'site_room'], governance_required: false, preflight: { state: 'available' } }],
});
let releaseOptions: (() => void) | null = null;
const calls: string[] = [];

function mount(reads: Reads, existingAdapter?: ReturnType<typeof testAdapter>) {
  vi.stubGlobal('localStorage', memoryStorage());
  window.history.replaceState(null, '', `/?v=1&scopeId=${SITE}`);
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input);
    calls.push(path);
    if (path.endsWith('/permission-requests/mine')) return json({ requests: [] });
    if (path.includes('/me/permissions/check')) {
      if (reads.admin === 'error') return json({ error: { code: 'internal.unexpected', message: 'x' } }, 500);
      return json({ decision: { allow: reads.admin, reason: reads.admin ? 'role' : 'no_grant' }, state: reads.admin ? 'approved' : 'not_requestable' });
    }
    if (path.endsWith('/me')) return json({ workspace_id: 'ws-1', actor: { id: ME, external_id: 'admin', email: 'admin@example.test', display_name: 'admin', role_level: 'admin' } });
    if (path.includes('/permissions/grant-options')) {
      if (reads.options === 'error') return json({ error: { code: 'internal.unexpected', message: 'x' } }, 500);
      if (reads.options === 'hold') await new Promise<void>(resolve => { releaseOptions = resolve; });
      return json(optionsBody(reads.selfPolicy ?? 'allowed'));
    }
    return json({}, 500);
  }));
  setFeatureApi({ basePath: '/api/features', onSessionLost: vi.fn() });
  const session = { ...testSession(['platform:view'], { scopes: [] }), requestableScopes: [{ id: SITE, label: SITE, totalRooms: 3 }] };
  const adapter = existingAdapter ?? testAdapter({ session: () => session, validateScope: async () => ({ status: 'forbidden', grantedRooms: [] }) });
  return {
    adapter,
    ...render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter} slots={{ accessRequest: accessRequestSlot }}>
      <PlatformPage><p>page body</p></PlatformPage>
    </PlatformProvider></I18nProvider>),
  };
}
const grantLink = () => screen.queryByRole('link', { name: '운영 콘솔에서 직접 부여' });
const requestReady = () => waitFor(() => expect(screen.getByRole('button', { name: '권한 요청' }).getAttribute('aria-disabled')).not.toBe('true'));

afterEach(() => {
  onlineManager.setOnline(true);
  focusManager.setFocused(true);
  cleanup();
  featureQueryClient.clear();
  setFeatureApi(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  releaseOptions = null;
  calls.length = 0;
  window.history.replaceState(null, '', '/');
});

describe('access request slot: the direct-grant link for a self-approving admin (#3764)', () => {
  it('links an admin under an allowed self policy to the grants page with the site filled in', async () => {
    mount({ admin: true });
    const link = await screen.findByRole('link', { name: '운영 콘솔에서 직접 부여' });
    const href = new URL(link.getAttribute('href')!, 'https://x.test');
    expect(href.pathname.endsWith('/permission-grants')).toBe(true);
    expect(href.searchParams.get('grantCapability')).toBe('scope.read');
    expect(href.searchParams.get('grantSite')).toBe(SITE);
    expect(href.searchParams.get('grantRoom')).toBeNull();
    expect(screen.getByRole('button', { name: '권한 요청' })).toBeTruthy();
  });

  it('draws no link while the grant options read runs, and the link once it settles', async () => {
    mount({ admin: true, options: 'hold' });
    await waitFor(() => expect(releaseOptions).not.toBeNull());
    expect(grantLink()).toBeNull();
    expect(screen.getByRole('button', { name: '권한 요청' })).toBeTruthy();
    releaseOptions!();
    expect(await screen.findByRole('link', { name: '운영 콘솔에서 직접 부여' })).toBeTruthy();
  });

  it.each([
    ['a reader who is not an admin', { admin: false }],
    ['a failed admin check', { admin: 'error' }],
    ['a workspace that forbids self approval', { admin: true, selfPolicy: 'forbidden' }],
    ['a failed grant options read', { admin: true, options: 'error' }],
  ] as const)('draws no link for %s and keeps the request', async (_name, reads) => {
    mount(reads);
    await requestReady();
    await waitFor(() => expect(calls.some(path => path.includes('/me/permissions/check'))).toBe(true));
    if (reads.admin === true) await waitFor(() => expect(calls.some(path => path.includes('/permissions/grant-options'))).toBe(true));
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(grantLink()).toBeNull();
    expect(screen.getByRole('button', { name: '권한 요청' })).toBeTruthy();
  });

  it('never asks for the grant options of a reader who is not an admin', async () => {
    mount({ admin: false });
    await waitFor(() => expect(calls.some(path => path.includes('/me/permissions/check'))).toBe(true));
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(calls.some(path => path.includes('/permissions/grant-options'))).toBe(false);
  });

  it.each([
    ['fresh forbidden', 'forbidden' as const, false],
    ['fresh allowed', 'allowed' as const, true],
  ])('waits for a warm-cache options read to finish before showing the link (%s)', async (_label, fresh, expectLink) => {
    const first = mount({ admin: true, selfPolicy: 'allowed', options: 'ok' });
    expect(await screen.findByRole('link', { name: '운영 콘솔에서 직접 부여' })).toBeTruthy();
    first.unmount();

    releaseOptions = null;
    mount({ admin: true, options: 'hold', selfPolicy: fresh }, first.adapter);
    await waitFor(() => expect(releaseOptions).not.toBeNull());
    expect(grantLink()).toBeNull();

    releaseOptions!();
    if (expectLink) {
      expect(await screen.findByRole('link', { name: '운영 콘솔에서 직접 부여' })).toBeTruthy();
    } else {
      await waitFor(() => expect(featureQueryClient.isFetching({ queryKey: permissionGrantOptionsKey(ME) })).toBe(0));
      expect(grantLink()).toBeNull();
    }
  });

  it('holds off on showing the link while offline with a warm cache until the resumed read ends', async () => {
    featureQueryClient.mount();
    try {
      const first = mount({ admin: true, selfPolicy: 'allowed', options: 'ok' });
      expect(await screen.findByRole('link', { name: '운영 콘솔에서 직접 부여' })).toBeTruthy();
      first.unmount();

      onlineManager.setOnline(false);
      mount({ admin: true, selfPolicy: 'allowed', options: 'ok' }, first.adapter);
      await waitFor(() =>
        expect(featureQueryClient.getQueryState(permissionGrantOptionsKey(ME))?.fetchStatus).toBe('paused'),
      );
      expect(grantLink()).toBeNull();

      act(() => {
        onlineManager.setOnline(true);
      });
      expect(await screen.findByRole('link', { name: '운영 콘솔에서 직접 부여' })).toBeTruthy();
    } finally {
      featureQueryClient.unmount();
    }
  });

  it('keeps the link mounted and focused during a tab-return refresh, then updates when the refresh ends', async () => {
    featureQueryClient.mount();
    try {
      const reads: Reads = { admin: true, selfPolicy: 'allowed', options: 'ok' };
      mount(reads);
      const link = await screen.findByRole('link', { name: '운영 콘솔에서 직접 부여' });
      link.focus();
      expect(document.activeElement).toBe(link);

      releaseOptions = null;
      reads.options = 'hold';
      reads.selfPolicy = 'allowed';
      act(() => {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
      });
      await waitFor(() => expect(releaseOptions).not.toBeNull());
      expect(grantLink()).toBe(link);
      expect(document.activeElement).toBe(link);

      releaseOptions!();
      await waitFor(() => expect(featureQueryClient.isFetching({ queryKey: permissionGrantOptionsKey(ME) })).toBe(0));
      expect(grantLink()).toBe(link);
      expect(document.activeElement).toBe(link);

      releaseOptions = null;
      reads.options = 'hold';
      reads.selfPolicy = 'forbidden';
      act(() => {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
      });
      await waitFor(() => expect(releaseOptions).not.toBeNull());
      expect(grantLink()).toBe(link);
      expect(document.activeElement).toBe(link);

      releaseOptions!();
      await waitFor(() => expect(grantLink()).toBeNull());
      expect(document.activeElement).toBe(screen.getByRole('button', { name: '권한 요청' }));
    } finally {
      featureQueryClient.unmount();
    }
  });
});
