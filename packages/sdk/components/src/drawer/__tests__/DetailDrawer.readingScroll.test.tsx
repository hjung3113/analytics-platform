import { act, cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { ActivityStream } from '../../activity/ActivityStream';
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

it('keeps following when the content moves focus itself on arrival (its own answer, not the reader moving away)', () => {
  const { rerender } = render(<Fixture regions={content()} />);
  readAgain(rerender, { reading: true, room: 200 });
  rerender(<Fixture regions={content(<button type="button">Arrived</button>)} />);
  act(() => { screen.getByRole('button', { name: 'Arrived' }).focus(); });
  layout({ main: 900 });
  frames(3);
  expect(main().scrollTop).toBe(600);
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

it('keeps the main area following when the content focuses a control in properties that are part of the main scroll (one column)', () => {
  const { rerender } = render(<Fixture regions={content()} />);
  readAgainWithPropertiesControl(rerender, { ownScroll: false });
  expect(main().scrollTop).toBe(600);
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

/** The activity, reading on its own after the item (as IssueActivity does through the SDK ActivityStream). */
function Activity({ loading }: { loading: boolean }) {
  return <ActivityStream entries={[]} categories={[{ id: 'all', label: 'All' }]} category="all" onCategoryChange={() => {}}
    hasOlder={false} loadingOlder={false} onLoadOlder={() => {}} status={loading ? 'loading' : 'ready'} onRetry={() => {}} emptyText="No activity" />;
}
const withActivity = (loading: boolean): DetailDrawerRegions => ({
  body: 'Body', properties: <>Properties<button type="button">상태 변경</button></>, activity: <Activity loading={loading} />,
});

it.each([
  ['one column (properties in the main scroll)', false],
  ['two columns (properties scroll on their own)', true],
] as const)('keeps the place for an activity that answers after the item, past the time bound, with the content\'s focus return in between: %s', (_, ownScroll) => {
  const { rerender } = render(<Fixture regions={withActivity(false)} />);
  layout({ main: 900, properties: 500 });
  scroll(properties(), 300);
  scroll(main(), 600);
  rerender(<Fixture regions={standIn(true)} />);
  layout({ main: 0 });
  scroll(main());
  // The item answers; its activity is still reading, so the body has room for 200 only.
  layout({ main: 200 });
  rerender(<Fixture regions={withActivity(true)} />);
  if (ownScroll) properties().style.overflowY = 'auto';
  // The state control puts focus back on its trigger after its own write.
  act(() => { screen.getByRole('button', { name: '상태 변경' }).focus(); });
  frames(90);
  expect(main().scrollTop).toBe(200);
  // The activity answers well after the 1 s window would have run out.
  layout({ main: 900 });
  rerender(<Fixture regions={withActivity(false)} />);
  frames(2);
  expect(main().scrollTop).toBe(600);
  expect(properties().scrollTop).toBe(300);
});

/**
 * Layout for the focus cases: the body scroll shows 400 px from the viewport top; the properties column (two columns) shows 300 px from
 * 50. A control sits at `y` in the content of its scroll area, so its rect follows that area's offset.
 */
function stubLayout(control: HTMLElement, { area, y }: { area: () => HTMLElement; y: number }) {
  const box = (top: number, height: number) => ({ top, bottom: top + height, left: 0, right: 100, width: 100, height, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
  Object.defineProperty(main(), 'clientHeight', { configurable: true, value: 400 });
  main().getBoundingClientRect = () => box(0, 400);
  Object.defineProperty(properties(), 'clientHeight', { configurable: true, value: 300 });
  properties().getBoundingClientRect = () => box(50, 300);
  control.getBoundingClientRect = () => box(area().getBoundingClientRect().top + y - area().scrollTop, 30);
}
const shown = (control: HTMLElement, area: HTMLElement) => {
  const rect = control.getBoundingClientRect();
  const view = area.getBoundingClientRect();
  return rect.bottom > view.top && rect.top < view.top + area.clientHeight;
};

it.each([
  ['a Tab from the panel head', true],
  ['a focus move with no input event (assistive technology)', false],
] as const)('keeps a control that takes focus during a late answer visible, adjusting the place only as far as needed: %s', (_, tab) => {
  const { rerender } = render(<Fixture regions={withActivity(false)} />);
  layout({ main: 900 });
  scroll(main(), 600);
  rerender(<Fixture regions={standIn(true)} />);
  layout({ main: 0 });
  scroll(main());
  layout({ main: 200 });
  rerender(<Fixture regions={withActivity(true)} />);
  const control = screen.getByRole('button', { name: '상태 변경' });
  stubLayout(control, { area: main, y: 100 });
  // The press lands outside the body scroll (the panel head), so it does not end the follow; focus enters the body.
  if (tab) act(() => { screen.getByRole('button', { name: '상세 닫기' }).dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })); });
  act(() => { control.focus(); });
  frames(2);
  // The activity answers: the reader's place (600) would put the focused control out of view.
  layout({ main: 900 });
  rerender(<Fixture regions={withActivity(false)} />);
  frames(1);
  expect(shown(control, main())).toBe(true);
  expect(main().scrollTop).toBe(100);
  frames(3);
  expect(main().scrollTop).toBe(100);
});

it('keeps following while the focused control shows at the clamped place, and gives way only where the written place hides it', () => {
  const { rerender } = render(<Fixture regions={withActivity(false)} />);
  layout({ main: 900 });
  scroll(main(), 600);
  rerender(<Fixture regions={standIn(true)} />);
  layout({ main: 0 });
  scroll(main());
  // The item has answered, the activity still loads: the room is 200, so the browser clamps the place (600) to 200.
  layout({ main: 200 });
  rerender(<Fixture regions={withActivity(true)} />);
  const control = screen.getByRole('button', { name: '상태 변경' });
  // At 250 in the content: at the clamped 200 it shows at 50–80, so the follow must go on (a prediction at 600 would hide it).
  stubLayout(control, { area: main, y: 250 });
  act(() => { control.focus(); });
  frames(3);
  expect(main().scrollTop).toBe(200);
  expect(shown(control, main())).toBe(true);
  // The activity answers: the place 600 would now hide the control, so the follow gives way at the nearest offset that shows it.
  layout({ main: 900 });
  rerender(<Fixture regions={withActivity(false)} />);
  frames(2);
  expect(main().scrollTop).toBe(250);
  expect(shown(control, main())).toBe(true);
});

it('keeps following for a frame after the write that reached the place, so a control focused then (without scrolling) is revealed', () => {
  const { rerender } = render(<Fixture regions={withActivity(false)} />);
  layout({ main: 900 });
  scroll(main(), 600);
  rerender(<Fixture regions={standIn(true)} />);
  layout({ main: 0 });
  scroll(main());
  layout({ main: 200 });
  rerender(<Fixture regions={withActivity(true)} />);
  frames(1);
  expect(main().scrollTop).toBe(200);
  layout({ main: 900 });
  rerender(<Fixture regions={withActivity(false)} />);
  frames(1);
  expect(main().scrollTop).toBe(600);
  // Right after that frame, the content focuses a control at 250 without scrolling it into view: the place 600 hides it.
  const control = screen.getByRole('button', { name: '상태 변경' });
  stubLayout(control, { area: main, y: 250 });
  act(() => { control.focus({ preventScroll: true }); });
  frames(1);
  expect(main().scrollTop).toBe(250);
  expect(shown(control, main())).toBe(true);
});

it('leaves the place as it is when the focused control stays partly in view there', () => {
  const { rerender } = render(<Fixture regions={withActivity(false)} />);
  layout({ main: 900 });
  scroll(main(), 600);
  rerender(<Fixture regions={standIn(true)} />);
  layout({ main: 0 });
  scroll(main());
  layout({ main: 200 });
  rerender(<Fixture regions={withActivity(true)} />);
  const control = screen.getByRole('button', { name: '상태 변경' });
  // At 585 in the content, the reader's place (600) cuts the control's top 15 px but keeps the rest in view: no adjustment.
  stubLayout(control, { area: main, y: 585 });
  act(() => { control.focus(); });
  frames(2);
  layout({ main: 900 });
  rerender(<Fixture regions={withActivity(false)} />);
  frames(2);
  expect(main().scrollTop).toBe(600);
  expect(shown(control, main())).toBe(true);
});

it('keeps the body following at two columns while the focus in the properties column stays visible there', () => {
  const { rerender } = render(<Fixture regions={withActivity(false)} />);
  layout({ main: 900, properties: 500 });
  scroll(properties(), 300);
  scroll(main(), 600);
  rerender(<Fixture regions={standIn(true)} />);
  layout({ main: 0 });
  scroll(main());
  layout({ main: 200 });
  rerender(<Fixture regions={withActivity(true)} />);
  properties().style.overflowY = 'auto';
  const control = screen.getByRole('button', { name: '상태 변경' });
  // In the properties content at 50: the properties place (300) would hide it, so that area keeps it in view instead.
  stubLayout(control, { area: properties, y: 50 });
  act(() => { control.focus(); });
  frames(2);
  layout({ main: 900 });
  rerender(<Fixture regions={withActivity(false)} />);
  frames(2);
  expect(main().scrollTop).toBe(600);
  expect(shown(control, properties())).toBe(true);
});
