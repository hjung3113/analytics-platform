import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { House } from 'lucide-react';
import { startTransition, StrictMode, Suspense, useLayoutEffect, useState, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { useToastList } from '@ap/kernel/host';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import {
  DetailPanelSlotProvider, Dialog, DialogContent, DialogTitle, FocusTooltip,
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
  Popover, PopoverContent, PopoverTrigger,
  Tooltip, TooltipContent, TooltipProvider, TooltipTrigger,
  SurfacePauseScope, TransientOverlayScope, useDetailPanelSlotHost,
} from '@ap/ui';
import { PlatformPage } from '../../archetypes/PlatformPage';
import { PageHeldStatusContext } from '../../archetypes/pageHeldStatus';
import { PlatformDataTable } from '../../table/PlatformDataTable';
import { WorkspacePanelVisibleContext } from '../../workspace/panelContext';
import * as visibleArea from '../../visibleArea';
import { LoadingBlock } from '../../state/StateMessage';
import { DetailDrawer } from '../DetailDrawer';
import { DetailRegions, useDetailPartLoading, useDetailReading, type DetailRegionsProps } from '../DetailRegions';

const testRegistry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'home' })],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{
    id: 'home', group: groupId('overview'), primary: true,
    label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House,
    permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'overview',
    features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [],
  }],
});
const testSessionInstance = testSession(['platform:view']);
const testAdapterInstance = testAdapter({ session: () => testSessionInstance });

let scrollRooms = new Map<string, number>();
const scrollOffsets = new Map<Element, number>();

function roomFor(el: Element): number {
  if (el.closest('[hidden]')) return 0;
  for (const [attr, room] of scrollRooms) {
    if (el.hasAttribute(attr)) return room;
  }
  return 0;
}

function setRooms(next: Record<string, number>) {
  for (const [k, v] of Object.entries(next)) scrollRooms.set(k, v);
  for (const [el, offset] of scrollOffsets) scrollOffsets.set(el, Math.min(offset, roomFor(el)));
}

function scrollTo(el: HTMLElement, top: number) {
  el.scrollTop = top;
  act(() => { el.dispatchEvent(new Event('scroll')); });
}

function recordWrites(port: HTMLElement) {
  const writes = vi.fn();
  const { get, set } = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTop')!;
  Object.defineProperty(port, 'scrollTop', {
    get,
    set(requested: number) {
      writes({ requested, hidden: !!port.closest('[hidden]') });
      set?.call(port, requested);
    },
  });
  return writes;
}

beforeEach(() => {
  scrollRooms = new Map();
  scrollOffsets.clear();
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
    configurable: true,
    get(this: HTMLElement) { return scrollOffsets.get(this) ?? 0; },
    set(this: HTMLElement, value: number) { scrollOffsets.set(this, Math.max(0, Math.min(value, roomFor(this)))); },
  });
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  delete (HTMLElement.prototype as { scrollTop?: number }).scrollTop;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function SlotHost() {
  const slot = useDetailPanelSlotHost();
  return <aside ref={slot.ref} data-testid="detail-slot" data-activation={slot.activation} />;
}

function DraftInput({ label = 'Region draft' }: { label?: string }) {
  const [value, setValue] = useState('');
  return <input aria-label={label} value={value} onChange={e => setValue(e.target.value)} />;
}

function visibleText(): string {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let text = '';
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.parentElement?.closest('[hidden], [inert], [aria-hidden="true"]')) text += node.textContent;
  }
  return text;
}

function visibleLoadingStatuses(): Element[] {
  return [...document.body.querySelectorAll('[role="status"]')].filter(
    el => !el.closest('[hidden], [inert], [aria-hidden="true"]'),
  );
}

function ExpandedPageStatus({
  dockVisible = true, expanded = true, mounted = true, reading = true,
}: { dockVisible?: boolean; expanded?: boolean; mounted?: boolean; reading?: boolean }) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  return <I18nProvider>
    {expanded && <div ref={setHost} data-page-held-status />}
    <PageHeldStatusContext.Provider value={host}>
      <div data-platform-page-body inert={expanded}>
        <div data-dock-panel="test" inert={!dockVisible}>
          <WorkspacePanelVisibleContext.Provider value={dockVisible}>
            {mounted && <DetailRegions reading={reading}>Answer</DetailRegions>}
          </WorkspacePanelVisibleContext.Provider>
        </div>
      </div>
    </PageHeldStatusContext.Provider>
  </I18nProvider>;
}

function CoveredPage({ children }: { children: ReactNode }) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  return <I18nProvider>
    <div ref={setHost} data-testid="loading-status-host" />
    <PageHeldStatusContext.Provider value={host}>
      <div data-platform-page-body inert>{children}</div>
    </PageHeldStatusContext.Provider>
  </I18nProvider>;
}

