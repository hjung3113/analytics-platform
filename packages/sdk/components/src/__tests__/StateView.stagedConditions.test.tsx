import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { I18nProvider, type QueryState } from '@ap/kernel';
import { QueryView } from '../StateView';
import { QueryBarStatusContext, type QueryBarStatus } from '../filters/QueryBarStatus';

afterEach(cleanup);

it.each([
  ['time', { ko: '기간', en: 'Period' }, { periodAwaitingApply: true }, '선택한 기간이 아직 적용되지 않았습니다.'],
  ['required.anyContext', { ko: '대상', en: 'Target' }, { targetAwaitingApply: true }, '선택한 대상이 아직 적용되지 않았습니다.'],
] as const)('states that %s is staged when the reporter omits Apply status', (key, label, staged, message) => {
  const status: QueryBarStatus = { folded: true, editing: true, reasonKeys: [], ...staged };
  const query: QueryState<unknown> = { status: 'idle', response: null, refetch: vi.fn(), missing: [{ key, label }], completedAt: null };
  render(<I18nProvider><QueryBarStatusContext.Provider value={{ status, report: () => {} }}>
    <QueryView query={query}>{() => null}</QueryView>
  </QueryBarStatusContext.Provider></I18nProvider>);

  const idle = screen.getByRole('status');
  expect(idle).not.toHaveTextContent('적용을 누르세요.');
  expect(idle).not.toHaveTextContent('위 조회 조건의 안내를 확인하세요.');
  expect(screen.getByRole('listitem')).toHaveTextContent(message);
});
