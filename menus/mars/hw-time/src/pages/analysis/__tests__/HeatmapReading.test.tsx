// @vitest-environment jsdom
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { memoryStorage } from '@ap/kernel/testing';
import { hwTimeOverview, type HtmJudgement } from '../../../endpoints';
import { HW_TIME_MESSAGES as messages } from '../../../messages';
import { answer, fixtureMatrix, renderOverview } from '../test-support';

const engine = await vi.hoisted(async () => (await import('@ap/components/testing/engines')).mockEchartsCanvas());
const CHART_READY_TIMEOUT_MS = 5_000;

afterEach(() => {
  cleanup();
  engine.options.length = 0;
  delete document.documentElement.dataset.theme;
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

const missing: HtmJudgement = { value: null, lower: null, upper: null, status: 'unjudgeable', reason: 'not-measured' };
const unregistered: HtmJudgement = { ...missing, value: 30, reason: 'no-criteria' };
const partial: HtmJudgement = { ...missing, value: 100, partial: true };
const unsplit: HtmJudgement = { ...missing, value: 30, reason: 'recipe-unsplit' };
const noReason: HtmJudgement = { value: 0, lower: null, upper: null, status: 'unjudgeable' };
const language = {
  ko: { table: '표로 보기', summary: '선택 요약', partial: '일부 미측정 — 판정 불가', unregistered: 'HTM 미등록 — 판정 불가',
    unsplit: 'Recipe 미구분 — 판정 불가', missing: '미측정 — 판정 불가', noReason: '판정 불가', count: '1칸 선택', seconds: '초', nullValue: '미측정' },
  en: { table: 'Show as table', summary: 'Selection summary', partial: 'Partly not measured — not judgeable', unregistered: 'No HTM registered — not judgeable',
    unsplit: 'Recipe not split — not judgeable', missing: 'Not measured — not judgeable', noReason: 'Unjudgeable', count: '1 selected', seconds: 's', nullValue: 'Not measured' },
} as const;
const judgements = [
  { diagnosis: 'unregistered', judgement: unregistered, reasonCopy: messages.htmReasonNoCriteria },
  { diagnosis: 'unsplit', judgement: unsplit, reasonCopy: messages.htmReasonRecipeUnsplit },
  { diagnosis: 'missing', judgement: missing, reasonCopy: messages.htmReasonNotMeasured },
  { diagnosis: 'noReason', judgement: noReason, reasonCopy: undefined },
  { diagnosis: 'partial', judgement: partial, reasonCopy: messages.htmReasonPartlyNotMeasured },
] as const;
const panels = { heatmap: 'hw-overview-matrix', equipmentDays: 'hw-equipment-days' } as const;
const cases = (['heatmap', 'equipmentDays'] as const).flatMap(panel => judgements.flatMap(fixture =>
  (['ko', 'en'] as const).flatMap(lang => (['blue', 'violet'] as const).flatMap(theme =>
    ['', '&verdict=unjudgeable'].map(filter => ({ ...fixture, panel, lang, theme, filter }))))));

it.each(cases)('projects the HW Time reason without repeating the verdict in $panel/$diagnosis/$lang/$theme with verdict filter "$filter"', async ({ panel, diagnosis, judgement, reasonCopy, lang, theme, filter }) => {
  if (theme === 'violet') document.documentElement.dataset.theme = theme;
  const storage = memoryStorage();
  storage.setItem('platform:lang', lang);
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('sessionStorage', memoryStorage());
  const rollup = panel === 'heatmap' && diagnosis === 'partial';
  const drill = rollup ? '&motion=PM/Pump&motion=PM/Chuck' : '&drillMotion=Pump';
  await renderOverview(`&moduleType=PM&pins=${panel}${drill}${filter}`, request => {
    const result = answer(request);
    if (request.endpoint === hwTimeOverview.matrix.id && (request.params as { moduleType: string }).moduleType === 'PM') {
      const matrix = fixtureMatrix('PM');
      return { ...result, data: { ...matrix, cells: matrix.cells.filter(cell => cell.equipmentId === 'PHOTO0103' && cell.moduleId === 'PM1').map(cell => ({
        ...cell, motions: rollup ? { Pump: judgement, Chuck: { ...missing, value: 0 } } : { Pump: judgement },
      })) } };
    }
    if (request.endpoint === hwTimeOverview.equipmentDays.id) return { ...result, data: { rows: [
      { equipmentId: 'PHOTO0103', date: '2026-09-20', judgement },
    ] } };
    return result;
  }, { realChart: panels[panel] });
  const words = language[lang];
  const target = within(screen.getByRole('region', { name: `panel ${panel}` }));
  await target.findByRole('img', {}, { timeout: CHART_READY_TIMEOUT_MS });
  const options = engine.options as { tooltip?: { formatter?: (params: unknown) => string }; series?: { id?: string }[] }[];
  const option = [...options].reverse().find(option => option.tooltip?.formatter !== undefined);
  const tooltip = option?.tooltip?.formatter?.({ dataIndex: 0 });
  expect(tooltip).toContain(words[diagnosis]);
  expect(option?.series?.some(series => series.id === '__statusOutline')).toBe(filter !== '');
  if (filter) expect(target.getAllByText(words[diagnosis], { exact: true }).some(label => label.closest('[data-chart-status-legend]'))).toBe(true);
  fireEvent.click(await target.findByRole('button', { name: words.table }));
  const table = within(target.getByRole('table'));
  const leadingRow = table.getAllByRole('row')[1]!;
  const row = within(leadingRow);
  const cells = row.getAllByRole('cell');
  expect(cells[3]?.textContent).toBe(words.noReason);
  const statusText = cells[4]?.textContent;
  const valueLabel = judgement.value === null ? words.nullValue : new RegExp(`^${judgement.value}(?:[.,]0+)?$`);
  const valueCell = row.getByRole('cell', { name: valueLabel });
  const select = row.getByRole('checkbox', { name: new RegExp(words[diagnosis]) });
  fireEvent.click(select);
  expect(select.getAttribute('aria-checked')).toBe('true');
  const summary = target.getByRole('region', { name: words.summary });
  const reason = reasonCopy?.[lang];
  expect.soft(statusText).toBe(reason ?? '');
  expect.soft(summary.textContent?.split(words.noReason)).toHaveLength(2);
  if (judgement.value !== null) expect(summary.textContent).toContain(`${words.count} · ${valueCell.textContent} ${words.seconds}`);
  if (diagnosis !== 'noReason') expect.soft(summary.textContent).not.toContain(words[diagnosis]);
  if (reason) {
    for (const surface of [tooltip, statusText, select.getAttribute('aria-label'), summary.textContent]) {
      expect(surface?.split(reason), reason).toHaveLength(2);
    }
  }
});

const verdicts = { over: { value: 9, lower: 1, upper: 4, status: 'over' }, under: { value: 0.5, lower: 1, upper: 4, status: 'under' } } as const satisfies Record<string, HtmJudgement>;
it.each([
  { panel: 'heatmap', lang: 'ko', legend: ['정상', '상한 초과', '하한 미달', '판정 불가', '미측정'], over: 'HTM 상한 초과' },
  { panel: 'equipmentDays', lang: 'ko', legend: ['정상', '상한 초과', '하한 미달', '판정 불가', '미측정'], over: 'HTM 상한 초과' },
  { panel: 'heatmap', lang: 'en', legend: ['Normal', 'Over upper limit', 'Under lower limit', 'Unjudgeable', 'Not measured'], over: 'Above HTM upper' },
] as const)('lists over and under once in the $panel legend and keeps the judgement in the checkbox name ($lang)', async ({ panel, lang, legend, over }) => {
  const storage = memoryStorage();
  storage.setItem('platform:lang', lang);
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('sessionStorage', memoryStorage());
  await renderOverview(`&moduleType=PM&pins=${panel}&drillMotion=Pump`, request => {
    const result = answer(request);
    if (request.endpoint === hwTimeOverview.matrix.id && (request.params as { moduleType: string }).moduleType === 'PM') {
      const matrix = fixtureMatrix('PM');
      return { ...result, data: { ...matrix, cells: matrix.cells.filter(cell => cell.moduleId === 'PM1').slice(0, 2).map((cell, index) => ({ ...cell, motions: { Pump: index ? verdicts.under : verdicts.over } })) } };
    }
    if (request.endpoint === hwTimeOverview.equipmentDays.id) return { ...result, data: { rows: [
      { equipmentId: 'PHOTO0103', date: '2026-09-20', judgement: verdicts.over }, { equipmentId: 'PHOTO0103', date: '2026-09-21', judgement: verdicts.under },
    ] } };
    return result;
  }, { realChart: panels[panel] });
  const region = screen.getByRole('region', { name: `panel ${panel}` });
  const target = within(region);
  await target.findByRole('img', {}, { timeout: CHART_READY_TIMEOUT_MS });
  const swatches = [...region.querySelectorAll<HTMLElement>('span[aria-hidden]')].filter(swatch => swatch.style.backgroundColor);
  expect(swatches.map(swatch => swatch.parentElement?.textContent)).toEqual(legend);
  expect(swatches.map(swatch => swatch.style.borderWidth).slice(0, 4)).toEqual(['', '3px 1px 1px', '1px 1px 3px', '']);
  expect(region.querySelectorAll('[data-chart-status-legend]')).toHaveLength(0);
  fireEvent.click(await target.findByRole('button', { name: language[lang].table }));
  expect(target.getAllByRole('checkbox', { name: new RegExp(`${legend[1]} · 9.* · ${over}$`) })).toHaveLength(1);
});
