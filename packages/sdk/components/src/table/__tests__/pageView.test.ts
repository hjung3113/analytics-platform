import { expect, it } from 'vitest';
import type { ApiResponse, GroupedPageResult } from '@ap/contracts';
import { pageView } from '../usePagedRows';

const pageSize = 10;

function request(page: number, context = 'site-a') {
  return { context, page, key: JSON.stringify([context, page]), query: { page, pageSize, sorting: [] } };
}

const ok: ApiResponse<GroupedPageResult<string>> = {
  outcome: 'ok', data: { rows: ['row'], total: 21 }, assessments: [], trust: null, correlationId: 'page',
};

it('keeps a returning request loading even with an answer for an earlier round of the same key', () => {
  expect(pageView(request(0), { request: request(0), response: ok }, pageSize).loading).toBe(true);
});

it('keeps showing the answered page while the next page loads in the same Context', () => {
  const view = pageView(request(2), { request: request(1), response: ok }, pageSize);
  expect(view).toMatchObject({ shown: ok, shownPage: 1, loading: true });
});

it('hides a response from the previous Context', () => {
  const view = pageView(request(0, 'site-b'), { request: request(1), response: ok }, pageSize);
  expect(view).toMatchObject({ shown: null, shownPage: 0, loading: true });
});

it('counts a partial last page and leaves it in range', () => {
  const current = request(2);
  const view = pageView(current, { request: current, response: ok }, pageSize);
  expect(view).toMatchObject({ loading: false, pageCount: 3, outOfRange: false });
});

it('treats an empty answer past the first page as a successful page to clamp', () => {
  const current = request(1);
  const response = { ...ok, outcome: 'empty' as const, data: { rows: [], total: 0 } };
  const view = pageView(current, { request: current, response }, pageSize);
  expect(view).toMatchObject({ success: true, pageCount: 1, outOfRange: true });
});

it('does not clamp a failed lookup', () => {
  const current = request(8);
  const response = { ...ok, outcome: 'timeout' as const, data: null };
  const view = pageView(current, { request: current, response }, pageSize);
  expect(view).toMatchObject({ loading: false, success: false, outOfRange: false });
});
