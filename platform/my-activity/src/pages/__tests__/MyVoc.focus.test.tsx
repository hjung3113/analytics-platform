import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryStorage } from '@ap/kernel/testing';
import { type Permission } from '@ap/contracts';
import { setFeatureApi } from '@ap/feature-bridge/feature-api';
import { featureQueryClient } from '@ap/feature-bridge';
import { LAZY_MOUNT_WAIT } from '@ap/feature-bridge/testing';
import { ID_A, ID_B, json, mountAt, stubFetch, switchableAdapter } from '../../feature/test-support';

const ME = '44444444-4444-4444-8444-444444444444';
const OPERATOR = '55555555-5555-4555-8555-555555555555';
const OWNER = '99999999-9999-4999-8999-999999999999';
const MS = '33333333-3333-4333-8333-333333333333';
const PUBLIC_PREFIX = '/api/features/vocs/public';

const session = (extra: Permission[] = []) => switchableAdapter('user-a', ['platform:view', 'voc:view', ...extra]);
const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
const publicEntry = (n: number) => ({
  id: `b1111111-1111-4111-8111-${String(n).padStart(12, '0')}`,
  kind: 'public_update',
  body_rich_content: doc(`담당자 답변 ${n}`),
  created_at: `2026-07-22T00:0${n}:00.000Z`,
  attachments: [],
});
const convEntry = (n: number) => ({
  ...publicEntry(n),
  actor_id: OPERATOR,
  visibility: 'public',
});

const publicItem = (id: string, title: string, over: Record<string, unknown> = {}) => ({
  id, display_id: `VOC-${id.slice(0, 2)}`, title, reporter_facing_status: 'reviewing',
  managed_system: { id: MS, name: '플랫폼' },
  created_at: '2026-07-20T00:00:00.000Z', updated_at: '2026-07-21T00:00:00.000Z', mine: false, ...over,
});

const publicView = (id: string, title: string, over: Record<string, unknown> = {}) => ({
  ...publicItem(id, title, over),
  description_rich_content: doc(`${title} 본문`),
  entries: [publicEntry(1), publicEntry(2)],
  attachments: [],
});

const reporterEnvelope = (id: string, title = '로그인이 안 됩니다') => ({
  id, display_id: `VOC-${id.slice(0, 2)}`, title, primary_managed_system_id: MS, analytics_area_id: null,
  reporter_id: ME, owner_user_id: OWNER, owner_team_id: null, severity: 'high',
  reporter_facing_status: 'reviewing', triage_state: 'triaged', review_postponed_at: null,
  source_context: 'direct_use', created_at: '2026-07-20T00:00:00.000Z', updated_at: '2026-07-21T00:00:00.000Z',
  similar_count: 0, attachment_count: 0,
  description_rich_content: doc('내 VOC 본문'),
  next_actions: [], next_reporter_states: { allowed: [], forbidden: {} },
  linked_execution: { findingRef: null, taskRef: null, trails: [] },
  conversation_timeline: [convEntry(2), convEntry(1)],
  conversation_page: { has_more: false },
  permission_decisions: {},
  attachments: [],
});

type Over = {
  pub?: (id: string) => Response | Promise<Response>;
  detail?: (id: string) => Response | Promise<Response>;
  me?: () => Response | Promise<Response>;
};

