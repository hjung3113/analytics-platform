// Triage paging as one property (design #5016, row «Scope, pin, depth N, anchor»): scope, pin, depth and the focused row over generated
// events, with the real screen, queue and production query client and only HTTP held. The same commands ran against the retired code and
// the replacement; `examples` are the sequences that told them apart.
import { registerTriageTestHost } from '../../../../../test/triage-host';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import fc from 'fast-check';
import { beforeAll, expect, it, vi } from 'vitest';
import { removeVocFromLists } from '../../../../../lib/cross-system/vocListRemoval';
import { createFeatureQueryClient } from '../../../../../lib/query/query-client';
import { useTriagePages } from '../../../hooks/useTriagePages';
import { TriageQueue } from '../TriageQueue';
import type * as VocTriageScreenModule from '../VocTriageScreen';
import type { VocTriageScreenProps } from '../VocTriageScreen';
import type * as MeModule from '../../../../../lib/api/me';
import type * as PermissionCheckModule from '../../../../../lib/cross-system/usePermissionCheckBridge';

vi.mock('../VocTriageScreen', async (original) => {
  const { triageQueuePhase } = await original<typeof VocTriageScreenModule>();
  return {
  VocTriageScreen: ({ items, queueFooter, hasMore, queueRead, onSelectVoc }: VocTriageScreenProps) => (
    <TriageQueue
      vocs={items}
      {...(hasMore === true ? { hasMore } : {})}
      selectedId={null}
      onSelect={(id) => onSelectVoc(id)}
      {...triageQueuePhase(queueRead, items.length)}
    >
      {queueFooter}
    </TriageQueue>
  ),
  };
});
vi.mock('../../../../../lib/api/nav', () => ({ fetchNavCounts: async () => ({ counts: {} }) }));
vi.mock('../../../../../lib/api/me', async (original) => ({
  ...(await original<typeof MeModule>()),
  useMeBridge: () => ({ isLoading: false, data: { workspace_id: 'ws-1', actor: { id: 'actor-1', external_id: 'x', email: 'x@example.test', display_name: '운영자', role_level: 'developer' } } }),
}));
vi.mock('../../../../../lib/cross-system/usePermissionCheckBridge', async (original) => ({
  ...(await original<typeof PermissionCheckModule>()),
  usePermissionCheckBridge: () => ({ isPending: false, data: { state: 'approved' } }),
}));
import { TriageScreen } from '../TriageScreen';

const MS = '00000000-0000-4000-8000-000000000001';
const PAGE = 4;
type Tab = 'untriaged' | 'high';
// A UUID each: the route keeps `selected` only in that shape.
const id = (tab: Tab, n: number) => `10000000-0000-4000-8000-000000000${tab === 'untriaged' ? '0' : '1'}${String(n).padStart(2, '0')}`;
const row = (value: string) => ({
  id: value,
  display_id: value,
  // The queue row does not show the ID, so the title carries it.
  title: value,
  primary_managed_system_id: MS,
  analytics_area_id: null,
  reporter_id: 'actor-1',
  owner_user_id: null,
  owner_team_id: null,
  severity: 'high' as const,
  reporter_facing_status: 'received' as const,
  triage_state: 'untriaged' as const,
  review_postponed_at: null,
  source_context: 'direct_use' as const,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  similar_count: 0,
  attachment_count: 0,
});

const commands = [
  'answer', 'short', 'rotate', 'fail', 'refuse',
  'more', 'retry', 'pin', 'unpin', 'scope', 'reread', 'focus', 'scroll', 'remove',
] as const;
type Command = (typeof commands)[number];

type Read = { tab: Tab; system: string | null; cursor: string | null; generation: number; pin: string | null; limit: string | null; settle: (response: Response) => void; settled: boolean };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** The server: rows per tab, the cursor generation, and the reads still open. A cursor is `generation:page`. */
const server = { generation: 1, rows: { untriaged: [] as string[], high: [] as string[] } };
let reads: Read[];
let fast = false;
let client: QueryClient;
let searchState: Record<string, string>;
const ui = () => <QueryClientProvider client={client}><TriageScreen /></QueryClientProvider>;

