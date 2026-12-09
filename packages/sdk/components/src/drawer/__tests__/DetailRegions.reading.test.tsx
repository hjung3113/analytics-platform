import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { ActivityStream } from '../../activity/ActivityStream';
import { DetailDrawer } from '../DetailDrawer';
import { DetailRegions, useDetailReading, type DetailDrawerRegions } from '../DetailRegions';

/**
 * The page form under `reading`: the page's scroll container is the body and activity scroll. jsdom has no layout, so the page scroller's
 * room is modelled: 900 while the item shows, 0 while only the stand-in shows (the kept regions are hidden and take no room). A write is
 * clamped to the room, and a stand-in that shrinks it clamps the offset already held (`layout`).
 */
let room = 0;
const offsets = new Map<Element, number>();
const roomOf = (element: Element) => (element.hasAttribute('data-page-scroller') ? room : 0);
function layout(next: number) {
  room = next;
  for (const [element, offset] of offsets) offsets.set(element, Math.min(offset, roomOf(element)));
}
function scroll(element: Element, top?: number) {
  if (top !== undefined) (element as HTMLElement).scrollTop = top;
  act(() => { element.dispatchEvent(new Event('scroll')); });
}

beforeEach(() => {
  room = 0;
  offsets.clear();
  Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
    configurable: true,
    get(this: HTMLElement) { return offsets.get(this) ?? 0; },
    set(this: HTMLElement, value: number) { offsets.set(this, Math.max(0, Math.min(value, roomOf(this)))); },
  });
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  delete (HTMLElement.prototype as { scrollTop?: number }).scrollTop;
});

/** What a person typed into a region. */
function Draft() {
  const [value, setValue] = useState('');
  return <input aria-label="Draft" value={value} onChange={event => setValue(event.target.value)} />;
}
function HeldFlag() { return <span data-testid="held">{String(useDetailReading())}</span>; }

type PageRegions = Omit<DetailDrawerRegions, 'navigation'>;
/** A page whose scroll container (overflow auto) holds the detail, as `#platform-main` does. */
function Page({ regions, before }: { regions: PageRegions; before?: ReactNode }) {
  return <I18nProvider><div data-platform-page>
    <div data-page-scroller style={{ overflowY: 'auto' }}>{before}<DetailRegions regions={regions} /></div>
  </div></I18nProvider>;
}
const content = (answer = 'Answer one'): PageRegions => ({ body: <p>{answer}</p>, properties: <><Draft /><HeldFlag /></>, activity: <p>Activity of {answer}</p> });
const standIn: PageRegions = { body: <p>Loading</p>, reading: true };
const scroller = () => document.querySelector<HTMLElement>('[data-page-scroller]')!;
const grids = () => [...document.querySelectorAll<HTMLElement>('[data-detail-regions]')];
const draft = () => screen.getByLabelText<HTMLInputElement>('Draft');

it('keeps the regions mounted behind the stand-in, hidden and inert, so what was typed survives the re-read', () => {
  const { rerender } = render(<Page regions={content()} />);
  fireEvent.change(draft(), { target: { value: 'typed rationale' } });
  rerender(<Page regions={standIn} />);
  const [front, kept] = grids();
  expect(grids()).toHaveLength(2);
  expect(front?.hidden).toBe(false);
  expect(front?.textContent).toBe('Loading');
  expect(kept?.hidden).toBe(true);
  expect(kept?.hasAttribute('inert')).toBe(true);
  expect(screen.getByTestId('held').textContent).toBe('true');
  rerender(<Page regions={content('Answer two')} />);
  expect(grids()).toHaveLength(1);
  expect(grids()[0]?.hidden).toBe(false);
  expect(draft().value).toBe('typed rationale');
  expect(screen.getByTestId('held').textContent).toBe('false');
  expect(document.body.textContent).toContain('Answer two');
});

it('drops the kept regions when the re-read ends refused: nothing of the earlier answer stays', () => {
  const { rerender } = render(<Page regions={content()} />);
  fireEvent.change(draft(), { target: { value: 'typed rationale' } });
  rerender(<Page regions={standIn} />);
  rerender(<Page regions={{ body: <p role="alert">Not allowed</p> }} />);
  expect(grids()).toHaveLength(1);
  expect(document.querySelector('[hidden]')).toBeNull();
  expect(document.body.textContent).not.toContain('Answer one');
  expect(screen.queryByLabelText('Draft')).toBeNull();
});

it('puts the page scroll back where the reader was once the re-read answers', () => {
  const { rerender } = render(<Page regions={content()} before={<p>Page head</p>} />);
  layout(900);
  scroll(scroller(), 600);
  rerender(<Page regions={standIn} before={<p>Page head</p>} />);
  layout(0);
  scroll(scroller());
  expect(scroller().scrollTop).toBe(0);
  layout(900);
  rerender(<Page regions={content()} before={<p>Page head</p>} />);
  expect(scroller().scrollTop).toBe(600);
});

it('keeps the old behaviour without the option: the stand-in replaces the regions and the page scroll stays clamped', () => {
  const { rerender } = render(<Page regions={content()} />);
  fireEvent.change(draft(), { target: { value: 'typed rationale' } });
  layout(900);
  scroll(scroller(), 600);
  rerender(<Page regions={{ body: <p>Loading</p> }} />);
  layout(0);
  scroll(scroller());
  expect(screen.queryByLabelText('Draft')).toBeNull();
  layout(900);
  rerender(<Page regions={content()} />);
  expect(draft().value).toBe('');
  expect(scroller().scrollTop).toBe(0);
});

function SlotHost() { const slot = useDetailPanelSlotHost(); return <aside ref={slot.ref} />; }
/** An independent drawer the page detail renders, whose own content is still reading (a loading activity stream). */
function LoadingDrawer() {
  return <DetailDrawer title="Other" onClose={() => {}} tabs={[{ id: 'main', label: 'Main', content: <ActivityStream entries={[]}
    categories={[{ id: 'all', label: 'All' }]} category="all" onCategoryChange={() => {}} hasOlder={false} loadingOlder={false}
    onLoadOlder={() => {}} status="loading" onRetry={() => {}} emptyText="none" /> }]} />;
}
const frames = (count: number) => act(() => { for (let i = 0; i < count; i += 1) vi.advanceTimersByTime(17); });

it('does not hold its restore for a loading part inside an independent drawer it renders (the portal has its own regions)', () => {
  const page = (regions: PageRegions) => <I18nProvider><DetailPanelSlotProvider><SlotHost />
    <div data-platform-page><div data-page-scroller style={{ overflowY: 'auto' }}><DetailRegions regions={regions} /></div></div>
  </DetailPanelSlotProvider></I18nProvider>;
  const withDrawer = (): PageRegions => ({ body: <><p>Answer one</p><LoadingDrawer /></>, activity: <p>Activity</p> });
  const { rerender } = render(page(withDrawer()));
  layout(900);
  scroll(scroller(), 600);
  rerender(page(standIn));
  layout(0);
  scroll(scroller());
  layout(200);
  rerender(page(withDrawer()));
  expect(scroller().scrollTop).toBe(200);
  // The page's own content has arrived: its 1 s window runs out, whatever the drawer is still reading.
  frames(70);
  layout(900);
  frames(3);
  expect(scroller().scrollTop).toBe(200);
});
