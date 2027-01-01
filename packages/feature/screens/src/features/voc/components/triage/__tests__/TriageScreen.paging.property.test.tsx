// Triage paging as one property (design #5016, row «Scope, pin, depth N, anchor»): scope, pin, depth and the focused row over generated
// events, with the real screen, queue and production query client and only HTTP held. The same commands ran against the retired code and
// the replacement; `examples` are the sequences that told them apart.
import { registerTriageTestHost } from '../../../../../test/triage-host';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import fc from 'fast-check';
import { beforeAll, expect, it, vi } from 'vitest';
import { removeVocFromLists } from '../../../../../lib/cross-system/vocListRemoval';
import { createFeatureQueryClient } from '../../../../../lib/query/query-client';
import { TriageQueue } from '../TriageQueue';
import type { VocTriageScreenProps } from '../VocTriageScreen';
import type * as MeModule from '../../../../../lib/api/me';
import type * as PermissionCheckModule from '../../../../../lib/cross-system/usePermissionCheckBridge';

vi.mock('../VocTriageScreen', () => ({
  VocTriageScreen: ({ items, queueFooter, hasMore, queuePending, queueError, onRetryQueue, onSelectVoc }: VocTriageScreenProps) => (
    <TriageQueue
      vocs={items}
      {...(hasMore === true ? { hasMore } : {})}
      selectedId={null}
      onSelect={(id) => onSelectVoc(id)}
      {...(queuePending === true ? { queuePending } : {})}
      {...(queueError === true ? { queueError } : {})}
      {...(onRetryQueue !== undefined ? { onRetryQueue } : {})}
    >
      {queueFooter}
    </TriageQueue>
  ),
}));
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
  title: `Row ${value.slice(-2)}`,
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