/** Lets the screen work until a read is open or the chain is idle: an answer is parsed and the next page asked between the two. */
const flush = async () => {
  for (let count = 0; count < 100; count += 1) {
    await act(async () => { await new Promise((done) => setTimeout(done, 5)); });
    if (pending().length > 0 || !client.isFetching({ queryKey: ['vocs', 'triage'] })) return;
  }
  throw new Error('the chain keeps working without an open read');
};
const pending = () => reads.filter((read) => !read.settled);
/** The queue column, absent while a refusal has the screen. */
const region = () => screen.queryByRole('region', { name: '분류 대기열' });
/** What opens each drawn row, in order. The row itself carries the title. */
const openers = () => Array.from(region()?.querySelectorAll<HTMLButtonElement>('[role="row"] button') ?? []);
const idOf = (opener: HTMLElement) => opener.closest('[role="row"]')?.querySelector('[role="cell"]')?.textContent?.trim() ?? '';
const openerOf = (id: string) => openers().find((opener) => idOf(opener) === id) ?? null;
const drawn = () => openers().map(idOf);
const dedupe = (ids: string[]) => [...new Set(ids)];

function answer(read: Read, response: Response) {
  read.settled = true;
  read.settle(response);
}
/** The page `read` asks for, from the rows the server holds now; the next cursor is in the generation of the answer. A cursor of a generation older than the one at the request is refused as stale. */
function page(read: Read): Response {
  const rows = server.rows[read.tab];
  const index = read.cursor === null ? 0 : Number(read.cursor.split(':')[1]);
  if (read.cursor !== null && !read.cursor.startsWith(`${read.generation}:`)) {
    return json({ code: 'validation.failed', message: 'stale cursor', detail: { fields: [{ path: ['cursor'], code: 'invalid_cursor' }] } }, 422);
  }
  const pageRows = rows.slice(index * PAGE, index * PAGE + (read.limit === '1' ? 1 : PAGE));
  // The pin goes first, once; the tab's own pages, cursor and `has_more` do not move for it.
  const items = read.pin !== null && index === 0 && rows.includes(read.pin) && !pageRows.includes(read.pin)
    ? [read.pin, ...pageRows]
    : pageRows;
  const more = (index + 1) * PAGE < rows.length;
  return json({ items: items.map(row), page: more ? { has_more: true, cursor: `${server.generation}:${index + 1}` } : { has_more: false } });
}
const pageIndex = (read: Read) => (read.cursor === null ? 0 : Number(read.cursor.split(':')[1]));

