import type { PublicVocView } from '@ap/feature-shared';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PublicVocDetail } from '../PublicVocDetail';
import { PublicVocListScreen } from '../PublicVocListScreen';

const ID_1 = '11111111-1111-4111-8111-111111111111';
const ID_2 = '22222222-2222-4222-8222-222222222222';
const MS = '33333333-3333-4333-8333-333333333333';
const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });

const item = (id: string, title: string, mine = false) => ({
  id, display_id: `VOC-${id.slice(0, 2)}`, title, reporter_facing_status: 'progress', managed_system: { id: MS, name: '플랫폼' },
  created_at: '2026-07-20T00:00:00.000Z', updated_at: '2026-07-21T00:00:00.000Z', mine,
});

function stubFetch(items: unknown[]) {
  const paths: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input);
    paths.push(path);
    const body = path.startsWith('/managed-systems') ? { items: [], total: 0 } : { items, page: { has_more: false } };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }));
  return paths;
}

afterEach(() => {
  vi.unstubAllGlobals();
  onlineManager.setOnline(true);
});

describe('PublicVocListScreen', () => {
  it('marks only the selected row and strengthens selected and hovered metadata', async () => {
    stubFetch([item(ID_1, 'First'), item(ID_2, 'Second')]);
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <PublicVocListScreen query={{ q: '', mine: false, systemId: null }} onQueryChange={vi.fn()} selectedId={ID_2} onSelect={vi.fn()} />
    </QueryClientProvider>);
    await screen.findByText('Second');
    for (const [id, selected] of [['VOC-11', false], ['VOC-22', true]] as const) {
      const meta = screen.getByText(id);
      const row = meta.closest('button');
      if (row === null) throw new Error('VOC metadata must belong to a row button');
      expect(row).toHaveClass('relative', 'group/public-voc-row');
      // Hover must not cover the selected surface (#2485).
      expect(row).toHaveClass(selected ? 'bg-surface-row-selected' : 'hover:bg-surface-row-hover');
      expect(row.classList.contains('hover:bg-surface-row-hover')).toBe(!selected);
      expect(row).not.toHaveClass('hover:bg-surface-card');
      expect(meta).toHaveClass('row-meta');
      expect(row).toHaveAttribute('data-list-row');
      expect(row.hasAttribute('data-selected')).toBe(selected);
      const bar = row.querySelector('[data-testid="public-voc-row-selected-bar"]');
      if (selected) expect(bar).toHaveClass('absolute', 'inset-y-0', 'left-0', 'w-0.5', 'bg-border-selected');
      else expect(bar).toBeNull();
    }
  });
  it('groups the range and bounded system filter before a pane-responsive full-row search', async () => {
    stubFetch([]);
    const { container } = render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <PublicVocListScreen query={{ q: '', mine: false, systemId: null }} onQueryChange={vi.fn()} selectedId={null} onSelect={vi.fn()} />
      </QueryClientProvider>,
    );
    await screen.findByText('볼 수 있는 VOC가 없습니다');
    const toolbar = container.querySelector('[data-list-toolbar]');
    const filters = container.querySelector('[data-public-voc-filters]');
    const search = container.querySelector<HTMLElement>('[data-public-voc-control="q"]');
    expect(toolbar).toHaveClass('@container', '[&>[data-list-toolbar-actions]]:w-full', '[&>[data-list-toolbar-actions]]:py-0');
    expect(filters).toHaveClass('flex', 'min-h-toolbar', 'items-center', 'shrink-0');
    expect(filters).toContainElement(container.querySelector('[data-public-voc-control="mine"]'));
    expect(filters).toContainElement(container.querySelector('[data-public-voc-control="system"]'));
    expect(filters).not.toContainElement(search);
    expect(search?.previousElementSibling).toBe(filters);
    expect(search).toHaveClass('flex', 'min-h-toolbar', 'items-center', 'w-full', 'min-w-0', '@xl:w-auto', '@xl:flex-1');
    expect(screen.getByRole('combobox', { name: '시스템' })).toHaveClass('w-28', 'shrink-0', 'h-10');
    expect(screen.getByRole('combobox', { name: '시스템' })).not.toHaveClass('w-full');
    expect(screen.getByRole('searchbox').parentElement).toHaveClass('w-full');
    expect(screen.getByRole('searchbox')).toHaveClass('h-10');
  });

  it('reserves the chevron width when a long system name is selected', async () => {
    const name = '아주 긴 시스템 이름을 선택했을 때도 화살표 유지';
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => new Response(
      JSON.stringify(String(input).startsWith('/managed-systems')
        ? { items: [{ id: MS, workspace_id: MS, slug: 'p', name, external_key: null, default_owner_actor_id: null, default_owner_team_id: null, default_reviewer_actor_id: null, default_reviewer_team_id: null, archived_at: null, archived_by_actor_id: null, created_at: '2026-07-01T00:00:00.000Z', updated_at: '2026-07-01T00:00:00.000Z' }], total: 1 }
        : { items: [], page: { has_more: false } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )));
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <PublicVocListScreen query={{ q: '', mine: false, systemId: MS }} onQueryChange={vi.fn()} selectedId={null} onSelect={vi.fn()} />
      </QueryClientProvider>,
    );
    const trigger = screen.getByRole('combobox', { name: '시스템' });
    await waitFor(() => expect(trigger).toHaveTextContent(name));
    expect(trigger).toHaveClass('w-28', 'shrink-0', '[&>svg]:shrink-0');
    expect(trigger.firstElementChild).toHaveClass('min-w-0', 'flex-1', 'truncate');
    expect(trigger.lastElementChild?.tagName.toLowerCase()).toBe('svg');
    expect(trigger.lastElementChild).toHaveClass('h-4', 'w-4');
  });

  const renderRows = async (items: unknown[]) => {
    stubFetch(items);
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <PublicVocListScreen query={{ q: '', mine: false, systemId: null }} onQueryChange={vi.fn()} selectedId={null} onSelect={vi.fn()} />
      </QueryClientProvider>,
    );
    return (await screen.findAllByRole('listitem')).map((row) => within(row).getByRole('button'));
  };

  it('reads title, status, number, system, own marker and time in that order, without the separators', async () => {
    const [own, other] = await renderRows([item(ID_1, '로그인이 안 됩니다', true), item(ID_2, '차트가 안 열립니다')]);
    expect(own).toHaveAccessibleName(/^로그인이 안 됩니다\s*처리 중\s*VOC-11\s*플랫폼\s*내가 등록\s*list:2026-07-21T00:00:00\.000Z$/);
    expect(other).toHaveAccessibleName(/^차트가 안 열립니다\s*처리 중\s*VOC-22\s*플랫폼\s*list:2026-07-21T00:00:00\.000Z$/);
    expect(own?.querySelector('time')).toHaveAttribute('datetime', '2026-07-21T00:00:00.000Z');
  });

  it('clamps a long title at two lines, breaks a word without spaces and keeps the full text', async () => {
    const title = `긴제목${'가'.repeat(300)}`;
    await renderRows([item(ID_1, title)]);
    const heading = screen.getByText(title);
    expect(heading).toHaveClass('line-clamp-2', 'wrap-anywhere');
    expect(heading).not.toHaveClass('truncate');
    expect(heading).toHaveAttribute('title', title);
  });

  it('gives all eight statuses the same fixed place, with the quiet text wrapping beside it', async () => {
    const labels = {
      received: '접수됨', reviewing: '검토 중', assigned: '담당자 배정됨', progress: '처리 중',
      prep: '해결 준비 중', resolved: '해결됨', reopened: '다시 처리 중', closed: '종료됨',
    };
    const rows = await renderRows(Object.keys(labels).map((status, index) => ({
      ...item(`${index}${ID_1.slice(1)}`, `제목 ${index}`), display_id: `VOC-${index}`, reporter_facing_status: status,
    })));
    expect(rows).toHaveLength(8);
    Object.values(labels).forEach((label, index) => {
      const place = screen.getByText(label).parentElement;
      expect(place).toHaveClass('w-24', 'shrink-0');
      const quiet = place?.nextElementSibling;
      expect(quiet).toHaveClass('min-w-0', 'flex-1', 'flex-wrap');
      expect(quiet).toContainElement(screen.getByText(`VOC-${index}`));
      expect(quiet).toContainElement(rows[index]?.querySelector('time') ?? null);
      // The line itself must not wrap, or the quiet text would drop under the status.
      expect(place?.parentElement).not.toHaveClass('flex-wrap');
    });
  });

  it('bounds a long number and a long system name to the line, unbroken and with the full text, and keeps the time', async () => {
    const displayId = 'VOC-1234567890123456789';
    const system = '아주 긴 시스템 이름 '.repeat(20).trim();
    const [row] = await renderRows([{ ...item(ID_1, '긴 제목'), display_id: displayId, managed_system: { id: MS, name: system } }]);
    for (const text of [displayId, system]) {
      const meta = screen.getByText(text);
      expect(meta).toHaveClass('truncate');
      expect(meta).toHaveAttribute('title', text);
      expect(meta.parentElement).toHaveClass('min-w-0', 'max-w-full');
      expect(meta.parentElement?.querySelector('time')).toBeNull();
    }
    expect(row?.querySelector('time')?.parentElement).toHaveClass('truncate');
  });

  it('puts the system-load alert on its own wrapping row after the controls', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => new Response(
      JSON.stringify(String(input).startsWith('/managed-systems')
        ? { code: 'internal.unexpected', message: 'boom' }
        : { items: [], page: { has_more: false } }),
      { status: String(input).startsWith('/managed-systems') ? 500 : 200, headers: { 'content-type': 'application/json' } },
    )));
    const { container } = render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <PublicVocListScreen query={{ q: '', mine: false, systemId: null }} onQueryChange={vi.fn()} selectedId={null} onSelect={vi.fn()} />
      </QueryClientProvider>,
    );
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveClass('w-full', 'flex-wrap', 'min-h-toolbar');
    expect(alert.previousElementSibling).toBe(container.querySelector<HTMLElement>('[data-public-voc-control="q"]'));
    expect(screen.getByRole('combobox', { name: '시스템' })).toBeDisabled();
    expect(within(alert).getByRole('button', { name: '다시 시도' })).toBeEnabled();
  });

  it('names the system in each public row and marks only the own VOC; selecting reports the id', async () => {
    stubFetch([item(ID_1, '로그인이 안 됩니다', true), item(ID_2, '차트가 안 열립니다')]);
    const onSelect = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <PublicVocListScreen query={{ q: '', mine: false, systemId: null }} onQueryChange={vi.fn()} selectedId={ID_2} onSelect={onSelect} />
      </QueryClientProvider>,
    );
    const [own, other, ...rest] = await screen.findAllByRole('listitem');
    if (own === undefined || other === undefined) throw new Error('two rows expected');
    expect(rest).toHaveLength(0);
    for (const row of [own, other]) expect(within(row).getByText('플랫폼')).toBeTruthy();
    expect(within(own).getByText('내가 등록')).toBeTruthy();
    expect(within(other).queryByText('내가 등록')).toBeNull();
    expect(within(other).getByRole('button').getAttribute('aria-current')).toBe('true');
    await userEvent.setup().click(within(own).getByRole('button'));
    expect(onSelect).toHaveBeenCalledWith(ID_1);
  });

  it('sends only the filters the query holds', async () => {
    const paths = stubFetch([]);
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <PublicVocListScreen query={{ q: '툴팁', mine: true, systemId: MS }} onQueryChange={vi.fn()} selectedId={null} onSelect={vi.fn()} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(paths.some((path) => path.startsWith('/vocs/public?'))).toBe(true));
    const request = paths.find((path) => path.startsWith('/vocs/public?')) ?? '';
    expect(Object.fromEntries(new URL(request, 'http://x').searchParams)).toEqual({ mine: 'true', managed_system_id: MS, q: '툴팁', limit: '50' });
  });
});

