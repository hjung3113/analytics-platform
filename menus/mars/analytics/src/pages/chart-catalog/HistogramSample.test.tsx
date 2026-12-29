// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { I18nProvider } from '@ap/kernel';
import { afterEach, expect, it, vi } from 'vitest';
import { memoryStorage } from '@ap/kernel/testing';
import { HistogramSample, histogramSampleValues } from './HistogramSample';

const canvas = await vi.hoisted(async () => (await import('@ap/components/testing/engines')).mockEchartsCanvas());
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('opens a synthetic histogram example with 1,240 observations, reference line and status', async () => {
  expect(histogramSampleValues).toHaveLength(1240);
  expect(histogramSampleValues.some(value => value >= 6.5 && value <= 7.6)).toBe(true);
  render(<I18nProvider><HistogramSample height={280} /></I18nProvider>);
  expect(await screen.findByRole('img', { name: '분포 · PM2 · Pump' })).toBeTruthy();
  expect(screen.getByText('PM2 · Pump 회차 1,240개 · 설비 24')).toBeTruthy();
  expect(screen.getAllByText(/HTM 상한 초과/).length).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  expect(screen.getByRole('table').textContent).toContain('■ HTM 상한 초과');
  expect(screen.queryByRole('checkbox')).toBeNull();
});

it.each([['ko', '분포 · PM2 · Pump', '회차별 (초)', 'HTM 상한 6 초'], ['en', 'Distribution · PM2 · Pump', 'Per run (s)', 'HTM upper 6 s']])('says the limit in the unit of the axis in %s (#4656)', async (lang, title, axis, limit) => {
  const storage = memoryStorage();
  storage.setItem('platform:lang', lang);
  vi.stubGlobal('localStorage', storage);
  render(<I18nProvider><HistogramSample height={280} /></I18nProvider>);
  await screen.findByRole('img', { name: title });
  const drawn = JSON.stringify(canvas.options.at(-1));
  expect(drawn).toContain(axis);
  expect(drawn).toContain(limit);
});
