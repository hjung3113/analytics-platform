// #4599: a saved VOC view keeps the analytics area. The real screens choose it, the real sidebar slot saves and applies it.
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryStorage } from '@ap/kernel/testing';
import { featureQueryClient, setFeatureApi } from '@ap/feature-bridge';
import { savedViewsSlot } from '@ap/feature-bridge/saved-views';
import { LAZY_MOUNT_WAIT } from '@ap/feature-bridge/testing';
import { spaceId } from '@ap/contracts';
import { ME, jsonResponse, savedView, type SavedViewRow } from '../retained-voc/test-support';
import { mountAt, registry, warmPages } from '../test-support';

const SYSTEM = '45990000-0000-4000-8000-000000000001';
const AREA = '45990000-0000-4000-8000-000000000002';
const STAMP = '2026-10-08T00:00:00.000Z';
const Body = savedViewsSlot.For(spaceId('flow'), registry.menuById('inbox'))!.Body;

let rows: SavedViewRow[] = [];
let posted: unknown[] = [];

function answer(url: URL, init: RequestInit | undefined): Response {
  const path = url.pathname.replace('/api/features', '');
  if (path === '/saved-views' && init?.method === 'POST') {
    const body = JSON.parse(String(init.body)) as SavedViewRow;
    posted.push(body);
    return jsonResponse(201, savedView('view-new', body.name, body.filter));
  }
  switch (path) {
    case '/saved-views': return jsonResponse(200, { items: rows });
    case '/me': return jsonResponse(200, ME);
    case '/me/permissions/scope': return jsonResponse(200, { scope: { kind: 'all' } });
    case '/me/permissions/check': return jsonResponse(200, { state: 'approved', decision: { allow: true, via: 'role' } });
    case '/nav/counts': return jsonResponse(200, { counts: {} });
    case '/vocs': return jsonResponse(200, { items: [], page: { has_more: false } });
    case '/managed-systems': return jsonResponse(200, { total: 1, items: [{
      id: SYSTEM, slug: 'system-a', name: 'System A', description: null, owner_team_id: null, default_assignee_actor_id: null,
      archived_at: null, created_at: STAMP, updated_at: STAMP,
    }] });
    case '/analytics-areas': return jsonResponse(200, { total: 1, items: [{
      id: AREA, managed_system_id: SYSTEM, slug: 'area-a', name: 'Area A', description: null, owner_team_id: null, default_assignee_actor_id: null,
      archived_at: null, created_at: STAMP, updated_at: STAMP,
    }] });
    default: return jsonResponse(500, { error: { code: 'test.unhandled_request' } });
  }
}

const address = () => {
  const search = new URLSearchParams(window.location.search);
  search.delete('v'); // the address format version, not part of the view
  return { path: window.location.pathname, page: Object.fromEntries(search) };
};

beforeAll(warmPages, 60_000);
beforeEach(() => {
  rows = []; posted = [];
  vi.stubGlobal('localStorage', memoryStorage());
  // jsdom has neither; the area select calls both when it opens.
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.hasPointerCapture = vi.fn(() => false);
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => answer(new URL(String(input), 'http://localhost'), init)));
  featureQueryClient.clear();
  setFeatureApi({ basePath: '/api/features', onSessionLost: vi.fn() });
});
afterEach(() => {
  cleanup();
  featureQueryClient.clear();
  setFeatureApi(null);
  vi.unstubAllGlobals();
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  Reflect.deleteProperty(Element.prototype, 'hasPointerCapture');
  window.history.replaceState(null, '', '/');
});

describe('#4599 a saved VOC view keeps the analytics area', () => {
  it.each([
    ['inbox', 'Area A', AREA],
    ['inbox', '미지정', 'unset'],
    ['triage', 'Area A', AREA],
    ['triage', '미지정', 'unset'],
  ])('saves the area chosen on %s (%s)', async (view, option, area) => {
    mountAt(`/flow/${view}`, { extra: <Body /> });
    const select = await screen.findByRole('combobox', { name: '분석 영역' }, LAZY_MOUNT_WAIT);
    fireEvent.keyDown(select, { key: 'ArrowDown' });
    fireEvent.click(await screen.findByRole('option', { name: option }));
    await waitFor(() => expect(address()).toEqual({ path: `/flow/${view}`, page: { area } }));

    fireEvent.change(await screen.findByLabelText('저장된 보기 이름'), { target: { value: 'By area' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(posted).toEqual([{ surface: 'voc', name: 'By area', filter: { view, 'filter.analytics_area': area } }]));
  });

  it.each([
    ['inbox', AREA],
    ['inbox', 'unset'],
    ['triage', AREA],
    ['triage', 'unset'],
  ])('opens a stored %s view with area %s', async (view, area) => {
    rows = [savedView('view-1', 'Stored', { view, 'filter.analytics_area': area })];
    mountAt('/flow/inbox?q=carried', { extra: <Body /> });
    const stored = await screen.findByRole('button', { name: 'Stored' }, LAZY_MOUNT_WAIT);
    await act(async () => { fireEvent.click(stored); });
    expect(address()).toEqual({ path: `/flow/${view}`, page: { area } });
  });
});
