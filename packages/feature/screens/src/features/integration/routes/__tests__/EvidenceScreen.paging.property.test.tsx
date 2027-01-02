// Evidence paging as one property (design #5016, row «Scope, pin, depth N, anchor»: cursor rotation, shorter list, failed extension,
// Back): the address and the drawn page over generated events, with the real screen and production query client and only HTTP held.
// At rest the address names a page of the chain on screen, and the rows are that chain's pages from its root up to the page the
// address names; the screen writes an address only in place, once per event at most.
import type { ClosableDetailParts } from '../../../../lib/host/detail-parts';
import { type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import { createFeatureQueryClient } from '../../../../lib/query/query-client';
import { getEvidenceInventoryResponseSchema, listEvidenceInventoryResponseSchema } from '@ap/feature-shared';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import fc from 'fast-check';
import { type ReactNode, useSyncExternalStore } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EvidenceScreen } from '../EvidenceScreen';

vi.mock('@ap/ui', async (original) => ({
  ...(await original<typeof import('@ap/ui')>()),
  ListShell: ({ notice, list }: { notice?: ReactNode; list: ReactNode; detailPanel?: ReactNode }) => <div>{notice}{list}</div>,
}));

const PARENT = '22222222-2222-4222-8222-222222222222';
const MS = '33333333-3333-4333-8333-333333333333';
const PAGE = 3;
const id = (n: number) => `11111111-1111-4111-8111-1111111111${String(n).padStart(2, '0')}`;
/** Row `n` of ten; its text names it on screen. */
const itemOf = (n: number) =>
  getEvidenceInventoryResponseSchema.parse({
    id: id(n),
    finding_id: PARENT,
    primary_managed_system_id: MS,
    analytics_area_id: null,
    sentiment: 'negative',
    importance: 'high',
    created_at: '2026-07-01T00:00:00.000Z',
    finding: { id: PARENT, display_id: 'FIN-42', title: '다운로드 실패' },
    source_type: 'note',
    content_state: 'available',
    quote_or_summary: `행 ${n}`,
  });
const items = Array.from({ length: 10 }, (_, n) => itemOf(n + 1));
/** The row number a row on screen names; its title comes first. */
const numberText = (value: string | null) => Number(value?.match(/행 (\d+)/)?.[1]);

const commands = [
  'answer', 'rotate', 'short', 'fail', 'more', 'retry', 'startOver', 'refresh', 'back', 'select', 'close', 'focus',
] as const;
type Command = (typeof commands)[number];

type Read = { cursor: string | null; settle: (response: Response) => void; settled: boolean };
type Address = Record<string, string>;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** The server: the rows it lists, the cursor generation (a cursor is `generation:page`, and stays valid), and the list reads still open. `short` leaves it the first page only. */
const server = { generation: 1, rows: items.map((_, n) => n + 1) };
let reads: Read[];
let detailGets: number;
let client: QueryClient;
let history: Address[];
let index: number;
let writes: { address: Address; replace: boolean }[];
const listeners = new Set<() => void>();
const current = () => history[index] as Address;
const apply = (address: Address, replace: boolean) => {
  if (replace) history[index] = address;
  else {
    history = [...history.slice(0, index + 1), address];
    index = history.length - 1;
  }
  for (const listener of listeners) listener();
};
const seam: HostSeam = {
  canLink: () => true,
  Link: ({ to, children, className }) => <a href={to} className={className}>{children}</a>,
  notifyError: () => {},
  notifySuccess: () => {},
  useTitle: () => {},
  notify: () => 'notice',
  dismiss: () => {},
  useNavigate: () => (href: string, options?: { replace?: boolean }) => {
    const address = Object.fromEntries(new URL(href, 'http://platform.local').searchParams);
    const replace = options?.replace === true;
    writes.push({ address, replace });
    apply(address, replace);
  },
  useSearch: () => useSyncExternalStore((listener) => { listeners.add(listener); return () => void listeners.delete(listener); }, current, current),
};

