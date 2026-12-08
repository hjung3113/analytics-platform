import { act, cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { DetailDrawer, type DetailDrawerRegions } from '../DetailDrawer';

/**
 * jsdom keeps any `scrollTop` it is given. These tests model the browser: each scroll area has a room (scrollHeight − clientHeight) set by
 * what it shows, a write is clamped to it, and a stand-in that shrinks the room clamps the offset already held (`layout`).
 */
type Rooms = { main: number; properties: number };
let rooms: Rooms = { main: 0, properties: 0 };
const offsets = new Map<Element, number>();
const roomOf = (element: Element) => {
  if (element.hasAttribute('data-detail-main-scroll')) return rooms.main;
  if (element.getAttribute('data-detail-region') === 'properties') return rooms.properties;
  return 0;
};
function layout(next: Partial<Rooms>) {
  rooms = { ...rooms, ...next };
  for (const [element, offset] of offsets) offsets.set(element, Math.min(offset, roomOf(element)));
}
/** A scroll by the reader (or the browser's clamp): the offset moves and the area reports it. */
function scroll(element: Element, top?: number) {
  if (top !== undefined) (element as HTMLElement).scrollTop = top;
  act(() => { element.dispatchEvent(new Event('scroll')); });
}
const frames = (count: number) => act(() => { for (let i = 0; i < count; i += 1) vi.advanceTimersByTime(17); });

beforeEach(() => {
  rooms = { main: 0, properties: 0 };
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

function Host() { const slot = useDetailPanelSlotHost(); return <aside ref={slot.ref} />; }
function Fixture({ regions, identity = 'one' }: { regions: DetailDrawerRegions; identity?: string }) {
  return <I18nProvider><DetailPanelSlotProvider><Host />
    <DetailDrawer title="Record" identity={identity} onClose={() => {}} tabs={[{ id: 'main', label: 'Main', regions }]} />
  </DetailPanelSlotProvider></I18nProvider>;
}
const content = (extra: ReactNode = null): DetailDrawerRegions => ({ body: <>Body{extra}</>, properties: 'Properties', activity: 'Activity' });
const standIn = (reading: boolean | undefined): DetailDrawerRegions => (reading === undefined ? { body: 'Loading' } : { body: 'Loading', reading });
const main = () => document.querySelector<HTMLElement>('[data-detail-main-scroll]')!;
const properties = () => document.querySelector<HTMLElement>('[data-detail-region="properties"]')!;

/** Reader at 600 of 900, then a stand-in whose room is 0 (the browser clamps to 0 and fires scroll), then the content again with `room`. */
function readAgain(rerender: (node: ReactNode) => void, { reading, room = 900 }: { reading: boolean | undefined; room?: number }) {
  layout({ main: 900 });
  scroll(main(), 600);
  rerender(<Fixture regions={standIn(reading)} />);
  layout({ main: 0 });
  scroll(main());
  expect(main().scrollTop).toBe(0);
  layout({ main: room });
  rerender(<Fixture regions={content()} />);
}

it('puts the body scroll back where the reader was once the regions finish reading', () => {
  const { rerender } = render(<Fixture regions={content()} />);
  readAgain(rerender, { reading: true });
  expect(main().scrollTop).toBe(600);
});

it('keeps the old behaviour without the option: a stand-in leaves the body scroll at the clamped offset', () => {
  const { rerender } = render(<Fixture regions={content()} />);
  readAgain(rerender, { reading: undefined });
  expect(main().scrollTop).toBe(0);
});

it('clamps the place to the room the new content has, and follows it while the content grows in the next frames', () => {
  const { rerender } = render(<Fixture regions={content()} />);
  readAgain(rerender, { reading: true, room: 200 });
  expect(main().scrollTop).toBe(200);
  layout({ main: 900 });
  frames(2);
  expect(main().scrollTop).toBe(600);
});

it('stops following once the content moves focus inside (the content chose what to show)', () => {
  const { rerender } = render(<Fixture regions={content()} />);
  readAgain(rerender, { reading: true, room: 200 });
  rerender(<Fixture regions={content(<button type="button">Arrived</button>)} />);
  act(() => { screen.getByRole('button', { name: 'Arrived' }).focus(); });
  layout({ main: 900 });
  frames(3);
  expect(main().scrollTop).toBe(200);
});

it('gives the properties column its own place back when it is drawn again after the reading pass', () => {
  const { rerender } = render(<Fixture regions={content()} />);
  layout({ main: 900, properties: 500 });
  scroll(properties(), 300);
  scroll(main(), 100);
  rerender(<Fixture regions={standIn(true)} />);
  expect(document.querySelector('[data-detail-region="properties"]')).toBeNull();
  layout({ main: 0 });
  scroll(main());
  layout({ main: 900 });
  rerender(<Fixture regions={content()} />);
  expect(properties().scrollTop).toBe(300);
  expect(main().scrollTop).toBe(100);
});

it('starts a different target at the top, without the previous target\'s place', () => {
  const { rerender } = render(<Fixture regions={content()} />);
  layout({ main: 900 });
  scroll(main(), 600);
  rerender(<Fixture regions={standIn(true)} identity="two" />);
  layout({ main: 900 });
  rerender(<Fixture regions={content()} identity="two" />);
  expect(main().scrollTop).toBe(0);
});
