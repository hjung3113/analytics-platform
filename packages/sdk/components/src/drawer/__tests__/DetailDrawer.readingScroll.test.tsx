import { act, cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { DetailDrawer, type DetailDrawerRegions } from '../DetailDrawer';

/**
 * jsdom keeps any `scrollTop` it is given. These tests model the browser: each scroll area has a room (scrollHeight − clientHeight) set by
 * what it shows, a write is clamped to it, and a stand-in that shrinks the room clamps the offset already held (`layout`). An area under
 * `[hidden]` has no box, so no room.
 */
type Rooms = { main: number; properties: number };
let rooms: Rooms = { main: 0, properties: 0 };
const offsets = new Map<Element, number>();
const roomOf = (element: Element) => {
  if (element.closest('[hidden]')) return 0;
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
const content = (extra: ReactNode = null, propertiesExtra: ReactNode = null): DetailDrawerRegions => ({ body: <>Body{extra}</>, properties: <>Properties{propertiesExtra}</>, activity: 'Activity' });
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

it('gives the properties column its own place back when it is shown again after the reading pass', () => {
  const { rerender } = render(<Fixture regions={content()} />);
  layout({ main: 900, properties: 500 });
  scroll(properties(), 300);
  scroll(main(), 100);
  rerender(<Fixture regions={standIn(true)} />);
  // Kept behind the stand-in (hidden), it has no room meanwhile and loses its offset, as in a browser.
  expect(properties().closest('[hidden]')).not.toBeNull();
  layout({ main: 0 });
  expect(properties().scrollTop).toBe(0);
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

it('keeps following a region that grows late, past the first frames, up to its time bound', () => {
  const { rerender } = render(<Fixture regions={content()} />);
  readAgain(rerender, { reading: true, room: 200 });
  frames(30);
  expect(main().scrollTop).toBe(200);
  layout({ main: 900 });
  frames(2);
  expect(main().scrollTop).toBe(600);
});

it('stops following once its time bound has passed', () => {
  const { rerender } = render(<Fixture regions={content()} />);
  readAgain(rerender, { reading: true, room: 200 });
  frames(70);
  layout({ main: 900 });
  frames(2);
  expect(main().scrollTop).toBe(200);
});

/** Reader at main 600 and properties 300, a reading pass, then the content with a focusable control in the properties column. */
function readAgainWithPropertiesControl(rerender: (node: ReactNode) => void, { ownScroll }: { ownScroll: boolean }) {
  layout({ main: 900, properties: 500 });
  scroll(properties(), 300);
  scroll(main(), 600);
  rerender(<Fixture regions={standIn(true)} />);
  layout({ main: 0 });
  scroll(main());
  layout({ main: 200 });
  rerender(<Fixture regions={content(null, <button type="button">Arrived</button>)} />);
  if (ownScroll) properties().style.overflowY = 'auto';
  act(() => { screen.getByRole('button', { name: 'Arrived' }).focus(); });
  layout({ main: 900 });
  frames(3);
}

it('keeps the main area following when the content focuses a control in the properties column that scrolls on its own (two columns)', () => {
  const { rerender } = render(<Fixture regions={content()} />);
  readAgainWithPropertiesControl(rerender, { ownScroll: true });
  expect(main().scrollTop).toBe(600);
  expect(properties().scrollTop).toBe(300);
});

it('stops the main area following when the focused properties are part of the main scroll (one column)', () => {
  const { rerender } = render(<Fixture regions={content()} />);
  readAgainWithPropertiesControl(rerender, { ownScroll: false });
  expect(main().scrollTop).toBe(200);
});

it('does not take a clamped step of its own restore as the place: a second pass still returns to the reader\'s place', () => {
  const { rerender } = render(<Fixture regions={content()} />);
  readAgain(rerender, { reading: true, room: 200 });
  // The restore's clamped write reports a scroll before the content has grown.
  scroll(main());
  expect(main().scrollTop).toBe(200);
  rerender(<Fixture regions={standIn(true)} />);
  layout({ main: 0 });
  scroll(main());
  layout({ main: 900 });
  rerender(<Fixture regions={content()} />);
  expect(main().scrollTop).toBe(600);
});

it.each(['wheel', 'keydown', 'pointerdown'])('stops following on a %s of the reader in the area', type => {
  const { rerender } = render(<Fixture regions={content()} />);
  readAgain(rerender, { reading: true, room: 200 });
  act(() => { main().dispatchEvent(new Event(type, { bubbles: true })); });
  layout({ main: 900 });
  frames(3);
  expect(main().scrollTop).toBe(200);
});

it('keeps following through a main-thread stall: the activity that lands after it still gets the reader\'s place', () => {
  // rAF by hand, so one frame can arrive 1.2 s after the previous one (a busy machine, or a slow activity read).
  let queue: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { queue.push(callback); return queue.length; });
  vi.stubGlobal('cancelAnimationFrame', () => { queue = []; });
  const frame = (at: number) => act(() => { const run = queue; queue = []; for (const callback of run) callback(at); });
  try {
    const { rerender } = render(<Fixture regions={content()} />);
    // The item is back while its activity still reads: room for 200 only.
    readAgain(rerender, { reading: true, room: 200 });
    expect(main().scrollTop).toBe(200);
    frame(0);
    layout({ main: 900 });
    frame(1200);
    expect(main().scrollTop).toBe(600);
  } finally { vi.unstubAllGlobals(); }
});
