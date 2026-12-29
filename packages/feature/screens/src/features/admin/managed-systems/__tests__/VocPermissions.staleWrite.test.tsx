import type { PermissionGrantAdminItem } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HostSeamProvider } from '../../../../lib/host/host-seam';
import { SystemVocPermissions, type SystemPermissionRow } from '../VocPermissions';
import { ListHost } from './listHost';

const P = '00000000-0000-4000-8000-000000000001';
const A = '00000000-0000-4000-8000-000000000002';
const U = '00000000-0000-4000-8000-000000000004';
const V = '00000000-0000-4000-8000-000000000005';
const G = '00000000-0000-4000-8000-000000000006';

const T1 = '2026-11-01T00:00:00.000Z';
const T2 = '2026-11-01T00:01:00.000Z';
const T3 = '2026-11-01T00:02:00.000Z';

const rows: SystemPermissionRow[] = [
  { key: P, id: P, name: '플랫폼', kind: 'platform', platform: true, archived: false },
  { key: A, id: A, name: '생산 분석', kind: 'space', platform: false, archived: false },
];
const grant = (): PermissionGrantAdminItem => ({
  id: G,
  actor_id: U,
  capability: 'voc.create',
  managed_system_id: A,
  granted_by_actor_id: V,
  granted_at: T1,
  expires_at: null,
});
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let modeA: 'open' | 'restricted';
let updatedAtA: string;
let failStaleOnce: boolean;
let patches: { body: Record<string, unknown>; key: string }[];

beforeEach(() => {
  modeA = 'restricted';
  updatedAtA = T1;
  failStaleOnce = false;
  patches = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      const method = init?.method ?? 'GET';
      if (method === 'PATCH') {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        const key = String((init?.headers as Record<string, string>)['Idempotency-Key']);
        patches.push({ body, key });
        if (failStaleOnce) {
          failStaleOnce = false;
          updatedAtA = T2;
          return json(
            { code: 'conflict.stale_write', message: 'managed_system changed', detail: { current_updated_at: T2 } },
            409,
          );
        }
        modeA = body.voc_create_mode as 'open' | 'restricted';
        updatedAtA = T3;
        return json({ id: A, voc_create_mode: modeA, updated_at: updatedAtA });
      }
      if (path.includes('/me/permissions/check')) return json({ state: 'approved', decision: { allow: true } });
      if (path.includes('/permissions/grants')) return json({ items: [grant()] });
      if (path.includes('/actors?')) {
        return json({
          actors: [
            { id: U, display_name: '김민서', email: 'u@example.com', role_level: 'user', actor_type: 'internal_member' },
            { id: V, display_name: '이지훈', email: 'v@example.com', role_level: 'developer', actor_type: 'internal_member' },
          ],
        });
      }
      if (path.includes('/managed-systems?')) {
        return json({
          items: [
            { id: P, name: '플랫폼', voc_create_mode: 'open', archived_at: null, updated_at: T1 },
            { id: A, name: '생산 분석', voc_create_mode: modeA, archived_at: null, updated_at: updatedAtA },
          ],
          total: 2,
        });
      }
      return json({}, 500);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <HostSeamProvider
        value={{
          canLink: () => false,
          Link: ({ children }) => <span>{children}</span>,
          notifyError: () => {},
          notifySuccess: () => {},
          notify: () => 'notice',
          dismiss: () => {},
          useHere: () => '/admin/managed-systems',
        }}
      >
        <SystemVocPermissions
          rows={rows}
          fallback={<p>read only</p>}
          renderList={parts => <ListHost {...parts} />}
          renderDetail={(parts) => (
            <section role="dialog" aria-label={String(parts.title)}>
              <button type="button" onClick={parts.requestClose}>닫기</button>
              {parts.body}
            </section>
          )}
        />
      </HostSeamProvider>
    </QueryClientProvider>,
  );
  return qc;
}

