import fc from 'fast-check';
import { type InfiniteData, InfiniteQueryObserver, onlineManager } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { ApiError } from '../../api/types';
import { answeredEmpty, listView, type ListGate } from '../list-view';
import { placeholderDataForSearchOnly } from '../placeholder-data-for-search';
import { createFeatureQueryClient } from '../query-client';
import { behindGate } from '../read-retention';

/*
 * The table (#5016). Each row: what the reader has, what happens, what the list shows.
 *
 * | has                  | 200 rows | 200 empty | 403     | 404    | 503             | offline | other scope | other search  | next page 503       |
 * | nothing              | rows     | empty     | refused | failed | failed          | waiting | waiting     | waiting       | -                   |
 * | rows                 | rows     | empty     | refused | failed | rows + notice   | rows    | waiting     | rows, for now | rows, retry at more |
 * | confirmed empty      | rows     | empty     | refused | failed | empty + notice  | empty   | waiting     | waiting       | -                   |
 * | rows of other search | rows     | empty     | refused | failed | failed          | rows    | waiting     | rows, for now | -                   |
 */
const EVENTS = ['200 rows', '200 empty', '403', '404', '503', 'offline', 'scope', 'search', 'next page 503', 'retry 503', 'retry rows'] as const;
type Event = typeof EVENTS[number];

const apiError = (status: number) => new ApiError(status, { code: status === 403 ? 'permission.denied' : 'service.unavailable', message: String(status) });

/** The rule in plain words: what the reader was last told, and what went wrong since. Knows no query fields. */
interface Reader {
  told: 'nothing' | 'rows' | 'empty';
  trouble: 'none' | 'refused' | 'gone' | 'outage';
  pageTrouble: boolean;
  /** What the last good answer in this scope said. Its rows may stand in while another search is on its way. */
  lender: 'nothing' | 'rows' | 'empty';
}
const NEWCOMER: Reader = { told: 'nothing', trouble: 'none', pageTrouble: false, lender: 'nothing' };

function after(reader: Reader, event: Event): Reader {
  const { told } = reader;
  // An answer that failed since is no longer good enough to stand in for another question.
  const lender = told === 'nothing' ? reader.lender : 'nothing';
  switch (event) {
    case '200 rows': case 'retry rows': return { ...NEWCOMER, told: 'rows', lender: 'rows' };
    case '200 empty': return { ...NEWCOMER, told: 'empty', lender: 'empty' };
    // A refusal is about the reader, so the other searches go too.
    case '403': return { ...NEWCOMER, trouble: 'refused' };
    case '404': return { ...NEWCOMER, trouble: 'gone', lender };
    case '503': case 'retry 503': return { ...NEWCOMER, told, trouble: 'outage', lender };
    // Nothing was asked, so nothing was learned.
    case 'offline': return reader;
    case 'scope': return NEWCOMER;
    case 'search': return { ...NEWCOMER, lender: reader.lender };
    case 'next page 503': return told === 'rows' && reader.trouble === 'none' ? { ...reader, pageTrouble: true, lender: 'nothing' } : reader;
  }
}

/** A question asked again without anything to keep waits for its answer, whatever went wrong before. */
const asking = (reader: Reader): Reader => reader.told === 'nothing' ? { ...reader, trouble: 'none' } : reader;

function expected({ told, trouble, pageTrouble, lender }: Reader) {
  const kept = told !== 'nothing' && trouble === 'outage';
  const body = told !== 'nothing' ? told
    : trouble === 'refused' ? 'refused'
    : trouble !== 'none' ? 'failed'
    : lender === 'rows' ? 'rows' : 'waiting';
  return { body, notice: kept, more: told === 'rows', moreFailed: pageTrouble, moreUnavailable: told === 'rows' && kept };
}

type Page = { items: string[]; cursor?: string };
type Pages = InfiniteData<Page, string | undefined>;

async function play(events: readonly Event[]) {
  const client = createFeatureQueryClient();
  let answer: () => Promise<Page> = () => Promise.reject(apiError(503));
  let scope = 0;
  let search = 0;
  const options = () => {
    const queryKey = ['list', { scope, q: String(search) }];
    return {
      queryKey,
      queryFn: () => answer(),
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (last: Page) => last.cursor,
      placeholderData: (data?: Pages, query?: Parameters<typeof placeholderDataForSearchOnly>[2]) => placeholderDataForSearchOnly(queryKey, data, query),
      retry: false,
      enabled: false,
      meta: behindGate('tasks', String(scope)),
    };
  };
  const observer = new InfiniteQueryObserver(client, options());
  const stop = observer.subscribe(() => {});
  let reader = NEWCOMER;
  const look = () => {
    const read = observer.getCurrentResult();
    const rows = read.data?.pages.flatMap((page) => page.items).length ?? 0;
    const view = listView({
      reads: [read], rows,
      denied: read.error instanceof ApiError && read.error.status === 403,
    });
    return {
      body: view.body, notice: view.notice !== null,
      more: view.more.hasMore, moreFailed: view.more.failed, moreUnavailable: view.more.hasMore && view.more.unavailable,
    };
  };
  try {
    expect(look()).toEqual(expected(reader));
    for (const event of events) {
      const rows = () => Promise.resolve({ items: ['row'], cursor: 'next' });
      if (event === 'scope') { scope += 1; observer.setOptions(options()); }
      else if (event === 'search') { search += 1; observer.setOptions(options()); }
      else if (event === 'offline') {
        onlineManager.setOnline(false);
        void observer.refetch();
        expect(look(), `${events.join(' > ')} while paused`).toEqual(expected(asking(reader)));
        await client.cancelQueries();
        onlineManager.setOnline(true);
      } else if (event === 'next page 503') {
        if (after(reader, event).pageTrouble) {
          answer = () => Promise.reject(apiError(503));
          await observer.fetchNextPage();
        }
      } else {
        answer = event === '200 rows' || event === 'retry rows' ? rows
          : event === '200 empty' ? () => Promise.resolve({ items: [] })
          : () => Promise.reject(apiError(event === 'retry 503' ? 503 : Number(event)));
        await observer.refetch();
      }
      reader = after(reader, event);
      expect(look(), events.join(' > ')).toEqual(expected(reader));
    }
  } finally {
    onlineManager.setOnline(true);
    stop();
    client.clear();
  }
}