async function checkTimeline(timeline: Command[]) {
  server.generation = 1;
  server.rows = { untriaged: Array.from({ length: 9 }, (_, n) => id('untriaged', n + 1)), high: Array.from({ length: 5 }, (_, n) => id('high', n + 1)) };
  reads = [];
  searchState = { view: 'triage', managedSystem: MS, tab: 'untriaged' };
  client = createFeatureQueryClient();
  client.setDefaultOptions({ queries: { retryDelay: 1 } });
  // Accepted pages belong to the answer that supplied them, even when the server changes before another page answers.
  const accepted = new Map<Tab, string[][]>();
  const replays = new Map<Tab, string[][]>();
  const selected = new Map<string, boolean>();
  const failed = new Set<Tab>();
  let depth = 1;
  let tab: Tab = 'untriaged';
  let pin: string | undefined;
  let keptRows: string[] = [];
  let anchor: { id: string; node: HTMLButtonElement } | null = null;
  let scroller: HTMLElement | null = null;
  /** `depth` pages of the tab's rows, the pin in its natural place when loaded or first when hoisted, each row once. */
  const expected = () => {
    const rows = server.rows[tab];
    const pages: string[][] = [];
    for (let index = 0; index < depth; index += 1) pages.push(rows.slice(index * PAGE, (index + 1) * PAGE));
    const allLoaded = pages.flat();
    if (pin !== undefined && rows.includes(pin) && !allLoaded.includes(pin)) {
      pages[0] = [pin, ...(pages[0] ?? [])];
    }
    return dedupe(pages.flat());
  };
  function answerPageInModel(read: Read) {
    const response = page(read);
    answer(read, response);
    if (read.pin !== null) {
      selected.set(read.pin, response.ok && server.rows[read.tab].includes(read.pin));
      return;
    }
    const previous = accepted.get(read.tab) ?? [];
    const replay = read.cursor === null ? [] : replays.get(read.tab);
    if (!response.ok) {
      if (replay) accepted.delete(read.tab);
      replays.delete(read.tab);
      failed.add(read.tab);
      return;
    }
    const start = pageIndex(read) * PAGE;
    const pageRows = server.rows[read.tab].slice(start, start + PAGE);
    const pages = [...(replay ?? previous), pageRows];
    if (replay && pages.length < previous.length && start + PAGE < server.rows[read.tab].length) {
      replays.set(read.tab, pages);
      return;
    }
    replays.delete(read.tab);
    failed.delete(read.tab);
    accepted.set(read.tab, pages);
  }
  /** After every event: the tab's own rows once each in server order (a hoisted pin first), a surviving row keeping its element and the focus, the scroller its offset. */
  const invariants = () => {
    const now = drawn();
    const baseRows = dedupe((accepted.get(tab) ?? []).slice(0, depth).flat());
    const hoisted = pin !== undefined && selected.get(pin) && !baseRows.includes(pin) ? pin : undefined;
    const ordered = hoisted !== undefined && now[0] === hoisted ? now.slice(1) : now;
    expect(ordered.every((value) => baseRows.includes(value))).toBe(true);
    expect(dedupe(now).length).toBe(now.length);
    expect(ordered.every((value, index) => index === 0 || baseRows.indexOf(ordered[index - 1] ?? '') < baseRows.indexOf(value))).toBe(true);
    if (anchor !== null && (baseRows.includes(anchor.id) || hoisted === anchor.id)) {
      expect(anchor.node.isConnected).toBe(true);
      expect(document.activeElement === anchor.node).toBe(true);
    }
    if (scroller !== null && scroller.isConnected) expect(scroller.scrollTop).toBe(160);
    // A failed read with rows kept offers Retry.
    if (failed.has(tab) && keptRows.length > 0 && now.length > 0) {
      const queue = region();
      expect(queue !== null && within(queue).queryByRole('button', { name: '다시 시도' }) !== null).toBe(true);
      const more = queue && within(queue).queryByRole('button', { name: '더 보기' });
      expect(!more || more.getAttribute('aria-disabled') === 'true').toBe(true);
    }
  };
  const view = render(ui());
  const rerender = view.rerender;
  try {
    // The gate admits the queue first.
    await waitFor(() => expect(reads).toHaveLength(1));
    const first = reads[0];
    if (!first) throw new Error('the first page was not asked');
    answerPageInModel(first);
    await waitFor(() => expect(drawn()).toHaveLength(PAGE));
    invariants();
    for (const command of timeline) {
      const read = pending()[0];
      switch (command) {
        case 'answer':
        case 'short':
        case 'rotate':
          if (!read) break;
          if (command === 'short') server.rows[read.tab] = server.rows[read.tab].slice(0, -2);
          if (command === 'rotate') server.generation += 1;
          answerPageInModel(read);
          await flush();
          break;
        case 'fail': {
          if (!read) break;
          const scope = { managedSystemId: MS, tab: read.tab };
          const queryKey = read.pin === null
            ? ['vocs', 'triage', 'pages', scope]
            : ['vocs', 'triage', 'selected', scope, read.pin];
          const nextForOwner = () => pending().find((open) => open.tab === read.tab && open.pin === read.pin);
          const fetching = () => client.isFetching({ queryKey, exact: true });
          if (read.pin === null) keptRows = drawn();
          answer(read, json({ code: 'internal.unavailable', message: 'down' }, 503));
          // First-page/replay reads retry once; next-page reads make one attempt on 503 (C9).
          await waitFor(() => expect(nextForOwner() !== undefined || fetching() === 0).toBe(true));
          const retry = nextForOwner();
          if (retry) {
            answer(retry, json({ code: 'internal.unavailable', message: 'down' }, 503));
            await waitFor(() => expect(fetching()).toBe(0));
          }
          if (read.pin === null) {
            replays.delete(read.tab);
            failed.add(read.tab);
          } else selected.delete(read.pin);
          break;
        }
        case 'refuse':
          if (!read) break;
          answer(read, json({ code: 'permission.denied', message: 'forbidden' }, 403));
          await flush();
          // The refusal withdraws the rows; the chain is asked from its first page, and paging is not requested.
          depth = 1;
          failed.clear();
          accepted.clear();
          replays.clear();
          selected.clear();
          anchor = null;
          scroller = null;
          break;
        case 'more':
        case 'retry': {
          const queue = region();
          const control = queue === null ? null : within(queue).queryByRole('button', { name: command === 'more' ? '더 보기' : '다시 시도' });
          if (!control || control.getAttribute('aria-disabled') === 'true') break;
          keptRows = drawn();
          if (command === 'more') depth += 1;
          failed.delete(tab);
          // A press moves the focus to the control, as in a browser.
          anchor = null;
          fireEvent.click(control);
          await flush();
          break;
        }
        case 'pin': {
          const queue = region();
          const target = anchor?.node.isConnected ? anchor.id : drawn().at(-1);
          if (!queue || !target || pin === target) break;
          const row = openerOf(target);
          if (!row) break;
          fireEvent.click(row);
          pin = target;
          rerender(ui());
          await flush();
          break;
        }
        case 'unpin':
          if (pin === undefined) break;
          searchState = { view: 'triage', managedSystem: MS, tab };
          pin = undefined;
          rerender(ui());
          await flush();
          break;
        case 'scope':
          replays.delete(tab);
          failed.delete(tab);
          tab = tab === 'untriaged' ? 'high' : 'untriaged';
          pin = undefined;
          depth = 1;
          anchor = null;
          scroller = null;
          searchState = { view: 'triage', managedSystem: MS, tab };
          rerender(ui());
          await flush();
          break;
        case 'reread':
          keptRows = drawn();
          failed.delete(tab);
          await act(async () => { void client.invalidateQueries({ queryKey: ['vocs', 'triage'] }); });
          await flush();
          break;
        case 'focus': {
          const nodes = openers();
          const last = nodes[nodes.length - 1];
          if (!last) break;
          last.focus();
          anchor = { id: idOf(last), node: last };
          break;
        }
        case 'scroll': {
          const node = region()?.querySelector<HTMLElement>('.overflow-y-auto');
          if (!node) break;
          node.scrollTop = 160;
          scroller = node;
          break;
        }
        case 'remove': {
          // One VOC leaves the lists here; only a read that begins after it says whether the server still lists it.
          const first = drawn()[0];
          if (!first) break;
          await act(async () => { removeVocFromLists(client, first); });
          if (anchor?.id === first) anchor = null;
          for (const [scope, pages] of accepted) accepted.set(scope, pages.map((page) => page.filter((value) => value !== first)));
          selected.delete(first);
          keptRows = keptRows.filter((value) => value !== first);
          await flush();
          break;
        }
      }
      await flush();
      invariants();
    }
    // Open reads land first, so that the re-read is not folded into one of them. A re-read supersedes a failed next page.
    failed.clear();
    for (let count = 0; pending().length > 0; count += 1) {
      if (count > 12) throw new Error('the chain does not come to rest');
      for (const open of pending()) {
        answerPageInModel(open);
      }
      await flush();
    }
    // At rest: each cached page is asked once. A prior visit may have cached a longer prefix.
    const before = reads.length;
    await act(async () => { void client.invalidateQueries({ queryKey: ['vocs', 'triage'] }); });
    for (let count = 0; pending().length > 0 || count === 0; count += 1) {
      if (count > 12) throw new Error('the chain does not come to rest');
      for (const open of pending()) answerPageInModel(open);
      await flush();
    }
    const replay = reads.slice(before);
    const baseReads = replay.filter((read) => read.pin === null);
    const available = Math.max(1, Math.ceil(server.rows[tab].length / PAGE));
    expect(baseReads.length).toBeGreaterThanOrEqual(Math.min(depth, available));
    expect(baseReads.length).toBeLessThanOrEqual(available);
    expect(baseReads.map(pageIndex)).toEqual(Array.from({ length: baseReads.length }, (_, index) => index));
    const selectedReads = replay.filter((read) => read.pin !== null);
    expect(selectedReads.length).toBeLessThanOrEqual(1);
    expect(selectedReads.every((read) => read.pin === pin && read.limit === '1')).toBe(true);
    const queue = region();
    expect(queue !== null && within(queue).queryByRole('alert')).toBeNull();
    expect(drawn()).toEqual(expected());
    invariants();
  } finally {
    view.unmount();
    client.clear();
  }
}