const flush = () => act(async () => { await new Promise((done) => setTimeout(done, 10)); });
const pending = () => reads.filter((read) => !read.settled);
/** The row numbers drawn, in order. */
const drawn = () => screen.queryAllByRole('button', { name: /행 \d+/ }).map((button) => numberText(button.textContent));
const detailCalls: ClosableDetailParts[] = [];
const screenEl = () => (
  <QueryClientProvider client={client}>
    <HostSeamProvider value={seam}>
      <EvidenceScreen renderDetail={(parts) => { detailCalls.push(parts); return <div data-testid="drawer"><h2>{parts.title}</h2><button type="button" onClick={parts.requestClose}>drawer close</button></div>; }} />
    </HostSeamProvider>
  </QueryClientProvider>
);
/** The next-page control while it can be pressed. After the last page it stays, unavailable, for as long as it has the focus. */
const liveMore = () => screen.queryAllByRole('button', { name: /^더 보기$/ }).filter((control) => control.getAttribute('aria-disabled') !== 'true')[0] ?? null;
/** Presses the control when it is on screen; says whether it was. A press takes the focus, as in a browser. */
const click = async (name: string | RegExp) => {
  const control = screen.queryByRole('button', { name });
  if (!control) return false;
  control.focus();
  fireEvent.click(control);
  await flush();
  return true;
};

function answer(read: Read, response: Response) {
  read.settled = true;
  read.settle(response);
}

function checkedPage(read: Read | undefined) {
  if (read === undefined) throw new Error('Expected an Evidence page request');
  return read;
}
/** The page `read` asks for, from the rows the server holds now, and the cursor of the page after it, in the generation of the answer. */
function pageOf(read: Read) {
  const pageIndex = read.cursor === null ? 0 : Number(read.cursor.split(':')[1]);
  const pageItems = server.rows.slice(pageIndex * PAGE, (pageIndex + 1) * PAGE).map((n) => items[n - 1]);
  const more = (pageIndex + 1) * PAGE < server.rows.length;
  const cursor = more ? `${server.generation}:${pageIndex + 1}` : null;
  return {
    body: listEvidenceInventoryResponseSchema.parse({ items: pageItems, page: more ? { has_more: true, cursor } : { has_more: false } }),
    after: cursor,
  };
}