describe('PublicVocListScreen — failures', () => {
  const wrap = (query = { q: '', mine: false, systemId: null as string | null }) => (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <PublicVocListScreen query={query} onQueryChange={vi.fn()} selectedId={null} onSelect={vi.fn()} />
    </QueryClientProvider>
  );

  it('F2: a failed system list says so, retry reloads it, and the selected system stays selected', async () => {
    let systemCalls = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
      if (path.startsWith('/managed-systems')) {
        systemCalls += 1;
        if (systemCalls === 1) return new Response(JSON.stringify({ code: 'internal.unexpected', message: 'boom' }), { status: 500, headers: { 'content-type': 'application/json' } });
        return ok({ items: [{ id: MS, workspace_id: MS, slug: 'p', name: '플랫폼', external_key: null, default_owner_actor_id: null, default_owner_team_id: null, default_reviewer_actor_id: null, default_reviewer_team_id: null, archived_at: null, archived_by_actor_id: null, created_at: '2026-07-01T00:00:00.000Z', updated_at: '2026-07-01T00:00:00.000Z' }], total: 1 });
      }
      return ok({ items: [item(ID_1, '로그인이 안 됩니다')], page: { has_more: false } });
    }));
    render(wrap({ q: '', mine: false, systemId: MS }));
    expect(await screen.findByText('시스템 목록을 불러오지 못했습니다')).toBeTruthy();
    expect(screen.getByRole('combobox', { name: '시스템' }).textContent).toContain('선택한 시스템');
    await userEvent.setup().click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(screen.queryByText('시스템 목록을 불러오지 못했습니다')).toBeNull());
    await waitFor(() => expect(screen.getByRole('combobox', { name: '시스템' }).textContent).toContain('플랫폼'));
  });

  it('U3: a search that cannot complete is an error state, not 「검색 결과가 없습니다」', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).startsWith('/managed-systems')) return new Response(JSON.stringify({ items: [], total: 0 }), { status: 200, headers: { 'content-type': 'application/json' } });
      return new Response(JSON.stringify({ code: 'internal.unexpected', message: 'boom' }), { status: 500, headers: { 'content-type': 'application/json' } });
    }));
    render(wrap({ q: '툴팁', mine: false, systemId: null }));
    expect(await screen.findByText('불러오기 실패', {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.queryByText('검색 결과가 없습니다.')).toBeNull();
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeTruthy();
  });

  it('U3: an uncached search paused offline shows the connection error and retry, then recovers when back online', async () => {
    onlineManager.setOnline(false);
    stubFetch([item(ID_1, '툴팁이 안 보입니다')]);
    render(wrap({ q: '툴팁', mine: false, systemId: null }));
    expect(await screen.findByText('연결을 확인한 뒤 다시 시도해 주세요.')).toBeTruthy();
    expect(screen.queryByText('검색 결과가 없습니다.')).toBeNull();
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeTruthy();
    onlineManager.setOnline(true);
    expect(await screen.findByText('툴팁이 안 보입니다')).toBeTruthy();
    expect(screen.queryByText('연결을 확인한 뒤 다시 시도해 주세요.')).toBeNull();
  });
});

