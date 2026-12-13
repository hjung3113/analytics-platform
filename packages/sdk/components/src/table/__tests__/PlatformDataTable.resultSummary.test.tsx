import { act, cleanup, render, screen } from '@testing-library/react';
import { groupId, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { House } from 'lucide-react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InWorkspacePanelProvider } from '../../workspace/panelContext';
import { PlatformDataTable } from '../PlatformDataTable';

const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'table' })],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'table', group: groupId('overview'), label: { ko: '표', en: 'Table' }, description: { ko: '', en: '' }, primary: true, path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'management', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
});
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });
const resultCount = '1건 · 1/1 페이지';
const period = '12-31 → 01-01 (2일)';
const caption = `조회 기간 ${period} 집계`;
// jsdom applies no stylesheet: the on-screen omission is the `sr-only` class on the caption.
const captionBox = () => screen.getByText(period).parentElement!;
const omitted = () => captionBox().classList.contains('sr-only');

function setup({ width, repeats }: { width: number; repeats?: boolean }) {
  const observers = new Set<ResizeObserverCallback>();
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: ResizeObserverCallback) {}
    observe() { observers.add(this.callback); }
    unobserve() {}
    disconnect() { observers.delete(this.callback); }
  });
  const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.textContent === caption && this.children.length === 1) {
      if (this.classList.contains('sr-only')) return new DOMRect();
      const captionWidth = 160;
      return new DOMRect(0, 0, this.style.inlineSize === 'max-content' ? captionWidth : Math.min(width - 100, captionWidth), 16);
    }
    return new DOMRect(0, 0, width, 16);
  });
  render(<I18nProvider><PlatformProvider equipmentAxes={[]} adapter={adapter} registry={registry}>
    <PlatformDataTable title="감사" ariaLabel="감사 목록" columns={[{ id: 'id', header: 'ID' }]} getRowId={row => row.id}
      rows={[{ id: 'a' }]} preferenceKey="repeated-result-summary" height={300}
      resultSummaryText={<>조회 기간 <span className="whitespace-nowrap">{period}</span> 집계</>}
      {...(repeats === undefined ? {} : { resultSummaryTextRepeatsPageContext: repeats })} />
  </PlatformProvider></I18nProvider>);
  return {
    measure,
    resize(next: number) {
      width = next;
      act(() => { for (const cb of observers) cb([], {} as ResizeObserver); });
    },
  };
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('PlatformDataTable repeated page Context in the result count', () => {
  it('uses the SDK count as the accessible name when the repeated caption is omitted', async () => {
    setup({ width: 220, repeats: true });
    const count = await screen.findByText(resultCount);
    expect(count).toHaveAccessibleName(resultCount);
    expect(count).toHaveAccessibleDescription(caption);
  });

  it('keeps the result announcement stable when the caption is restored by resizing', async () => {
    const { resize } = setup({ width: 220, repeats: true });
    const count = await screen.findByText(resultCount);
    const live = count.closest('[aria-live="polite"]');
    const initialText = live?.textContent;
    expect(live).not.toBeNull();
    const box = captionBox();
    resize(300);
    expect(omitted()).toBe(false);
    // Same node, still announced by the same region: nothing is added for a screen reader.
    expect(captionBox()).toBe(box);
    expect(box.closest('[aria-live]')).toBe(live);
    expect(count.closest('[aria-live="polite"]')).toBe(live);
    expect(live?.textContent).toBe(initialText);
  });

  it('hides a wrapping caption and separator, keeping the count description and hover text', async () => {
    setup({ width: 220, repeats: true });
    const count = await screen.findByText(resultCount);
    expect(omitted()).toBe(true);
    expect(screen.getByText('·')).not.toBeVisible();
    expect(count).toHaveAccessibleDescription(caption);
    expect(count).toHaveAttribute('title', caption);
    expect(captionBox().closest('[aria-live]')).toHaveAttribute('aria-live', 'polite');
    expect(document.getElementById(count.getAttribute('aria-describedby')!)).toBe(captionBox());
    expect(screen.getAllByText(period)).toHaveLength(1);
  });

  it('keeps the caption and separator when they fit beside the count', async () => {
    setup({ width: 300, repeats: true });
    const count = await screen.findByText(resultCount);
    expect(omitted()).toBe(false);
    expect(screen.getByText('·')).toBeVisible();
    expect(count).not.toHaveAttribute('title');
  });

  it('keeps the wrapping caption when the caller omits the opt-in', async () => {
    const { measure } = setup({ width: 220 });
    await screen.findByText(resultCount);
    expect(omitted()).toBe(false);
    expect(screen.getByText('·')).toBeVisible();
    expect(measure.mock.contexts.some(element => element instanceof HTMLElement && element.textContent === caption)).toBe(false);
  });

  it('restores the caption on widening and stays hidden when measured twice at the narrow width', async () => {
    const { resize } = setup({ width: 220, repeats: true });
    const count = await screen.findByText(resultCount);
    resize(220);
    expect(omitted()).toBe(true);
    resize(300);
    expect(omitted()).toBe(false);
    expect(count).not.toHaveAttribute('title');
    resize(220);
    expect(omitted()).toBe(true);
  });

  it.each([
    { scenario: 'count and Data Trust can share a row', filterWidth: 0, trustWidth: 180 },
    { scenario: 'count and Data Trust need separate rows even with filters present', filterWidth: 320, trustWidth: 360 },
  ])('applies the caption omission rule when $scenario', async ({ filterWidth, trustWidth }) => {
    const countWidth = 100;
    const captionWidth = 160;
    const gap = 8;
    const rowHeight = 24;
    const rowGap = 4;
    const captionThreshold = countWidth + captionWidth;
    const fullThreshold = captionThreshold + gap + trustWidth;
    const trustThreshold = countWidth + gap + trustWidth;
    let width = filterWidth ? filterWidth + gap + countWidth : fullThreshold;
    const observers = new Set<ResizeObserverCallback>();
    vi.stubGlobal('ResizeObserver', class {
      constructor(private callback: ResizeObserverCallback) {}
      observe() { observers.add(this.callback); }
      unobserve() {}
      disconnect() { observers.delete(this.callback); }
    });
    const bandLayout = (band: HTMLElement) => {
      const captionElement = [...band.querySelectorAll('span')].find(element => element.textContent === caption && element.children.length === 1);
      const [summary, trust] = [...band.children].slice(-2);
      // Flex lays out the caption and count inside the first item, then places Trust as a sibling.
      const captionShown = captionElement && !captionElement.classList.contains('sr-only');
      const summaryWidth = Math.min(width, countWidth + (captionShown ? captionWidth : 0));
      const summaryStartsRow = filterWidth > 0 && filterWidth + gap + summaryWidth > width;
      const summaryLeft = !filterWidth || summaryStartsRow ? 0 : filterWidth + gap;
      const summaryTop = summaryStartsRow ? rowHeight + rowGap : 0;
      const trustStartsRow = summaryLeft + summaryWidth + gap + trustWidth > width;
      const trustTop = summaryTop + (trustStartsRow ? rowHeight + rowGap : 0);
      return { captionElement, summary, trust, summaryWidth, summaryLeft, summaryTop, trustTop, trustStartsRow };
    };
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const band = this.closest<HTMLElement>('[data-table-status-line]');
      if (!band) return new DOMRect(0, 0, width, rowHeight);
      const { captionElement, summary, trust, summaryWidth, summaryLeft, summaryTop, trustTop, trustStartsRow } = bandLayout(band);
      if (this === band) return new DOMRect(0, 0, width, trustTop + rowHeight);
      if (this === summary) return new DOMRect(summaryLeft, summaryTop, summaryWidth, rowHeight);
      if (this === trust || (this.tagName === 'BUTTON' && trust?.contains(this))) {
        return new DOMRect(trustStartsRow ? 0 : summaryLeft + summaryWidth + gap, trustTop, trustWidth, rowHeight);
      }
      if (this === captionElement && !this.classList.contains('sr-only')) {
        const allocated = this.style.inlineSize === 'max-content' ? captionWidth : Math.min(width - countWidth, captionWidth);
        return new DOMRect(summaryLeft + countWidth, summaryTop, allocated, rowHeight);
      }
      if (summary?.contains(this)) return new DOMRect(summaryLeft, summaryTop, countWidth, rowHeight);
      return new DOMRect(0, 0, filterWidth, rowHeight);
    });
    const loadPage = async () => ({
      outcome: 'ok' as const, data: { rows: [{ id: 'a' }], total: 1 }, assessments: [], correlationId: 'c',
      trust: { updatedAt: '2026-11-05T00:00:00Z', dataThrough: null, coverage: null, source: 'fixture', provisional: false },
    });
    render(<I18nProvider><PlatformProvider equipmentAxes={[]} adapter={adapter} registry={registry}><InWorkspacePanelProvider value>
      <PlatformDataTable title="감사" ariaLabel="감사 목록" columns={[{ id: 'id', header: 'ID' }]} getRowId={row => row.id}
        loadPage={loadPage} preferenceKey="repeated-result-summary-with-trust" height={300}
        filterFields={filterWidth ? [{ id: 'status', label: { ko: '상태', en: 'Status' }, spec: { kind: 'text' } }] : []}
        resultSummaryText={<>조회 기간 <span className="whitespace-nowrap">{period}</span> 집계</>} resultSummaryTextRepeatsPageContext />
    </InWorkspacePanelProvider></PlatformProvider></I18nProvider>);
    const count = await screen.findByText(resultCount);
    const band = count.closest<HTMLElement>('[data-table-status-line]')!;
    const trust = band.lastElementChild!.querySelector('button')!;
    expect(trust).toBeVisible();
    expect(omitted()).toBe(false);
    if (filterWidth) {
      expect(band.children).toHaveLength(3);
      expect(trust.getBoundingClientRect().top).toBe(2 * (rowHeight + rowGap));
      return;
    }
    const resize = (next: number) => {
      width = next;
      act(() => { for (const cb of observers) cb([], {} as ResizeObserver); });
    };
    expect(trust.getBoundingClientRect().top).toBe(0);
    resize(fullThreshold - 1);
    expect(omitted()).toBe(true);
    expect(trust.getBoundingClientRect().top).toBe(0);
    resize(fullThreshold - 1);
    expect(omitted()).toBe(true);
    resize(fullThreshold);
    expect(omitted()).toBe(false);
    expect(trust.getBoundingClientRect().top).toBe(0);
    resize(trustThreshold - 1);
    expect(omitted()).toBe(false);
    expect(trust.getBoundingClientRect().top).toBe(rowHeight + rowGap);
    resize(captionThreshold - 1);
    expect(omitted()).toBe(true);
    expect(trust.getBoundingClientRect().top).toBe(rowHeight + rowGap);
  });
});
