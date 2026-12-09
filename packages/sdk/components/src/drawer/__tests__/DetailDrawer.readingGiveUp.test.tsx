import { act, cleanup, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { useToastList } from '@ap/kernel/host';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { groupId, spaceId } from '@ap/contracts';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { ActivityStream } from '../../activity/ActivityStream';
import { DetailDrawer, type DetailDrawerRegions } from '../DetailDrawer';

const features = { export: false, savedView: false, annotate: false, compare: false, board: true };
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'home' })],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'home', group: groupId('overview'), label: { ko: 'home', en: 'home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view' as const,
    requiresScope: false, context: { ...noContext, time: 'apply' as const }, pageType: 'overview' as const, features, pageKeys: [], primary: true }],
});
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });

/** The body scroll's room: 900 with the content answered, 200 while the activity still loads, 0 for the stand-in. */
let room = 0;
/** The properties column's room, when it scrolls on its own (two columns). */
let propertiesRoom = 0;
const offsets = new Map<Element, number>();
const roomOf = (element: Element) => {
  if (element.hasAttribute('data-detail-main-scroll')) return room;
  return element.getAttribute('data-detail-region') === 'properties' ? propertiesRoom : 0;
};
function layout(next: number, nextProperties = propertiesRoom) {
  room = next;
  propertiesRoom = nextProperties;
  for (const [element, offset] of offsets) offsets.set(element, Math.min(offset, roomOf(element)));
}
let queue: FrameRequestCallback[] = [];
const frame = (at: number) => act(() => { const run = queue; queue = []; for (const callback of run) callback(at); });
beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { queue.push(callback); return queue.length; });
  vi.stubGlobal('cancelAnimationFrame', () => { queue = []; });
  vi.spyOn(performance, 'now').mockReturnValue(0);
  room = 0;
  propertiesRoom = 0;
  offsets.clear();
  Object.defineProperty(HTMLElement.prototype, 'scrollTop', { configurable: true,
    get(this: HTMLElement) { return offsets.get(this) ?? 0; },
    set(this: HTMLElement, value: number) { offsets.set(this, Math.max(0, Math.min(value, roomOf(this)))); } });
});
afterEach(() => {
  cleanup();
  queue = [];
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (HTMLElement.prototype as { scrollTop?: number }).scrollTop;
});

function SlotHost() { const slot = useDetailPanelSlotHost(); return <aside ref={slot.ref} />; }
function Toasts() { return <ul aria-label="toasts">{useToastList().map(toast => <li key={toast.id}>{toast.text}</li>)}</ul>; }
function Fixture({ regions }: { regions: DetailDrawerRegions }) {
  return <I18nProvider><PlatformProvider adapter={adapter} registry={registry}><DetailPanelSlotProvider><SlotHost /><Toasts />
    <DetailDrawer title="Record" identity="one" onClose={() => {}} tabs={[{ id: 'main', label: 'Main', regions }]} />
  </DetailPanelSlotProvider></PlatformProvider></I18nProvider>;
}
const activity = (loading: boolean) => <ActivityStream entries={[]} categories={[{ id: 'all', label: 'All' }]} category="all" onCategoryChange={() => {}}
  hasOlder={false} loadingOlder={false} onLoadOlder={() => {}} status={loading ? 'loading' : 'ready'} onRetry={() => {}} emptyText="none" />;
const regions = (loading: boolean): DetailDrawerRegions => ({ body: 'Body', activity: activity(loading) });
const main = () => document.querySelector<HTMLElement>('[data-detail-main-scroll]')!;
const properties = () => document.querySelector<HTMLElement>('[data-detail-region="properties"]')!;
const toasts = () => [...document.querySelectorAll('[aria-label="toasts"] li')].map(node => node.textContent);

it('says once that the place could not be restored when an activity never answers within the wait', () => {
  const { rerender } = render(<Fixture regions={regions(false)} />);
  layout(900);
  act(() => { main().scrollTop = 600; main().dispatchEvent(new Event('scroll')); });
  rerender(<Fixture regions={{ body: 'Loading', reading: true }} />);
  layout(0);
  act(() => { main().dispatchEvent(new Event('scroll')); });
  layout(200);
  rerender(<Fixture regions={regions(true)} />);
  let at = 0;
  for (; at < 29_000; at += 1000) frame(at);
  expect(toasts()).toEqual([]);
  for (let i = 0; i < 40; i += 1, at += 1000) frame(at);
  expect(main().scrollTop).toBe(200);
  expect(toasts()).toEqual(['읽던 위치로 돌아가지 못했습니다. 내용이 아직 다 오지 않았습니다.']);
});