/** Runs the events and checks the rules after each one; `atEnd` looks at the screen that is left. */
async function checkTimeline(timeline: Command[], atEnd?: () => Promise<void>) {
  server.generation = 1;
  server.rows = items.map((_, n) => n + 1);
  reads = [];
  detailGets = 0;
  writes = [];
  history = [{ source: 'note' }];
  index = 0;
  detailCalls.length = 0;
  client = createFeatureQueryClient();
  client.setDefaultOptions({ queries: { retryDelay: 1 } });
  const view = render(screenEl());
  // The model: the chain as the screen's requests tell it (each page's read, and the rows it drew when it answered), the cursor after
  // the last page, and the row the person is on.
  let chain: { cursor: string | null; read: Read; rows: number[] }[] = [];
  /** The chain as it was before a re-read from its root began: what stays on screen when that re-read fails. */
  let beforeReread: { cursor: string | null; read: Read; rows: number[] }[] | null = null;
  let after: string | null = null;
  /** The reads the server answered with a page. */
  const served = new Set<Read>();
  let seen = 0;
  let anchor: { n: number; node: HTMLElement } | null = null;
  /** The last press was on the next-page control, or on its retry: nothing else took the focus since. */
  let onPaging = false;
  /** The last press was on the retry of the notice above the list: it keeps the focus, and hands it to the list when it leaves. */
  let onNotice = false;
  const rowButton = (n: number) => screen.queryByRole('button', { name: new RegExp(`행 ${n}\\b`) });
  /** Follows the reads the screen opened since the last look: a chain starts at its root or is read again from its root, grows by the cursor after its last page, or asks its last page once more (that page keeps its rows until the new read answers). */
  const follow = () => {
    for (const read of reads.slice(seen)) {
      const last = chain.at(-1);
      if (read.cursor === null || (read.cursor !== after && read.cursor !== last?.cursor)) {
        // A re-read that starts over keeps what was on screen before the first one.
        beforeReread = chain.length > 0 && read.cursor === chain[0]?.cursor ? beforeReread ?? chain : null;
        chain = [{ cursor: read.cursor, read, rows: [] }];
      } else if (read.cursor === last?.cursor) chain = [...chain.slice(0, -1), { cursor: read.cursor, read, rows: last.rows }];
      else chain = [...chain, { cursor: read.cursor, read, rows: [] }];
    }
    seen = reads.length;
  };
  /** Answers `read` with the page the server holds now, and notes what it drew and the cursor of the page after it. */
  const serve = (read: Read) => {
    const { body, after: next } = pageOf(read);
    const link = chain.find((page) => page.read === read);
    if (link) link.rows = body.items.map((item) => numberText(item.quote_or_summary ?? null));
    after = next;
    served.add(read);
    answer(read, json(body));
  };
  /** Answers the open reads with the pages the server holds, until the screen is at rest. */
  const settle = async () => {
    for (let count = 0; count < 6; count += 1) {
      follow();
      const open = pending();
      if (open.length === 0) return;
      for (const read of open) serve(read);
      await flush();
    }
    throw new Error('the screen does not come to rest');
  };
  try {
    await waitFor(() => expect(reads).toHaveLength(1));
    follow();
    await settle();
    await waitFor(() => expect(drawn()).toEqual([1, 2, 3]));
    for (const command of timeline) {
      const read = pending()[0];
      const before = writes.length;
      // A control's own write: what kind, when the control was on screen and pressed.
      const writesByCommand: Partial<Record<Command, 'push' | 'replace'>> = { more: 'push', startOver: 'push', select: 'push', close: 'replace' };
      let pressed = false;
      let inNotice = false;
      switch (command) {
        case 'answer':
        case 'rotate':
        case 'short': {
          follow();
          if (!read) break;
          if (command === 'short') server.rows = server.rows.slice(0, PAGE);
          if (command === 'rotate') server.generation += 1;
          serve(read);
          break;
        }
        case 'fail':
          follow();
          if (!read) break;
          answer(read, json({ code: 'internal.unexpected', message: 'down' }, 503));
          await flush();
          for (const retry of pending()) answer(retry, json({ code: 'internal.unexpected', message: 'down' }, 503));
          // A failed re-read keeps every page that was on screen.
          if (beforeReread !== null) { chain = beforeReread; beforeReread = null; }
          break;
        case 'more': {
          const rows = drawn().length;
          const here = chain.findIndex((page) => page.cursor === (current().cursor ?? null));
          const next = chain[here + 1];
          pressed = liveMore() !== null && await click(/^더 보기$/);
          // A press brings the next page or asks for it: an earlier failure is not its answer. A list that became shorter may have answered
          // that page without rows; then the press adds none and ends the list.
          const answeredEmpty = next !== undefined && served.has(next.read) && next.rows.length === 0;
          if (pressed) expect(pending().length === 1 || drawn().length > rows || (answeredEmpty && liveMore() === null)).toBe(true);
          break;
        }
        case 'retry':
          inNotice = Boolean(screen.queryByRole('button', { name: /^다시 시도$/ })?.closest('[role="alert"]'));
          pressed = await click(/^다시 시도$/);
          break;
        case 'startOver': pressed = await click(/^처음부터 보기$/); break;
        case 'refresh': pressed = await click(/^새로고침$/); break;
        case 'back':
          if (index === 0) break;
          index -= 1;
          for (const listener of listeners) listener();
          break;
        case 'select': {
          const first = drawn()[0];
          if (first !== undefined && current().selected === undefined) pressed = await click(new RegExp(`행 ${first}\\b`));
          break;
        }
        case 'close': pressed = await click(/^drawer close$/); break;
        case 'focus': {
          const last = drawn().at(-1);
          if (last === undefined) break;
          const node = rowButton(last);
          if (!node) break;
          node.focus();
          anchor = { n: last, node };
          break;
        }
      }
      await flush();
      follow();
      // The screen writes its own address only by replace, at most once per event; a person's own write is the one the control makes.
      const own = writes.slice(before);
      const mine = pressed ? writesByCommand[command] : undefined;
      expect(own.slice(mine === undefined ? 0 : 1).every((write) => write.replace)).toBe(true);
      expect(own.length).toBeLessThanOrEqual(mine === undefined ? 1 : 2);
      // The screen reads page by page: never a burst.
      expect(pending().length).toBeLessThanOrEqual(1);
      if (pending().length === 0) beforeReread = null;
      // A surviving row keeps its element and the focus; a press moves the focus to the control, as in a browser.
      if (anchor !== null && pressed) anchor = null;
      if (anchor !== null && drawn().includes(anchor.n)) expect(document.activeElement === anchor.node).toBe(true);
      // A press on the next-page control leaves the focus on a control of the list, whatever the answer and whichever page was the last.
      if (command === 'focus' || pressed) {
        onNotice = pressed && inNotice;
        onPaging = pressed && !inNotice && (command === 'more' || command === 'retry');
      }
      if (onNotice) {
        const retry = screen.queryAllByRole('button', { name: /^다시 시도$/ }).find((control) => control.closest('[role="alert"]'));
        const focused = document.activeElement;
        // The list is the frame around the rows, never another control such as the search.
        const isList = focused?.getAttribute('tabindex') === '-1' && focused.contains(rowButton(drawn()[0] ?? 0));
        expect(retry ? focused === retry : isList).toBe(true);
      }
      if (onPaging) {
        const focused = document.activeElement;
        expect(focused instanceof HTMLButtonElement && /^(더 보기|다시 시도)$/.test(focused.textContent ?? '')).toBe(true);
      }
      // At rest the address and the drawn page are one: the address names a page of the chain, and the rows are that chain's pages
      // from its root up to the page the address names.
      if (pending().length === 0) {
        const address = current().cursor ?? null;
        const named = chain.findIndex((page) => page.cursor === address);
        expect(named).toBeGreaterThanOrEqual(0);
        expect(drawn()).toEqual(chain.slice(0, named + 1).flatMap((page) => page.rows));
      }
    }
    await atEnd?.();
  } finally {
    view.unmount();
    client.clear();
  }
}

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost');
      if (url.pathname === '/me') {
        return Promise.resolve(json({ actor: { id: 'actor', external_id: 'external', email: 'actor@example.test', display_name: 'Actor', role_level: 'admin' }, workspace_id: 'workspace' }));
      }
      if (url.pathname === '/evidence-highlights') {
        // The repo TS lib predates Promise.withResolvers.
        return new Promise<Response>((resolve, reject) => {
          const read: Read = { cursor: url.searchParams.get('cursor'), settle: resolve, settled: false };
          init?.signal?.addEventListener('abort', () => { read.settled = true; reject(new DOMException('aborted', 'AbortError')); });
          reads.push(read);
        });
      }
      if (url.pathname.startsWith('/evidence-highlights/')) {
        detailGets += 1;
        return Promise.resolve(json(items.find((item) => item.id === url.pathname.split('/').at(-1)) ?? items[0]));
      }
      throw new Error(`Unexpected request ${url}`);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it('keeps the address and the drawn page one over any sequence of cursor rotation, shorter lists, failed extensions and Back', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(fc.constantFrom(...commands), { maxLength: 10 }), (timeline) => checkTimeline(timeline)),
    { numRuns: 60, examples: [[['more', 'answer', 'refresh', 'rotate', 'answer']], [['more', 'fail', 'back', 'more', 'answer']], [['refresh', 'fail', 'retry', 'answer']], [['refresh', 'fail', 'retry', 'refresh', 'fail']]] },
  );
});

