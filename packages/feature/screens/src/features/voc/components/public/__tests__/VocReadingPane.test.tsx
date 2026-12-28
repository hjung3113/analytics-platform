// #4694 — the reading pane for someone else's VOC (order, earlier answers, body style) and the page's actions in every state.
import type { PublicVocView } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPortal } from 'react-dom';
import { VocReadingPane } from '../VocReadingPane';

const ID = '22222222-2222-4222-8222-222222222222';
const MS = '33333333-3333-4333-8333-333333333333';
const ME = '44444444-4444-4444-8444-444444444444';
const LOAD_MORE = '이전 항목 더보기';
const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
/** Answer `n`: a larger number is a newer answer. */
const answer = (n: number): PublicVocView['entries'][number] => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, kind: 'public_update', body_rich_content: doc(`답변 ${n}`),
  created_at: `2026-07-22T00:0${n}:00.000Z`, attachments: [],
});

let view: PublicVocView;
let paths: string[];
let client: QueryClient;
let respond: (path: string) => Response | Promise<Response>;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  view = {
    id: ID, display_id: 'VOC-0022', title: '차트가 안 열립니다', reporter_facing_status: 'progress', managed_system: { id: MS, name: '플랫폼' },
    created_at: '2026-07-20T00:00:00.000Z', updated_at: '2026-07-21T00:00:00.000Z', mine: false,
    description_rich_content: doc('공개 본문'), entries: [], attachments: [],
  };
  paths = [];
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  respond = () => json(view);
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    paths.push(String(input));
    return respond(String(input));
  }));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const mount = (variant: 'page' | 'embedded' = 'embedded') => render(
  <QueryClientProvider client={client}>
    <VocReadingPane vocId={ID} variant={variant} actions={<button type="button">동작</button>} />
  </QueryClientProvider>,
);
const headings = () => screen.getAllByRole('heading').map((heading) => heading.textContent);
const shown = () => screen.queryAllByText(/^답변 \d+$/).map((node) => Number(node.textContent?.slice(3)));