function vocFetch(over: Over = {}) {
  return stubFetch(path => {
    if (path === '/api/features/me') {
      return over.me?.() ?? json({ actor: { id: ME, external_id: 'x', email: 'me@x.test', display_name: '김제출', role_level: 'user' }, workspace_id: MS });
    }
    if (path.startsWith(`${PUBLIC_PREFIX}?`)) {
      return json({
        items: [publicItem(ID_A, '로그인이 안 됩니다', { mine: true }), publicItem(ID_B, '차트가 안 열립니다')],
        page: { has_more: false },
      });
    }
    if (path.startsWith(`${PUBLIC_PREFIX}/`)) {
      const id = path.slice(PUBLIC_PREFIX.length + 1);
      return over.pub?.(id) ?? json(
        id === ID_A
          ? publicView(ID_A, '로그인이 안 됩니다', { mine: true })
          : publicView(id, '차트가 안 열립니다'),
      );
    }
    if (path === '/api/features/managed-systems') {
      return json({
        items: [{
          id: MS, workspace_id: MS, slug: 'platform', name: '플랫폼', external_key: null,
          default_owner_actor_id: null, default_owner_team_id: null, default_reviewer_actor_id: null,
          default_reviewer_team_id: null, archived_at: null, archived_by_actor_id: null,
          created_at: '2026-07-01T00:00:00.000Z', updated_at: '2026-07-01T00:00:00.000Z',
        }],
        total: 1,
      });
    }
    if (path === `/api/features/vocs/${ID_A}`) {
      return over.detail?.(ID_A) ?? json(reporterEnvelope(ID_A));
    }
    if (path.startsWith(`/api/features/vocs/${ID_A}/conversation`)) {
      return json({ items: [convEntry(2), convEntry(1)], has_more: false });
    }
    if (path === '/api/features/actors?workspace=current') {
      return json({
        actors: [{ id: OPERATOR, display_name: '이운영', email: 'op@x.test', role_level: 'developer', actor_type: 'user' }],
      });
    }
    return json({ code: 'internal.unexpected', message: 'not mocked' }, 500);
  });
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  setFeatureApi({ basePath: '/api/features', onSessionLost: vi.fn() });
});