describe('DetailRegions single-region page surface (b)', () => {
  it('single region announces its first read by default', () => {
    const { container } = render(<I18nProvider><DetailRegions reading>Pending answer</DetailRegions></I18nProvider>);
    expect(visibleLoadingStatuses()).toEqual([screen.getByRole('status')]);
    expect(screen.getByRole('status').parentElement).toBe(container.querySelector('[data-detail-reading-stand-in]'));
  });

  it('silent single region keeps its first stand-in without a status', () => {
    const { container } = render(<I18nProvider><DetailRegions reading announce={false}>Pending answer</DetailRegions></I18nProvider>);
    expect(container.querySelector('[data-detail-default-stand-in]')).toBeVisible();
    expect(screen.queryByText('Pending answer')).toBeNull();
    expect(container.querySelector('[role="status"]')).toBeNull();
  });

  it('silent detail region keeps stand-in and geometry without status', () => {
    const scene = (reading: boolean) => <I18nProvider>
      <DetailRegions reading={reading}>Primary answer</DetailRegions>
      <DetailRegions reading={reading} announce={false} standIn={<p>Secondary stand-in</p>}><DraftInput /></DetailRegions>
    </I18nProvider>;
    const view = render(scene(false));
    const draft = screen.getByRole('textbox');
    const root = draft.closest<HTMLElement>('[data-detail-region-root]')!;
    vi.spyOn(root, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 900, 480));
    fireEvent.change(draft, { target: { value: 'kept draft' } });

    view.rerender(scene(true));
    expect(root.style.minBlockSize).toBe('480px');
    expect(draft.closest('[data-detail-held-body]')).toHaveAttribute('inert');
    expect(draft).not.toBeVisible();
    expect(screen.getByText('Secondary stand-in')).toBeVisible();
    expect(root.querySelector('[role="status"]')).toBeNull();
    expect(visibleLoadingStatuses()).toHaveLength(1);

    view.rerender(scene(false));
    expect(root.style.minBlockSize).toBe('');
    expect(screen.getByRole('textbox')).toBe(draft);
    expect(draft).toHaveValue('kept draft');
  });

  it.each(['first read', 'retained answer'] as const)('covered single region relocates only enabled loading statuses (%s)', phase => {
    const scene = (reading: boolean) => <CoveredPage>
      <DetailRegions reading={reading}>Primary answer</DetailRegions>
      <DetailRegions reading={reading} announce={false}>Secondary answer</DetailRegions>
    </CoveredPage>;
    const view = render(scene(phase === 'first read'));
    if (phase === 'retained answer') view.rerender(scene(true));
    const host = screen.getByTestId('loading-status-host');
    expect(view.container.querySelectorAll('[data-detail-default-stand-in]')).toHaveLength(2);
    expect(view.container.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(visibleLoadingStatuses()[0]?.parentElement).toBe(host);
  });

  it('toggling announcement preserves the retained answer and removes status on settle', () => {
    const scene = ({ reading, announce }: { reading: boolean; announce: boolean }) => <CoveredPage>
      <DetailRegions reading={reading} announce={announce}><DraftInput /></DetailRegions>
    </CoveredPage>;
    const view = render(scene({ reading: false, announce: true }));
    const draft = screen.getByLabelText('Region draft');
    const host = screen.getByTestId('loading-status-host');
    fireEvent.change(draft, { target: { value: 'kept draft' } });
    view.rerender(scene({ reading: true, announce: true }));
    expect(visibleLoadingStatuses()[0]?.parentElement).toBe(host);
    const standIn = view.container.querySelector('[data-detail-reading-stand-in]');
    expect(standIn).toBeInTheDocument();

    view.rerender(scene({ reading: true, announce: false }));
    expect(host).toBeEmptyDOMElement();
    expect(standIn).toBeInTheDocument();
    expect(draft.closest('[data-detail-held-body]')).toHaveAttribute('hidden');
    expect(draft).toHaveValue('kept draft');

    view.rerender(scene({ reading: true, announce: true }));
    expect(visibleLoadingStatuses()[0]?.parentElement).toBe(host);
    view.rerender(scene({ reading: false, announce: true }));
    expect(host).toBeEmptyDOMElement();
    expect(standIn).not.toBeInTheDocument();
    expect(screen.getByLabelText('Region draft')).toBe(draft);
    expect(draft).toHaveValue('kept draft');
  });

  it('legacy detail regions exclude the announcement option', () => {
    type Legacy = Extract<DetailRegionsProps, { regions: unknown }>;
    expectTypeOf<NonNullable<Legacy['announce']>>().toEqualTypeOf<never>();
  });

  it('updates the held indicator inset when an outer scrollport clips the inner one', () => {
    const scene = (reading: boolean) => <I18nProvider>
      <div data-outer-clip style={{ overflowY: 'auto' }}>
        <div data-inner-clip style={{ overflowY: 'auto' }}>
          <DetailRegions reading={reading}>Answer</DetailRegions>
        </div>
      </div>
    </I18nProvider>;
    const view = render(scene(false));
    const outer = view.container.querySelector<HTMLElement>('[data-outer-clip]')!;
    const inner = view.container.querySelector<HTMLElement>('[data-inner-clip]')!;
    const outerRect = vi.spyOn(outer, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 150, 500, 400));
    vi.spyOn(inner, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 30, 480, 380));
    view.rerender(scene(true));
    const standIn = view.container.querySelector<HTMLElement>('[data-detail-reading-stand-in]')!;
    expect(standIn.style.getPropertyValue('--held-stand-in-top')).toBe('120px');
    outerRect.mockReturnValue(new DOMRect(0, 70, 500, 400));
    act(() => {
      outer.dispatchEvent(new Event('scroll'));
      vi.advanceTimersToNextFrame();
    });
    expect(standIn.style.getPropertyValue('--held-stand-in-top')).toBe('40px');
    view.rerender(scene(false));
    expect(standIn.style.getPropertyValue('--held-stand-in-top')).toBe('');
  });

  it('suppresses held status in an inactive dock', () => {
    const view = render(<ExpandedPageStatus expanded={false} />);
    view.rerender(<ExpandedPageStatus />);
    const host = view.container.querySelector('[data-page-held-status]');
    expect(visibleLoadingStatuses()[0]?.parentElement).toBe(host);
    view.rerender(<ExpandedPageStatus dockVisible={false} />);
    expect(view.container.querySelector('[data-page-held-status]')).toBe(host);
    expect(visibleLoadingStatuses()).toHaveLength(0);
    view.rerender(<ExpandedPageStatus />);
    expect(visibleLoadingStatuses()[0]?.parentElement).toBe(host);
  });

  it('moves first held status on ref attachment', () => {
    const view = render(<ExpandedPageStatus mounted={false} />);
    view.rerender(<ExpandedPageStatus />);
    expect(visibleLoadingStatuses()).toHaveLength(1);
    expect(visibleLoadingStatuses()[0]?.parentElement).toBe(view.container.querySelector('[data-page-held-status]'));
  });

  it('clears relocated status on collapse, settlement and unmount', () => {
    const view = render(<ExpandedPageStatus expanded={false} reading={false} />);
    view.rerender(<ExpandedPageStatus />);
    expect(visibleLoadingStatuses()[0]?.closest('[data-page-held-status]')).not.toBeNull();
    view.rerender(<ExpandedPageStatus expanded={false} />);
    expect(visibleLoadingStatuses()).toHaveLength(1);
    expect(visibleLoadingStatuses()[0]?.closest('[data-platform-page-body]')).not.toBeNull();
    view.rerender(<ExpandedPageStatus />);
    view.rerender(<ExpandedPageStatus reading={false} />);
    expect(visibleLoadingStatuses()).toHaveLength(0);
    view.rerender(<ExpandedPageStatus />);
    const host = view.container.querySelector('[data-page-held-status]');
    expect(visibleLoadingStatuses()[0]?.parentElement).toBe(host);
    view.rerender(<ExpandedPageStatus mounted={false} />);
    expect(host).toBeInTheDocument();
    expect(host).toBeEmptyDOMElement();
  });

  it.each([
    ['restores an inner offset before child layout after the outer reveals first', false, false, false],
    ['preserves a waiting inner offset through an outer re-hold', true, true, false],
    ['preserves an outer-captured inner offset through an outer re-hold', false, true, false],
    ['waits for visibility when the inner reveals first', true, false, true],
  ] as const)('%s', (_name, innerStartsFirst, rehold, simultaneous) => {
    const beforeFocus = vi.fn();
    function Answer() {
      const reading = useDetailReading();
      useLayoutEffect(() => {
        if (reading) return;
        const field = document.querySelector<HTMLInputElement>('[data-overlap-field]')!;
        beforeFocus(field.parentElement?.scrollTop);
        field.focus({ preventScroll: true });
      }, [reading]);
      return <div data-overlap-scroll style={{ overflowY: 'auto' }}><input data-overlap-field /></div>;
    }
    let changeInner: (reading: boolean) => void;
    function Inner() {
      const [reading, setReading] = useState(false);
      changeInner = setReading;
      return <DetailRegions reading={reading}><Answer /></DetailRegions>;
    }
    const scene = (outer: boolean) => <I18nProvider>
      <DetailRegions reading={outer}><Inner /></DetailRegions>
    </I18nProvider>;
    const view = render(scene(false));
    const port = view.container.querySelector<HTMLElement>('[data-overlap-scroll]')!;
    const hiddenWrites = vi.fn();
    const { get, set } = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTop')!;
    Object.defineProperty(port, 'scrollTop', {
      get,
      set(value: number) {
        if (port.closest('[hidden]')) hiddenWrites(value);
        set?.call(port, value);
      },
    });
    setRooms({ 'data-overlap-scroll': 700 });
    scrollTo(port, 400);
    beforeFocus.mockClear();
    if (innerStartsFirst && !simultaneous) act(() => changeInner(true));
    act(() => {
      if (simultaneous) changeInner(true);
      view.rerender(scene(true));
    });
    if (!innerStartsFirst) act(() => changeInner(true));
    setRooms({ 'data-overlap-scroll': 700 });
    expect(port.scrollTop).toBe(0);
    if (!simultaneous) {
      view.rerender(scene(false));
      if (rehold) {
        view.rerender(scene(true));
        view.rerender(scene(false));
      }
      expect(beforeFocus).not.toHaveBeenCalled();
      act(() => changeInner(false));
    } else {
      act(() => changeInner(false));
      expect(beforeFocus).not.toHaveBeenCalled();
      view.rerender(scene(false));
    }
    expect(beforeFocus).toHaveBeenCalledExactlyOnceWith(400);
    expect(hiddenWrites).not.toHaveBeenCalled();
    expect(port.querySelector('input')).toHaveFocus();
  });

  it.each(['typed identity', 'terminal', 'removal', 'outer retirement'] as const)(
    'retires a nested restore without losing another live scroll place (%s)', retirement => {
      let change: (kind: string) => void;
      function Nested() {
        const [kind, setKind] = useState('live');
        change = setKind;
        return kind !== 'removal' && <DetailRegions identity={kind === 'typed identity' ? '7' : 7} terminal={kind === 'terminal'}>
          <div data-retired-scroll style={{ overflowY: 'auto' }}>Nested answer</div>
        </DetailRegions>;
      }
      const scene = (reading: boolean, otherReading: boolean, retireOuter = false) => <I18nProvider>
        <div data-shared-scroll style={{ overflowY: 'auto' }}>
          <DetailRegions reading={reading} terminal={retireOuter}><Nested /></DetailRegions>
          <DetailRegions reading={otherReading}><div data-live-scroll style={{ overflowY: 'auto' }}>Other answer</div></DetailRegions>
        </div>
      </I18nProvider>;
      const view = render(scene(false, false));
      const shared = view.container.querySelector<HTMLElement>('[data-shared-scroll]')!;
      const live = view.container.querySelector<HTMLElement>('[data-live-scroll]')!;
      const nested = view.container.querySelector<HTMLElement>('[data-retired-scroll]')!.closest<HTMLElement>('[data-detail-region-root]')!;
      nested.setAttribute('data-retired-port', '');
      nested.style.overflowY = 'auto';
      setRooms({ 'data-shared-scroll': 700, 'data-retired-port': 700, 'data-live-scroll': 700 });
      scrollTo(shared, 410);
      scrollTo(nested, 390);
      scrollTo(live, 240);
      view.rerender(scene(true, false));
      scrollTo(shared, 270);
      view.rerender(scene(true, true));
      setRooms({ 'data-shared-scroll': 0, 'data-retired-port': 700, 'data-live-scroll': 700 });
      if (retirement !== 'outer retirement') act(() => change(retirement));
      view.rerender(scene(false, true, retirement === 'outer retirement'));
      expect(nested.scrollTop).toBe(0);
      if (retirement === 'typed identity') {
        expect(view.container.querySelector('[data-retired-port]')).toBe(nested);
      }
      setRooms({ 'data-shared-scroll': 700 });
      view.rerender(scene(false, false, retirement === 'outer retirement'));
      expect(live.scrollTop).toBe(240);
      act(() => vi.advanceTimersByTime(32));
      expect(shared.scrollTop).toBe(retirement === 'outer retirement' ? 270 : 410);
    },
  );

  it.each(['expires', 'reaches'] as const)(
    '%s one shared ancestor claim while leaving a hidden sibling’s place available', ending => {
      vi.useRealTimers();
      vi.useFakeTimers({ toFake: ['performance', 'requestAnimationFrame', 'cancelAnimationFrame'] });
      const scene = (first: boolean, second: boolean) => <I18nProvider>
        <div data-shared-expiring style={{ overflowY: 'auto' }}>
          <DetailRegions reading={first}><p>First answer</p></DetailRegions>
          <DetailRegions reading={second}><p>Second answer</p></DetailRegions>
        </div>
      </I18nProvider>;
      const view = render(scene(false, false));
      const shared = view.container.querySelector<HTMLElement>('[data-shared-expiring]')!;
      const writes = recordWrites(shared);
      setRooms({ 'data-shared-expiring': 700 });
      scrollTo(shared, 400);
      view.rerender(scene(true, false));
      scrollTo(shared, 240);
      view.rerender(scene(true, true));
      setRooms({ 'data-shared-expiring': ending === 'expires' ? 0 : 700 });
      view.rerender(scene(false, true));
      expect(writes).toHaveBeenLastCalledWith({ requested: 400, hidden: false });
      act(() => vi.advanceTimersByTime(1200));
      writes.mockClear();
      setRooms({ 'data-shared-expiring': 700 });
      view.rerender(scene(false, false));
      expect(writes).toHaveBeenCalledExactlyOnceWith({ requested: 240, hidden: false });
    },
  );

  it.each(['simultaneous', 'settles covered', 'covered before table', 'interrupts follower', 'region only', 'terminal while covered', 'default changes result'] as const)(
    'restores the table scroll once across an enclosing hold (%s)', order => {
      const allRows = Array.from({ length: 24 }, (_, id) => ({ id }));
      const shortRows = allRows.slice(0, 2);
      const beforeCellLayout = vi.fn();
      function PinnedCell() {
        const reading = useDetailReading();
        useLayoutEffect(() => {
          const port = document.querySelector('[data-grid-scroll]');
          if (!reading && port) beforeCellLayout(port.scrollTop);
        }, [reading]);
        return 'Pinned';
      }
      const columns = [{ id: 'id', header: 'Item', cell: (row: { id: number }) => row.id === 0 ? <PinnedCell /> : String(row.id) }];
      let changeTable: (mode: 'ready' | 'hold' | 'short' | 'terminal') => void;
      function Table() {
        const [mode, setMode] = useState<'ready' | 'hold' | 'short' | 'terminal'>('ready');
        changeTable = setMode;
        const rows = mode === 'terminal' ? [] : mode === 'short' ? shortRows : allRows;
        return <PlatformDataTable title="Composed grid" ariaLabel="Composed grid" columns={columns} getRowId={r => String(r.id)}
          rows={rows} rowsLoading={mode === 'hold'} withholdRowsWhileLoading={order !== 'default changes result'} pinnedRowId="0" height={220}
          onSelectCell={() => {}} preferenceKey="held-table-region" />;
      }
      const scene = (reading: boolean) => <I18nProvider><PlatformProvider adapter={testAdapterInstance} registry={testRegistry}>
        <DetailRegions reading={reading}><Table /></DetailRegions>
      </PlatformProvider></I18nProvider>;
      const begun = vi.spyOn(visibleArea, 'startScrollFollow');
      const view = render(scene(false));
      const viewport = screen.getByRole('grid', { name: 'Composed grid' }).parentElement!;
      const writes = recordWrites(viewport);
      viewport.setAttribute('data-grid-scroll', '');
      setRooms({ 'data-grid-scroll': 700 });
      scrollTo(viewport, 400);
      if (order === 'interrupts follower' || order === 'terminal while covered') {
        act(() => changeTable('hold'));
        setRooms({ 'data-grid-scroll': 40 });
        act(() => changeTable('short'));
        expect(begun.mock.calls.filter(([element]) => element === viewport)).toHaveLength(1);
      }

      act(() => {
        if (order === 'simultaneous' || order === 'settles covered') changeTable('hold');
        view.rerender(scene(true));
      });
      writes.mockClear();
      beforeCellLayout.mockClear();
      setRooms({ 'data-grid-scroll': 40 });
      if (order === 'covered before table') act(() => changeTable('hold'));
      if (order === 'settles covered' || order === 'covered before table') act(() => changeTable('ready'));
      if (order === 'terminal while covered' || order === 'default changes result') act(() => changeTable('terminal'));
      act(() => vi.advanceTimersByTime(1500));
      expect(writes).not.toHaveBeenCalled();
      if (order !== 'terminal while covered') setRooms({ 'data-grid-scroll': 700 });

      act(() => {
        if (order === 'simultaneous') changeTable('ready');
        view.rerender(scene(false));
      });
      expect(viewport).toBeInTheDocument();
      const starts = begun.mock.calls.filter(([element]) => element === viewport);
      if (order === 'terminal while covered' || order === 'default changes result') {
        expect(starts).toHaveLength(order === 'terminal while covered' ? 1 : 0);
        expect(writes).not.toHaveBeenCalled();
      } else {
        expect(starts).toHaveLength(1);
        expect(starts[0]?.[1]).toBe(400);
        expect(starts[0]?.[2].until).toEqual(order === 'region only' ? { ms: 1000 } : { frames: 12 });
        expect(writes).toHaveBeenCalledExactlyOnceWith({ requested: 400, hidden: false });
        expect(beforeCellLayout).toHaveBeenCalledWith(400);
      }
    },
  );

  it('ends scroll writes when the user takes over or the surface retires', () => {
    const scene = (reading: boolean, identity = 1) => <I18nProvider>
      <DetailRegions reading={reading} identity={identity}><div data-cancel-scroll style={{ overflowY: 'auto' }}>Answer</div></DetailRegions>
    </I18nProvider>;
    const view = render(scene(false));
    const port = view.container.querySelector<HTMLElement>('[data-cancel-scroll]')!;
    const writes = recordWrites(port);
    setRooms({ 'data-cancel-scroll': 700 });
    scrollTo(port, 400);
    view.rerender(scene(true));
    setRooms({ 'data-cancel-scroll': 30 });
    view.rerender(scene(false));
    expect(writes).toHaveBeenLastCalledWith({ requested: 400, hidden: false });
    view.rerender(scene(true));
    writes.mockClear();
    act(() => vi.advanceTimersByTime(64));
    expect(writes).not.toHaveBeenCalled();
    view.rerender(scene(false));
    expect(writes).toHaveBeenCalledExactlyOnceWith({ requested: 400, hidden: false });
    fireEvent.wheel(port);
    writes.mockClear();
    act(() => vi.advanceTimersByTime(64));
    expect(writes).not.toHaveBeenCalled();
    scrollTo(port, 20);
    view.rerender(scene(true));
    setRooms({ 'data-cancel-scroll': 0 });
    view.rerender(scene(false));
    expect(writes).toHaveBeenLastCalledWith({ requested: 20, hidden: false });
    view.rerender(scene(false, 2));
    writes.mockClear();
    act(() => vi.advanceTimersByTime(64));
    expect(writes).not.toHaveBeenCalled();
  });

  it('registers a concealed drawer only after its first reveal', () => {
    const superseded = vi.fn();
    let arrive: () => void;
    function Arrival() {
      const [open, setOpen] = useState(false);
      arrive = () => setOpen(true);
      return open && <DetailDrawer title="Arrival" onClose={() => {}} tabs={[]} />;
    }
    const scene = (reading: boolean) => <StrictMode><I18nProvider><DetailPanelSlotProvider>
      <SlotHost />
      <DetailDrawer title="Incumbent" closeOnSuperseded onClose={superseded}
        tabs={[{ id: 'draft', label: 'Draft', content: <DraftInput /> }]} />
      <DetailRegions reading={reading}><Arrival /></DetailRegions>
    </DetailPanelSlotProvider></I18nProvider></StrictMode>;
    const view = render(scene(false));
    const field = screen.getByRole('textbox');
    const slot = screen.getByTestId('detail-slot');
    const activation = Number(slot.getAttribute('data-activation'));
    fireEvent.change(field, { target: { value: 'Keep this draft' } });
    field.focus();
    view.rerender(scene(true));
    act(() => arrive());
    expect(superseded).not.toHaveBeenCalled();
    expect(field).toHaveFocus();
    expect(field).toHaveValue('Keep this draft');
    expect(slot).toHaveAttribute('data-activation', String(activation));
    view.rerender(scene(false));
    const panel = screen.getByRole('dialog', { name: 'Arrival' });
    expect(panel).toBeVisible();
    const revealActivation = Number(slot.getAttribute('data-activation'));
    expect(revealActivation).toBeGreaterThan(activation);
    expect(superseded).toHaveBeenCalledTimes(1);
    const animationClass = panel.classList.contains('detail-drawer-enter');
    view.rerender(scene(true));
    expect(slot.querySelector('[role="dialog"]')).toBe(panel);
    expect(panel.classList.contains('detail-drawer-enter')).toBe(animationClass);
    view.rerender(scene(false));
    expect(screen.getByRole('dialog', { name: 'Arrival' })).toBe(panel);
    expect(slot).toHaveAttribute('data-activation', String(revealActivation));

    view.unmount();
    superseded.mockClear();
    render(scene(false));
    const ordinarySlot = screen.getByTestId('detail-slot');
    const beforeOrdinary = Number(ordinarySlot.getAttribute('data-activation'));
    act(() => arrive());
    expect(Number(ordinarySlot.getAttribute('data-activation')) - beforeOrdinary).toBe(revealActivation - activation);
    expect(superseded).toHaveBeenCalledTimes(1);
  });

  it('does not admit an arrival from a suspended, abandoned reveal', async () => {
    const attempted = vi.fn();
    const never = new Promise<never>(() => {});
    let setReading: (reading: boolean) => void;
    let setArrival: (open: boolean) => void;
    function Arrival() {
      const [open, setOpen] = useState(false);
      setArrival = setOpen;
      return open && <><DetailDrawer title="Pending arrival" onClose={() => {}} tabs={[]} /><SuspendReveal /></>;
    }
    function SuspendReveal() {
      if (!useDetailReading()) {
        attempted();
        throw never;
      }
      return null;
    }
    function Scene() {
      const [reading, update] = useState(false);
      setReading = update;
      return <DetailRegions reading={reading}><Arrival /></DetailRegions>;
    }
    render(<StrictMode><I18nProvider><DetailPanelSlotProvider>
      <SlotHost />
      <Suspense fallback={<p>Waiting</p>}><Scene /></Suspense>
    </DetailPanelSlotProvider></I18nProvider></StrictMode>);
    const slot = screen.getByTestId('detail-slot');
    act(() => setReading(true));
    act(() => setArrival(true));
    expect(slot).toHaveAttribute('data-activation', '0');
    await act(async () => { startTransition(() => setReading(false)); });
    expect(attempted).toHaveBeenCalled();
    expect(slot).toHaveAttribute('data-activation', '0');
    act(() => setArrival(false));
    expect(slot).toHaveAttribute('data-activation', '0');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('announces one expiry when two held scroll places run out of room', () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['performance', 'requestAnimationFrame', 'cancelAnimationFrame'] });
    const saw = vi.fn();
    function Announcements() {
      saw(useToastList().length);
      return null;
    }
    function Answer() {
      useDetailPartLoading(true);
      return <>
        <div data-expiry-scroll style={{ overflowY: 'auto' }}>First</div>
        <div data-expiry-scroll style={{ overflowY: 'auto' }}>Second</div>
      </>;
    }
    const scene = (reading: boolean) => <I18nProvider><PlatformProvider adapter={testAdapterInstance} registry={testRegistry}>
      <Announcements />
      <DetailRegions reading={reading}><Answer /></DetailRegions>
    </PlatformProvider></I18nProvider>;
    const view = render(scene(false));
    setRooms({ 'data-expiry-scroll': 700 });
    for (const port of view.container.querySelectorAll<HTMLElement>('[data-expiry-scroll]')) scrollTo(port, 400);
    view.rerender(scene(true));
    setRooms({ 'data-expiry-scroll': 10 });
    view.rerender(scene(false));
    act(() => vi.advanceTimersByTime(32_000));
    expect(saw).toHaveBeenLastCalledWith(1);
  });

  it('holds drawn output hidden+inert behind stand-in, measures block size and restores every ancestor and descendant scroller on reveal (B6)', () => {
    function Page({ reading, answer = 'SNTL-PAGE-ONE', identity = 'k1' }: { reading: boolean; answer?: string; identity?: string }) {
      return <I18nProvider>
        <div data-outer-scroller style={{ overflowY: 'auto' }}>
          <div data-nested-scroller style={{ overflowY: 'auto' }}>
            <DetailRegions reading={reading} identity={identity} standIn={<p role="status">불러오는 중…</p>}>
              <div data-testid="page-body">
                <p>{answer}</p>
                <DraftInput />
                <div data-inner-scroller style={{ overflowY: 'auto' }}>
                  <p>Inner scroll content</p>
                </div>
              </div>
            </DetailRegions>
          </div>
        </div>
      </I18nProvider>;
    }

    const view = render(<Page reading={false} />);
    const outer = document.querySelector<HTMLElement>('[data-outer-scroller]')!;
    const nested = document.querySelector<HTMLElement>('[data-nested-scroller]')!;
    const inner = document.querySelector<HTMLElement>('[data-inner-scroller]')!;
    const regionRoot = view.container.querySelector<HTMLElement>('[data-detail-region-root]')!;
    expect(regionRoot).not.toBeNull();

    regionRoot.getBoundingClientRect = () => ({ height: 640, width: 900, top: 0, bottom: 640, left: 0, right: 900, x: 0, y: 0, toJSON: () => ({}) });

    setRooms({ 'data-outer-scroller': 1000, 'data-nested-scroller': 800, 'data-inner-scroller': 500 });
    scrollTo(outer, 420);
    scrollTo(nested, 310);
    scrollTo(inner, 240);
    fireEvent.change(screen.getByLabelText('Region draft'), { target: { value: 'kept input' } });

    // Start reading: held output is hidden+inert, block size is reserved, and no previous text is visible.
    view.rerender(<Page reading />);
    expect(regionRoot.style.minBlockSize).toBe('640px');
    expect(visibleText()).toContain('불러오는 중…');
    expect(visibleText()).not.toContain('SNTL-PAGE-ONE');
    expect(screen.queryByRole('textbox', { name: 'Region draft' })).toBeNull();
    const heldWrap = screen.getByTestId('page-body').closest<HTMLElement>('[hidden]');
    expect(heldWrap).not.toBeNull();
    expect(heldWrap?.hasAttribute('inert')).toBe(true);
    expect(visibleLoadingStatuses()).toHaveLength(1);

    // Simulate browser clamping inner scroller while hidden and ancestor scrollers briefly clamping.
    setRooms({ 'data-outer-scroller': 0, 'data-nested-scroller': 0, 'data-inner-scroller': 0 });
    expect(inner.scrollTop).toBe(0);

    // Reveal with updated answer: block size cleared, every ancestor & descendant scroller restored, draft kept.
    setRooms({ 'data-outer-scroller': 1000, 'data-nested-scroller': 800, 'data-inner-scroller': 500 });
    view.rerender(<Page reading={false} answer="SNTL-PAGE-TWO" />);
    expect(regionRoot.style.minBlockSize).toBe('');
    expect(outer.scrollTop).toBe(420);
    expect(nested.scrollTop).toBe(310);
    expect(inner.scrollTop).toBe(240);
    expect(screen.getByLabelText<HTMLInputElement>('Region draft').value).toBe('kept input');
    expect(visibleText()).toContain('SNTL-PAGE-TWO');
    expect(visibleText()).not.toContain('SNTL-PAGE-ONE');
  });

  it.each([
    ['denial', <p role="alert">접근 권한이 없습니다</p>],
    ['not found', <p role="status">대상을 찾을 수 없습니다</p>],
    ['failure', <p role="alert">불러오지 못했습니다</p>],
    ['empty / gate close', null],
  ] as const)('drops held output, block size spacer and previous values on %s (B3)', (_, outcomeNode) => {
    function Page({ reading, children }: { reading: boolean; children: ReactNode }) {
      return <I18nProvider>
        <DetailRegions reading={reading} terminal={!reading && children === outcomeNode} identity="same" standIn={<p role="status">불러오는 중…</p>}>
          {children}
        </DetailRegions>
      </I18nProvider>;
    }

    const view = render(<Page reading={false}><p>SNTL-SECRET-VALUE</p><DraftInput /></Page>);
    const root = view.container.querySelector<HTMLElement>('[data-detail-region-root]')!;
    root.getBoundingClientRect = () => ({ height: 500, width: 900, top: 0, bottom: 500, left: 0, right: 900, x: 0, y: 0, toJSON: () => ({}) });
    fireEvent.change(screen.getByLabelText('Region draft'), { target: { value: 'sensitive draft' } });

    view.rerender(<Page reading>{null}</Page>);
    expect(root.style.minBlockSize).toBe('500px');

    view.rerender(<Page reading={false}>{outcomeNode}</Page>);
    expect(root.style.minBlockSize).toBe('');
    expect(document.querySelector('[hidden]')).toBeNull();
    expect(document.body.textContent).not.toContain('SNTL-SECRET-VALUE');
    expect(screen.queryByLabelText('Region draft')).toBeNull();

    // Retrying after a drop must never resurrect the dropped value.
    view.rerender(<Page reading>{null}</Page>);
    expect(document.body.textContent).not.toContain('SNTL-SECRET-VALUE');
    expect(screen.queryByLabelText('Region draft')).toBeNull();
  });

  it('drops held output immediately on identity change even while reading stays true (B3)', () => {
    function Page({ reading, identity, body }: { reading: boolean; identity: number | string; body: ReactNode }) {
      return <I18nProvider>
        <DetailRegions reading={reading} identity={identity} standIn={<p role="status">불러오는 중…</p>}>
          {body}
        </DetailRegions>
      </I18nProvider>;
    }

    const view = render(<Page reading={false} identity={1} body={<><p>SNTL-TARGET-A</p><DraftInput /></>} />);
    const root = view.container.querySelector<HTMLElement>('[data-detail-region-root]')!;
    root.getBoundingClientRect = () => ({ height: 480, width: 900, top: 0, bottom: 480, left: 0, right: 900, x: 0, y: 0, toJSON: () => ({}) });
    fireEvent.change(screen.getByLabelText('Region draft'), { target: { value: 'draft A' } });

    view.rerender(<Page reading identity={1} body={null} />);
    expect(root.style.minBlockSize).toBe('480px');

    // Identity changes while still reading: drops immediately.
    view.rerender(<Page reading identity="1" body={null} />);
    expect(root.style.minBlockSize).toBe('');
    expect(document.body.textContent).not.toContain('SNTL-TARGET-A');
    expect(screen.queryByLabelText('Region draft')).toBeNull();

    // Settling target B mounts fresh.
    view.rerender(<Page reading={false} identity="1" body={<><p>SNTL-TARGET-B</p><DraftInput /></>} />);
    expect(screen.getByLabelText<HTMLInputElement>('Region draft').value).toBe('');
  });

  it.each(['popover', 'menu', 'tooltip'] as const)('closes %s opened from a hidden page region while reading', kind => {
    const surface = (
      <div>
        {kind === 'popover' && <Popover defaultOpen><PopoverTrigger>Open pop</PopoverTrigger><PopoverContent>POPOVER-TEXT</PopoverContent></Popover>}
        {kind === 'menu' && <DropdownMenu defaultOpen><DropdownMenuTrigger>Open menu</DropdownMenuTrigger><DropdownMenuContent><DropdownMenuItem>MENU-TEXT</DropdownMenuItem></DropdownMenuContent></DropdownMenu>}
        {kind === 'tooltip' && <TooltipProvider><Tooltip defaultOpen><TooltipTrigger>Tip trigger</TooltipTrigger><TooltipContent portal>TOOLTIP-TEXT</TooltipContent></Tooltip></TooltipProvider>}
      </div>
    );
    const expected = kind === 'popover' ? 'POPOVER-TEXT' : kind === 'menu' ? 'MENU-TEXT' : 'TOOLTIP-TEXT';
    const view = render(<I18nProvider><DetailRegions reading={false} standIn={<p role="status">불러오는 중…</p>}>{surface}</DetailRegions></I18nProvider>);
    expect(screen.getAllByText(expected).length).toBeGreaterThan(0);

    view.rerender(<I18nProvider><DetailRegions reading standIn={<p role="status">불러오는 중…</p>}>{null}</DetailRegions></I18nProvider>);
    expect(screen.queryByText(expected)).toBeNull();
  });

  it('keeps a consumer dialog opened from a hidden page region open and mounted with typed input', () => {
    function Surface() {
      const [dialogText, setDialogText] = useState('');
      return <Dialog defaultOpen>
        <DialogContent>
          <DialogTitle>Confirm delete</DialogTitle>
          <input aria-label="Dialog reason" value={dialogText} onChange={e => setDialogText(e.target.value)} />
        </DialogContent>
      </Dialog>;
    }

    const view = render(<I18nProvider><DetailRegions reading={false} standIn={<p role="status">불러오는 중…</p>}><Surface /></DetailRegions></I18nProvider>);
    const dialogInput = screen.getByLabelText<HTMLInputElement>('Dialog reason');
    fireEvent.change(dialogInput, { target: { value: 'user typed reason' } });

    view.rerender(<I18nProvider><DetailRegions reading standIn={<p role="status">불러오는 중…</p>}>{null}</DetailRegions></I18nProvider>);

    const keptInput = screen.getByLabelText<HTMLInputElement>('Dialog reason');
    expect(keptInput).toBe(dialogInput);
    expect(keptInput.value).toBe('user typed reason');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});

