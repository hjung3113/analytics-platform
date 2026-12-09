// The direct-grant link of a menu's own capability denial (#3764 owner decision, `CapabilityPending`): only for a workspace admin whose
// workspace allows self approval and whose own grant options offer the capability on the route's System. Synthetic names only (ADR-0151).
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, type AccessRequestState } from '@ap/kernel';
import { FeatureBridge, featureQueryClient } from '@ap/feature-bridge';
import { setFeatureApi } from '@ap/feature-bridge/feature-api';
import { accessRequestSlot } from '@ap/feature-bridge/access-request-slot';
import { eqvView, findingGrantRegistry, ID_A, ID_B, json, stubFetch, switchableAdapter } from '../feature/test-support';

const AT = '2026-11-13T00:00:00.000Z';
const ME_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const FINDINGS = `/findings?v=1&managedSystem=${ID_A}`;
const EQUIPMENT = '/mars/equipment-view?v=1';

type Reads = { admin?: boolean; selfPolicy?: 'allowed' | 'forbidden'; catalog?: 'systems' | 'none'; capabilityCheck?: 'denied' | 'fails' };

function stubReads({ admin = true, selfPolicy = 'allowed', catalog = 'systems', capabilityCheck = 'denied' }: Reads = {}) {
  return stubFetch((url) => {
    const address = new URL(url, window.location.origin);
    const { pathname } = address;
    if (pathname === '/api/features/me') {
      return json({ workspace_id: 'workspace', actor: { id: ME_ID, external_id: 'admin', email: '', display_name: 'Admin', role_level: 'admin' } });
    }
    if (pathname === '/api/features/managed-systems') {
      return json({
        items: catalog === 'none' ? [] : [{ id: ID_A, slug: 'alpha', name: 'Alpha' }, { id: ID_B, slug: 'beta', name: 'Beta' }].map(system => ({
          ...system, workspace_id: 'workspace', external_key: null, default_owner_actor_id: null, default_owner_team_id: null,
          default_reviewer_actor_id: null, default_reviewer_team_id: null, archived_at: null, archived_by_actor_id: null, created_at: AT, updated_at: AT })),
        page: { has_more: false },
      });
    }
    if (pathname === '/api/features/me/permissions/check') {
      if (address.searchParams.get('capability') === 'workspace.admin') return json({ state: admin ? 'approved' : 'not_requestable', decision: { allow: admin } });
      return capabilityCheck === 'fails'
        ? json({ error: { code: 'internal.unexpected', message: 'x' } }, 500)
        : json({ state: 'request_access', decision: { allow: false } });
    }
    if (pathname === '/api/features/permissions/grant-options') {
      return json({
        recipient: { id: ME_ID, display_name: 'Admin', role_level: 'admin' }, self_policy: selfPolicy, self_approval_required: selfPolicy === 'allowed',
        candidates: [
          { capability: 'finding.read', managed_system_id: ID_A, governance_required: false, preflight: { state: 'available' } },
          { capability: 'eqv.view', managed_system_id: null, governance_required: false, preflight: { state: 'available' } },
        ],
      });
    }
    if (pathname === '/api/features/permission-requests/mine') return json({ requests: [] });
    throw new Error(`Unexpected request: ${url}`);
  });
}

function mount(url: string, permission: 'features:access' | typeof eqvView) {
  window.history.replaceState(null, '', url);
  const { Pending } = accessRequestSlot;
  const session = switchableAdapter('admin').adapter;
  return render(<I18nProvider><PlatformProvider adapter={session} registry={findingGrantRegistry}>
    <FeatureBridge>
      <Pending target={{ kind: 'permission', permission }}>{(state: AccessRequestState) => <output data-testid="state">{JSON.stringify(state)}</output>}</Pending>
    </FeatureBridge>
  </PlatformProvider></I18nProvider>);
}
const shown = () => JSON.parse(screen.getByTestId('state').textContent ?? '{}') as AccessRequestState;
const hrefOf = (state: AccessRequestState) => new URL(state.grantHref ?? 'http://none.test', window.location.origin);

beforeEach(() => { setFeatureApi({ basePath: '/api/features', onSessionLost: vi.fn() }); });
afterEach(() => {
  cleanup();
  featureQueryClient.clear();
  setFeatureApi(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('accessRequest slot: direct-grant link of a menu capability (#3764)', () => {
  it('links an admin to the grants page with the capability and the route System filled in', async () => {
    stubReads();
    mount(FINDINGS, 'features:access');
    await waitFor(() => expect(shown().grantHref).toBeDefined());
    const href = hrefOf(shown());
    expect(href.pathname.endsWith('/permission-grants')).toBe(true);
    expect(href.searchParams.get('grantCapability')).toBe('finding.read');
    expect(href.searchParams.get('grantSystem')).toBe(ID_A);
    expect(href.searchParams.get('returnTo')).toContain('/findings');
    expect(shown().requestHref).toBeDefined();
  });

  it('keeps the link while the capability\'s own request state is unknown: it does not depend on that read', async () => {
    stubReads({ capabilityCheck: 'fails' });
    mount(FINDINGS, 'features:access');
    await waitFor(() => expect(shown().grantHref).toBeDefined());
    await waitFor(() => expect(shown().read).toBe('error'));
    expect(shown().grantHref).toBeDefined();
  });

  it('names no System for a capability that takes none', async () => {
    stubReads();
    mount(EQUIPMENT, eqvView);
    await waitFor(() => expect(shown().grantHref).toBeDefined());
    const href = hrefOf(shown());
    expect(href.searchParams.get('grantCapability')).toBe('eqv.view');
    expect(href.searchParams.has('grantSystem')).toBe(false);
  });

  it('offers no link while the route System is unknown (the catalog names none)', async () => {
    const calls = stubReads({ catalog: 'none' });
    mount(FINDINGS, 'features:access');
    await waitFor(() => expect(shown().missing).toBeDefined());
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(shown().grantHref).toBeUndefined();
    // No target, so no admin read at all: nothing asks for the grant options of a place that cannot be granted.
    expect(calls.some(call => call.path.startsWith('/api/features/permissions/grant-options'))).toBe(false);
  });

  it.each([
    ['a reader who is not an admin', { admin: false }],
    ['a workspace that forbids self approval', { selfPolicy: 'forbidden' }],
  ] as const)('offers no link for %s', async (_name, reads) => {
    const calls = stubReads(reads);
    mount(FINDINGS, 'features:access');
    await waitFor(() => expect(calls.some(call => call.path.startsWith('/api/features/me/permissions/check'))).toBe(true));
    await waitFor(() => expect(shown().missing).toBeDefined());
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(shown().grantHref).toBeUndefined();
  });
});