// One readable timeline per fault the property found in the retired code.

it('after a re-read names its pages by new cursors, the address takes the last page the chain asked for, in place', () =>
  checkTimeline(['more', 'answer', 'refresh', 'rotate', 'answer']));

it('a refresh that interrupts the next page reads that page again once it has answered', () =>
  checkTimeline(['more', 'refresh', 'answer', 'answer']));

it('after a re-read finds a shorter list, the address returns to the first page, in place', () =>
  checkTimeline(['more', 'answer', 'refresh', 'short', 'answer']));

it('a failed next page keeps the drawn pages and its own retry, and the address waits for that page', () =>
  checkTimeline(['more', 'fail', 'retry', 'answer']));

it('더 보기 after Back onto a page that became empty ends the list', () =>
  checkTimeline(['more', 'short', 'back', 'more'], async () => {
    // The press takes a history entry of its own for the page the server already answered, and asks nothing again.
    expect([history.length, index, reads.length]).toEqual([2, 1, 2]);
    expect(current()).toMatchObject({ source: 'note', cursor: '1:1' });
    expect(drawn()).toEqual([1, 2, 3]);
    // The pressed control stays under the focus, with nothing more to ask for.
    const ended = screen.getByRole('button', { name: /^더 보기$/ });
    expect(ended).toHaveAttribute('aria-disabled', 'true');
    expect(document.activeElement === ended).toBe(true);
    // Back returns the first page with its control.
    index -= 1;
    act(() => { for (const listener of listeners) listener(); });
    await flush();
    expect(current()).toEqual({ source: 'note' });
    expect(drawn()).toEqual([1, 2, 3]);
    expect(screen.getByRole('button', { name: /^더 보기$/ })).toBeEnabled();
    expect(liveMore()).not.toBeNull();
    expect(reads).toHaveLength(2);
  }));

