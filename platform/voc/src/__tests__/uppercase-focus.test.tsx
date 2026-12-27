import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { featureQueryClient } from '@ap/feature-bridge';
import { setFeatureApi } from '@ap/feature-bridge/feature-api';
import { LAZY_MOUNT_WAIT } from '@ap/feature-bridge/testing';
import { memoryStorage } from '@ap/kernel/testing';
import { mountAt, warmPages } from '../test-support';

vi.mock('@ap/ui', async (importActual) => {
  const actual = await importActual<typeof import('@ap/ui')>();
  type Doc = import('@ap/ui').TipTapDoc;
  const textOf = (doc: Doc | null | undefined) =>
    (doc as { content?: { content?: { text?: string }[] }[] } | null | undefined)?.content?.[0]?.content?.[0]?.text ?? '';
  return {
    ...actual,
    RichEditor: ({ surface, value, onChange }: { surface?: string; value?: Doc | null; onChange?: (doc: Doc) => void }) => (
      <textarea
        data-testid={`editor-${surface ?? 'default'}`}
        value={textOf(value)}
        onChange={(event) =>
          onChange?.({
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: event.target.value }] }],
          } as Doc)
        }
      />
    ),
  };
});

const ACTOR = '00000000-0000-4000-8000-000000000099';
const SYSTEM = '33333333-3333-4333-8333-333333333333';
const AREA = '44444444-4444-4444-8444-444444444444';
const API = '/api/features';
const VOC_ID = '00000000-0000-4000-8000-00000000010a';
const VOC_ID_UPPER = VOC_ID.toUpperCase();

const ROW = {
  id: VOC_ID,
  display_id: 'VOC-UPPER-1',
  title: '대문자 링크 VOC',
  primary_managed_system_id: SYSTEM,
  analytics_area_id: AREA,
  reporter_id: '00000000-0000-4000-8000-000000000060',
  owner_user_id: ACTOR,
  owner_team_id: null,
  severity: 'high',
  reporter_facing_status: 'received',
  triage_state: 'untriaged',
  source_context: 'direct_use',
  created_at: '2026-10-08T00:00:00.000Z',
  updated_at: '2026-10-08T00:00:00.000Z',
  similar_count: 0,
  attachment_count: 0,
};

const DETAIL = {
  ...ROW,
  description_rich_content: { type: 'doc', content: [] as { type: string; content: { type: string; text: string }[] }[] },
  similar: { items: [] },
  next_actions: [],
  next_reporter_states: { allowed: ['reviewing'], forbidden: {} },
  linked_execution: { findingRef: null, taskRef: null, trails: [] },
  conversation_timeline: [],
  conversation_page: { has_more: false },
  permission_decisions: {},
  attachments: [],
};