beforeAll(async () => {
  searchState = { view: 'triage', managedSystem: MS, tab: 'untriaged' };
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost');
      if (url.pathname !== '/vocs' || url.searchParams.get('view') !== 'triage') throw new Error(`Unexpected request ${url}`);
      // The repo TS lib predates Promise.withResolvers.
      return new Promise<Response>((resolve, reject) => {
        const read: Read = {
          tab: url.searchParams.get('tab') as Tab,
          system: url.searchParams.get('managed_system_id'),
          cursor: url.searchParams.get('cursor'),
          generation: server.generation,
          pin: url.searchParams.get('pin_voc_id'),
          limit: url.searchParams.get('limit'),
          settle: resolve,
          settled: false,
        };
        init?.signal?.addEventListener('abort', () => {
          read.settled = true;
          reject(new DOMException('aborted', 'AbortError'));
        });
        reads.push(read);
        if (fast) answer(read, page(read));
      });
    }),
  );
  await registerTriageTestHost(
    () => searchState,
    (to) => { searchState = Object.fromEntries(new URL(to, 'http://localhost').searchParams); },
  );
});

it('keeps scope, pin, depth and the focused row over any sequence of events', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(fc.constantFrom(...commands), { maxLength: 14 }), checkTimeline),
    {
      numRuns: 80,
      examples: [
        [['more', 'rotate']],
        [['more', 'answer', 'more', 'answer', 'focus', 'reread', 'rotate', 'answer', 'answer', 'answer']],
        [['more', 'answer', 'more', 'answer', 'focus', 'pin', 'rotate', 'answer', 'answer', 'answer']],
        [['more', 'answer', 'more', 'answer', 'scope', 'answer', 'scope']],
        [['scope', 'answer', 'more', 'short']], // seed -921753188, path 18:8:15
      ],
    },
  );
});