it('더 보기 on the last page leaves the focus on the control, never on the body', () =>
  checkTimeline(['more', 'answer', 'more', 'answer', 'more', 'answer'], async () => {
    expect(drawn()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const ended = screen.getByRole('button', { name: /^더 보기$/ });
    expect(ended).toHaveAttribute('aria-disabled', 'true');
    expect(document.activeElement === ended).toBe(true);
  }));

it('Back to the first page draws it from the start, and 더 보기 asks the page after it again', () =>
  checkTimeline(['more', 'answer', 'back', 'more', 'answer']));

it('More, Refresh, rotated first-page answer continues with the fresh continuation', async () => {
  server.generation = 1;
  server.rows = items.map((_, n) => n + 1);
  reads = [];
  detailGets = 0;
  writes = [];
  history = [{ source: 'note' }];
  index = 0;
  client = createFeatureQueryClient();
  client.setDefaultOptions({ queries: { retryDelay: 1 } });
  const view = render(screenEl());
  try {
    await waitFor(() => expect(reads).toHaveLength(1));
    const first = checkedPage(reads[0]);
    answer(first, json(pageOf(first).body));
    await waitFor(() => expect(drawn()).toEqual([1, 2, 3]));
    fireEvent.click(screen.getByRole('button', { name: /^더 보기$/ }));
    await waitFor(() => expect(pending()).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: /^새로고침$/ }));
    await waitFor(() => expect(pending()).toHaveLength(1));
    server.generation += 1;
    const refreshed = checkedPage(pending()[0]);
    answer(refreshed, json(pageOf(refreshed).body));
    await waitFor(() => expect(pending()).toHaveLength(1));
    expect(pending()[0]?.cursor).toBe('2:1');
    const next = checkedPage(pending()[0]);
    answer(next, json(pageOf(next).body));
    await waitFor(() => expect(drawn()).toEqual([1, 2, 3, 4, 5, 6]));
    await waitFor(() => expect(current().cursor).toBe('2:1'));
  } finally {
    view.unmount();
    client.clear();
  }
});

it('pages 2 and 3, Back to 2, Refresh with rotated cursors keeps page 2 cursor and rows', async () => {
  server.generation = 1;
  server.rows = items.map((_, n) => n + 1);
  reads = [];
  detailGets = 0;
  writes = [];
  history = [{ source: 'note' }];
  index = 0;
  client = createFeatureQueryClient();
  client.setDefaultOptions({ queries: { retryDelay: 1 } });
  const view = render(screenEl());
  try {
    await waitFor(() => expect(reads).toHaveLength(1));
    const first = checkedPage(reads[0]);
    answer(first, json(pageOf(first).body));
    await waitFor(() => expect(drawn()).toEqual([1, 2, 3]));
    fireEvent.click(screen.getByRole('button', { name: /^더 보기$/ }));
    await waitFor(() => expect(pending()).toHaveLength(1));
    const second = checkedPage(pending()[0]);
    answer(second, json(pageOf(second).body));
    await waitFor(() => expect(drawn()).toEqual([1, 2, 3, 4, 5, 6]));
    fireEvent.click(screen.getByRole('button', { name: /^더 보기$/ }));
    await waitFor(() => expect(pending()).toHaveLength(1));
    const third = checkedPage(pending()[0]);
    answer(third, json(pageOf(third).body));
    await waitFor(() => expect(drawn()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]));
    // Back to page 2.
    act(() => {
      index -= 1;
      for (const listener of listeners) listener();
    });
    await waitFor(() => expect(drawn()).toEqual([1, 2, 3, 4, 5, 6]));
    // Refresh with rotated cursors.
    fireEvent.click(screen.getByRole('button', { name: /^새로고침$/ }));
    server.generation += 1;
    for (let step = 0; step < 6; step += 1) {
      await flush();
      const open = pending();
      if (open.length === 0) break;
      for (const read of open) answer(read, json(pageOf(read).body));
    }
    await waitFor(() => expect(current().cursor).toBe('2:1'));
    expect(drawn()).toEqual([1, 2, 3, 4, 5, 6]);
  } finally {
    view.unmount();
    client.clear();
  }
});

