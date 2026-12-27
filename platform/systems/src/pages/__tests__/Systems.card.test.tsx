// The systems table and its states stand on a white card (#4694).
import { cleanup, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { memoryStorage } from '@ap/kernel/testing';
import { setFeatureApi } from '@ap/feature-bridge/feature-api';
import { featureQueryClient } from '@ap/feature-bridge';
import { LAZY_MOUNT_WAIT } from '@ap/feature-bridge/testing';
import { mountAt, warmPages } from '../../test-support';

const PLATFORM = '2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function open(links: () => Response, items: object[]) {
  setFeatureApi({ basePath: '/api/features', onSessionLost: vi.fn() });
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.endsWith('/space-links')) return links();
    if (path.includes('/managed-systems?')) return json({ items, total: items.length });
    return json({ code: 'internal.unexpected', message: 'not mocked' }, 500);
  }));
  mountAt('/operations/systems');
}
/** A card has no role, so its own shadow marks it. */
const card = (element: HTMLElement) => element.closest('.elevation-panel');

beforeAll(warmPages, 60_000);
beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); });
afterEach(() => { cleanup(); featureQueryClient.clear(); setFeatureApi(null); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

it('puts the table of a reader without admin rights on a card', async () => {
  open(() => json({ items: [], platform_managed_system_id: PLATFORM }),
    [{ id: PLATFORM, workspace_id: 'w', slug: 'platform', name: '플랫폼', external_key: null, archived_at: null }]);
  const table = await screen.findByRole('table', {}, LAZY_MOUNT_WAIT);
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(card(table)).not.toBeNull();
});

it('puts the empty state on a card', async () => {
  open(() => json({ items: [], platform_managed_system_id: null }), []);
  expect(card(await screen.findByText('등록된 시스템이 없습니다', {}, LAZY_MOUNT_WAIT))).not.toBeNull();
});

it('puts the read failure on a card', async () => {
  open(() => json({ code: 'internal.unexpected', message: 'x' }, 500), []);
  expect(card(await screen.findByText('시스템을 불러오지 못했습니다', {}, { timeout: 10_000 }))).not.toBeNull();
}, 20_000);