describe('someone else’s VOC', () => {
  it('puts the newest answer above the body; earlier answers come from the same object by the button', async () => {
    // GET /vocs/public/:id returns entries oldest first.
    view.entries = [answer(1), answer(2), answer(3)];
    mount();
    await screen.findByTestId('public-voc-detail');
    expect(headings()).toEqual(['차트가 안 열립니다', '담당자 답변', '본문']);
    expect(shown()).toEqual([3]);

    const control = screen.getByRole('button', { name: LOAD_MORE });
    expect(control.compareDocumentPosition(screen.getByText('답변 3'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    fireEvent.click(control);
    expect(shown()).toEqual([1, 2, 3]);
    expect(screen.queryByRole('button', { name: LOAD_MORE })).toBeNull();
    expect(document.activeElement).toHaveTextContent('답변 2');
    expect(document.activeElement).not.toHaveTextContent('답변 1');
    expect(paths).toEqual([`/vocs/public/${ID}`]);
  });

  it('offers no button for a single answer', async () => {
    view.entries = [answer(3)];
    mount();
    await screen.findByText('답변 3');
    expect(screen.queryByRole('button', { name: LOAD_MORE })).toBeNull();
  });

  it('keeps the body first without an answer, also when the first answer arrives by a refetch', async () => {
    mount();
    await screen.findByText('아직 답변이 없습니다.');
    const bodyFirst = ['차트가 안 열립니다', '본문', '담당자 답변'];
    expect(headings()).toEqual(bodyFirst);
    const body = screen.getByText('공개 본문');
    view = { ...view, entries: [answer(2), answer(3)] };
    await act(() => client.invalidateQueries({ queryKey: ['voc-public', ID] }));
    await waitFor(() => expect(shown()).toEqual([3, 2]));
    expect(headings()).toEqual(bodyFirst);
    expect(screen.getByText('공개 본문')).toBe(body);
  });

  it('preserves oldest-first order from the public API when entries share one millisecond', async () => {
    const at = '2026-07-22T00:05:00.123Z';
    view.entries = [
      { ...answer(1), created_at: at },
      { ...answer(3), created_at: at },
      { ...answer(2), created_at: at },
    ];
    mount();
    await screen.findByTestId('public-voc-detail');
    expect(shown()).toEqual([2]);
    fireEvent.click(screen.getByRole('button', { name: LOAD_MORE }));
    expect(shown()).toEqual([1, 3, 2]);
    expect(document.activeElement).toHaveTextContent('답변 3');
  });

  it('wraps a long unbroken title and system name inside the header without losing the actions', async () => {
    const longTitle = 'A'.repeat(120);
    const longSystem = 'SuperLongSystemNameWithoutAnySpacesAtAll';
    view.title = longTitle;
    view.managed_system = { id: MS, name: longSystem };
    mount();
    const heading = await screen.findByRole('heading', { name: longTitle });
    expect(heading.parentElement).toHaveClass('min-w-0', 'wrap-anywhere');
    const pill = screen.getByText(longSystem);
    expect(pill).toHaveClass('max-w-full', 'min-w-0', 'wrap-anywhere');
    expect(screen.getByRole('button', { name: '동작' })).toBeInTheDocument();
  });

  it('names ID, system and stages on the line of the actions, and the status once', async () => {
    mount();
    const list = await screen.findByRole('list', { name: '진행 단계' });
    const line = list.parentElement?.parentElement as HTMLElement;
    for (const text of ['VOC-0022', '플랫폼', '처리 중', '동작']) expect(within(line).getByText(text)).toBeInTheDocument();
    expect(screen.getAllByText('처리 중')).toHaveLength(1);
  });

  it('says that the body is empty in the words of its heading', async () => {
    view.description_rich_content = { type: 'doc', content: [] };
    mount();
    expect((await screen.findByRole('heading', { name: '본문' })).nextElementSibling).toHaveTextContent('본문 없음');
  });

  it.each([['embedded', false], ['page', true]] as const)('draws the %s body in a box: %s', async (variant, boxed) => {
    mount(variant);
    const body = (await screen.findByRole('heading', { name: '본문' })).nextElementSibling;
    expect(body?.classList.contains('bg-surface-card-elevated')).toBe(boxed);
    expect(body?.classList.contains('p-4')).toBe(boxed);
  });
});

describe('the own VOC', () => {
  it('names its system on the header line, from the public answer and without a further request', async () => {
    view.mine = true;
    respond = (path) => {
      if (path === `/vocs/public/${ID}`) return json(view);
      if (path === '/me') {
        return json({ actor: { id: ME, external_id: 'x', email: 'me@x.test', display_name: '김제출', role_level: 'user' }, workspace_id: MS });
      }
      if (path === `/vocs/${ID}`) {
        const { managed_system: _system, mine: _mine, entries: _entries, ...shared } = view;
        return json({
          ...shared,
          primary_managed_system_id: MS,
          reporter_id: ME,
          triage_state: 'triaged',
          source_context: 'direct_use',
          attachment_count: 0,
          next_actions: [],
          next_reporter_states: { allowed: [], forbidden: {} },
          conversation_timeline: [],
          conversation_page: { has_more: false },
          linked_execution: { findingRef: null, taskRef: null, trails: [] },
          permission_decisions: {},
        });
      }
      if (path.startsWith(`/vocs/${ID}/conversation`)) return json({ items: [], page: { has_more: false } });
      return json({ actors: [] });
    };
    mount();
    const detail = await screen.findByTestId('reporter-voc-detail');
    const line = within(detail).getByText('VOC-0022').parentElement as HTMLElement;
    expect(within(line).getByText('플랫폼')).toBeInTheDocument();
    expect(paths.filter((path) => path.startsWith('/managed-systems'))).toEqual([]);
  });
});

describe('the actions of the page', () => {
  it('are there while the detail loads', () => {
    respond = () => new Promise<Response>(() => {});
    mount();
    expect(screen.getByLabelText('VOC 상세 불러오는 중')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '동작' })).toBeInTheDocument();
  });

  it.each([
    ['not found', 404, 'VOC를 찾을 수 없습니다'],
    ['refused', 403, 'VOC를 찾을 수 없습니다'],
    ['failed', 500, '데이터를 불러오지 못했습니다.'],
  ])('are there when the detail is %s', async (_name, status, text) => {
    respond = () => json({ code: 'x.y', message: 'boom' }, status);
    mount();
    expect(await screen.findByText(text, {}, { timeout: 4000 })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '동작' })).toBeInTheDocument();
  });

  describe('for a VOC that cannot be shown', () => {
    const open = () => render(
      <QueryClientProvider client={client}>
        <VocReadingPane vocId={ID} variant="embedded" actions={<button type="button">열기</button>} unavailableActions={<button type="button">닫기</button>} />
      </QueryClientProvider>,
    );
    it.each([
      ['not found', false, 404, 'VOC를 찾을 수 없습니다'],
      ['failed', false, 500, '데이터를 불러오지 못했습니다.'],
      ['not found, own', true, 404, 'VOC를 찾을 수 없습니다'],
      ['failed, own', true, 500, '데이터를 불러오지 못했습니다.'],
    ])('are its own: %s', async (_name, mine, status, text) => {
      view.mine = mine;
      respond = (path) => mine && path.startsWith('/vocs/public/')
        ? json(view)
        : json({ code: status === 404 ? 'not_found.record' : 'internal.unexpected', message: 'boom' }, status);
      open();
      expect(await screen.findByText(text, {}, { timeout: 4000 })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '닫기' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '열기' })).toBeNull();
    });

    it('stay the ordinary ones while it loads', () => {
      respond = () => new Promise<Response>(() => {});
      open();
      expect(screen.getByRole('button', { name: '열기' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '닫기' })).toBeNull();
    });
  });

  it.each([
    ['loads', 0, 'VOC 상세 불러오는 중'],
    ['fails', 500, '데이터를 불러오지 못했습니다.'],
    ['is not found', 404, 'VOC를 찾을 수 없습니다'],
  ])('are there when the reporter part of an own VOC %s', async (_name, status, text) => {
    view.mine = true;
    respond = (path) => {
      if (path.startsWith('/vocs/public/')) return json(view);
      if (status === 0) return new Promise<Response>(() => {});
      return json({ code: status === 404 ? 'not_found.record' : 'internal.unexpected', message: 'boom' }, path === `/vocs/${ID}` ? status : 500);
    };
    mount();
    await waitFor(() => expect(paths).toContain(`/vocs/${ID}`));
    if (status === 0) expect(await screen.findByLabelText(text)).toBeInTheDocument();
    else expect(await screen.findByText(text, {}, { timeout: 4000 })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '동작' })).toBeInTheDocument();
  });
});