it('refreshing after rotated cursor replacement issues exactly one detail GET', async () => {
  server.generation = 1;
  server.rows = items.map((_, n) => n + 1);
  reads = [];
  detailGets = 0;
  writes = [];
  history = [{ source: 'note' }];
  index = 0;
  client = createFeatureQueryClient();
  client.setDefaultOptions({ queries: { retryDelay: 1 } });
  const view = render(screenEl());
  try {
    await waitFor(() => expect(reads).toHaveLength(1));
    const first = checkedPage(reads[0]);
    answer(first, json(pageOf(first).body));
    await waitFor(() => expect(drawn()).toEqual([1, 2, 3]));
    fireEvent.click(screen.getByRole('button', { name: /^더 보기$/ }));
    await waitFor(() => expect(pending()).toHaveLength(1));
    const second = checkedPage(pending()[0]);
    answer(second, json(pageOf(second).body));
    await waitFor(() => expect(drawn()).toEqual([1, 2, 3, 4, 5, 6]));
    fireEvent.click(screen.getByRole('button', { name: /행 1\b/ }));
    await waitFor(() => expect(detailGets).toBe(1));
    const beforeRefresh = detailGets;
    fireEvent.click(screen.getByRole('button', { name: /^새로고침$/ }));
    server.generation += 1;
    for (let step = 0; step < 6; step += 1) {
      await flush();
      const open = pending();
      if (open.length === 0) break;
      for (const read of open) answer(read, json(pageOf(read).body));
    }
    await waitFor(() => expect(current().cursor).toBe('2:1'));
    expect(detailGets - beforeRefresh).toBe(1);
  } finally {
    view.unmount();
    client.clear();
  }
});

it('restores distinct history positions when refresh gives adjacent entries the same cursor', async () => {
  reads = [];
  writes = [];
  history = [{ source: 'note' }];
  index = 0;
  client = createFeatureQueryClient();
  const view = render(screenEl());
  async function reply(cursor: string | null, rows: number[], next?: string) {
    await waitFor(() => expect(pending().map((read) => read.cursor)).toEqual([cursor]));
    const read = pending()[0];
    if (!read) throw new Error('missing Evidence request');
    await act(async () => {
      answer(read, json(listEvidenceInventoryResponseSchema.parse({
        items: rows.map(itemOf),
        page: next === undefined ? { has_more: false } : { has_more: true, cursor: next },
      })));
    });
  }
  function traverse(delta: number) {
    act(() => {
      index += delta;
      for (const listener of listeners) listener();
    });
  }
  try {
    // The server names the last row at each boundary. New rows shift boundary A from page one to page two.
    await reply(null, [4, 5, 6], 'A');
    await waitFor(() => expect(drawn()).toHaveLength(3));
    expect(await click(/^더 보기$/)).toBe(true);
    await reply('A', [7, 8, 9], 'B');
    await waitFor(() => expect(drawn()).toHaveLength(6));
    expect(await click(/^더 보기$/)).toBe(true);
    await reply('B', [10, 11, 12]);
    await waitFor(() => expect(drawn()).toHaveLength(9));

    expect(await click(/^새로고침$/)).toBe(true);
    await reply(null, [1, 2, 3], 'new');
    await reply('new', [4, 5, 6], 'A');
    await reply('A', [7, 8, 9], 'B');
    await waitFor(() => expect(history.map((entry) => entry.cursor)).toEqual([undefined, 'A', 'A']));

    traverse(-1);
    await waitFor(() => expect(drawn()).toEqual([1, 2, 3, 4, 5, 6]));
    expect(current().cursor).toBe('new');
    traverse(1);
    await waitFor(() => expect(drawn()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]));
    expect(current().cursor).toBe('A');

    // An address copied into a fresh entry has only the visible cursor.
    act(() => apply({ source: 'note', cursor: 'A' }, false));
    await reply('A', [7, 8, 9], 'B');
    await waitFor(() => expect(drawn()).toEqual([7, 8, 9]));
  } finally {
    view.unmount();
    client.clear();
  }
});