// One readable timeline per fault the property found in the retired code.

it('a re-read after a rotated first page asks each loaded page once, with the cursor the page before it gave', () =>
  checkTimeline(['more', 'rotate']));

it('a re-read replays the loaded depth, and the focused row of a later page keeps its element and the focus', () =>
  checkTimeline(['more', 'answer', 'more', 'answer', 'focus', 'scroll', 'reread', 'rotate', 'answer', 'answer', 'answer']));

it('a pin-only change carries the loaded depth, and the row the person is on stays mounted while the new chain answers', () =>
  checkTimeline(['more', 'answer', 'more', 'answer', 'focus', 'pin', 'rotate', 'answer', 'answer', 'answer']));

it('a scope resets depth to page one after another scope came between', () =>
  checkTimeline(['more', 'answer', 'more', 'answer', 'scope', 'answer', 'scope']));

it('more, reread, fail keeps rows and offers Retry (seed -342975123, path 43:2:0:4:7)', () =>
  checkTimeline(['more', 'reread', 'fail']));

function present<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('not on screen or not asked for');
  return value;
}

function answerPage(read: (typeof reads)[number]) {
  answer(read, page(read));
}

it('selecting an already loaded row sends no request and keeps its natural position', async () => {
  server.generation = 1;
  server.rows = { untriaged: Array.from({ length: 9 }, (_, n) => id('untriaged', n + 1)), high: [] };
  reads = [];
  searchState = { view: 'triage', managedSystem: MS, tab: 'untriaged' };
  client = createFeatureQueryClient();
  client.setDefaultOptions({ queries: { retryDelay: 1 } });
  const view = render(ui());
  try {
    await waitFor(() => expect(reads).toHaveLength(1));
    answerPage(present(reads[0]));
    await waitFor(() => expect(drawn()).toHaveLength(PAGE));
    const more = within(present(region())).getByRole('button', { name: '더 보기' });
    fireEvent.click(more);
    await waitFor(() => expect(reads).toHaveLength(2));
    answerPage(present(reads[1]));
    await waitFor(() => expect(drawn()).toHaveLength(PAGE * 2));
    const target = id('untriaged', 6);
    const beforeSelect = reads.length;
    const beforeOrder = drawn();
    const rowBtn = present(openerOf(target));
    fireEvent.click(rowBtn);
    view.rerender(ui());
    await flush();
    expect(reads.length).toBe(beforeSelect);
    expect(drawn()).toEqual(beforeOrder);
  } finally {
    view.unmount();
    client.clear();
  }
});