it('shows one body for every order of answers, failures and changed questions', async () => {
  await fc.assert(fc.asyncProperty(fc.array(fc.constantFrom(...EVENTS), { maxLength: 9 }), play), { numRuns: 300 });
});

const read = (over: object = {}) => ({
  data: undefined as unknown, error: null as unknown, isError: false, isFetching: false, errorUpdateCount: 0,
  refetch: vi.fn(async () => undefined), ...over,
});
const outage = { isError: true, error: apiError(503), errorUpdateCount: 1 };

it.each<[ListGate['state'], string]>([
  ['checking', 'waiting'], ['error', 'failed'], ['blocked', 'refused'], ['allowed', 'empty'],
])('keeps the %s permission check on an empty answer whose re-read failed', (state, body) => {
  const held = read({ data: [], ...outage });
  expect(answeredEmpty([held], 0)).toBe(true);
  expect(listView({ reads: [held], rows: 0, gate: { state } }).body).toBe(body);
});

it('never asks the check about a placeholder', () => {
  expect(answeredEmpty([read({ data: [], isPlaceholderData: true })], 0)).toBe(false);
});

it.each([
  ['the whole list', { isFetching: true }, 'waiting'],
  ['the next page', { isFetching: true, isFetchingNextPage: true }, 'rows'],
  ['nothing', {}, 'rows'],
] as const)('a list without rows that has a next page is not empty: reading %s', (_name, reading, body) => {
  expect(listView({ reads: [read({ data: [], hasNextPage: true, ...reading })], rows: 0 }).body).toBe(body);
});

it('reads again only what has no answer', () => {
  const rows = read({ data: [] });
  const total = read(outage);
  const view = listView({ reads: [rows], companions: [total], rows: 0 });
  expect(view.body).toBe('failed');
  view.retry();
  expect(total.refetch).toHaveBeenCalledOnce();
  expect(rows.refetch).not.toHaveBeenCalled();
});

it('tells a missing companion over the rows, and leaves an unanswered part of the list to that part', () => {
  const rows = read({ data: ['row'] });
  expect(listView({ reads: [rows], companions: [read(outage)], rows: 1 }).notice).not.toBeNull();
  expect(listView({ reads: [rows, read(outage)], rows: 1 }).notice).toBeNull();
});

it.each([
  ['role_required', [undefined, undefined, 'kept']],
  ['scope', [undefined, 'kept', 'kept']],
] as const)('a %s refusal withdraws the answers behind the same gate for good', async (reason, left) => {
  const client = createFeatureQueryClient();
  const sibling = ['tasks', 'sibling'];
  const other = ['tasks', 'other system'];
  const detail = ['task', 'detail'];
  const load = (queryKey: string[], managedSystemId?: string) => client.fetchQuery({
    queryKey, queryFn: () => 'kept', ...(managedSystemId === undefined ? {} : { meta: behindGate('tasks', managedSystemId) }),
  });
  await load(sibling, 'a');
  await load(other, 'b');
  await load(detail);
  let late!: (value: string) => void;
  const underWay = client.fetchQuery({
    queryKey: ['tasks', 'under way'], queryFn: () => new Promise<string>((resolve) => { late = resolve; }), meta: behindGate('tasks', 'a'),
  }).catch(() => undefined);
  const refusal = new ApiError(403, { code: 'permission.denied', message: 'denied', detail: { reason } });
  await client.fetchQuery({ queryKey: ['tasks', 'refused'], queryFn: () => Promise.reject(refusal), meta: behindGate('tasks', 'a') }).catch(() => undefined);
  late('late');
  await Promise.race([underWay, Promise.resolve()]);
  const answers = () => [sibling, other, detail].map((key) => client.getQueryData(key));
  expect(answers()).toEqual(left);
  expect(client.getQueryData(['tasks', 'under way'])).toBeUndefined();
  await client.fetchQuery({ queryKey: sibling, queryFn: () => Promise.reject(apiError(503)), retry: false }).catch(() => undefined);
  expect(answers()).toEqual(left);
});
