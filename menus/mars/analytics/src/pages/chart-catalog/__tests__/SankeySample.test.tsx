// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { I18nProvider } from '@ap/kernel';
import { afterEach, expect, it, vi } from 'vitest';
import { SankeySample } from '../SankeySample';
import { SANKEY_SAMPLES } from '../sankeySampleData';

await vi.hoisted(async () => (await import('@ap/components/testing/engines')).mockEchartsCanvas());
afterEach(cleanup);

it('opens on the visit paths of 500 synthetic units, with slots to split by', async () => {
  const { input } = SANKEY_SAMPLES.visit;
  if (!('paths' in input)) throw new Error('visit paths expected');
  expect(input.paths.reduce((sum, path) => sum + path.value, 0)).toBe(500);
  render(<I18nProvider><SankeySample height={480} /></I18nProvider>);
  expect(await screen.findByRole('img', { name: '모듈 방문 경로' })).toBeTruthy();
  expect(screen.getByText(/서로 다른 경로 7개 · 전체 500 매/)).toBeTruthy();
  const plot = screen.getByRole('group', { name: /방향키/ });
  fireEvent.focus(plot);
  fireEvent.keyDown(plot, { key: 'ArrowRight' });
  fireEvent.keyDown(plot, { key: 'Enter' });
  fireEvent.click(within(screen.getByRole('region', { name: '선택 요약' })).getByRole('button', { name: 'Slot별로 나누기' }));
  expect(screen.getByRole('button', { name: '합치기' })).toBeTruthy();
});

it.each([['허브', '허브를 거치는 경로'], ['재작업', '재작업 경로'], ['시간 분해', '시간 분해'], ['합계', '항목 사이 이동 합계'], ['합계 · 되돌아옴', '되돌아오는 이동 합계']])('shows the %s sample in both looks', async (name, title) => {
  render(<I18nProvider><SankeySample height={480} /></I18nProvider>);
  fireEvent.click(screen.getByRole('radio', { name }));
  expect(await screen.findByRole('img', { name: title })).toBeTruthy();
  fireEvent.click(screen.getByRole('radio', { name: '출발 항목 색' }));
  expect(screen.getByRole('img', { name: title })).toBeTruthy();
});