describe('DetailDrawer rendered from a hidden region (c, B4, B7)', () => {
  it('conceals header text, id, subtitle, actions and body behind a visual-only stand-in while preserving mounted state and emitting one role="status"', () => {
    const onAction = vi.fn();
    function ReadingObserver() {
      return <span data-testid="drawer-reading-flag">{String(useDetailReading())}</span>;
    }
    function SourceDrawer({ fileRef }: { fileRef: string }) {
      return <DetailDrawer
        id="14470000-0000-4000-8000-000000001234"
        title={`SNTL-TITLE-${fileRef}`}
        fullPageHref={`/records/${fileRef}`}
        copyPage={{}}
        subtitle={`SNTL-SUB-${fileRef}`}
        headerActions={<button type="button" onClick={onAction}>SNTL-HEADER-ACT</button>}
        context={<span>SNTL-CTX-{fileRef}</span>}
        footer={<button type="button" onClick={onAction}>SNTL-FOOTER-ACT</button>}
        onClose={() => {}}
        tabs={[{
          id: 'record',
          label: 'SNTL-TAB',
          content: <div>
            <p>SNTL-BODY-{fileRef}</p>
            <button type="button" onClick={onAction}>SNTL-BODY-ACT</button>
            <DraftInput label="Drawer draft" />
            <ReadingObserver />
          </div>,
        }]}
      />;
    }

    function Page({ reading, fileRef = 'alpha.log' }: { reading: boolean; fileRef?: string }) {
      return <I18nProvider><PlatformProvider adapter={testAdapterInstance} registry={testRegistry}><DetailPanelSlotProvider>
        <SlotHost />
        <DetailRegions reading={reading} standIn={<LoadingBlock />}>
          <div>
            <p>SNTL-OUTER-{fileRef}</p>
            <SourceDrawer fileRef={fileRef} />
          </div>
        </DetailRegions>
      </DetailPanelSlotProvider></PlatformProvider></I18nProvider>;
    }

    const view = render(<Page reading={false} />);
    expect(screen.getByText('SNTL-BODY-alpha.log')).toBeInTheDocument();
    expect(screen.getByText('SNTL-HEADER-ACT')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '링크 복사' })).toBeInTheDocument();
    expect(screen.getByTestId('drawer-reading-flag').textContent).toBe('false');
    fireEvent.change(screen.getByLabelText('Drawer draft'), { target: { value: 'drawer note' } });

    // Enclosing region starts reading: portalled docked drawer conceals header + actions + body behind visual-only stand-in.
    view.rerender(<Page reading />);
    expect(screen.getByTestId('drawer-reading-flag').textContent).toBe('true');

    // No sentinel text or attribute exposed anywhere outside hidden/inert/aria-hidden.
    const exposedText = visibleText();
    for (const sntl of ['SNTL-OUTER', 'SNTL-TITLE', 'SNTL-SUB', 'SNTL-HEADER-ACT', 'SNTL-CTX', 'SNTL-FOOTER-ACT', 'SNTL-BODY', '14470000']) {
      expect(exposedText).not.toContain(sntl);
    }
    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('aria-description')).toBeNull();
    expect(dialog.querySelector('a[href*="alpha.log"]')).toBeNull();
    expect(screen.queryByRole('button', { name: 'SNTL-HEADER-ACT' })).toBeNull();
    expect(screen.queryByRole('button', { name: '링크 복사' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'SNTL-BODY-ACT' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'SNTL-FOOTER-ACT' })).toBeNull();
    // Close button stays available.
    expect(screen.getByRole('button', { name: '상세 닫기' })).toBeInTheDocument();

    // B7: strictly one visible role="status" across the whole document (outer region only; drawer stand-in is visual only).
    expect(visibleLoadingStatuses()).toHaveLength(1);
    expect(dialog.querySelector('[data-detail-reading-stand-in]')).toHaveAttribute('aria-hidden', 'true');

    // Reveal restores drawer header, actions, body and preserves mounted draft.
    view.rerender(<Page reading={false} fileRef="beta.log" />);
    expect(screen.getByText('SNTL-BODY-beta.log')).toBeInTheDocument();
    expect(screen.getByText('SNTL-HEADER-ACT')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '링크 복사' })).toBeInTheDocument();
    expect(screen.getByLabelText<HTMLInputElement>('Drawer draft').value).toBe('drawer note');
    expect(screen.getByTestId('drawer-reading-flag').textContent).toBe('false');
  });

  it('keeps strictly one role="status" even when a nested DetailDrawer also has regions.reading=true (B7)', () => {
    let beginInnerRead: () => void;
    function NestedDrawer() {
      const [reading, setReading] = useState(false);
      beginInnerRead = () => setReading(true);
      return <DetailDrawer
        id="ITEM-99"
        title="Nested drawer"
        onClose={() => {}}
        tabs={[{
          id: 'main',
          label: 'Main',
          regions: { body: reading ? <LoadingBlock /> : <p>SNTL-INNER</p>, reading },
        }]}
      />;
    }
    function Page({ reading }: { reading: boolean }) {
      return <I18nProvider><DetailPanelSlotProvider>
        <SlotHost />
        <DetailRegions reading={reading} standIn={<LoadingBlock />}><NestedDrawer /></DetailRegions>
      </DetailPanelSlotProvider></I18nProvider>;
    }

    const view = render(<Page reading={false} />);
    expect(screen.getByText('SNTL-INNER')).toBeInTheDocument();
    act(() => beginInnerRead());
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(visibleText()).not.toContain('SNTL-INNER');

    view.rerender(<Page reading />);
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(visibleText()).not.toContain('ITEM-99');
    expect(visibleText()).not.toContain('Nested drawer');
    expect(visibleText()).not.toContain('SNTL-INNER');
  });

  it('restores a concealed DetailDrawer scroll position on reveal and unmounts cleanly on region drop', () => {
    function Page({ reading, show }: { reading: boolean; show: boolean }) {
      return <I18nProvider><DetailPanelSlotProvider>
        <SlotHost />
        <DetailRegions reading={reading} terminal={!show} standIn={<LoadingBlock />}>
          {show ? <div>
            <p>SNTL-PAGE</p>
            <DetailDrawer
              id="DR-55"
              title="Scrolled drawer"
              onClose={() => {}}
              tabs={[{
                id: 'main',
                label: 'Main',
                content: <div data-drawer-inner style={{ overflowY: 'auto' }}><p>SNTL-DRAWER-BODY</p></div>,
              }]}
            />
          </div> : <p role="alert">Denied</p>}
        </DetailRegions>
      </DetailPanelSlotProvider></I18nProvider>;
    }

    const view = render(<Page reading={false} show />);
    const inner = document.querySelector<HTMLElement>('[data-drawer-inner]')!;
    setRooms({ 'data-drawer-inner': 600 });
    scrollTo(inner, 350);

    view.rerender(<Page reading show />);
    setRooms({ 'data-drawer-inner': 0 });
    expect(inner.scrollTop).toBe(0);

    setRooms({ 'data-drawer-inner': 600 });
    view.rerender(<Page reading={false} show />);
    expect(inner.scrollTop).toBe(350);

    // Drop on denial: drawer unmounts and no previous value remains anywhere.
    view.rerender(<Page reading={false} show={false} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.body.textContent).not.toContain('SNTL-DRAWER-BODY');
    expect(document.body.textContent).not.toContain('DR-55');
  });

  it('does not keep an open dialog during a legacy page or drawer reading pass', () => {
    function Legacy({ reading, drawer }: { reading: boolean; drawer: boolean }) {
      const regions = { reading, body: reading ? <LoadingBlock /> : <Dialog defaultOpen>
        <DialogContent><DialogTitle>Legacy dialog</DialogTitle></DialogContent>
      </Dialog> };
      return <I18nProvider><DetailPanelSlotProvider><SlotHost />
        {drawer ? <DetailDrawer onClose={() => {}} tabs={[{ id: 'body', label: 'Body', regions }]} />
          : <DetailRegions regions={regions} />}
      </DetailPanelSlotProvider></I18nProvider>;
    }
    for (const drawer of [false, true]) {
      const view = render(<Legacy reading={false} drawer={drawer} />);
      expect(screen.getByRole('dialog', { name: 'Legacy dialog' })).toBeInTheDocument();
      view.rerender(<Legacy reading drawer={drawer} />);
      expect(screen.queryByRole('dialog', { name: 'Legacy dialog' })).toBeNull();
      view.unmount();
    }
  });

  it('does not add document scroll history to an ordinary drawer', () => {
    const documentListener = vi.spyOn(document, 'addEventListener');
    render(<I18nProvider><DetailPanelSlotProvider><SlotHost />
      <DetailDrawer onClose={() => {}} tabs={[{ id: 'body', label: 'Body', regions: { body: 'Content' } }]} />
    </DetailPanelSlotProvider></I18nProvider>);
    expect(documentListener.mock.calls.map(([type]) => type)).not.toContain('scroll');
  });

  it.each(['hard hide', 'pause'])('keeps only the drawer header draft modal during a soft hold, then closes it on %s', mode => {
    function HeaderAction() {
      const reading = useDetailReading();
      return <Dialog defaultOpen>
        <DialogContent>
          <DialogTitle>Header draft</DialogTitle>
          {!reading && <p>Current answer summary</p>}
          <DraftInput label="Header note" />
          <Popover>
            <PopoverTrigger>Draft options</PopoverTrigger>
            <PopoverContent onOpenAutoFocus={event => event.preventDefault()}>Live draft transient</PopoverContent>
          </Popover>
        </DialogContent>
      </Dialog>;
    }
    function Scene({ reading, hardHide = false, paused = false }: { reading: boolean; hardHide?: boolean; paused?: boolean }) {
      return <I18nProvider><DetailPanelSlotProvider>
        <SlotHost />
        <TransientOverlayScope active={!hardHide}>
          <SurfacePauseScope paused={paused}>
            <DetailRegions reading={reading}>
              <DetailDrawer title="Current answer title" headerActions={<HeaderAction />} tabs={[]} onClose={() => {}} />
            </DetailRegions>
          </SurfacePauseScope>
        </TransientOverlayScope>
      </DetailPanelSlotProvider></I18nProvider>;
    }
    const view = render(<Scene reading={false} />);
    const draft = screen.getByLabelText<HTMLInputElement>('Header note');
    fireEvent.change(draft, { target: { value: 'user typed note' } });
    expect(screen.getByText('Current answer summary')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Draft options' }));
    expect(screen.getByText('Live draft transient')).toBeInTheDocument();

    view.rerender(<Scene reading />);
    expect(screen.getByLabelText('Header note')).toBe(draft);
    expect(draft.value).toBe('user typed note');
    expect(screen.queryByText('Current answer summary')).toBeNull();
    expect(screen.queryByText('Live draft transient')).toBeNull();

    view.rerender(<Scene reading hardHide={mode === 'hard hide'} paused={mode === 'pause'} />);
    expect(screen.queryByLabelText('Header note')).toBeNull();
  });

  it.each(['tooltip', 'focus-tooltip'] as const)('closes opted-in %s when the drawer pauses and detaches', kind => {
    function Scene({ paused }: { paused: boolean }) {
      return <I18nProvider><DetailPanelSlotProvider><SlotHost />
        <SurfacePauseScope paused={paused}>
          <DetailRegions>
            <DetailDrawer title="Drawer" onClose={() => {}} tabs={[]} headerActions={
              kind === 'tooltip'
                ? <TooltipProvider><Tooltip defaultOpen><TooltipTrigger>Action</TooltipTrigger><TooltipContent portal>Drawer tip</TooltipContent></Tooltip></TooltipProvider>
                : <FocusTooltip label="Drawer tip"><button type="button">Action</button></FocusTooltip>
            } />
          </DetailRegions>
        </SurfacePauseScope>
      </DetailPanelSlotProvider></I18nProvider>;
    }
    const view = render(<Scene paused={false} />);
    const trigger = screen.getByRole('button', { name: 'Action' });
    if (kind === 'focus-tooltip') {
      fireEvent.keyDown(document.body, { key: 'Tab' });
      act(() => trigger.focus());
    }
    expect(screen.getByRole('tooltip')).toHaveTextContent('Drawer tip');
    view.rerender(<Scene paused />);
    expect(screen.queryByRole('tooltip', { hidden: true })).toBeNull();
  });

  it('does not remount draft-owning navigation when the concealed tab measures zero width', () => {
    const observers = new Map<Element, ResizeObserverCallback>();
    vi.stubGlobal('ResizeObserver', class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(element: Element) { observers.set(element, this.callback); }
      disconnect() {}
    });
    function Scene({ reading }: { reading: boolean }) {
      return <I18nProvider><DetailPanelSlotProvider><SlotHost />
        <DetailRegions reading={reading}>
          <DetailDrawer title="Tabbed drawer" onClose={() => {}} tabs={[
            { id: 'answer', label: 'Answer', regions: {
              body: 'Content',
              navigation: () => <Dialog defaultOpen><DialogContent>
                <DialogTitle>Navigation dialog</DialogTitle><DraftInput label="Navigation draft" />
              </DialogContent></Dialog>,
            } },
            { id: 'other', label: 'Other', content: 'Other content' },
          ]} />
        </DetailRegions>
      </DetailPanelSlotProvider></I18nProvider>;
    }
    const view = render(<Scene reading={false} />);
    const draft = screen.getByLabelText<HTMLInputElement>('Navigation draft');
    fireEvent.change(draft, { target: { value: 'navigation note' } });
    const navigation = document.querySelector('[data-detail-navigation]')!;
    const resize = observers.get(navigation)!;
    view.rerender(<Scene reading />);
    act(() => resize([{ target: navigation, contentRect: { width: 0 } as DOMRectReadOnly } as ResizeObserverEntry], {} as ResizeObserver));
    expect(screen.getByLabelText('Navigation draft')).toBe(draft);
    expect(draft.value).toBe('navigation note');
  });

  it('does not claim focus on concealed drawer arrival or return it on concealed removal', () => {
    let openDrawer: () => void;
    let hideDrawer: () => void;
    const returnFocus = vi.fn(() => true);
    function DrawerArrival() {
      const [open, setOpen] = useState(false);
      openDrawer = () => setOpen(true);
      hideDrawer = () => setOpen(false);
      return open ? <DetailDrawer onClose={() => {}} returnFocus={returnFocus} tabs={[]} /> : null;
    }
    function Scene({ reading }: { reading: boolean }) {
      return <I18nProvider><DetailPanelSlotProvider>
        <SlotHost />
        <button>Visible destination</button>
        <DetailRegions reading={reading}><DrawerArrival /></DetailRegions>
      </DetailPanelSlotProvider></I18nProvider>;
    }
    const view = render(<Scene reading={false} />);
    const destination = screen.getByRole('button', { name: 'Visible destination' });
    destination.focus();
    view.rerender(<Scene reading />);
    act(() => openDrawer());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(destination).toHaveFocus();

    act(() => hideDrawer());
    expect(destination).toHaveFocus();
    view.rerender(<Scene reading={false} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(destination).toHaveFocus();
    act(() => openDrawer());
    expect(screen.getByRole('dialog')).toBeVisible();
    destination.focus();
    view.rerender(<Scene reading />);
    act(() => hideDrawer());
    expect(destination).toHaveFocus();
    expect(returnFocus).not.toHaveBeenCalled();
  });

  it('owns one accessible loading status for arbitrary visual stand-ins', () => {
    const renderStandIn = (standIn: ReactNode) => <I18nProvider><DetailRegions reading standIn={standIn}>{null}</DetailRegions></I18nProvider>;
    const view = render(renderStandIn(<div>Visual placeholder</div>));
    expect(screen.getAllByRole('status')).toHaveLength(1);
    view.rerender(renderStandIn(<><LoadingBlock /><div role="status">Extra status</div></>));
    expect(screen.getAllByRole('status')).toHaveLength(1);
  });

  it('uses the panel skeleton appearance for the default stand-in and preserves a supplied stand-in', () => {
    const scene = (standIn?: ReactNode) => <I18nProvider><DetailRegions reading standIn={standIn}>Answer</DetailRegions></I18nProvider>;
    const view = render(scene());
    const firstBar = view.container.querySelector('[data-detail-reading-stand-in] [aria-hidden="true"] > div');
    expect(firstBar).toHaveClass('bg-border-row');
    expect(firstBar?.parentElement).toHaveAttribute('data-detail-default-stand-in');
    expect(firstBar?.parentElement).toHaveClass('brightness-(--stand-in-brightness)');
    view.rerender(scene(<LoadingBlock rows={1} />));
    expect(view.container.querySelector('[data-detail-default-stand-in]')).toBeNull();
    expect(view.container.querySelector('[data-detail-reading-stand-in] [aria-busy="true"] > div')).toHaveClass('bg-surface-blocked');
    expect(screen.getAllByRole('status')).toHaveLength(1);
  });

  it.each(['descendant', 'sibling', 'external'] as const)(
    'announces once outside the inert PlatformPage body for the expanded %s surface', occupant => {
      let arrive: () => void;
      let toggle: () => void;
      function ExternalSurface() {
        const { setSurfaceVisible, toggle: toggleSlot } = useDetailPanelSlotHost();
        toggle = toggleSlot;
        useLayoutEffect(() => {
          if (occupant !== 'external') return;
          setSurfaceVisible(true);
          return () => setSurfaceVisible(false);
        }, [setSurfaceVisible]);
        return occupant === 'external' && <DraftInput label="Visible draft" />;
      }
      function Arrival() {
        const [open, setOpen] = useState(false);
        arrive = () => setOpen(true);
        return open && <DetailDrawer title="Concealed arrival" onClose={() => {}} tabs={[]} />;
      }
      function Scene({ reading, terminal = false }: { reading: boolean; terminal?: boolean }) {
        const draft = <DetailDrawer title="Visible drawer" onClose={() => {}}
          tabs={[{ id: 'draft', label: 'Draft', content: <DraftInput label="Visible draft" /> }]} />;
        return <I18nProvider><PlatformProvider adapter={testAdapterInstance} registry={testRegistry}><DetailPanelSlotProvider>
          <SlotHost />
          <ExternalSurface />
          {occupant === 'sibling' && draft}
          <PlatformPage title="Page"><DetailRegions reading={reading} terminal={terminal}>
            <Arrival />
            {occupant === 'descendant' && draft}
          </DetailRegions></PlatformPage>
        </DetailPanelSlotProvider></PlatformProvider></I18nProvider>;
      }
      const view = render(<Scene reading={false} />);
      const draft = screen.getByLabelText<HTMLInputElement>('Visible draft');
      fireEvent.change(draft, { target: { value: 'Retained text' } });
      draft.focus();
      act(() => toggle());
      expect(view.container.querySelector('[data-platform-page-body]')).toHaveAttribute('inert');
      view.rerender(<Scene reading />);
      act(() => arrive());
      expect(screen.queryByRole('dialog', { name: 'Concealed arrival' })).toBeNull();
      expect(visibleLoadingStatuses()).toHaveLength(1);
      expect(visibleLoadingStatuses()[0]?.closest('[data-page-held-status]')).not.toBeNull();
      if (occupant !== 'descendant') expect(draft).toHaveFocus();
      expect(draft).toHaveValue('Retained text');
      if (occupant === 'external') expect(screen.queryByRole('dialog')).toBeNull();

      act(() => toggle());
      expect(view.container.querySelector('[data-platform-page-body]')).not.toHaveAttribute('inert');
      expect(visibleLoadingStatuses()).toHaveLength(1);
      expect(visibleLoadingStatuses()[0]?.closest('[data-platform-page-body]')).not.toBeNull();
      view.rerender(<Scene reading terminal />);
      expect(visibleLoadingStatuses()).toHaveLength(0);
    },
  );

  it('discards the same renderer’s state and stops following old scroll on a terminal outcome', () => {
    function Answer({ outcome }: { outcome: boolean }) {
      return <><DraftInput /><p>{outcome ? 'Unavailable' : 'Previous answer'}</p></>;
    }
    function Scene({ reading = false, terminal = false }: { reading?: boolean; terminal?: boolean }) {
      return <I18nProvider><div data-terminal-scroll style={{ overflowY: 'auto' }}>
        <DetailRegions reading={reading} terminal={terminal}><Answer outcome={terminal} /></DetailRegions>
      </div></I18nProvider>;
    }
    const view = render(<Scene />);
    const scroller = view.container.querySelector<HTMLElement>('[data-terminal-scroll]')!;
    const draft = screen.getByLabelText<HTMLInputElement>('Region draft');
    setRooms({ 'data-terminal-scroll': 700 });
    scrollTo(scroller, 400);
    fireEvent.change(draft, { target: { value: 'discarded input from old renderer' } });

    view.rerender(<Scene reading />);
    setRooms({ 'data-terminal-scroll': 0 });
    view.rerender(<Scene terminal />);
    setRooms({ 'data-terminal-scroll': 700 });
    act(() => vi.advanceTimersByTime(64));
    expect(scroller.scrollTop).toBe(0);
    expect(screen.getByText('Unavailable')).toBeInTheDocument();
    const outcomeInput = screen.getByLabelText<HTMLInputElement>('Region draft');
    expect(outcomeInput).not.toBe(draft);
    expect(outcomeInput.value).toBe('');
    view.rerender(<Scene reading />);
    expect(screen.queryByText('Unavailable')).toBeNull();
  });

  it.each(['page first', 'drawer first'] as const)(
    'pauses a structured drawer’s active main and properties restores and resumes one writer (%s)', release => {
      const beforeFocus = vi.fn();
      const begun = vi.spyOn(visibleArea, 'startScrollFollow');
      let readDrawer: (reading: boolean) => void;
      function Body() {
        const reading = useDetailReading();
        useLayoutEffect(() => {
          if (reading) return;
          const field = document.querySelector<HTMLInputElement>('[data-structured-focus]')!;
          const main = field.closest('[data-detail-main-scroll]');
          const properties = main?.querySelector('[data-structured-properties]');
          beforeFocus(main?.scrollTop, properties?.scrollTop);
          field.focus({ preventScroll: true });
        }, [reading]);
        return <input data-structured-focus />;
      }
      function Drawer() {
        const [reading, setReading] = useState(false);
        readDrawer = setReading;
        return <DetailDrawer title="Structured" onClose={() => {}} tabs={[{
          id: 'main', label: 'Content', regions: {
            reading, body: reading ? <LoadingBlock /> : <Body />, properties: reading ? <LoadingBlock /> : <p>Properties</p>,
          },
        }]} />;
      }
      const scene = (reading: boolean) => <I18nProvider><DetailPanelSlotProvider>
        <SlotHost />
        <DetailRegions reading={reading}><Drawer /></DetailRegions>
      </DetailPanelSlotProvider></I18nProvider>;
      const view = render(scene(false));
      const main = view.container.querySelector<HTMLElement>('[data-detail-main-scroll]')!;
      const properties = main.querySelector<HTMLElement>('[data-detail-region="properties"]')!;
      properties.setAttribute('data-structured-properties', '');
      const mainWrites = recordWrites(main);
      const propertyWrites = recordWrites(properties);
      setRooms({ 'data-detail-main-scroll': 700, 'data-structured-properties': 700 });
      scrollTo(main, 400);
      scrollTo(properties, 260);
      act(() => readDrawer(true));
      setRooms({ 'data-detail-main-scroll': 30, 'data-structured-properties': 20 });
      act(() => readDrawer(false)); // Both followers are now live, clamped short of their targets.
      expect(main.scrollTop).toBe(30);
      expect(properties.scrollTop).toBe(20);
      view.rerender(scene(true));
      act(() => readDrawer(true));
      setRooms({ 'data-detail-main-scroll': 700, 'data-structured-properties': 700 });
      mainWrites.mockClear();
      propertyWrites.mockClear();
      beforeFocus.mockClear();
      act(() => vi.advanceTimersByTime(1500));
      expect(mainWrites).not.toHaveBeenCalled();
      expect(propertyWrites).not.toHaveBeenCalled();
      if (release === 'page first') {
        view.rerender(scene(false));
        expect(beforeFocus).not.toHaveBeenCalled();
        act(() => readDrawer(false));
      } else {
        act(() => readDrawer(false));
        expect(beforeFocus).not.toHaveBeenCalled();
        view.rerender(scene(false));
      }
      expect(beforeFocus).toHaveBeenCalledExactlyOnceWith(400, 260);
      expect(mainWrites).toHaveBeenCalledExactlyOnceWith({ requested: 400, hidden: false });
      expect(propertyWrites).toHaveBeenCalledExactlyOnceWith({ requested: 260, hidden: false });
      expect(begun.mock.calls.filter(([port]) => port === main || port === properties)).toHaveLength(2);
    },
  );

  it('waits until reveal to restore a legacy properties read nested in a held page', () => {
    let setInnerReading: (value: boolean) => void;
    const seenOnReveal = vi.fn();
    function Properties() {
      const reading = useDetailReading();
      useLayoutEffect(() => {
        if (reading) return;
        const properties = document.querySelector<HTMLElement>('[data-detail-region="properties"]')!;
        seenOnReveal(properties.scrollTop);
      }, [reading]);
      return <p>Properties answer</p>;
    }
    function Inner() {
      const [reading, setReading] = useState(false);
      setInnerReading = setReading;
      return <DetailRegions regions={{
        reading, body: 'Body', properties: reading ? <LoadingBlock /> : <Properties />,
      }} />;
    }
    function Scene({ reading }: { reading: boolean }) {
      return <I18nProvider><DetailRegions reading={reading}><Inner /></DetailRegions></I18nProvider>;
    }

    const view = render(<Scene reading={false} />);
    const properties = view.container.querySelector<HTMLElement>('[data-detail-region="properties"]')!;
    setRooms({ 'data-detail-region': 700 });
    scrollTo(properties, 260);
    act(() => setInnerReading(true));
    view.rerender(<Scene reading />);
    setRooms({ 'data-detail-region': 700 });
    act(() => setInnerReading(false));
    act(() => vi.advanceTimersByTime(1500));
    expect(properties.scrollTop).toBe(0);
    seenOnReveal.mockClear();

    view.rerender(<Scene reading={false} />);
    expect(seenOnReveal).toHaveBeenCalledExactlyOnceWith(260);
    expect(properties.scrollTop).toBe(260);
  });

  it('restores a nested read that settles inside a held parent before its child moves focus in a layout effect', () => {
    let setInnerReading: (value: boolean) => void;
    const placeWhenFocusMoved = vi.fn();
    function FocusOnReveal() {
      const reading = useDetailReading();
      useLayoutEffect(() => {
        if (reading) return;
        const field = document.querySelector<HTMLInputElement>('[data-inner-focus]')!;
        const scroller = field.closest<HTMLElement>('[data-deep-scroll]')!;
        placeWhenFocusMoved(scroller.scrollTop);
        field.focus();
      }, [reading]);
      return <input data-inner-focus />;
    }
    function Inner() {
      const [reading, setReading] = useState(false);
      setInnerReading = setReading;
      return <DetailRegions reading={reading}>
        <div data-deep-scroll style={{ overflowY: 'auto' }}><FocusOnReveal /></div>
      </DetailRegions>;
    }
    function Scene({ reading }: { reading: boolean }) {
      return <I18nProvider><DetailRegions reading={reading}><Inner /></DetailRegions></I18nProvider>;
    }

    const view = render(<Scene reading={false} />);
    const scroller = view.container.querySelector<HTMLElement>('[data-deep-scroll]')!;
    setRooms({ 'data-deep-scroll': 700 });
    scrollTo(scroller, 400);
    act(() => setInnerReading(true));
    view.rerender(<Scene reading />);
    setRooms({ 'data-deep-scroll': 700 });
    expect(scroller.scrollTop).toBe(0);

    act(() => setInnerReading(false));
    expect(scroller.scrollTop).toBe(0);
    placeWhenFocusMoved.mockClear();
    view.rerender(<Scene reading={false} />);
    expect(placeWhenFocusMoved).toHaveBeenCalledExactlyOnceWith(400);
    expect(scroller.scrollTop).toBe(400);
    expect(scroller.querySelector('input')).toHaveFocus();
  });
});