describe('VocPermissions stale write (#4821)', () => {
  it('single save sends the start updated_at even after a background re-read returns a newer updated_at', async () => {
    const qc = mount();
    fireEvent.click(await screen.findByRole('button', { name: /^생산 분석 VOC 등록 설정,/ }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(await within(dialog).findByRole('radio', { name: '모두' }));

    // Background re-read updates the cached system's updated_at to T2.
    updatedAtA = T2;
    await qc.refetchQueries({ queryKey: ['managed-systems', 'voc-permissions'] });

    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]?.body).toEqual({ voc_create_mode: 'open', expected_updated_at: T1 });
  });

  it('on 409 conflict.stale_write keeps the draft, shows the message, reloads newest state, and retries against the newly read updated_at', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: /^생산 분석 VOC 등록 설정,/ }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(await within(dialog).findByRole('radio', { name: '모두' }));

    failStaleOnce = true;
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));

    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('다른 사용자가 먼저 변경했습니다');
    expect(within(dialog).getByText('미저장 · 모두')).toBeInTheDocument();
    expect(patches[0]?.body).toEqual({ voc_create_mode: 'open', expected_updated_at: T1 });

    // Saving again sends the newly read updated_at (T2) with a fresh idempotency key.
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(patches).toHaveLength(2));
    expect(patches[1]?.body).toEqual({ voc_create_mode: 'open', expected_updated_at: T2 });
    expect(patches[1]?.key).not.toBe(patches[0]?.key);
    await waitFor(() => expect(within(dialog).getByText('저장됨 · 모두')).toBeInTheDocument());
  });

  it('uses the confirmed mode and updated_at for the next draft after an own successful write', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: /^생산 분석 VOC 등록 설정,/ }));
    const dialog = screen.getByRole('dialog');

    // First own write: restricted -> open (T1 -> T3). Hold the post-save GET.
    fireEvent.click(await within(dialog).findByRole('radio', { name: '모두' }));
    const original = fetch;
    let holdPostSaveGet = false;
    const pendingGet: { release: (() => void) | null } = { release: null };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === 'PATCH' && patches.length === 0) {
          holdPostSaveGet = true;
          return original(input, init);
        }
        if (holdPostSaveGet && url.includes('/managed-systems?')) {
          holdPostSaveGet = false;
          await new Promise<void>((resolve) => {
            pendingGet.release = resolve;
          });
        }
        return original(input, init);
      }),
    );

    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]?.body).toEqual({ voc_create_mode: 'open', expected_updated_at: T1 });
    await waitFor(() => expect(pendingGet.release).toBeTypeOf('function'));
    expect(within(dialog).queryByText('저장됨 · 모두')).not.toBeInTheDocument();
    pendingGet.release?.();
    expect(await within(dialog).findByText('저장됨 · 모두')).toBeInTheDocument();

    // The next draft starts from the confirmed mode and version.
    fireEvent.click(within(dialog).getByRole('radio', { name: '지정한 사람만' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(patches).toHaveLength(2));
    expect(patches[1]?.body).toEqual({ voc_create_mode: 'restricted', expected_updated_at: T3 });
    await waitFor(() => expect(within(dialog).getByText('저장됨 · 지정 1명')).toBeInTheDocument());
  });

  it('updates baseline mode as well as updated_at on conflict.stale_write when another person changed the mode', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: /^생산 분석 VOC 등록 설정,/ }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(await within(dialog).findByRole('radio', { name: '모두' }));

    // Another person sets mode to 'open' at T2 right before our PATCH lands, causing 409.
    const original = fetch;
    let firstPatch = true;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (firstPatch && init?.method === 'PATCH') {
          firstPatch = false;
          const body = JSON.parse(String(init.body)) as Record<string, unknown>;
          patches.push({ body, key: String((init.headers as Record<string, string>)['Idempotency-Key']) });
          modeA = 'open';
          updatedAtA = T2;
          return json(
            { code: 'conflict.stale_write', message: 'managed_system changed', detail: { current_updated_at: T2 } },
            409,
          );
        }
        return original(input, init);
      }),
    );

    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
    await within(dialog).findByRole('alert');

    // Now the admin sees the server is 'open' and explicitly chooses 'restricted' instead.
    fireEvent.click(within(dialog).getByRole('radio', { name: '지정한 사람만' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(patches).toHaveLength(2));
    expect(patches[1]?.body).toEqual({ voc_create_mode: 'restricted', expected_updated_at: T2 });
    await waitFor(() => expect(within(dialog).getByText('저장됨 · 지정 1명')).toBeInTheDocument());
  });

  it('never overwrites a mode another person set meanwhile without a refusal', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: /^생산 분석 VOC 등록 설정,/ }));
    const dialog = screen.getByRole('dialog');

    // Admin only changes people (mode untouched), while another person switches mode to 'open' at T2.
    fireEvent.click(await within(dialog).findByRole('button', { name: '이지훈 추가' }));
    modeA = 'open';
    updatedAtA = T2;

    const original = fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'POST' && String(input).endsWith('/permissions/grants')) {
          return json(
            {
              id: '00000000-0000-4000-8000-000000000007',
              actor_id: V,
              capability: 'voc.create',
              managed_system_id: A,
              granted_by_actor_id: V,
              granted_at: T2,
              expires_at: null,
            },
            201,
          );
        }
        return original(input, init);
      }),
    );

    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(within(dialog).getByText('저장됨 · 모두')).toBeInTheDocument());
    expect(patches).toHaveLength(0);
    expect(modeA).toBe('open');
  });

  it('on 409 conflict.stale_write retry does not revoke a person another admin granted meanwhile, and shows that person in the editor', async () => {
    const W = '00000000-0000-4000-8000-000000000008';
    const G2 = '00000000-0000-4000-8000-000000000009';
    let currentGrants: PermissionGrantAdminItem[] = [grant()];
    const revokes: string[] = [];
    const adds: string[] = [];

    const original = fetch;
    let staleOnce = true;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        const method = init?.method ?? 'GET';
        if (method === 'PATCH' && staleOnce) {
          staleOnce = false;
          const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
          patches.push({ body, key: String((init?.headers as Record<string, string>)['Idempotency-Key']) });
          updatedAtA = T2;
          // Another admin grants voc.create to W meanwhile.
          currentGrants = [
            grant(),
            { id: G2, actor_id: W, capability: 'voc.create', managed_system_id: A, granted_by_actor_id: V, granted_at: T2, expires_at: null },
          ];
          return json(
            { code: 'conflict.stale_write', message: 'managed_system changed', detail: { current_updated_at: T2 } },
            409,
          );
        }
        if (method === 'POST' && path.endsWith('/revoke')) {
          revokes.push(path);
          return json({ id: G2, revoked_at: T3 });
        }
        if (method === 'POST' && path.endsWith('/permissions/grants')) {
          const body = JSON.parse(String(init?.body)) as { actor_id: string };
          adds.push(body.actor_id);
          return json({ id: '00000000-0000-4000-8000-000000000010', actor_id: body.actor_id, capability: 'voc.create', managed_system_id: A, granted_by_actor_id: V, granted_at: T3, expires_at: null }, 201);
        }
        if (path.includes('/permissions/grants')) return json({ items: currentGrants });
        if (path.includes('/actors?')) {
          return json({
            actors: [
              { id: U, display_name: '김민서', email: 'u@example.com', role_level: 'user', actor_type: 'internal_member' },
              { id: V, display_name: '이지훈', email: 'v@example.com', role_level: 'developer', actor_type: 'internal_member' },
              { id: W, display_name: '박서연', email: 'w@example.com', role_level: 'user', actor_type: 'internal_member' },
            ],
          });
        }
        return original(input, init);
      }),
    );

    mount();
    fireEvent.click(await screen.findByRole('button', { name: /^생산 분석 VOC 등록 설정,/ }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(await within(dialog).findByRole('radio', { name: '모두' }));

    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
    await within(dialog).findByRole('alert');
    await waitFor(() => expect(within(dialog).getByText('저장됨 · 지정 2명')).toBeInTheDocument());

    // Switching back to restricted shows 박서연 (added meanwhile) alongside 김민서.
    fireEvent.click(within(dialog).getByRole('radio', { name: '지정한 사람만' }));
    expect(within(dialog).getByText('박서연')).toBeInTheDocument();
    expect(within(dialog).getByText('김민서')).toBeInTheDocument();

    // Switch back to open and retry save: 박서연 must not be revoked.
    fireEvent.click(within(dialog).getByRole('radio', { name: '모두' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(patches).toHaveLength(2));
    await waitFor(() => expect(within(dialog).getByText('저장됨 · 모두')).toBeInTheDocument());
    expect(revokes).toEqual([]);
    expect(adds).toEqual([]);
  });

  it('first save applies only the admin own people delta against latest grants and skips changes already present', async () => {
    const W = '00000000-0000-4000-8000-000000000008';
    const G2 = '00000000-0000-4000-8000-000000000009';
    let currentGrants: PermissionGrantAdminItem[] = [grant()];
    const revokes: string[] = [];
    const adds: string[] = [];

    const original = fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        const method = init?.method ?? 'GET';
        if (method === 'POST' && path.endsWith('/revoke')) {
          revokes.push(path);
          return json({ id: G2, revoked_at: T3 });
        }
        if (method === 'POST' && path.endsWith('/permissions/grants')) {
          const body = JSON.parse(String(init?.body)) as { actor_id: string };
          adds.push(body.actor_id);
          const created = { id: '00000000-0000-4000-8000-000000000010', actor_id: body.actor_id, capability: 'voc.create', managed_system_id: A, granted_by_actor_id: V, granted_at: T3, expires_at: null };
          currentGrants = [...currentGrants, created];
          return json(created, 201);
        }
        if (path.includes('/permissions/grants')) return json({ items: currentGrants });
        if (path.includes('/actors?')) {
          return json({
            actors: [
              { id: U, display_name: '김민서', email: 'u@example.com', role_level: 'user', actor_type: 'internal_member' },
              { id: V, display_name: '이지훈', email: 'v@example.com', role_level: 'developer', actor_type: 'internal_member' },
              { id: W, display_name: '박서연', email: 'w@example.com', role_level: 'user', actor_type: 'internal_member' },
            ],
          });
        }
        return original(input, init);
      }),
    );

    mount();
    fireEvent.click(await screen.findByRole('button', { name: /^생산 분석 VOC 등록 설정,/ }));
    const dialog = screen.getByRole('dialog');
    // Admin only adds 이지훈 (never touches 김민서 or 박서연).
    fireEvent.click(await within(dialog).findByRole('button', { name: '이지훈 추가' }));

    // Meanwhile another admin removes 김민서 and adds 박서연.
    currentGrants = [
      { id: G2, actor_id: W, capability: 'voc.create', managed_system_id: A, granted_by_actor_id: V, granted_at: T2, expires_at: null },
    ];

    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(within(dialog).getByText('저장됨 · 지정 2명')).toBeInTheDocument());
    // Only 이지훈 was added; 김민서 was not re-added and 박서연 was not revoked.
    expect(adds).toEqual([V]);
    expect(revokes).toEqual([]);
  });

  it('refuses save and disables editing when the system was archived meanwhile', async () => {
    let archivedAtA: string | null = null;
    const adds: string[] = [];
    const original = fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        const method = init?.method ?? 'GET';
        if (method === 'POST' && path.endsWith('/permissions/grants')) {
          adds.push(path);
          return json({}, 201);
        }
        if (path.includes('/managed-systems?')) {
          return json({
            items: [
              { id: P, name: '플랫폼', voc_create_mode: 'open', archived_at: null, updated_at: T1 },
              { id: A, name: '생산 분석', voc_create_mode: modeA, archived_at: archivedAtA, updated_at: updatedAtA },
            ],
            total: 2,
          });
        }
        return original(input, init);
      }),
    );

    mount();
    fireEvent.click(await screen.findByRole('button', { name: /^생산 분석 VOC 등록 설정,/ }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(await within(dialog).findByRole('button', { name: '이지훈 추가' }));
    fireEvent.click(within(dialog).getByRole('radio', { name: '모두' }));

    // Another admin archives the system meanwhile.
    archivedAtA = T2;
    updatedAtA = T2;

    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('보관되어');
    expect(within(dialog).getByText('보관된 시스템은 수정할 수 없습니다.')).toBeInTheDocument();
    expect(within(dialog).getByText('미저장 · 모두')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: '저장' })).toBeDisabled();
    expect(adds).toHaveLength(0);
    expect(patches).toHaveLength(0);
  });

  it('retry after a confirmed add and mode 409 never repeats the confirmed add', async () => {
    let currentGrants: PermissionGrantAdminItem[] = [grant()];
    const adds: string[] = [];
    const original = fetch;
    let staleOnce = true;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        const method = init?.method ?? 'GET';
        if (method === 'POST' && path.endsWith('/permissions/grants')) {
          const body = JSON.parse(String(init?.body)) as { actor_id: string };
          adds.push(body.actor_id);
          const created = { id: '00000000-0000-4000-8000-000000000010', actor_id: body.actor_id, capability: 'voc.create', managed_system_id: A, granted_by_actor_id: V, granted_at: T2, expires_at: null };
          currentGrants = [...currentGrants, created];
          return json(created, 201);
        }
        if (method === 'PATCH' && staleOnce) {
          staleOnce = false;
          const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
          patches.push({ body, key: String((init?.headers as Record<string, string>)['Idempotency-Key']) });
          updatedAtA = T2;
          return json(
            { code: 'conflict.stale_write', message: 'managed_system changed', detail: { current_updated_at: T2 } },
            409,
          );
        }
        if (path.includes('/permissions/grants')) return json({ items: currentGrants });
        return original(input, init);
      }),
    );

    mount();
    fireEvent.click(await screen.findByRole('button', { name: /^생산 분석 VOC 등록 설정,/ }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(await within(dialog).findByRole('button', { name: '이지훈 추가' }));
    fireEvent.click(within(dialog).getByRole('radio', { name: '모두' }));

    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
    await within(dialog).findByRole('alert');
    expect(adds).toEqual([V]);

    // Retry save: confirmed add is not repeated, mode PATCH succeeds with T2.
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(within(dialog).getByText('저장됨 · 모두')).toBeInTheDocument());
    expect(adds).toEqual([V]);
    expect(patches).toHaveLength(2);
    expect(patches[1]?.body).toEqual({ voc_create_mode: 'open', expected_updated_at: T2 });
  });

  it('add applied with lost answer, seen on next save, mode 409, revoked elsewhere, mode retry does not re-add', async () => {
    let currentGrants: PermissionGrantAdminItem[] = [grant()];
    const adds: { actorId: string; key: string }[] = [];
    let loseAddAnswerOnce = true;
    let failGrantsReadOnce = false;
    let staleOnce = true;
    const original = fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        const method = init?.method ?? 'GET';
        if (method === 'POST' && path.endsWith('/permissions/grants')) {
          const body = JSON.parse(String(init?.body)) as { actor_id: string };
          const key = String((init?.headers as Record<string, string>)['Idempotency-Key']);
          adds.push({ actorId: body.actor_id, key });
          const created: PermissionGrantAdminItem = {
            id: '00000000-0000-4000-8000-000000000010',
            actor_id: body.actor_id,
            capability: 'voc.create',
            managed_system_id: A,
            granted_by_actor_id: V,
            granted_at: T2,
            expires_at: null,
          };
          currentGrants = [...currentGrants, created];
          if (loseAddAnswerOnce) {
            loseAddAnswerOnce = false;
            failGrantsReadOnce = true;
            throw new TypeError('network lost');
          }
          return json(created, 201);
        }
        if (method === 'GET' && path.includes('/permissions/grants')) {
          if (failGrantsReadOnce) {
            failGrantsReadOnce = false;
            return json({ code: 'internal.error', message: 'temporary failure' }, 500);
          }
          return json({ items: currentGrants });
        }
        if (method === 'PATCH' && staleOnce) {
          staleOnce = false;
          const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
          patches.push({ body, key: String((init?.headers as Record<string, string>)['Idempotency-Key']) });
          updatedAtA = T2;
          return json(
            { code: 'conflict.stale_write', message: 'managed_system changed', detail: { current_updated_at: T2 } },
            409,
          );
        }
        return original(input, init);
      }),
    );

    mount();
    fireEvent.click(await screen.findByRole('button', { name: /^생산 분석 VOC 등록 설정,/ }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(await within(dialog).findByRole('button', { name: '이지훈 추가' }));
    fireEvent.click(within(dialog).getByRole('radio', { name: '모두' }));

    // Save 1: add applies on server, answer is lost, catch re-read of grants fails.
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
    expect(await within(dialog).findByText(/사람 추가 실패:/)).toHaveAttribute('role', 'alert');
    expect(adds).toHaveLength(1);
    expect(patches).toHaveLength(0);

    // Retry the failed grants read. Save 2 then sees V already granted, skips the add, and gets a mode 409.
    fireEvent.click(await within(dialog).findByRole('button', { name: '설정 다시 불러오기' }));
    const save = await within(dialog).findByRole('button', { name: '저장' });
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(adds).toHaveLength(1);

    // Another admin revokes V before mode is saved again.
    currentGrants = [grant()];

    // Save 3: mode PATCH succeeds with T2; V must NOT be re-added.
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(within(dialog).getByText('저장됨 · 모두')).toBeInTheDocument());
    expect(adds).toHaveLength(1);
    expect(patches).toHaveLength(2);
    expect(patches[1]?.body).toEqual({ voc_create_mode: 'open', expected_updated_at: T2 });
  });

  it('remove already applied elsewhere, mode 409, re-granted elsewhere, mode retry does not revoke the new grant', async () => {
    const G_NEW = '00000000-0000-4000-8000-000000000019';
    let currentGrants: PermissionGrantAdminItem[] = [grant()];
    const revokes: string[] = [];
    let staleOnce = true;
    const original = fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        const method = init?.method ?? 'GET';
        if (method === 'POST' && path.endsWith('/revoke')) {
          revokes.push(path);
          return json({ id: G_NEW, revoked_at: T3 });
        }
        if (method === 'GET' && path.includes('/permissions/grants')) {
          return json({ items: currentGrants });
        }
        if (method === 'PATCH' && staleOnce) {
          staleOnce = false;
          const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
          patches.push({ body, key: String((init?.headers as Record<string, string>)['Idempotency-Key']) });
          updatedAtA = T2;
          return json(
            { code: 'conflict.stale_write', message: 'managed_system changed', detail: { current_updated_at: T2 } },
            409,
          );
        }
        return original(input, init);
      }),
    );

    mount();
    fireEvent.click(await screen.findByRole('button', { name: /^생산 분석 VOC 등록 설정,/ }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(await within(dialog).findByRole('button', { name: '김민서 제거' }));
    fireEvent.click(within(dialog).getByRole('radio', { name: '모두' }));

    // Another admin revokes 김민서 first.
    currentGrants = [];

    // Save 1: start re-read sees 김민서 absent (skips revoke), mode PATCH returns 409.
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(revokes).toEqual([]);

    // Another admin creates a brand-new grant for 김민서.
    currentGrants = [
      { id: G_NEW, actor_id: U, capability: 'voc.create', managed_system_id: A, granted_by_actor_id: V, granted_at: T2, expires_at: null },
    ];

    // Save 2: mode PATCH succeeds with T2; the new grant G_NEW must NOT be revoked.
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(within(dialog).getByText('저장됨 · 모두')).toBeInTheDocument());
    expect(revokes).toEqual([]);
    expect(patches).toHaveLength(2);
    expect(patches[1]?.body).toEqual({ voc_create_mode: 'open', expected_updated_at: T2 });
  });

  it('lost answer then discard draft, revoked elsewhere, re-added in a new draft sends a new Idempotency-Key', async () => {
    let currentGrants: PermissionGrantAdminItem[] = [grant()];
    const addKeys: string[] = [];
    let loseAddAnswerOnce = true;
    let blockGrantsRead = false;
    const original = fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        const method = init?.method ?? 'GET';
        if (method === 'POST' && path.endsWith('/permissions/grants')) {
          const body = JSON.parse(String(init?.body)) as { actor_id: string };
          const key = String((init?.headers as Record<string, string>)['Idempotency-Key']);
          addKeys.push(key);
          const created: PermissionGrantAdminItem = {
            id: `00000000-0000-4000-8000-00000000001${addKeys.length}`,
            actor_id: body.actor_id,
            capability: 'voc.create',
            managed_system_id: A,
            granted_by_actor_id: V,
            granted_at: T2,
            expires_at: null,
          };
          currentGrants = [...currentGrants, created];
          if (loseAddAnswerOnce) {
            loseAddAnswerOnce = false;
            blockGrantsRead = true;
            throw new TypeError('network lost');
          }
          return json(created, 201);
        }
        if (method === 'GET' && path.includes('/permissions/grants')) {
          if (blockGrantsRead) {
            return json({ code: 'internal.error', message: 'temporary failure' }, 500);
          }
          return json({ items: currentGrants });
        }
        return original(input, init);
      }),
    );

    const qc = mount();
    fireEvent.click(await screen.findByRole('button', { name: /^생산 분석 VOC 등록 설정,/ }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(await within(dialog).findByRole('button', { name: '이지훈 추가' }));

    // Save 1: add applies on server, answer is lost, grants reads stay unavailable so draft keeps V.
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
    await within(dialog).findByText(/사람 추가 실패:/);
    expect(addKeys).toHaveLength(1);

    // Discard draft: must also drop request keys of this system.
    fireEvent.click(within(dialog).getByRole('button', { name: '초안 버리기' }));

    // Grant revoked elsewhere; grants read recovers and shows only 김민서.
    currentGrants = [grant()];
    blockGrantsRead = false;
    await qc.refetchQueries({ queryKey: ['permission-grants', 'admin'] });

    // New draft: add 이지훈 again and save -> must send a new Idempotency-Key.
    fireEvent.click(await within(dialog).findByRole('button', { name: '이지훈 추가' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(within(dialog).getByText('저장됨 · 지정 2명')).toBeInTheDocument());
    expect(addKeys).toHaveLength(2);
    expect(addKeys[1]).not.toBe(addKeys[0]);
  });

  it('removal stays in draft until all matching grants for the person are revoked, and retries unfinished grant with same key', async () => {
    const G2 = '00000000-0000-4000-8000-000000000026';
    let currentGrants: PermissionGrantAdminItem[] = [
      grant(),
      { id: G2, actor_id: U, capability: 'voc.create', managed_system_id: A, granted_by_actor_id: V, granted_at: T2, expires_at: null },
    ];
    const revokes: { id: string; key: string }[] = [];
    let failSecondGrantOnce = true;
    const original = fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        const method = init?.method ?? 'GET';
        if (method === 'POST' && path.endsWith('/revoke')) {
          const match = /\/grants\/([^/]+)\/revoke$/.exec(path);
          const grantId = match?.[1] ?? '';
          const key = String((init?.headers as Record<string, string>)['Idempotency-Key']);
          revokes.push({ id: grantId, key });
          if (grantId === G2 && failSecondGrantOnce) {
            failSecondGrantOnce = false;
            return json({ code: 'internal.error', message: 'temporary failure' }, 500);
          }
          currentGrants = currentGrants.filter(g => g.id !== grantId);
          return json({ id: grantId, revoked_at: T3 });
        }
        if (method === 'GET' && path.includes('/permissions/grants')) {
          return json({ items: currentGrants });
        }
        return original(input, init);
      }),
    );

    mount();
    fireEvent.click(await screen.findByRole('button', { name: /^생산 분석 VOC 등록 설정,/ }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(await within(dialog).findByRole('button', { name: '김민서 제거' }));

    // Save 1: G succeeds, G2 fails -> 김민서 must stay in draft delta as removed.
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
    await within(dialog).findByRole('alert');
    expect(revokes.map(r => r.id)).toEqual([G, G2]);
    expect(within(dialog).getByText('미저장 · 지정 0명')).toBeInTheDocument();

    // Save 2: retries G2 with the same Idempotency-Key and completes removal.
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(within(dialog).getByText('저장됨 · 지정 0명')).toBeInTheDocument());
    expect(revokes.map(r => r.id)).toEqual([G, G2, G2]);
    expect(revokes[2]?.key).toBe(revokes[1]?.key);
  });

  it('conflict.stale_write shows only the statement without the question', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: /^생산 분석 VOC 등록 설정,/ }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(await within(dialog).findByRole('radio', { name: '모두' }));

    failStaleOnce = true;
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));

    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('다른 사용자가 먼저 변경했습니다.');
    expect(alert).not.toHaveTextContent('최신 내용을 불러올까요?');
  });

  it('archived system error keeps what failed, what completed, and draft-kept notice without save-to-retry guidance', async () => {
    let archivedAtA: string | null = null;
    const original = fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        if (path.includes('/managed-systems?')) {
          return json({
            items: [
              { id: P, name: '플랫폼', voc_create_mode: 'open', archived_at: null, updated_at: T1 },
              { id: A, name: '생산 분석', voc_create_mode: modeA, archived_at: archivedAtA, updated_at: updatedAtA },
            ],
            total: 2,
          });
        }
        return original(input, init);
      }),
    );

    mount();
    fireEvent.click(await screen.findByRole('button', { name: /^생산 분석 VOC 등록 설정,/ }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(await within(dialog).findByRole('radio', { name: '모두' }));

    archivedAtA = T2;
    updatedAtA = T2;

    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('실패:');
    expect(alert).toHaveTextContent('보관되어');
    expect(alert).toHaveTextContent('완료: 없음.');
    expect(alert).toHaveTextContent('초안을 유지했습니다.');
    expect(alert).not.toHaveTextContent('저장을 눌러 다시 시도하세요');
  });

  it('C11 of #4824: adding a person refused with 422 because the system was archived hides save-to-retry guidance after re-read', async () => {
    let archivedAtA: string | null = null;
    const original = fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        if (init?.method === 'POST' && path.includes('/permissions/grants')) {
          archivedAtA = T2;
          updatedAtA = T2;
          return json({ code: 'validation.failed', message: 'managed_system is archived' }, 422);
        }
        if (path.includes('/managed-systems?')) {
          return json({
            items: [
              { id: P, name: '플랫폼', voc_create_mode: 'open', archived_at: null, updated_at: T1 },
              { id: A, name: '생산 분석', voc_create_mode: modeA, archived_at: archivedAtA, updated_at: updatedAtA },
            ],
            total: 2,
          });
        }
        return original(input, init);
      }),
    );

    mount();
    fireEvent.click(await screen.findByRole('button', { name: /^생산 분석 VOC 등록 설정,/ }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(await within(dialog).findByRole('button', { name: /추가$/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));

    const alert = await within(dialog).findByRole('alert');
    await waitFor(() => {
      expect(alert).toHaveTextContent('사람 추가 실패:');
      expect(alert).not.toHaveTextContent('저장을 눌러 다시 시도하세요');
    });
  });
});