it('a failed selected read keeps the loaded pages in server order', async () => {
  server.generation = 1;
  server.rows = { untriaged: Array.from({ length: 12 }, (_, n) => id('untriaged', n + 1)), high: [] };
  reads = [];
  searchState = { view: 'triage', managedSystem: MS, tab: 'untriaged' };
  client = createFeatureQueryClient();
  client.setDefaultOptions({ queries: { retryDelay: 1 } });
  const view = render(ui());
  try {
    await waitFor(() => expect(reads).toHaveLength(1));
    answerPage(present(reads[0]));
    await waitFor(() => expect(drawn()).toHaveLength(PAGE));
    fireEvent.click(within(present(region())).getByRole('button', { name: '더 보기' }));
    await waitFor(() => expect(pending()).toHaveLength(1));
    answerPage(present(pending()[0]));
    await waitFor(() => expect(drawn()).toHaveLength(PAGE * 2));
    // A deep link outside the drawn pages asks only for its selected record.
    const deepPin = id('untriaged', 12);
    searchState = { view: 'triage', managedSystem: MS, tab: 'untriaged', selected: deepPin };
    view.rerender(ui());
    await waitFor(() => expect(pending()).toHaveLength(1));
    expect(pending()[0]).toMatchObject({ cursor: null, pin: deepPin, limit: '1' });
    // A transient 503 and its one retry keep the base rows in order.
    answer(present(pending()[0]), json({ code: 'internal.unavailable', message: 'down' }, 503));
    await flush();
    if (pending().length > 0) {
      answer(present(pending()[0]), json({ code: 'internal.unavailable', message: 'down' }, 503));
      await flush();
    }
    expect(within(present(region())).queryByRole('button', { name: '다시 시도' })).toBeNull();
    expect(drawn()).toEqual(server.rows.untriaged.slice(0, 2 * PAGE));
  } finally {
    view.unmount();
    client.clear();
  }
});

it('a failed next page keeps the loaded rows and offers its own retry', () =>
  checkTimeline(['more', 'answer', 'more', 'fail']));

type Visit = { tab: Tab; enabled?: boolean; pinVocId?: string; managedSystemId?: string };
const visitSteps = ['shared depth', 'failed More on return', 'fast growth', 'gate closes', 'two selections', 'selected 403 takes the selection and asks the shared scope again', 'selected 200 omits only the target'] as const;