it('says nothing when the place is reached, also after a long wait', () => {
  const { rerender } = render(<Fixture regions={regions(false)} />);
  layout(900);
  act(() => { main().scrollTop = 600; main().dispatchEvent(new Event('scroll')); });
  rerender(<Fixture regions={{ body: 'Loading', reading: true }} />);
  layout(0);
  act(() => { main().dispatchEvent(new Event('scroll')); });
  layout(200);
  rerender(<Fixture regions={regions(true)} />);
  for (let at = 0; at < 20_000; at += 1000) frame(at);
  layout(900);
  rerender(<Fixture regions={regions(false)} />);
  frame(20_050);
  frame(20_100);
  expect(main().scrollTop).toBe(600);
  expect(toasts()).toEqual([]);
});

it('says nothing when the wait runs out but the place is reached within the window after it', () => {
  const { rerender } = render(<Fixture regions={regions(false)} />);
  layout(900);
  act(() => { main().scrollTop = 600; main().dispatchEvent(new Event('scroll')); });
  rerender(<Fixture regions={{ body: 'Loading', reading: true }} />);
  layout(0);
  act(() => { main().dispatchEvent(new Event('scroll')); });
  layout(200);
  rerender(<Fixture regions={regions(true)} />);
  let at = 0;
  for (; at <= 30_000; at += 1000) frame(at);
  // The wait has run out; the activity still never answers, but the body grows in the following window and the place is reached.
  layout(900);
  frame(at += 50);
  frame(at += 50);
  expect(main().scrollTop).toBe(600);
  expect(queue).toEqual([]);
  expect(toasts()).toEqual([]);
});

it('says it once per restore when both columns stay short of the place', () => {
  const twoColumns = (loading: boolean): DetailDrawerRegions => ({ ...regions(loading), properties: 'Properties' });
  const { rerender } = render(<Fixture regions={twoColumns(false)} />);
  properties().style.overflowY = 'auto';
  layout(900, 500);
  act(() => { properties().scrollTop = 400; properties().dispatchEvent(new Event('scroll')); });
  act(() => { main().scrollTop = 600; main().dispatchEvent(new Event('scroll')); });
  rerender(<Fixture regions={{ body: 'Loading', reading: true }} />);
  layout(0, 0);
  act(() => { main().dispatchEvent(new Event('scroll')); });
  layout(200, 100);
  rerender(<Fixture regions={twoColumns(true)} />);
  properties().style.overflowY = 'auto';
  for (let at = 0; at < 60_000; at += 1000) frame(at);
  expect(queue).toEqual([]);
  expect([main().scrollTop, properties().scrollTop]).toEqual([200, 100]);
  expect(toasts()).toEqual(['읽던 위치로 돌아가지 못했습니다. 내용이 아직 다 오지 않았습니다.']);
});

it('says nothing when the reader takes over (a wheel) in the window after the wait', () => {
  const { rerender } = render(<Fixture regions={regions(false)} />);
  layout(900);
  act(() => { main().scrollTop = 600; main().dispatchEvent(new Event('scroll')); });
  rerender(<Fixture regions={{ body: 'Loading', reading: true }} />);
  layout(0);
  act(() => { main().dispatchEvent(new Event('scroll')); });
  layout(200);
  rerender(<Fixture regions={regions(true)} />);
  let at = 0;
  for (; at <= 30_000; at += 1000) frame(at);
  act(() => { main().dispatchEvent(new Event('wheel')); });
  for (let i = 0; i < 40; i += 1, at += 1000) frame(at);
  expect(queue).toEqual([]);
  expect(toasts()).toEqual([]);
});

it('says nothing when nothing was still arriving and the new content is only shorter than the place', () => {
  const { rerender } = render(<Fixture regions={regions(false)} />);
  layout(900);
  act(() => { main().scrollTop = 600; main().dispatchEvent(new Event('scroll')); });
  rerender(<Fixture regions={{ body: 'Loading', reading: true }} />);
  layout(0);
  act(() => { main().dispatchEvent(new Event('scroll')); });
  // The answer is complete and shorter: the place is out of reach, but no part was still loading.
  layout(300);
  rerender(<Fixture regions={regions(false)} />);
  for (let at = 0; at < 3_000; at += 50) frame(at);
  expect(main().scrollTop).toBe(300);
  expect(queue).toEqual([]);
  expect(toasts()).toEqual([]);
});
