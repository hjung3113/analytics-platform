import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, PlatformLink, createRegistry, usePlatform } from '@ap/kernel';
import { DataTrustIndicator } from '../../state/DataTrustIndicator';
import { PlatformPageTitleLead } from '../pageHost';
import { PlatformPage } from '../PlatformPage';
import { noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { groupId, spaceId, type PlatformAdapter, type Trust } from '@ap/contracts';
import { itemAt } from '../../itemAt';

const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: true, context: noContext, pageType: 'overview', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
});

function adapter(): PlatformAdapter {
  const session = testSession(['platform:view']);
  return testAdapter({ session: () => session, validateScope: async () => ({ status: 'valid', grantedRooms: [] }) });
}

const trust: Trust = {
  updatedAt: '2026-10-02T09:00:00+09:00', dataThrough: '2026-10-02T08:00:00+09:00', coverage: 0.987, provisional: true, source: 'mart',
};

/** jsdom has no layout width. Drive the header's own ResizeObserver with a width the test owns. */
function headerWidths() {
  let width = 1200;
  let notify: (() => void) | undefined;
  vi.stubGlobal('ResizeObserver', class {
    callback: () => void;
    constructor(callback: () => void) { this.callback = callback; }
    observe(element: Element) {
      // Tooltip positioning also observes elements when keyboard focus opens it.
      if (element.querySelector('header')) notify = this.callback;
    }
    disconnect() {}
  });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({
    width, height: 50, x: 0, y: 0, top: 0, left: 0, right: width, bottom: 50, toJSON() { return {}; },
  }));
  return {
    set(next: number) {
      width = next;
      act(() => notify?.());
    },
  };
}

