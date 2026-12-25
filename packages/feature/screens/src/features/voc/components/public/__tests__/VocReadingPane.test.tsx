// #4694 — the reading pane for someone else's VOC (order, earlier answers, body style) and the page's actions in every state.
import type { PublicVocView } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VocReadingPane } from '../VocReadingPane';

const ID = '22222222-2222-4222-8222-222222222222';
const MS = '33333333-3333-4333-8333-333333333333';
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
    view.entries = [answer(3), answer(2), answer(1)];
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
    view = { ...view, entries: [answer(3), answer(2)] };
    await act(() => client.invalidateQueries({ queryKey: ['voc-public', ID] }));
    await waitFor(() => expect(shown()).toEqual([3, 2]));
    expect(headings()).toEqual(bodyFirst);
    expect(screen.getByText('공개 본문')).toBe(body);
  });

  it('names ID, system and stages on the line of the actions, and the status once', async () => {
    mount();
    const list = await screen.findByRole('list', { name: '진행 단계' });
    const line = list.parentElement?.parentElement as HTMLElement;
    for (const text of ['VOC-0022', '플랫폼', '처리 중', '동작']) expect(within(line).getByText(text)).toBeInTheDocument();
    expect(screen.getAllByText('처리 중')).toHaveLength(1);
  });

  it.each([['embedded', false], ['page', true]] as const)('draws the %s body in a box: %s', async (variant, boxed) => {
    mount(variant);
    const body = (await screen.findByRole('heading', { name: '본문' })).nextElementSibling;
    expect(body?.classList.contains('bg-surface-card-elevated')).toBe(boxed);
    expect(body?.classList.contains('p-4')).toBe(boxed);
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