describe('PublicVocDetail', () => {
  const view: PublicVocView = {
    ...item(ID_2, '차트가 안 열립니다'), description_rich_content: doc('공개 본문'),
    entries: [{ id: 'b1111111-1111-4111-8111-111111111111', kind: 'public_update', body_rich_content: doc('확인했습니다'), created_at: '2026-07-22T00:00:00.000Z', attachments: [] }],
    attachments: [],
  } as PublicVocView;

  it('shows the status stage line, the description and the public updates, and no reply input', () => {
    render(<PublicVocDetail voc={view} />);
    expect(screen.getByRole('heading', { name: '차트가 안 열립니다' })).toBeTruthy();
    expect(screen.getByRole('listitem', { current: 'step' }).textContent).toBe('처리 중');
    expect(screen.getByText('공개 본문')).toBeTruthy();
    expect(screen.getByText('확인했습니다')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('puts a reopened VOC at the reviewing stage under its own label and says so when there is no reply yet', () => {
    render(<PublicVocDetail voc={{ ...view, reporter_facing_status: 'reopened', entries: [] }} />);
    expect(screen.getByRole('listitem', { current: 'step' }).textContent).toBe('다시 처리 중');
    expect(screen.getByText('아직 답변이 없습니다.')).toBeTruthy();
  });
});