function page(onSecondary: () => void, pageTrust: Trust = trust) {
  return <I18nProvider><PlatformProvider adapter={adapter()} registry={registry}>
    <PlatformPage
      title="아주 긴 생산성 개요 제목"
      description="폭을 먼저 양보하는 설명"
      dataTrustSummary={<DataTrustIndicator trust={pageTrust} assessments={[]} />}
      secondaryActions={<button type="button" onClick={onSecondary}>보조 동작</button>}
      primaryAction={<button type="button">주 동작</button>}
    ><p>page body</p></PlatformPage>
  </PlatformProvider></I18nProvider>;
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('page header yield order (#303)', () => {
  it('reopens a Trust badge only when a shorter primary action frees enough space at the same header width (#4036)', async () => {
    const width = 650;
    const widths = headerWidths();
    widths.set(width);
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    const pageAdapter = adapter();
    const summary = <DataTrustIndicator trust={{ ...trust, sourceLogicVersions: ['v1', 'v2'] }}
      assessments={[{ kind: 'coverage', state: 'confirmed', statusSource: 'svc', observedAt: '2026-10-02T09:00:00+09:00' }]} />;
    const actions = { '긴 주 동작': 300, '주 동작': 200, '동작': 150 };
    function viewWith(action: keyof typeof actions) {
      return <I18nProvider><PlatformProvider adapter={pageAdapter} registry={registry}>
        <PlatformPage title="아주 긴 생산성 개요 제목" description="폭을 먼저 양보하는 설명"
          dataTrustSummary={summary} primaryAction={<button type="button">{action}</button>}><p>page body</p></PlatformPage>
      </PlatformProvider></I18nProvider>;
    }
    const view = render(viewWith('긴 주 동작'));
    await screen.findByText('page body');
    const header = view.container.querySelector('header')!;
    const rightGroup = header.lastElementChild!;
    const button = screen.getByRole('button', { name: '데이터 신뢰 · 일부 데이터 빠짐 · 잠정 · 로직 버전 혼재' });
    const mixedLabel = () => within(button).queryByText('로직 버전 혼재');
    const trustWidth = () => 50 + (within(button).queryByText('일부 데이터 빠짐') ? 80 : 0) + (mixedLabel() ? 120 : 0);
    const actionWidth = () => actions[rightGroup.lastElementChild!.textContent as keyof typeof actions];
    button.getBoundingClientRect = () => new DOMRect(0, 0, trustWidth(), 32);
    rightGroup.getBoundingClientRect = () => new DOMRect(0, 0, trustWidth() + actionWidth() + 8, 32);
    const requiredWidths: number[] = [];
    Object.defineProperties(header, {
      clientWidth: { get: () => header.getBoundingClientRect().width },
      scrollWidth: { get: () => {
        const required = 262 + rightGroup.getBoundingClientRect().width;
        requiredWidths.push(required);
        return Math.max(required, header.clientWidth);
      } },
    });

    widths.set(width);
    expect(mixedLabel()).toBeNull();

    requiredWidths.length = 0;
    view.rerender(viewWith('주 동작'));
    for (const next of [width, width + 1, width - 1, width]) widths.set(next);
    // An open badge would need 640px. It never opens while there is less than 32px of slack.
    expect(mixedLabel()).toBeNull();
    expect(new Set(requiredWidths)).toEqual(new Set([520]));

    view.rerender(viewWith('동작'));
    widths.set(width);
    expect(mixedLabel()).toBeVisible();
    expect(within(button).queryByText('일부 데이터 빠짐')).toBeNull();
    expect(within(button).getByText('잠정')).toBeVisible();
  });

  it.each(['grid', 'grid inside display: contents'] as const)('keeps a folded Trust label settled at a fixed header width with %s (#4036)', async layout => {
    const width = 650;
    const widths = headerWidths();
    widths.set(width);
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    const grid = <div style={{ display: 'grid', width: 'max-content', gridTemplateColumns: '1fr 1fr', justifyItems: 'start' }}>
      <DataTrustIndicator trust={{ ...trust, provisional: false }}
        assessments={[{ kind: 'coverage', state: 'confirmed', statusSource: 'svc', observedAt: '2026-10-02T09:00:00+09:00' }]} />
      <span>mart</span>
    </div>;
    const summary = layout === 'grid' ? grid : <div style={{ display: 'contents' }}>{grid}</div>;
    const view = render(<I18nProvider><PlatformProvider adapter={adapter()} registry={registry}>
      <PlatformPage title="아주 긴 생산성 개요 제목" description="폭을 먼저 양보하는 설명"
        dataTrustSummary={summary} primaryAction={<button type="button">주 동작</button>}><p>page body</p></PlatformPage>
    </PlatformProvider></I18nProvider>);
    await screen.findByText('page body');
    const header = view.container.querySelector('header')!;
    const rightGroup = header.lastElementChild!;
    const gridElement = screen.getByText('mart').parentElement!;
    const button = screen.getByRole('button', { name: '데이터 신뢰 · 일부 데이터 빠짐' });
    const warningLabel = () => within(button).queryByText('일부 데이터 빠짐');
    const buttonWidth = () => warningLabel() ? 110 : 28;
    const sourceWidth = 36;
    const otherRightWidth = 223;
    const leftAndBandWidth = 228;
    button.getBoundingClientRect = () => new DOMRect(0, 0, buttonWidth(), 32);
    gridElement.getBoundingClientRect = () => new DOMRect(0, 0, 2 * Math.max(buttonWidth(), sourceWidth), 32);
    if (layout !== 'grid') gridElement.parentElement!.getBoundingClientRect = () => new DOMRect();
    rightGroup.getBoundingClientRect = () => new DOMRect(0, 0, gridElement.getBoundingClientRect().width + otherRightWidth, 32);
    Object.defineProperties(header, {
      clientWidth: { value: width },
      scrollWidth: { get: () => Math.max(width, leftAndBandWidth + rightGroup.getBoundingClientRect().width) },
    });

    expect(warningLabel()).toBeVisible();
    widths.set(width);
    expect(warningLabel()).toBeNull();
    widths.set(width);
    expect(warningLabel()).toBeNull();
    expect(button).toBeVisible();
  });

  it('hides the breadcrumb when only its separators fit (#4036)', async () => {
    const widths = headerWidths();
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    const view = render(page(vi.fn()));
    await screen.findByText('page body');
    const breadcrumb = view.container.querySelector('header nav')!;
    breadcrumb.getClientRects = () => [new DOMRect(0, 0, 18, 12)] as unknown as DOMRectList;
    Object.defineProperties(breadcrumb, { clientWidth: { value: 18 }, scrollWidth: { value: 18 } });
    const labels = breadcrumb.querySelectorAll<HTMLElement>('.truncate');
    let labelWidth = 30;
    for (const label of labels) {
      label.style.fontSize = '12px';
      Object.defineProperties(label, { clientWidth: { get: () => labelWidth }, scrollWidth: { value: 48 } });
    }
    widths.set(1200);
    expect(breadcrumb).toBeVisible();
    labelWidth = 2;
    widths.set(1200);
    expect(breadcrumb).not.toBeVisible();

    labelWidth = 48;
    widths.set(1280);
    expect(breadcrumb).toBeVisible();
    const chevrons = breadcrumb.querySelectorAll('svg');
    expect(chevrons.length).toBeGreaterThan(0);
    for (const label of labels) expect(label).toBeVisible();
    for (const chevron of chevrons) expect(chevron).toBeVisible();
  });

  it.each([
    { readable: false, pathWidth: 25, titleWidth: 145 },
    { readable: true, pathWidth: 77, titleWidth: 153 },
  ])('returns unused breadcrumb width to the title with a readable crumb = $readable (#4036)', async ({ readable, pathWidth, titleWidth }) => {
    const widths = headerWidths();
    const createRange = document.createRange.bind(document);
    vi.spyOn(document, 'createRange').mockImplementation(() => Object.assign(createRange(), {
      getBoundingClientRect: () => new DOMRect(0, 0, 170, 24),
    }));
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    const view = render(page(vi.fn()));
    await screen.findByText('page body');
    const breadcrumb = view.container.querySelector<HTMLElement>('header nav')!;
    const title = screen.getByRole('heading', { level: 1 });
    const titleFloor = 112;
    title.parentElement!.style.columnGap = '8px';
    title.getBoundingClientRect = () => new DOMRect(0, 0, titleFloor, 24);
    const labels = [...breadcrumb.querySelectorAll<HTMLElement>('[data-breadcrumb-label]')];
    const retained = readable ? labels.at(-1) : undefined;
    const compactPathWidth = 36;
    const pathRect = () => new DOMRect(0, 0, labels.some(label => label.style.display === 'none') ? compactPathWidth : pathWidth, 12);
    breadcrumb.getClientRects = () => [pathRect()] as unknown as DOMRectList;
    breadcrumb.getBoundingClientRect = pathRect;
    Object.defineProperties(breadcrumb, { clientWidth: { value: pathWidth }, scrollWidth: { value: pathWidth } });
    for (const label of labels) {
      const width = label === retained ? 24 : 2;
      label.style.fontSize = '12px';
      label.getBoundingClientRect = () => new DOMRect(0, 0, width, 12);
      Object.defineProperties(label, { clientWidth: { value: width }, scrollWidth: { value: 48 } });
    }

    widths.set(900);
    if (retained) {
      expect(retained).toBeVisible();
      expect(retained).toHaveStyle({ inlineSize: '24px' });
      expect(labels[0]).not.toBeVisible();
    } else {
      expect(breadcrumb).not.toBeVisible();
      expect(breadcrumb).toHaveStyle({ position: 'absolute' });
    }
    expect(title).toHaveStyle({ maxWidth: `${titleWidth}px` });
    widths.set(900);
    expect(title).toHaveStyle({ maxWidth: `${titleWidth}px` });
  });

  it.each([false, true])('keeps description focus when collapsed changes from %s without opening its tooltip', async collapsed => {
    const user = userEvent.setup();
    const widths = headerWidths();
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    render(page(vi.fn()));
    await screen.findByText('page body');
    if (collapsed) widths.set(999);
    const description = collapsed
      ? screen.getByRole('button', { name: '폭을 먼저 양보하는 설명' })
      : screen.getByText('폭을 먼저 양보하는 설명');
    for (let i = 0; i < 10 && document.activeElement !== description; i++) await user.tab();
    expect(description).toHaveFocus();

    widths.set(collapsed ? 1032 : 999);

    const replacement = collapsed
      ? screen.getByText('폭을 먼저 양보하는 설명')
      : screen.getByRole('button', { name: '폭을 먼저 양보하는 설명' });
    expect(replacement).toHaveFocus();
    expect(screen.queryByRole('tooltip')).toBeNull();
    // A later keyboard visit still opens the ordinary description tooltip.
    await user.tab();
    await user.tab({ shift: true });
    expect(replacement).toHaveFocus();
    expect(await screen.findByRole('tooltip')).toHaveTextContent('폭을 먼저 양보하는 설명');
  });

  // A long description must wrap inside the viewport and sit above the query bar row (#3764 UX-06): the tooltip goes to document.body with the
  // same width bound as InfoTip, so neither the header row's stacking nor a one-line run past the screen edge can hide it.
  it.each([false, true])('opens the description tooltip outside the page with a bounded, wrapping width (collapsed %s)', async collapsed => {
    const user = userEvent.setup();
    const widths = headerWidths();
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    const view = render(page(vi.fn()));
    await screen.findByText('page body');
    if (collapsed) widths.set(999);
    const description = collapsed
      ? screen.getByRole('button', { name: '폭을 먼저 양보하는 설명' })
      : screen.getByText('폭을 먼저 양보하는 설명');
    for (let i = 0; i < 10 && document.activeElement !== description; i++) await user.tab();
    expect(description).toHaveFocus();
    const tooltip = await screen.findByRole('tooltip');
    const content = tooltip.closest<HTMLElement>('[data-side]')!;
    expect(view.container.contains(content)).toBe(false);
    // A long token without spaces (an equipment ID) wraps inside the bound instead of being clipped by the content's overflow.
    expect(content).toHaveClass('max-w-72', 'wrap-anywhere');
  });

  it('preserves focus on another control through both description transitions', async () => {
    const user = userEvent.setup();
    const widths = headerWidths();
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    render(page(vi.fn()));
    await screen.findByText('page body');
    const primary = screen.getByRole('button', { name: '주 동작' });
    for (let i = 0; i < 10 && document.activeElement !== primary; i++) await user.tab();
    expect(primary).toHaveFocus();
    widths.set(999);
    expect(primary).toHaveFocus();
    widths.set(1032);
    expect(primary).toHaveFocus();
  });

  it.each([
    { name: 'partly hidden on the right', scrollWidth: 404, scrollLeft: 0, actionLeft: 526, expectedScrollLeft: 96 },
    { name: 'not overflowing', scrollWidth: 292, scrollLeft: 0, actionLeft: 526, expectedScrollLeft: 0 },
    { name: 'partly hidden on the left', scrollWidth: 404, scrollLeft: 96, actionLeft: 260, expectedScrollLeft: 64 },
    { name: 'already visible', scrollWidth: 404, scrollLeft: 96, actionLeft: 310, expectedScrollLeft: 96 },
  ])('reveals the focused primary action only as needed: $name', async ({ scrollWidth, scrollLeft, actionLeft, expectedScrollLeft }) => {
    headerWidths();
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    const view = render(page(vi.fn()));
    await screen.findByText('page body');
    const header = view.container.querySelector('header')!;
    const primary = screen.getByRole('button', { name: '주 동작' });
    Object.defineProperties(header, {
      scrollWidth: { value: scrollWidth },
      clientWidth: { value: 292 },
    });
    header.scrollLeft = scrollLeft;
    // Own per-element rects: the prototype is already a spy (headerWidths), and spyOn on an instance returns that same spy (Vitest 4+).
    header.getBoundingClientRect = () => new DOMRect(292, 0, 292, 50);
    primary.getBoundingClientRect = () => new DOMRect(actionLeft, 0, 154, 30);

    act(() => primary.focus());

    expect(primary).toHaveFocus();
    expect(header.scrollLeft).toBe(expectedScrollLeft);
  });

  it('folds description with slack while keeping the provisional badge visible when it fits (#303, #4036)', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    const widths = headerWidths();
    const onSecondary = vi.fn();
    const view = render(page(onSecondary));
    await screen.findByText('page body');
    const header = view.container.querySelector('header')!;
    const trustButton = () => screen.getByRole('button', { name: '데이터 신뢰 · 문제 없음 · 잠정' });
    const title = screen.getByRole('heading', { name: '아주 긴 생산성 개요 제목' });

    expect(header.className).toContain('h-[50px]');
    expect(header.className).toContain('overflow-x-auto');
    expect(header.className).not.toContain('overflow-x-hidden');
    expect(header.className).not.toContain('flex-wrap');
    expect(title).toHaveClass('min-w-28', 'truncate');
    expect(title).toHaveAttribute('title', '아주 긴 생산성 개요 제목');
    expect(screen.getByText('폭을 먼저 양보하는 설명')).toBeTruthy();
    expect(within(trustButton()).getByText('잠정')).toBeTruthy();
    expect(trustButton()).toHaveAttribute('aria-label', '데이터 신뢰 · 문제 없음 · 잠정');
    expect(header.contains(screen.getByRole('button', { name: '주 동작' }))).toBe(true);
    expect(screen.queryByRole('button', { name: '보조 동작' })).toBeNull();

    widths.set(960);
    expect(screen.queryByText('폭을 먼저 양보하는 설명')).toBeNull();
    expect(screen.getByRole('button', { name: '폭을 먼저 양보하는 설명' })).toBeTruthy();
    expect(within(trustButton()).getByText('잠정')).toBeTruthy();
    expect(header.contains(title)).toBe(true);
    expect(header.contains(screen.getByRole('button', { name: '주 동작' }))).toBe(true);

    widths.set(700);
    expect(within(trustButton()).getByText('잠정')).toBeTruthy();
    expect(screen.queryByText('폭을 먼저 양보하는 설명')).toBeNull();
    expect(header.contains(title)).toBe(true);
    expect(header.contains(screen.getByRole('button', { name: '주 동작' }))).toBe(true);

    // Still inside the restore slack: description stays folded.
    widths.set(1020);
    expect(screen.queryByText('폭을 먼저 양보하는 설명')).toBeNull();
    widths.set(1040);
    expect(screen.getByText('폭을 먼저 양보하는 설명')).toBeTruthy();
    expect(within(trustButton()).getByText('잠정')).toBeTruthy();

    const more = screen.getByRole('button', { name: '더보기' });
    expect(header.contains(more)).toBe(true);
  });

  it.each([
    { slot: 'empty', showChip: false },
    { slot: 'populated', showChip: true },
  ])('sets up the Scope chip reservation when the title lead is $slot (#4037)', async ({ showChip }) => {
    headerWidths();
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    function ScopeChip() {
      return showChip ? <button type="button">MEM · 메모리</button> : null;
    }
    const view = render(<PlatformPageTitleLead.Provider value={<ScopeChip />}>
      {page(vi.fn())}
    </PlatformPageTitleLead.Provider>);
    await screen.findByText('page body');

    const left = view.container.querySelector('header')!.firstElementChild as HTMLElement;
    const lead = left.querySelector('[data-title-lead]')!;
    expect(lead.hasChildNodes()).toBe(showChip);
    // jsdom does not apply the generated Tailwind styles. The browser spec checks the resulting width.
    expect(left.style.getPropertyValue('--header-left-min')).toBe('calc(7rem + 1.5rem + 1.5rem + var(--header-lead-reserve))');
    expect(left).toHaveClass('[--header-lead-reserve:0rem]', 'has-[>[data-title-lead]:not(:empty)]:[--header-lead-reserve:4.375rem]');
  });

  it('yields description to fit the title lead without hiding trust badges (#3764, #4036)', async () => {
    const widths = headerWidths();
    const constrainedWidth = 1150; // Above every fixed threshold.
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    const description = '폭을 먼저 양보하는 설명';
    const scopeName = 'MEM · 메모리';
    const trustButton = () => screen.getByRole('button', { name: '데이터 신뢰 · 문제 없음 · 잠정' });
    const descriptionFolded = () => screen.queryByRole('button', { name: description }) !== null;
    const chipWidth = 64;
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(chipWidth);
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
      if (!this.matches('[data-title-lead] .truncate') || this.getBoundingClientRect().width > constrainedWidth) return chipWidth;
      return descriptionFolded() ? chipWidth : chipWidth + 24;
    });
    render(<PlatformPageTitleLead.Provider value={<button type="button"><span className="truncate">{scopeName}</span></button>}>
      {page(vi.fn())}
    </PlatformPageTitleLead.Provider>);
    await screen.findByText('page body');

    expect(descriptionFolded()).toBe(false);
    widths.set(constrainedWidth);
    expect(descriptionFolded()).toBe(true);
    expect(within(trustButton()).getByText('잠정')).toBeTruthy();
    const label = screen.getByText(scopeName);
    expect(label.scrollWidth).toBe(label.clientWidth);

    widths.set(constrainedWidth + 32);
    expect(descriptionFolded()).toBe(true);
    widths.set(constrainedWidth + 33);
    expect(descriptionFolded()).toBe(false);
  });

  it('reopens description when the mounted page switches to a Scope that fits at the same width (#3764, #4036)', async () => {
    const constrainedWidth = 1150;
    const longName = 'MEM · 메모리 생산 설비';
    const shortName = 'XIA';
    const chipWidth = 64;
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    const widths = headerWidths();
    widths.set(constrainedWidth);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(chipWidth);
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
      const clipped = this.matches('[data-title-lead] .truncate') && this.textContent === longName;
      return clipped ? chipWidth + 24 : chipWidth;
    });

    function ScopeChip() {
      const { global, setGlobal } = usePlatform();
      return <button type="button" onClick={() => setGlobal({ scopeId: shortName })}>
        <span className="truncate">{global.scopeId === 'MEM' ? longName : shortName}</span>
      </button>;
    }

    const view = render(<PlatformPageTitleLead.Provider value={<ScopeChip />}>
      {page(vi.fn())}
    </PlatformPageTitleLead.Provider>);
    await screen.findByText('page body');
    const header = view.container.querySelector('header')!;
    const description = '폭을 먼저 양보하는 설명';
    const trustButton = () => screen.getByRole('button', { name: '데이터 신뢰 · 문제 없음 · 잠정' });
    expect(screen.getByRole('button', { name: description })).toBeInTheDocument();
    expect(within(trustButton()).getByText('잠정')).toBeInTheDocument();

    act(() => screen.getByRole('button', { name: longName }).click());

    expect(screen.getByRole('button', { name: shortName })).toBeInTheDocument();
    await screen.findByText('page body');
    expect(view.container.querySelector('header')).toBe(header);
    expect(header.getBoundingClientRect().width).toBe(constrainedWidth);
    expect(screen.getByText(description)).toBeInTheDocument();
    expect(within(trustButton()).getByText('잠정')).toBeInTheDocument();
  });

  it('keeps mixed and provisional badges visible after description folds (#4036)', async () => {
    const widths = headerWidths();
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    render(page(vi.fn(), { ...trust, sourceLogicVersions: ['v1', 'v2'] }));
    await screen.findByText('page body');
    expect(screen.getByText('로직 버전 혼재')).toBeTruthy();
    widths.set(960);
    expect(screen.getByRole('button', { name: '폭을 먼저 양보하는 설명' })).toBeTruthy();
    expect(screen.getByText('로직 버전 혼재')).toBeTruthy();
    widths.set(700);
    const button = screen.getByRole('button', { name: '데이터 신뢰 · 문제 없음 · 잠정 · 로직 버전 혼재' });
    expect(within(button).getByText('잠정')).toBeTruthy();
    expect(within(button).getByText('로직 버전 혼재')).toBeTruthy();
    expect(button).toHaveAttribute('title', expect.stringContaining(' · 로직 버전 혼재'));
  });

  // #398 UX-1/FIX4: mount measures once and keeps provisional visible on overflow near 900px.
  it('keeps the provisional badge when the mount measure sees overflow near 900px', async () => {
    const widths = headerWidths();
    widths.set(900);
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
      const open = this.tagName === 'HEADER' && !!this.textContent?.includes('폭을 먼저 양보하는 설명');
      return open ? 1100 : 900;
    });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(900);
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    render(page(vi.fn()));
    await screen.findByText('page body');
    const trustButton = await screen.findByRole('button', { name: '데이터 신뢰 · 문제 없음 · 잠정' });
    expect(within(trustButton).getByText('잠정')).toBeTruthy();
  });

  // #398 AA2-1: the left group's minimum counts only what cannot shrink (title 112 + star 24 + yielded
  // description icon 24 + gaps 8). Without it the group shrinks below the shrink-0 controls and they spill
  // into the right group; the automatic minimum instead pins a nowrap description at full width (un-yielded
  // headers overflow). Header here: title + star + description + the system-name breadcrumb (15 §3.2), so the gaps are 1.5rem; the no-breadcrumb gap sum is pinned in PlatformPage.system-breadcrumb.test.tsx.
  it.each([
    { width: 1200, minWidth: 'calc(7rem + 1.5rem + 1.5rem)', icon: false },
    { width: 999, minWidth: 'calc(7rem + 3rem + 1.5rem)', icon: true },
  ])('reserves the non-shrinkable controls in the left group at $width px (#398)', async ({ width, minWidth, icon }) => {
    const widths = headerWidths();
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    const view = render(page(vi.fn()));
    await screen.findByText('page body');
    widths.set(width);
    const left = view.container.querySelector('header')!.firstElementChild as HTMLElement;
    expect(left).toHaveClass('flex-1');
    expect(left).toHaveClass('min-w-[var(--header-left-min)]');
    expect(left.style.getPropertyValue('--header-left-min')).toBe(minWidth);
    // Same unit as min-w-28 / size-6 / gap-2 (rem via --spacing), so a larger root font scales both together.
    expect(minWidth).not.toContain('px');
    expect(left.style.getPropertyValue('--header-left-min')).toMatch(/^calc\((\d+(\.\d+)?rem)( \+ \d+(\.\d+)?rem)+\)$/);
    expect(!!screen.queryByRole('button', { name: '폭을 먼저 양보하는 설명' })).toBe(icon);
    expect(screen.getByRole('heading', { name: '아주 긴 생산성 개요 제목' })).toHaveClass('min-w-28', 'shrink', 'truncate');
    expect(screen.getByRole('button', { name: '화면을 즐겨찾기에 추가' })).toHaveClass('shrink-0');
  });

  // #4036: the 7rem title floor held unused width for a short title and pushed the header into a horizontal scroll.
  it.each([
    { textWidth: 81.3, floor: '82px', leftMin: 'calc(var(--header-left-min) - 30px)' },
    { textWidth: 200, floor: '', leftMin: '' },
    { textWidth: 0, floor: '', leftMin: '' },
  ])('floors the title at 7rem or its own $textWidth px of text, whichever is less', async ({ textWidth, floor, leftMin }) => {
    headerWidths();
    const createRange = document.createRange.bind(document);
    vi.spyOn(document, 'createRange').mockImplementation(() => Object.assign(createRange(), {
      getBoundingClientRect: () => ({ width: textWidth }) as DOMRect,
    }));
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    const view = render(page(vi.fn()));
    await screen.findByText('page body');
    expect(screen.getByRole('heading', { level: 1 }).style.minWidth).toBe(floor);
    expect((view.container.querySelector('header')!.firstElementChild as HTMLElement).style.minWidth).toBe(leftMin);
  });

  it('remeasures the title floor when a web font finishes loading (#4036)', async () => {
    headerWidths();
    let textWidth = 81;
    const createRange = document.createRange.bind(document);
    vi.spyOn(document, 'createRange').mockImplementation(() => Object.assign(createRange(), {
      getBoundingClientRect: () => ({ width: textWidth }) as DOMRect,
    }));
    const fonts = new EventTarget();
    Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    render(page(vi.fn()));
    await screen.findByText('page body');
    textWidth = 95;
    act(() => { fonts.dispatchEvent(new Event('loadingdone')); });
    expect(screen.getByRole('heading', { level: 1 }).style.minWidth).toBe('95px');
    Reflect.deleteProperty(document, 'fonts');
  });

  it.each(['{Enter}', ' '])('selects a secondary action with %s and returns focus; Escape also returns focus', async key => {
    const user = userEvent.setup();
    headerWidths();
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    const onSecondary = vi.fn();
    render(page(onSecondary));
    await screen.findByText('page body');
    const more = screen.getByRole('button', { name: '더보기' });
    for (let i = 0; i < 10 && document.activeElement !== more; i++) await user.tab();
    expect(more).toHaveFocus();
    await user.keyboard('{Enter}');
    const action = await screen.findByRole('button', { name: '보조 동작' });
    expect(action).toHaveFocus();
    expect(screen.getByRole('group', { name: '기타 페이지 동작' })).toContainElement(action);
    await user.keyboard(key);
    expect(onSecondary).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByRole('group', { name: '기타 페이지 동작' })).toBeNull());
    await waitFor(() => expect(more).toHaveFocus());
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('button', { name: '보조 동작' })).toHaveFocus();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('group', { name: '기타 페이지 동작' })).toBeNull());
    await waitFor(() => expect(more).toHaveFocus());
    expect(onSecondary).toHaveBeenCalledOnce();
  });

  it('tabs between ordinary controls and closes after a pointer selection', async () => {
    const user = userEvent.setup();
    headerWidths();
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    const onAction = vi.fn();
    render(<I18nProvider><PlatformProvider adapter={adapter()} registry={registry}>
      <PlatformPage secondaryActions={<><button onClick={onAction}>첫 동작</button><a href="#same-page" onClick={e => { e.preventDefault(); onAction(); }}>다음 동작</a></>}><p>page body</p></PlatformPage>
    </PlatformProvider></I18nProvider>);
    await screen.findByText('page body');
    const more = screen.getByRole('button', { name: '더보기' });
    await user.click(more);
    const first = screen.getByRole('button', { name: '첫 동작' });
    const next = screen.getByRole('link', { name: '다음 동작' });
    expect(first).toHaveFocus();
    await user.tab();
    expect(next).toHaveFocus();
    await user.tab({ shift: true });
    expect(first).toHaveFocus();
    await user.click(next);
    expect(onAction).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByRole('group', { name: '기타 페이지 동작' })).toBeNull());
    await waitFor(() => expect(more).toHaveFocus());
  });

  it('leaves focus on the destination heading after a secondary link navigates', async () => {
    const user = userEvent.setup();
    headerWidths();
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    const navigationRegistry = createRegistry({ spaces: registry.spaces, groups: registry.groups, menus: [
      ...registry.menus, { ...itemAt(registry.menus, 0), id: 'destination', path: '/destination', aliases: undefined, primary: false, navHidden: true },
    ] });
    function Pages() {
      const { pathname } = usePlatform();
      return <PlatformPage title={pathname === '/' ? '출발' : '도착'}
        secondaryActions={<PlatformLink href="/destination?v=1&scopeId=MEM">다른 페이지</PlatformLink>}><p>page body</p></PlatformPage>;
    }
    render(<I18nProvider><PlatformProvider adapter={adapter()} registry={navigationRegistry}><Pages /></PlatformProvider></I18nProvider>);
    await screen.findByText('page body');
    const more = screen.getByRole('button', { name: '더보기' });
    await user.click(more);
    expect(screen.getByRole('link', { name: '다른 페이지' })).toHaveFocus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByRole('group', { name: '기타 페이지 동작' })).toBeNull());
    await waitFor(() => expect(screen.getByRole('heading', { name: '도착' })).toHaveFocus());
    expect(more).not.toHaveFocus();
  });

  it('has no more menu when there is no secondary action', async () => {
    headerWidths();
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    render(<I18nProvider><PlatformProvider adapter={adapter()} registry={registry}>
      <PlatformPage title="제목" primaryAction={<button type="button">주 동작</button>}><p>page body</p></PlatformPage>
    </PlatformProvider></I18nProvider>);
    await screen.findByText('page body');
    expect(screen.queryByRole('button', { name: '더보기' })).toBeNull();
    expect(screen.getByRole('button', { name: '주 동작' })).toBeTruthy();
  });

  it('keeps confirmed problem text and provisional/mixed badges visible when they fit in a squeezed header (#4036)', async () => {
    const widths = headerWidths();
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    render(<I18nProvider><PlatformProvider adapter={adapter()} registry={registry}>
      <PlatformPage
        title="아주 긴 생산성 개요 제목"
        description="폭을 먼저 양보하는 설명"
        dataTrustSummary={<DataTrustIndicator
          trust={{ ...trust, provisional: true, sourceLogicVersions: ['v1', 'v2'] }}
          assessments={[{ kind: 'coverage', state: 'confirmed', statusSource: 'svc', observedAt: '2026-10-02T09:00:00+09:00' }]}
        />}
        primaryAction={<button type="button">주 동작</button>}
      ><p>page body</p></PlatformPage>
    </PlatformProvider></I18nProvider>);
    await screen.findByText('page body');
    widths.set(600);
    // Description folds first to the info icon button.
    expect(screen.getByRole('button', { name: '폭을 먼저 양보하는 설명' })).toBeTruthy();
    // The band fits after the description folds, so the Trust text stays visible.
    const button = screen.getByRole('button', { name: '데이터 신뢰 · 일부 데이터 빠짐 · 잠정 · 로직 버전 혼재' });
    expect(within(button).getByText('일부 데이터 빠짐')).toBeTruthy();
    expect(within(button).getByText('잠정')).toBeTruthy();
    expect(within(button).getByText('로직 버전 혼재')).toBeTruthy();
  });

  it('does not claim focus into the page menu when a focused control outside the header disappears during a header fold (#5033)', async () => {
    let width = 1200;
    let notify: (() => void) | undefined;
    vi.stubGlobal('ResizeObserver', class {
      callback: () => void;
      constructor(callback: () => void) { this.callback = callback; }
      observe(element: Element) {
        if (element.querySelector('header')) notify = this.callback;
      }
      disconnect() {}
    });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({
      width, height: 50, x: 0, y: 0, top: 0, left: 0, right: width, bottom: 50, toJSON() { return {}; },
    }));
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    render(page(vi.fn()));
    await screen.findByText('page body');
    const outside = document.createElement('button');
    outside.type = 'button';
    outside.textContent = '외부 손잡이';
    document.body.append(outside);
    const more = screen.getByRole('button', { name: '더보기' });
    outside.focus();
    expect(outside).toHaveFocus();

    act(() => {
      width = 999;
      notify?.();
      outside.remove();
    });

    expect(more).not.toHaveFocus();
    expect(document.activeElement).toBe(document.body);
  });
});