describe('detail focus fallback (#4993)', () => {
  it('moves focus from a portaled layer that closes with the detail to the visible detail region, and keeps focus in a layer that stays open', async () => {
    let notFound = false;
    respond = () => (notFound ? json({ code: 'not_found.record', message: 'gone' }, 404) : json(view));
    const DetailActionWithLayer = () => (
      <>
        <button type="button">열기</button>
        {createPortal(
          <div role="dialog" aria-label="상세 레이어">
            <button type="button">레이어 버튼</button>
          </div>,
          document.body,
        )}
      </>
    );
    render(
      <QueryClientProvider client={client}>
        <section tabIndex={-1} aria-label="VOC 상세">
          <VocReadingPane vocId={ID} variant="embedded" actions={<DetailActionWithLayer />} unavailableActions={<button type="button">닫기</button>} />
        </section>
        {createPortal(
          <div role="dialog" aria-label="바깥 레이어">
            <button type="button">바깥 버튼</button>
          </div>,
          document.body,
        )}
      </QueryClientProvider>,
    );
    const region = screen.getByRole('region', { name: 'VOC 상세' });
    await screen.findByTestId('public-voc-detail');

    const layerBtn = screen.getByRole('button', { name: '레이어 버튼' });
    layerBtn.focus();
    expect(document.activeElement === layerBtn).toBe(true);

    notFound = true;
    await act(() => client.invalidateQueries({ queryKey: ['voc-public', ID] }));
    await screen.findByText('VOC를 찾을 수 없습니다');
    expect(document.activeElement === region).toBe(true);

    // An unrelated portaled layer that stays mounted keeps focus when the detail transitions again.
    const outsideBtn = screen.getByRole('button', { name: '바깥 버튼' });
    outsideBtn.focus();
    expect(document.activeElement === outsideBtn).toBe(true);
    notFound = false;
    await act(() => client.invalidateQueries({ queryKey: ['voc-public', ID] }));
    await screen.findByTestId('public-voc-detail');
    expect(document.activeElement === outsideBtn).toBe(true);
  });
});
