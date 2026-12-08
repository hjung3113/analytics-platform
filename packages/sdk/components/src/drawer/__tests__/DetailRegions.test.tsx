import { act, cleanup, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import type { ComponentProps, ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { I18nProvider, useI18n } from '@ap/kernel';
import { DetailRegions, DrawerRegions } from '../DetailRegions';

const TWO_COLUMNS = '@[60rem]/detail-panel:grid-cols-[minmax(0,1fr)_18rem]';

function Language({ lang }: { lang: 'ko' | 'en' }) { const { setLang } = useI18n(); useEffect(() => { setLang(lang); }, [lang, setLang]); return null; }
function Page({ children, lang = 'ko' }: { children: ReactNode; lang?: 'ko' | 'en' }) {
  return <I18nProvider><Language lang={lang} /><div data-platform-page>{children}</div></I18nProvider>;
}
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it.each(['ko', 'en'] as const)('page form declares body, properties, activity in DOM order with the region hooks and names (%s)', (lang) => {
  render(<Page lang={lang}><DetailRegions regions={{ body: 'Body state', properties: <input aria-label="Owner" />, activity: 'Activity state' }} /></Page>);
  const grid = document.querySelector('[data-detail-regions]')!;
  expect(Array.from(grid.children, node => node.getAttribute('data-detail-region'))).toEqual(['body', 'properties', 'activity']);
  // The piece's own width decides the columns, so the container is its own root, not a panel around it.
  expect(grid.parentElement).toHaveClass('@container/detail-panel');
  expect(screen.getByRole('region', { name: lang === 'ko' ? '본문' : 'Body' })).toHaveAttribute('data-detail-region', 'body');
  expect(screen.getByRole('region', { name: lang === 'ko' ? '대화' : 'Activity' })).toHaveAttribute('data-detail-region', 'activity');
  const properties = screen.getByRole('region', { name: lang === 'ko' ? '속성' : 'Properties' });
  expect(properties).toHaveAttribute('data-detail-region', 'properties');
  expect(properties).toHaveAttribute('tabindex', '0');
  // Keyboard order follows DOM order: body content, then the properties stop, then its controls.
  expect(properties.compareDocumentPosition(screen.getByText('Activity state')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it('page form leaves the main column to the page scroll and sticks properties under the page chrome', () => {
  render(<Page><DetailRegions regions={{ body: 'Body', properties: 'Properties', activity: 'Activity' }} /></Page>);
  // No scrollport of its own: the body and activity scroll with the page under its sticky head.
  expect(document.querySelector('[data-detail-main-scroll]')).toBeNull();
  expect(screen.queryByRole('region', { name: '본문 및 대화' })).toBeNull();
  for (const region of ['body', 'activity']) {
    const section = document.querySelector(`[data-detail-region="${region}"]`)!;
    expect(section.className).not.toMatch(/overflow|sticky|px-5/);
  }
  const properties = screen.getByRole('region', { name: '속성' });
  expect(properties).toHaveClass('@[60rem]/detail-panel:sticky', '@[60rem]/detail-panel:top-[var(--page-sticky-offset,0px)]', '@[60rem]/detail-panel:overflow-y-auto');
  expect(properties).not.toHaveClass('@[60rem]/detail-panel:top-0', '@[60rem]/detail-panel:max-h-[100cqh]');
});

it('page form caps the properties column at the visible page area below the sticky chrome', () => {
  render(<I18nProvider><div data-platform-page><div data-page-sticky-header /><DetailRegions regions={{ body: 'Body', properties: 'Properties' }} /></div></I18nProvider>);
  // Re-measure with a known chrome height: the hook reads layout, so the stub must be in place before the resize it reacts to.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const height = this.hasAttribute('data-page-sticky-header') ? 120 : 0;
    return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: height, width: 0, height, toJSON() { return {}; } } as DOMRect;
  });
  act(() => { window.dispatchEvent(new Event('resize')); });
  const properties = screen.getByRole('region', { name: '속성' });
  expect(properties).toHaveClass('@[60rem]/detail-panel:max-h-[var(--detail-properties-height)]');
  expect(properties.style.getPropertyValue('--detail-properties-height')).toBe(`${window.innerHeight - 120}px`);
});

it.each([undefined, null, false])('page form omits absent properties and activity and keeps one full-width column (%s)', (absent) => {
  render(<Page><DetailRegions regions={{ body: <div role="status">Loading body</div>, properties: absent, activity: absent }} /></Page>);
  const grid = document.querySelector('[data-detail-regions]')!;
  expect(Array.from(grid.children, node => node.getAttribute('data-detail-region'))).toEqual(['body']);
  expect(screen.getByRole('status').closest('[data-detail-region]')).toHaveAttribute('data-detail-region', 'body');
  expect(grid).not.toHaveClass(TWO_COLUMNS);
});

it.each([
  ['with properties', { body: 'Body', properties: 'Properties' }, true],
  ['activity only', { body: 'Body', activity: 'Activity' }, false],
] as const)('page form reserves the 18rem properties track only when properties are declared (%s)', (_, regions, twoColumns) => {
  render(<Page><DetailRegions regions={regions} /></Page>);
  const grid = document.querySelector('[data-detail-regions]')!;
  if (twoColumns) expect(grid).toHaveClass(TWO_COLUMNS, '@[60rem]/detail-panel:grid-rows-[auto_1fr]');
  else expect(grid).not.toHaveClass(TWO_COLUMNS);
});

it('drawer form fills its panel with the named body-and-activity scrollport and the 100cqh properties cap', () => {
  render(<I18nProvider><div className="@container/detail-panel"><DrawerRegions regions={{ body: 'Body', properties: 'Properties', activity: 'Activity' }} /></div></I18nProvider>);
  const main = screen.getByRole('region', { name: '본문 및 대화' });
  expect(main).toHaveAttribute('data-detail-main-scroll');
  expect(main.parentElement).toHaveClass('[container-type:size]');
  expect(screen.getByRole('region', { name: '속성' })).toHaveClass('@[60rem]/detail-panel:top-0', '@[60rem]/detail-panel:max-h-[100cqh]');
});

// Compile-time API contract: in a page the page owns the scroll root, so there is no section navigation to hand one to.
// @ts-expect-error navigation is a drawer-form region only
const pageWithNavigation: ComponentProps<typeof DetailRegions> = { regions: { body: 'Body', navigation: () => null } };
void pageWithNavigation;