type Read = { tab: Tab; cursor: string | null; generation: number; pin: string | null; settle: (response: Response) => void; settled: boolean };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** The server: rows per tab, the cursor generation, and the reads still open. A cursor is `generation:page`. */
const server = { generation: 1, rows: { untriaged: [] as string[], high: [] as string[] } };
let reads: Read[];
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
const drawn = () =>
  Array.from(region()?.querySelectorAll('button[data-list-row]') ?? []).map((button) => button.getAttribute('aria-label')?.split(' ')[0] ?? '');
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
  const pageRows = rows.slice(index * PAGE, index * PAGE + PAGE);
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
  // The model: the single visit depth for the current scope, the pin, a failed read, and the row and scroller the person is on.
  let depth = 1;
  let tab: Tab = 'untriaged';
  let pin: string | undefined;
  let failed = false;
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
  /** A page beyond the loaded depth arrived: it is the next page that was asked for. */
  const landed = (read: Read) => {
    if (pageIndex(read) > 0 && read.tab === tab) depth = Math.max(depth, pageIndex(read) + 1);
    failed = false;
  };
  const rank = (value: string) => server.rows[tab].indexOf(value);
  /** After every event: the tab's own rows once each in server order (a hoisted pin first), a surviving row keeping its element and the focus, the scroller its offset. */
  const invariants = () => {
    const now = drawn();
    const ordered = pin !== undefined && now[0] === pin ? now.slice(1) : now;
    expect(now.every((value) => rank(value) >= 0)).toBe(true);
    expect(dedupe(now).length).toBe(now.length);
    expect(ordered.every((value, index) => index === 0 || rank(ordered[index - 1] ?? '') < rank(value))).toBe(true);
    if (anchor !== null && rank(anchor.id) >= 0) {
      expect(anchor.node.isConnected).toBe(true);
      expect(document.activeElement === anchor.node).toBe(true);
    }
    if (scroller !== null && scroller.isConnected) expect(scroller.scrollTop).toBe(160);
    // A failed read with rows kept offers Retry.
    if (failed && keptRows.length > 0 && now.length > 0) {
      const queue = region();
      expect(queue !== null && within(queue).queryByRole('button', { name: '다시 시도' }) !== null).toBe(true);
      expect(queue === null || within(queue).queryByRole('button', { name: '더 보기' }) === null).toBe(true);
    }
  };
  const view = render(ui());
  const rerender = view.rerender;
  try {
    // The gate admits the queue first.
    await waitFor(() => expect(reads).toHaveLength(1));
    const first = reads[0];
    if (!first) throw new Error('the first page was not asked');
    answer(first, page(first));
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
          answer(read, page(read));
          await flush();
          landed(read);
          break;
        case 'fail': {
          if (!read) break;
          keptRows = drawn();
          answer(read, json({ code: 'internal.unavailable', message: 'down' }, 503));
          await flush();
          // First-page/replay reads retry once; next-page reads make one attempt on 503 (C9).
          const retry = pending()[0];
          if (retry) {
            answer(retry, json({ code: 'internal.unavailable', message: 'down' }, 503));
            await flush();
          }
          failed = true;
          break;
        }
        case 'refuse':
          if (!read) break;
          answer(read, json({ code: 'permission.denied', message: 'forbidden' }, 403));
          await flush();
          // The refusal withdraws the rows; the chain is asked from its first page, and paging is not requested.
          depth = 1;
          failed = false;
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
          failed = false;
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
          const row = queue.querySelector<HTMLButtonElement>(`button[aria-label^="${target} "]`);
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
          tab = tab === 'untriaged' ? 'high' : 'untriaged';
          pin = undefined;
          depth = 1;
          failed = false;
          anchor = null;
          scroller = null;
          searchState = { view: 'triage', managedSystem: MS, tab };
          rerender(ui());
          await flush();
          break;
        case 'reread':
          keptRows = drawn();
          failed = false;
          await act(async () => { void client.invalidateQueries({ queryKey: ['vocs', 'triage'] }); });
          await flush();
          break;
        case 'focus': {
          const nodes = region()?.querySelectorAll<HTMLButtonElement>('button[data-list-row]');
          if (!nodes) break;
          const last = nodes[nodes.length - 1];
          if (!last) break;
          last.focus();
          anchor = { id: last.getAttribute('aria-label')?.split(' ')[0] ?? '', node: last };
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
          keptRows = keptRows.filter((value) => value !== first);
          await flush();
          break;
        }
      }
      await flush();
      invariants();
    }
    // Open reads land first, so that the re-read is not folded into one of them. A re-read supersedes a failed next page.
    failed = false;
    for (let count = 0; pending().length > 0; count += 1) {
      if (count > 12) throw new Error('the chain does not come to rest');
      for (const open of pending()) {
        answer(open, page(open));
        landed(open);
      }
      await flush();
    }
    // At rest: a re-read replays the loaded depth, or stops where the list ends, and the chain comes to rest.
    const before = reads.length;
    await act(async () => { void client.invalidateQueries({ queryKey: ['vocs', 'triage'] }); });
    for (let count = 0; pending().length > 0 || count === 0; count += 1) {
      if (count > 12) throw new Error('the chain does not come to rest');
      for (const open of pending()) answer(open, page(open));
      await flush();
    }
    expect(reads.length - before).toBe(Math.min(depth, Math.max(1, Math.ceil(server.rows[tab].length / PAGE))));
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
          cursor: url.searchParams.get('cursor'),
          generation: server.generation,
          pin: url.searchParams.get('pin_voc_id'),
          settle: resolve,
          settled: false,
        };
        init?.signal?.addEventListener('abort', () => {
          read.settled = true;
          reject(new DOMException('aborted', 'AbortError'));
        });
        reads.push(read);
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
    const rowBtn = present(present(region()).querySelector<HTMLButtonElement>(`button[aria-label^="${target} "]`));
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

it('failed pin carry keeps loaded rows and offers Retry', async () => {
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
    // Deep link to a pin not in loaded rows: triggers a fresh chain read; failing page 2 keeps rows and shows Retry.
    const deepPin = id('untriaged', 12);
    searchState = { view: 'triage', managedSystem: MS, tab: 'untriaged', selected: deepPin };
    view.rerender(ui());
    await waitFor(() => expect(pending()).toHaveLength(1));
    answerPage(present(pending()[0]));
    await waitFor(() => expect(pending()).toHaveLength(1));
    // Fail page 2 with a transient 503 (plus its one retry): loaded rows stay and footer Retry is shown.
    answer(present(pending()[0]), json({ code: 'internal.unavailable', message: 'down' }, 503));
    await flush();
    if (pending().length > 0) {
      answer(present(pending()[0]), json({ code: 'internal.unavailable', message: 'down' }, 503));
      await flush();
    }
    expect(within(present(region())).queryByRole('button', { name: '다시 시도' })).not.toBeNull();
    expect(drawn().length).toBeGreaterThanOrEqual(PAGE);
  } finally {
    view.unmount();
    client.clear();
  }
});

it('a failed next page keeps the loaded rows and offers its own retry', () =>
  checkTimeline(['more', 'answer', 'more', 'fail']));