it.each(visitSteps)('keeps request and row ownership through %s', (step) =>
  fc.assert(fc.asyncProperty(fc.boolean(), async (swapTabs) => {
    const tab = swapTabs ? 'high' : 'untriaged';
    const other = swapTabs ? 'untriaged' : 'high';
    const full = Array.from({ length: 12 }, (_, n) => id(tab, n + 1));
    server.generation = 1;
    server.rows = { ...server.rows, [tab]: full, [other]: [id(other, 1)] };
    reads = [];
    client = createFeatureQueryClient();
    client.setDefaultOptions({ queries: { retryDelay: 1 } });
    const mount = (initialProps: Visit) => renderHook(
      (visit: Visit) => useTriagePages({ view: 'triage', managedSystemId: MS, ...visit }),
      { initialProps, wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> },
    );
    const first = mount({ tab });
    const rows = (reader = first) => reader.result.current.data?.items.map((item) => item.id);
    const walk = () => reads.map((read) => [read.tab, read.cursor, read.pin]);
    const reply = async () => {
      await waitFor(() => expect(pending()).toHaveLength(1));
      answerPage(present(pending()[0]));
      await flush();
    };
    const more = () => act(() => first.result.current.loadMore());
    const reread = () => act(() => { void client.invalidateQueries({ queryKey: ['vocs', 'triage'] }); });
    let second: ReturnType<typeof mount> | undefined;
    let sibling: ReturnType<typeof mount> | undefined;
    try {
      await reply();
      await waitFor(() => expect(rows()).toEqual(full.slice(0, PAGE)));
      switch (step) {
        case 'shared depth':
          more();
          await reply();
          second = mount({ tab });
          await flush();
          expect(rows()).toEqual(full.slice(0, 2 * PAGE));
          expect(rows(second)).toEqual(full.slice(0, PAGE));
          act(second.result.current.loadMore);
          await flush();
          expect(rows(second)).toEqual(full.slice(0, 2 * PAGE));
          expect(walk()).toEqual([[tab, null, null], [tab, '1:1', null]]);
          break;
        case 'failed More on return':
          more();
          await waitFor(() => expect(pending()).toHaveLength(1));
          answer(present(pending()[0]), json({ code: 'internal.unavailable', message: 'down' }, 503));
          await flush();
          await waitFor(() => expect(first.result.current.pageError).toBe(true));
          first.rerender({ tab: other });
          await reply();
          first.rerender({ tab });
          await flush();
          expect(first.result.current.pageError).toBe(false);
          expect(first.result.current.hasMore).toBe(true);
          expect(rows()).toEqual(full.slice(0, PAGE));
          more();
          await reply();
          expect(rows()).toEqual(full.slice(0, 2 * PAGE));
          expect(walk()).toEqual([[tab, null, null], [tab, '1:1', null], [other, null, null], [tab, '1:1', null]]);
          break;
        case 'fast growth':
          more();
          await reply();
          more();
          await reply();
          fast = true;
          server.rows[tab] = full.slice(0, PAGE);
          reread();
          await waitFor(() => expect(rows()).toEqual(full.slice(0, PAGE)));
          expect(first.result.current.hasMore).toBe(false);
          server.rows[tab] = full;
          reread();
          await waitFor(() => expect(rows()).toEqual(full));
          expect(walk()).toEqual([
            [tab, null, null], [tab, '1:1', null], [tab, '1:2', null],
            [tab, null, null], [tab, null, null], [tab, '1:1', null], [tab, '1:2', null],
          ]);
          break;
        case 'gate closes':
          more();
          await reply();
          reread();
          await waitFor(() => expect(pending()).toHaveLength(1));
          first.rerender({ tab, enabled: false });
          await reply();
          expect(walk()).toEqual([[tab, null, null], [tab, '1:1', null], [tab, null, null]]);
          expect(rows()).toEqual(full.slice(0, 2 * PAGE));
          break;
        case 'two selections': {
          const p = present(full[8]);
          const q = present(full[9]);
          second = mount({ tab });
          first.rerender({ tab, pinVocId: p });
          second.rerender({ tab, pinVocId: q });
          await flush();
          expect(pending().map((read) => [read.pin, read.limit])).toEqual([[p, '1'], [q, '1']]);
          for (const read of pending()) answerPage(read);
          await flush();
          expect(rows()).toEqual([p, ...full.slice(0, PAGE)]);
          expect(rows(second)).toEqual([q, ...full.slice(0, PAGE)]);
          expect(walk()).toEqual([[tab, null, null], [tab, null, p], [tab, null, q]]);
          more();
          await reply();
          more();
          await reply();
          expect(rows()).toEqual(full);
          expect(rows(second)).toEqual([q, ...full.slice(0, PAGE)]);
          expect(walk().slice(3)).toEqual([[tab, '1:1', null], [tab, '1:2', null]]);
          break;
        }
        case 'selected 200 omits only the target': {
          const pin = present(full[8]);
          first.rerender({ tab, pinVocId: pin });
          await waitFor(() => expect(pending()).toHaveLength(1));
          const selected = present(pending()[0]);
          expect(selected).toMatchObject({ pin, limit: '1' });
          answer(selected, json({ items: [row(present(full[0]))], page: { has_more: true, cursor: '1:1' } }));
          await waitFor(() => expect(first.result.current.selectionRead?.outcome).toBe('answered'));
          expect(rows()).toEqual(full.slice(0, PAGE));
          expect(first.result.current.hasMore).toBe(true);
          expect(first.result.current.pageError).toBe(false);
          expect(reads).toHaveLength(2);
          break;
        }
        case 'selected 403 takes the selection and asks the shared scope again': {
          const pin = present(full[8]);
          const otherSystem = '00000000-0000-4000-8000-000000000002';
          sibling = mount({ tab: other, managedSystemId: otherSystem });
          await reply();
          first.rerender({ tab, pinVocId: pin });
          await reply();
          expect(rows()).toEqual([pin, ...full.slice(0, PAGE)]);
          second = mount({ tab });
          reread();
          await waitFor(() => expect(pending()).toHaveLength(3));
          const baseRead = present(pending().find((read) => read.pin === null && read.tab === tab));
          answer(present(pending().find((read) => read.pin === pin)), json({ code: 'permission.denied', message: 'forbidden' }, 403));
          // A selected 403 takes only the selected row. The base stays while it is asked again, and its held read from before cannot answer for it.
          await waitFor(() => expect(rows()).toEqual(full.slice(0, PAGE)));
          expect(rows(second)).toEqual(full.slice(0, PAGE));
          expect(baseRead.settled).toBe(true);
          await waitFor(() => expect(pending()).toHaveLength(2));
          expect(reads).toHaveLength(8);
          answer(baseRead, json({ items: [row(id(tab, 99))], page: { has_more: false } }));
          await flush();
          expect(rows()).toEqual(full.slice(0, PAGE));
          answer(present(pending().find((read) => read.tab === tab)), json({ code: 'permission.denied', message: 'forbidden' }, 403));
          await waitFor(() => expect(first.result.current.isError).toBe(true));
          expect(rows()).toBeUndefined();
          const allowed = present(pending().find((read) => read.system === otherSystem));
          server.rows[other] = [id(other, 2)];
          answerPage(allowed);
          await waitFor(() => expect(rows(sibling)).toEqual(server.rows[other]));
          expect(sibling.result.current.isError).toBe(false);
          // A fresh authorized answer can recover the same base and selected address.
          act(() => { void first.result.current.refetch(); });
          await reply();
          await reply();
          await flush();
          expect(rows()).toEqual([pin, ...full.slice(0, PAGE)]);
          expect(rows(second)).toEqual(full.slice(0, PAGE));
          expect(first.result.current.isError).toBe(false);
          expect(walk().slice(-2)).toEqual([[tab, null, null], [tab, null, pin]]);
          break;
        }
      }
    } finally {
      fast = false;
      sibling?.unmount();
      second?.unmount();
      first.unmount();
      client.clear();
    }
  }), { numRuns: 2, examples: [[false], [true]] }));