afterEach(() => {
  cleanup();
  featureQueryClient.clear();
  setFeatureApi(null);
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('VOC detail focus when replaced (#4993)', () => {
  it('(1) MyVoc: moves focus from a body control to the detail pane when selection changes via browser back', async () => {
    vocFetch();
    const user = userEvent.setup();
    mountAt(session().adapter, `/voc?v=1&focus=${ID_A}`);
    const pane = await screen.findByRole('region', { name: 'VOC 상세' });
    await within(pane).findByText('내 VOC 본문', {}, LAZY_MOUNT_WAIT);

    // Navigate forward to ID_B so browser back switches back to ID_A.
    await user.click(await screen.findByText('차트가 안 열립니다'));
    await within(pane).findByText('차트가 안 열립니다 본문', {}, LAZY_MOUNT_WAIT);

    const bodyControl = within(pane).getByRole('button', { name: '이전 항목 더보기' });
    bodyControl.focus();
    expect(document.activeElement === bodyControl).toBe(true);

    window.history.back();
    await within(pane).findByText('내 VOC 본문', {}, LAZY_MOUNT_WAIT);
    expect(document.activeElement === pane).toBe(true);
    expect(document.activeElement === document.body).toBe(false);
  });

  it('(2) MyVoc: moves focus from a body control to the detail pane when the open public VOC becomes not found on re-read', async () => {
    let notFound = false;
    vocFetch({
      pub: id => notFound
        ? json({ code: 'not_found.record', message: 'gone' }, 404)
        : json(publicView(id, '차트가 안 열립니다')),
    });
    mountAt(session().adapter, `/voc?v=1&focus=${ID_B}`);
    const pane = await screen.findByRole('region', { name: 'VOC 상세' });
    await within(pane).findByText('차트가 안 열립니다 본문', {}, LAZY_MOUNT_WAIT);

    const bodyControl = within(pane).getByRole('button', { name: '이전 항목 더보기' });
    bodyControl.focus();
    expect(document.activeElement === bodyControl).toBe(true);

    notFound = true;
    await act(() => featureQueryClient.invalidateQueries({ queryKey: ['voc-public', ID_B] }));
    await within(pane).findByText('VOC를 찾을 수 없습니다', {}, LAZY_MOUNT_WAIT);
    expect(document.activeElement === pane).toBe(true);
    expect(document.activeElement === document.body).toBe(false);
  });

  it('(2b) MyVoc: moves focus from a body control to the detail pane when an own VOC becomes not found on reporter detail re-read', async () => {
    let notFound = false;
    vocFetch({
      detail: () => notFound
        ? json({ code: 'not_found.record', message: 'gone' }, 404)
        : json(reporterEnvelope(ID_A)),
    });
    mountAt(session().adapter, `/voc?v=1&focus=${ID_A}`);
    const pane = await screen.findByRole('region', { name: 'VOC 상세' });
    await within(pane).findByText('내 VOC 본문', {}, LAZY_MOUNT_WAIT);

    const bodyControl = within(pane).getByRole('button', { name: '이전 항목 더보기' });
    bodyControl.focus();
    expect(document.activeElement === bodyControl).toBe(true);

    notFound = true;
    await act(() => featureQueryClient.invalidateQueries({ queryKey: ['voc', ID_A] }));
    await within(pane).findByText('VOC를 찾을 수 없습니다', {}, LAZY_MOUNT_WAIT);
    expect(document.activeElement === pane).toBe(true);
    expect(document.activeElement === document.body).toBe(false);
  });

  it.each([
    ['refused (403 on public read)', 'public-403', 'VOC를 찾을 수 없습니다'],
    ['refused (403 on reporter detail)', 'detail-403', '데이터를 불러오지 못했습니다.'],
    ['replaced by reader detail (mine flips false)', 'mine-false', '로그인이 안 됩니다 본문'],
  ])('(3) MyVoc: moves focus from a body control to the detail pane when %s', async (_label, mode, nextText) => {
    let phase: 'ok' | 'next' = 'ok';
    vocFetch({
      pub: id => {
        if (phase === 'next' && mode === 'public-403') return json({ code: 'permission.denied', message: 'denied' }, 403);
        if (phase === 'next' && mode === 'mine-false') return json(publicView(id, '로그인이 안 됩니다', { mine: false }));
        return json(publicView(id, '로그인이 안 됩니다', { mine: true }));
      },
      detail: () => {
        if (phase === 'next' && mode === 'detail-403') return json({ code: 'permission.denied', message: 'denied' }, 403);
        return json(reporterEnvelope(ID_A));
      },
    });
    mountAt(session().adapter, `/voc?v=1&focus=${ID_A}`);
    const pane = await screen.findByRole('region', { name: 'VOC 상세' });
    await within(pane).findByText('내 VOC 본문', {}, LAZY_MOUNT_WAIT);

    const bodyControl = within(pane).getByRole('button', { name: '이전 항목 더보기' });
    bodyControl.focus();
    expect(document.activeElement === bodyControl).toBe(true);

    phase = 'next';
    if (mode === 'detail-403') {
      await act(() => featureQueryClient.invalidateQueries({ queryKey: ['voc', ID_A] }));
    } else {
      await act(() => featureQueryClient.invalidateQueries({ queryKey: ['voc-public', ID_A] }));
    }
    await within(pane).findByText(nextText, {}, LAZY_MOUNT_WAIT);
    expect(document.activeElement === pane).toBe(true);
    expect(document.activeElement === document.body).toBe(false);
  });

  it.each([
    ['not found (404 on public read)', 'public-404', 'VOC를 찾을 수 없습니다'],
    ['refused (403 on reporter detail)', 'detail-403', '데이터를 불러오지 못했습니다.'],
    ['replaced by reader detail (mine flips false)', 'mine-false', '로그인이 안 됩니다 본문'],
  ])('(4) VocDetail full page: moves focus from a body control to the detail region when %s', async (_label, mode, nextText) => {
    let phase: 'ok' | 'next' = 'ok';
    vocFetch({
      pub: id => {
        if (phase === 'next' && mode === 'public-404') return json({ code: 'not_found.record', message: 'gone' }, 404);
        if (phase === 'next' && mode === 'mine-false') return json(publicView(id, '로그인이 안 됩니다', { mine: false }));
        return json(publicView(id, '로그인이 안 됩니다', { mine: true }));
      },
      detail: () => {
        if (phase === 'next' && mode === 'detail-403') return json({ code: 'permission.denied', message: 'denied' }, 403);
        return json(reporterEnvelope(ID_A));
      },
    });
    mountAt(session().adapter, `/voc/${ID_A}?v=1`);
    const region = await screen.findByRole('region', { name: 'VOC 상세' });
    await within(region).findByText('내 VOC 본문', {}, LAZY_MOUNT_WAIT);

    const bodyControl = within(region).getByRole('button', { name: '이전 항목 더보기' });
    bodyControl.focus();
    expect(document.activeElement === bodyControl).toBe(true);

    phase = 'next';
    if (mode === 'detail-403') {
      await act(() => featureQueryClient.invalidateQueries({ queryKey: ['voc', ID_A] }));
    } else {
      await act(() => featureQueryClient.invalidateQueries({ queryKey: ['voc-public', ID_A] }));
    }
    await within(region).findByText(nextText, {}, LAZY_MOUNT_WAIT);
    expect(document.activeElement === region).toBe(true);
    expect(document.activeElement === document.body).toBe(false);
  });

  it('(4b) VocDetail full page: keeps PlatformPage arrival focus on the page heading when switching VOC via browser back', async () => {
    vocFetch();
    mountAt(session().adapter, `/voc/${ID_A}?v=1`);
    const region = await screen.findByRole('region', { name: 'VOC 상세' });
    await within(region).findByText('내 VOC 본문', {}, LAZY_MOUNT_WAIT);

    // Push a second VOC full page onto history so browser back returns to ID_A.
    window.history.pushState(null, '', `/voc/${ID_B}?v=1`);
    window.dispatchEvent(new PopStateEvent('popstate'));
    await within(region).findByText('차트가 안 열립니다 본문', {}, LAZY_MOUNT_WAIT);

    const bodyControl = within(region).getByRole('button', { name: '이전 항목 더보기' });
    bodyControl.focus();
    expect(document.activeElement === bodyControl).toBe(true);

    window.history.back();
    await within(region).findByText('내 VOC 본문', {}, LAZY_MOUNT_WAIT);
    const heading = screen.getByRole('heading', { level: 1, name: 'VOC 상세' });
    expect(document.activeElement === heading).toBe(true);
    expect(document.activeElement === document.body).toBe(false);
  });

  it('(5) MyVoc: focus on a list row stays there when the detail is replaced', async () => {
    let notFound = false;
    vocFetch({
      pub: id => notFound
        ? json({ code: 'not_found.record', message: 'gone' }, 404)
        : json(publicView(id, '차트가 안 열립니다')),
    });
    mountAt(session().adapter, `/voc?v=1&focus=${ID_B}`);
    const pane = await screen.findByRole('region', { name: 'VOC 상세' });
    await within(pane).findByText('차트가 안 열립니다 본문', {}, LAZY_MOUNT_WAIT);

    const rowButton = (await screen.findByText('로그인이 안 됩니다')).closest('button')!;
    rowButton.focus();
    expect(document.activeElement === rowButton).toBe(true);

    notFound = true;
    await act(() => featureQueryClient.invalidateQueries({ queryKey: ['voc-public', ID_B] }));
    await within(pane).findByText('VOC를 찾을 수 없습니다', {}, LAZY_MOUNT_WAIT);
    expect(document.activeElement === rowButton).toBe(true);
  });

  it('(6) MyVoc: focus the user moved away in the same moment is kept', async () => {
    vocFetch();
    mountAt(session().adapter, `/voc?v=1&focus=${ID_B}`);
    const pane = await screen.findByRole('region', { name: 'VOC 상세' });
    await within(pane).findByText('차트가 안 열립니다 본문', {}, LAZY_MOUNT_WAIT);

    const bodyControl = within(pane).getByRole('button', { name: '이전 항목 더보기' });
    bodyControl.focus();
    expect(document.activeElement === bodyControl).toBe(true);

    // Clicking the other list row moves focus to that row in the same moment the detail is replaced.
    const rowButton = (await screen.findByText('로그인이 안 됩니다')).closest('button')!;
    await userEvent.setup().click(rowButton);
    await within(pane).findByText('내 VOC 본문', {}, LAZY_MOUNT_WAIT);
    expect(document.activeElement === rowButton).toBe(true);
  });

  it('(7) MyVoc: existing head action successor still wins over the detail pane fallback', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    vocFetch({ pub: async id => { await gate; return json(publicView(id, '차트가 안 열립니다')); } });
    mountAt(session().adapter, `/voc?v=1&focus=${ID_B}`);
    await screen.findByLabelText('VOC 상세 불러오는 중', {}, LAZY_MOUNT_WAIT);

    const fullPageLink = screen.getByRole('link', { name: '전체 화면' });
    fullPageLink.focus();
    expect(document.activeElement === fullPageLink).toBe(true);

    release();
    await screen.findByText('차트가 안 열립니다 본문', {}, LAZY_MOUNT_WAIT);
    const nextLink = screen.getByRole('link', { name: '전체 화면' });
    expect(document.activeElement === nextLink).toBe(true);
  });

  it('MyVoc narrow container: focus goes to the list when selection is cleared via browser back', async () => {
    vocFetch();
    const css = document.createElement('style');
    css.textContent = '[data-voc-list].hidden, section.hidden { display: none; }';
    document.head.append(css);
    try {
      const user = userEvent.setup();
      mountAt(session().adapter, '/voc?v=1');
      await user.click(await screen.findByText('차트가 안 열립니다'));
      const pane = await screen.findByRole('region', { name: 'VOC 상세' });
      await within(pane).findByText('차트가 안 열립니다 본문', {}, LAZY_MOUNT_WAIT);

      const bodyControl = within(pane).getByRole('button', { name: '이전 항목 더보기' });
      bodyControl.focus();
      expect(document.activeElement === bodyControl).toBe(true);

      window.history.back();
      await waitFor(() => expect(pane.classList.contains('hidden')).toBe(true));
      expect(document.activeElement === pane).toBe(false);
      await waitFor(() => expect(document.activeElement === document.querySelector('[data-voc-list]')).toBe(true));
    } finally {
      css.remove();
    }
  });

  it('MyVoc narrow container: 목록 보기 hands focus from the pane that goes out of sight to the list', async () => {
    vocFetch();
    const css = document.createElement('style');
    css.textContent = '[data-voc-list].hidden, section.hidden { display: none; }';
    document.head.append(css);
    try {
      const user = userEvent.setup();
      mountAt(session().adapter, '/voc?v=1');
      await user.click(await screen.findByText('차트가 안 열립니다'));
      const pane = await screen.findByRole('region', { name: 'VOC 상세' });
      await within(pane).findByText('차트가 안 열립니다 본문', {}, LAZY_MOUNT_WAIT);
      const list = document.querySelector<HTMLElement>('[data-voc-list]')!;

      await user.click(within(pane).getByRole('button', { name: '목록 보기' }));
      await waitFor(() => expect(getComputedStyle(pane).display).toBe('none'));
      await waitFor(() => expect(document.activeElement).toBe(list));
    } finally {
      css.remove();
    }
  });

  it('MyVoc narrow container: browser forward from the list to the VOC hands focus from a list control to the detail pane', async () => {
    vocFetch();
    const css = document.createElement('style');
    css.textContent = '[data-voc-list].hidden, section.hidden { display: none; }';
    document.head.append(css);
    try {
      const user = userEvent.setup();
      mountAt(session().adapter, '/voc?v=1');
      await user.click(await screen.findByText('차트가 안 열립니다'));
      const pane = await screen.findByRole('region', { name: 'VOC 상세' });
      await within(pane).findByText('차트가 안 열립니다 본문', {}, LAZY_MOUNT_WAIT);
      const list = document.querySelector<HTMLElement>('[data-voc-list]')!;

      window.history.back();
      await waitFor(() => expect(getComputedStyle(list).display).not.toBe('none'));
      const search = screen.getByRole('searchbox');
      search.focus();
      expect(document.activeElement).toBe(search);

      window.history.forward();
      await waitFor(() => expect(getComputedStyle(list).display).toBe('none'));
      await within(pane).findByText('차트가 안 열립니다 본문', {}, LAZY_MOUNT_WAIT);
      expect(document.activeElement).toBe(pane);
    } finally {
      css.remove();
    }
  });

  it('MyVoc narrow container: browser back moves focus from the pane itself to the list', async () => {
    vocFetch();
    const css = document.createElement('style');
    css.textContent = '[data-voc-list].hidden, section.hidden { display: none; }';
    document.head.append(css);
    try {
      const user = userEvent.setup();
      mountAt(session().adapter, '/voc?v=1');
      await user.click(await screen.findByText('차트가 안 열립니다'));
      const pane = await screen.findByRole('region', { name: 'VOC 상세' });
      // The row that had focus is in the list the selection hides: the pane took it.
      await waitFor(() => expect(document.activeElement).toBe(pane));

      window.history.back();
      await waitFor(() => expect(getComputedStyle(pane).display).toBe('none'));
      await waitFor(() => expect(document.activeElement).toBe(document.querySelector('[data-voc-list]')));
    } finally {
      css.remove();
    }
  });

  it('MyVoc wide container: browser back from a VOC to no selection leaves focus on the detail pane and does not jump to the list', async () => {
    vocFetch();
    const user = userEvent.setup();
    mountAt(session().adapter, '/voc?v=1');
    await user.click(await screen.findByText('차트가 안 열립니다'));
    const pane = await screen.findByRole('region', { name: 'VOC 상세' });
    await within(pane).findByText('차트가 안 열립니다 본문', {}, LAZY_MOUNT_WAIT);
    const list = document.querySelector<HTMLElement>('[data-voc-list]')!;
    // jsdom evaluates no Tailwind: both panes stay displayed, as in a wide container.
    expect(getComputedStyle(list).display).not.toBe('none');
    expect(getComputedStyle(pane).display).not.toBe('none');

    const bodyControl = within(pane).getByRole('button', { name: '이전 항목 더보기' });
    bodyControl.focus();
    expect(document.activeElement).toBe(bodyControl);

    window.history.back();
    await within(pane).findByText('목록에서 VOC를 고르면 여기에 보입니다.');
    await waitFor(() => expect(document.activeElement).toBe(pane));
    expect(document.activeElement).not.toBe(list);
  });

  it.each([
    ['the page heading', 'heading'],
    ['nobody', 'body'],
  ])('MyVoc narrow container: the first mount with a focus address leaves focus with %s', async (_holder, kind) => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    vocFetch({ pub: async id => { await gate; return json(publicView(id, '차트가 안 열립니다')); } });
    const css = document.createElement('style');
    css.textContent = '[data-voc-list].hidden, section.hidden { display: none; }';
    document.head.append(css);
    try {
      mountAt(session().adapter, `/voc?v=1&focus=${ID_B}`);
      const pane = await screen.findByRole('region', { name: 'VOC 상세' });
      await screen.findByLabelText('VOC 상세 불러오는 중', {}, LAZY_MOUNT_WAIT);
      // The arrival of a page puts focus on its heading; a fresh load leaves it with nobody.
      const held = kind === 'heading' ? screen.getByRole('heading', { level: 1 }) : document.body;
      if (held !== document.body) held.focus();
      expect(document.activeElement).toBe(held);

      release();
      await within(pane).findByText('차트가 안 열립니다 본문', {}, LAZY_MOUNT_WAIT);
      expect(document.activeElement).toBe(held);
    } finally {
      css.remove();
    }
  });

  it.each([
    ['a control of the detail body', 'button', '이전 항목 더보기'],
    ['an action of the detail', 'link', '전체 화면'],
  ])('MyVoc: browser back to a rejected address and forward from it give the focus of %s to the new view', async (_label, role, name) => {
    vocFetch();
    const user = userEvent.setup();
    mountAt(session().adapter, `/voc?v=1&mine=false&focus=${ID_B}`);
    await user.click(await screen.findByRole('button', { name: '값 지우기' }));
    const pane = await screen.findByRole('region', { name: 'VOC 상세' });
    await within(pane).findByText('차트가 안 열립니다 본문', {}, LAZY_MOUNT_WAIT);
    const bodyControl = within(pane).getByRole(role, { name });
    bodyControl.focus();
    expect(document.activeElement === bodyControl).toBe(true);

    window.history.back();
    const clear = await screen.findByRole('button', { name: '값 지우기' });
    const heldAround = (element: HTMLElement) => document.activeElement !== document.body && document.activeElement?.contains(element);
    await waitFor(() => expect(heldAround(clear)).toBe(true));

    clear.focus();
    window.history.forward();
    const detail = await screen.findByRole('region', { name: 'VOC 상세' });
    await waitFor(() => expect(heldAround(detail)).toBe(true));
  });
});
