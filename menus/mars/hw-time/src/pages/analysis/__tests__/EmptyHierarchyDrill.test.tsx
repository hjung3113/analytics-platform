// @vitest-environment jsdom
import { cleanup, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ApiResponse } from '@ap/contracts';
import { hwTimeOverview } from '../../../endpoints';
import { answer, renderOverview } from '../test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

const DRILL = '&moduleType=PM&drillMotion=Pump&drillModule=PM1';
const emptyHierarchy = (request: Parameters<typeof answer>[0]): ApiResponse<unknown> => request.endpoint === hwTimeOverview.hierarchy.id
  ? { ...answer(request), outcome: 'empty', data: null }
  : answer(request);

it('does not call the drill values invalid when the hierarchy answered empty (#3637)', async () => {
  await renderOverview(DRILL, emptyHierarchy, { waitForData: false });
  expect(await screen.findByText('조건에 맞는 결과가 없습니다')).toBeTruthy();
  expect(screen.queryByText(/이 화면에서 쓸 수 없는 값/)).toBeNull();
  expect(new URLSearchParams(window.location.search).get('drillModule')).toBe('PM1');
});

it('keeps the invalid-value warning when an answered hierarchy lacks the drilled value', async () => {
  await renderOverview('&moduleType=PM&drillMotion=Pump&drillModule=NOPE', undefined, { waitForData: false });
  expect(await screen.findByText(/“NOPE”.*이 화면에서 쓸 수 없는 값/)).toBeTruthy();
});