it('keeps the selected row of an empty tab on screen while the list is read again and after that read fails', async () => {
  const selected = id('untriaged', 1);
  reads = [];
  searchState = { view: 'triage', managedSystem: MS, tab: 'untriaged', selected };
  client = createFeatureQueryClient();
  client.setDefaultOptions({ queries: { retryDelay: 1 } });
  const view = render(ui());
  const open = (pin: string | null) => pending().find((read) => read.pin === pin);
  const reply = async (pin: string | null, response: Response) => {
    await waitFor(() => expect(open(pin)).toBeDefined());
    const read = open(pin);
    if (read) answer(read, response);
    await flush();
  };
  const down = () => json({ code: 'internal.unavailable', message: 'down' }, 503);
  try {
    await reply(null, json({ items: [], page: { has_more: false } }));
    await reply(selected, json({ items: [row(selected)], page: { has_more: false } }));
    await waitFor(() => expect(drawn()).toEqual([selected]));
    const node = openers()[0];
    await act(async () => { void client.invalidateQueries({ queryKey: ['vocs', 'triage', 'pages'] }); });
    await flush();
    expect(open(null)).toBeDefined();
    expect(drawn()).toEqual([selected]);
    await reply(null, down());
    await reply(null, down());
    expect(node).toBeDefined();
    expect(openers()[0]).toBe(node);
    expect(await screen.findByRole('button', { name: '다시 시도' })).toBeInTheDocument();
  } finally { view.unmount(); client.clear(); }
});
