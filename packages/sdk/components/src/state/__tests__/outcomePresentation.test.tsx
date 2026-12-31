import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ApiResponse } from '@ap/contracts';
import { I18nProvider } from '@ap/kernel';
import { OutcomeView } from '../../StateView';
import { PanelPreviewContext } from '../../workspace/panelPreview';

const FINAL = '서버가 데이터를 보내지 못했습니다. 다시 시도해도 결과가 같습니다. 관리자에게 추적 번호를 전달하세요.';
const REPORT = '서버가 데이터를 보내지 못했습니다. 관리자에게 추적 번호를 전달하세요.';
const PASSING = '서버가 데이터를 보내지 못했습니다. 다시 시도하세요. 문제가 계속되면 관리자에게 추적 번호를 전달하세요.';
const reply = (patch: Partial<ApiResponse<unknown>>): ApiResponse<unknown> =>
  ({ outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'synthetic', ...patch });
const show = (response: ApiResponse<unknown>) =>
  render(<I18nProvider><OutcomeView response={response} onRetry={vi.fn()}>{() => null}</OutcomeView></I18nProvider>);
afterEach(cleanup);

it('does not ask for a retry that is not offered when the reply says retrying will not help (#4702)', () => {
  show(reply({ recovery: { retryable: false } }));
  expect(screen.getByText(FINAL)).toBeVisible();
  expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
});

it.each([{}, { recovery: { retryable: true } }, { recovery: { retryable: false } }])('gives only the cause where no trace number is shown: %o', patch => {
  show(reply({ ...patch, correlationId: '' }));
  expect(screen.getByText('서버가 데이터를 보내지 못했습니다.')).toBeVisible();
  cleanup();
  render(<I18nProvider><PanelPreviewContext.Provider value><OutcomeView response={reply(patch)} onRetry={vi.fn()}>{() => null}</OutcomeView></PanelPreviewContext.Provider></I18nProvider>);
  expect(screen.getByText('서버가 데이터를 보내지 못했습니다.')).toBeVisible();
  expect(screen.queryByRole('button')).toBeNull();
});

it.each([
  ['a known cause', { message: 'declarations_stale: synthetic' }, /새로고침|추적 번호/, null],
  ['a timeout', { outcome: 'timeout' as const }, /다시 시도|추적 번호|줄이/, null],
  ['an equipment limit', { message: 'time_domain_unverified · fixed_equipment_limit: 36/24' }, /줄이/, /36대.*24대/],
])('asks for nothing in a preview after %s', (_name, patch, asks, fact) => {
  show(reply(patch));
  expect(screen.getAllByText(asks).length).toBeGreaterThan(0);
  cleanup();
  render(<I18nProvider><PanelPreviewContext.Provider value><OutcomeView response={reply(patch)} onRetry={vi.fn()}>{() => null}</OutcomeView></PanelPreviewContext.Provider></I18nProvider>);
  expect(screen.queryAllByText(asks)).toEqual([]);
  if (fact) expect(screen.getByText(fact)).toBeVisible();
});

it.each([
  ['retryable: true', { recovery: { retryable: true } }, PASSING, true],
  ['no recovery', {}, REPORT, false],
] as const)('matches the guidance to retry availability for %s', (_name, patch, text, retry) => {
  show(reply(patch));
  expect(screen.getByText(text)).toBeVisible();
  expect(screen.queryByRole('button', { name: '다시 시도' }) !== null).toBe(retry);
});
