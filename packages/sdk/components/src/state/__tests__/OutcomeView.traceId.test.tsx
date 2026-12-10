import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, expect, it } from 'vitest';
import { groupId, spaceId, type ApiResponse } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { noContext, testAdapter, testSpace } from '@ap/kernel/testing';
import { OutcomeView } from '../../StateView';

afterEach(cleanup);

const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'home', primary: true, group: groupId('overview'), path: '/', label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' },
    icon: House, permission: 'platform:view', requiresScope: false, context: noContext,
    features: { export: false, annotate: false, compare: false, savedView: false }, pageType: 'analysis', query: { mode: 'live' as const }, pageKeys: [] }],
});
const view = (response: ApiResponse<string[]>) => <I18nProvider><PlatformProvider adapter={testAdapter()} registry={registry}>
  <OutcomeView response={response} onRetry={() => {}}>{rows => <p>{rows.join(',')}</p>}</OutcomeView>
</PlatformProvider></I18nProvider>;

// #3764 UX-02: a successful query with zero rows showed «추적 번호: client-…» under «결과가 없습니다», which reads as an error.
// An inline trace under an empty outcome looks like an error.
it('folds the trace number of a successful empty result into «기술 정보» and keeps it inline on a failure', () => {
  render(view({ outcome: 'empty', data: [], assessments: [], trust: null, correlationId: 'client-empty-trace' }));
  expect(screen.queryByText(/client-empty-trace/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '기술 정보' }));
  expect(screen.getByRole('note', { name: '서버 세부' })).toHaveTextContent('client-empty-trace');
  cleanup();
  render(view({ outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'client-error-trace' }));
  expect(screen.getByText(/client-error-trace/)).toBeTruthy();
});

// Only the successful empty card folds its trace; failures, refusals and the unknown fallback (with a server diagnostic) keep it inline.
it.each([
  { outcome: 'timeout' },
  { outcome: 'forbidden' },
  { outcome: 'too_large' },
  { outcome: 'unexpected', message: 'server said something new' },
])('keeps the trace number inline for a $outcome outcome', ({ outcome, message }) => {
  render(view({ outcome, data: null, assessments: [], trust: null, correlationId: `client-${outcome}-trace`, ...(message ? { message } : {}) } as unknown as ApiResponse<string[]>));
  expect(screen.getByText(new RegExp(`client-${outcome}-trace`))).toBeTruthy();
});

// #3772: a read whose zero rows are its normal state passes its own sentence; that card shows the sentence alone, without the trace fold.
it('shows a declared empty sentence alone, without «기술 정보»', () => {
  render(<I18nProvider><PlatformProvider adapter={testAdapter()} registry={registry}>
    <OutcomeView response={{ outcome: 'empty', data: [], assessments: [], trust: null, correlationId: 'client-declared-trace' }} onRetry={() => {}}
      emptyText="새 공지가 없습니다.">{(rows: string[]) => <p>{rows.join(',')}</p>}</OutcomeView>
  </PlatformProvider></I18nProvider>);
  expect(screen.getByRole('status')).toHaveTextContent('새 공지가 없습니다.');
  expect(screen.getByRole('status')).not.toHaveTextContent('조건에 맞는 결과가 없습니다');
  expect(screen.queryByRole('button', { name: '기술 정보' })).toBeNull();
});