beforeAll(warmPages, 60_000);
beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  setFeatureApi({ basePath: API, onSessionLost: vi.fn() });
});
afterEach(() => {
  cleanup();
  featureQueryClient.clear();
  setFeatureApi(null);
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('uppercase focus normalization (#4845 T13, T14)', () => {
  it('T13: triage route with uppercase focus opens the lowercase row, shows no missing notice, and uses one canonical key on write', async () => {
    const patchPaths: string[] = [];
    const detailGetPaths: string[] = [];
    const detailGetsAfterPatch: string[] = [];
    let patched = false;
    let currentDetail = { ...DETAIL };

    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname, searchParams } = new URL(String(input), window.location.origin);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (pathname === `${API}/me`) {
        return Response.json({
          actor: { id: ACTOR, external_id: 'dev-1', email: 'dev@example.test', display_name: '담당자', role_level: 'admin' },
          workspace_id: '00000000-0000-4000-8000-000000000001',
        });
      }
      if (pathname === `${API}/me/permissions/check`) {
        return Response.json({ state: 'approved', decision: { allow: true, via: 'managed_system_scope' } });
      }
      if (pathname === `${API}/nav/counts`) return Response.json({ counts: {} });
      if (pathname === `${API}/actors`) return Response.json({ actors: [{ id: ACTOR, display_name: '담당자' }] });
      if (pathname === `${API}/analytics-areas`) return Response.json({ items: [] });
      if (pathname.toLowerCase() === `${API}/vocs/${VOC_ID}` && method === 'GET') {
        detailGetPaths.push(pathname);
        if (patched) detailGetsAfterPatch.push(pathname);
        return Response.json(currentDetail);
      }
      if (pathname.toLowerCase() === `${API}/vocs/${VOC_ID}` && method === 'PATCH') {
        patchPaths.push(pathname);
        patched = true;
        const patchResponse = { ...currentDetail, triage_state: 'triaged' };
        currentDetail = {
          ...patchResponse,
          description_rich_content: {
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: '확정 후 다시 읽은 본문' }] }],
          },
        };
        return Response.json(patchResponse);
      }
      if (pathname.toLowerCase().startsWith(`${API}/vocs/${VOC_ID}/`)) {
        return Response.json({ items: [], actors: [], page: { has_more: false } });
      }
      if (pathname === `${API}/vocs`) {
        const items = searchParams.get('pin_voc_id')?.toLowerCase() === VOC_ID ? [ROW] : [];
        return Response.json({ items, page: { has_more: false } });
      }
      return Response.json({ items: [] });
    }));

    mountAt(`/flow/triage?focus=${VOC_ID_UPPER}&managedSystem=${SYSTEM}`);

    expect((await screen.findAllByText(ROW.display_id, undefined, LAZY_MOUNT_WAIT)).length).toBeGreaterThan(0);
    expect(screen.queryByText('요청한 VOC를 이 대기열에서 찾을 수 없습니다.')).toBeNull();
    expect(await screen.findByRole('heading', { name: ROW.title }, { timeout: 2_000 })).toBeTruthy();

    // Perform a triage write (confirm) and verify one canonical lowercase key is used and re-read
    const confirmBtn = await screen.findByRole('button', { name: /확정/ });
    fireEvent.click(confirmBtn);
    await waitFor(() => expect(patchPaths).toEqual([`${API}/vocs/${VOC_ID}`]));
    await waitFor(() => expect(detailGetsAfterPatch).toEqual([`${API}/vocs/${VOC_ID}`]));
    await waitFor(() =>
      expect(featureQueryClient.getQueryData(['voc', VOC_ID])).toMatchObject({
        triage_state: 'triaged',
        description_rich_content: {
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: '확정 후 다시 읽은 본문' }] }],
        },
      }),
    );
    expect(detailGetPaths.every((p) => p === `${API}/vocs/${VOC_ID}`)).toBe(true);
    expect(featureQueryClient.getQueryData(['voc', VOC_ID_UPPER])).toBeUndefined();
  });

  it('T14: inbox route with uppercase focus keeps typed text when a filter changes', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const { pathname } = new URL(String(input), window.location.origin);
      if (pathname === `${API}/me`) {
        return Response.json({
          actor: { id: ACTOR, external_id: 'dev-1', email: 'dev@example.test', display_name: '담당자', role_level: 'admin' },
          workspace_id: '00000000-0000-4000-8000-000000000001',
        });
      }
      if (pathname === `${API}/me/permissions/check`) {
        return Response.json({ state: 'approved', decision: { allow: true, via: 'managed_system_scope' } });
      }
      if (pathname === `${API}/nav/counts`) return Response.json({ counts: {} });
      if (pathname === `${API}/actors`) return Response.json({ actors: [] });
      if (pathname === `${API}/analytics-areas`) return Response.json({ items: [] });
      if (pathname.toLowerCase() === `${API}/vocs/${VOC_ID}`) return Response.json(DETAIL);
      if (pathname.toLowerCase().startsWith(`${API}/vocs/${VOC_ID}/`)) {
        return Response.json({ items: [], page: { has_more: false } });
      }
      if (pathname === `${API}/vocs`) return Response.json({ items: [ROW], page: { has_more: false } });
      return Response.json({ items: [] });
    }));

    mountAt(`/flow/inbox?focus=${VOC_ID_UPPER}&managedSystem=${SYSTEM}`);

    expect(await screen.findByRole('heading', { name: ROW.title }, LAZY_MOUNT_WAIT)).toBeTruthy();

    // Type into the public update composer inside the drawer
    const editor = await screen.findByTestId<HTMLTextAreaElement>('editor-public-update', undefined, LAZY_MOUNT_WAIT);
    fireEvent.change(editor, { target: { value: '보존할 초안 내용' } });
    expect(editor.value).toBe('보존할 초안 내용');

    // Change an inbox filter tab (writes validated search back to URL)
    const tab = screen.getByRole('tab', { name: '내 담당' });
    fireEvent.mouseDown(tab);
    fireEvent.click(tab);

    await waitFor(() => expect(window.location.search).toContain('tab=mine'));
    // The drawer must NOT have remounted, so the typed text stays
    expect(screen.getByTestId<HTMLTextAreaElement>('editor-public-update').value).toBe('보존할 초안 내용');
  });
});
