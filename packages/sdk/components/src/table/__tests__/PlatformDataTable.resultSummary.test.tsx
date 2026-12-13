import { act, cleanup, render, screen } from '@testing-library/react';
import { groupId, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { House } from 'lucide-react';
import { afterEach, describe, expect, it, vi } from 'vitest';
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

function setup({ width, repeats }: { width: number; repeats?: boolean }) {
  const observers = new Set<ResizeObserverCallback>();
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: ResizeObserverCallback) {}
    observe() { observers.add(this.callback); }
    unobserve() {}
    disconnect() { observers.delete(this.callback); }
  });
  const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.parentElement?.hasAttribute('aria-live') && this.textContent === caption) {
      if (this.hidden) return new DOMRect();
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
  it('hides a wrapping caption and separator, keeping the count description and hover text', async () => {
    setup({ width: 220, repeats: true });
    const count = await screen.findByText(resultCount);
    expect(screen.getByText(period)).not.toBeVisible();
    expect(screen.getByText('·')).not.toBeVisible();
    expect(count).toHaveAccessibleDescription(caption);
    expect(count).toHaveAttribute('title', caption);
    expect(count.closest('[aria-live]')).toHaveAttribute('aria-live', 'polite');
    expect(document.getElementById(count.getAttribute('aria-describedby')!)?.closest('[aria-live]')).toBeNull();
    expect(screen.getAllByText(period)).toHaveLength(1);
  });

  it('keeps the caption and separator when they fit beside the count', async () => {
    setup({ width: 300, repeats: true });
    const count = await screen.findByText(resultCount);
    expect(screen.getByText(period)).toBeVisible();
    expect(screen.getByText('·')).toBeVisible();
    expect(count).not.toHaveAttribute('title');
  });

  it('keeps the wrapping caption when the caller omits the opt-in', async () => {
    const { measure } = setup({ width: 220 });
    await screen.findByText(resultCount);
    expect(screen.getByText(period)).toBeVisible();
    expect(screen.getByText('·')).toBeVisible();
    expect(measure.mock.contexts.some(element => element instanceof HTMLElement && element.textContent === caption)).toBe(false);
  });

  it('restores the caption on widening and stays hidden when measured twice at the narrow width', async () => {
    const { resize } = setup({ width: 220, repeats: true });
    const count = await screen.findByText(resultCount);
    resize(220);
    expect(screen.getByText(period)).not.toBeVisible();
    resize(300);
    expect(screen.getByText(period)).toBeVisible();
    expect(count).not.toHaveAttribute('title');
    resize(220);
    expect(screen.getByText(period)).not.toBeVisible();
  });
});
