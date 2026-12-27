import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode, useState, type ReactNode } from 'react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry, useDrill, useMenuQuery, usePlatform, type PlatformMenuEntry } from '@ap/kernel';
import { PlatformPage } from '../PlatformPage';
import { DrillLayout, ReturnLink } from '../DrillLayout';
import { memoryStorage, noContext, testAdapter, testSession, testSpace , useToastsForTest } from '@ap/kernel/testing';
import { defineEndpoint, groupId, menuPermissions, spaceId, type ApiResponse, type MenuQuery } from '@ap/contracts';
import { AnalysisChartFrame } from '../../chart/AnalysisChartFrame';
import { drawnBounds } from '../../dock/__tests__/drawnBounds';
import { group, installResizeObserver, row } from '../../dock/__tests__/harness';
import { QueryView } from '../../StateView';
import { PanelWorkspace, type PanelWorkspaceProps } from '../../workspace/PanelWorkspace';

const features = { export: false, savedView: false, annotate: false, compare: false };
const keys = ['drillRoom', 'drillStgroup', 'drillLine', 'drillEquipment'] as const;
const level = (key: string, ko: string, en: string) => ({ key, label: { ko, en } });

function entry(partial: Pick<PlatformMenuEntry, 'id' | 'path'> & Partial<PlatformMenuEntry>): PlatformMenuEntry {
  return {
    group: groupId('overview'), label: { ko: partial.id, en: partial.id }, description: { ko: '', en: '' }, icon: House,
    permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'overview', features, pageKeys: [],
    ...partial,
  };
}

const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [
    entry({ id: 'home', path: '/', primary: true, label: { ko: '홈', en: 'Home' } }),
    entry({
      id: 'source', path: '/source', label: { ko: '생산성 개요', en: 'Productivity overview' },
      pageKeys: [...keys], contextResetKeys: [...keys],
      drill: { levels: [
        level('drillRoom', '공정', 'Process'),
        level('drillStgroup', 'StGroup', 'StGroup'),
        level('drillLine', '라인', 'Line'),
        level('drillEquipment', '설비', 'Equipment'),
      ] },
    }),
    entry({
      id: 'labeled', path: '/labeled', pageKeys: [...keys], contextResetKeys: [...keys],
      drill: { levels: [
        { ...level('drillRoom', '공정', 'Process'), valueLabel: (value: string) => value === 'PHOTO' ? value : `공정명 ${value}` },
        level('drillStgroup', 'StGroup', 'StGroup'),
      ] },
    }),
    entry({
      id: 'bases', path: '/bases', pageKeys: ['motion', 'basis'], contextResetKeys: ['motion', 'basis'],
      drill: { levels: [{ ...level('motion', 'Motion', 'Motion'), basisKey: 'basis', bases: [{ id: 'recipe', label: () => 'Recipe' }] }] },
    }),
    entry({ id: 'plain', path: '/plain', label: { ko: '사이클타임 상세', en: 'Cycle time detail' } }),
    entry({ id: 'detail', path: '/detail', parent: 'source', navHidden: true, pageKeys: ['returnTo'] }),
  ],
});

const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });

let storage = memoryStorage();
beforeEach(() => {
  storage = memoryStorage();
  vi.stubGlobal('localStorage', storage);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function mount(url: string, node: ReactNode) {
  window.history.replaceState(null, '', url);
  return render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>{node}</PlatformProvider></I18nProvider>);
}

function openMenu(name: string) {
  const trigger = screen.getByRole('button', { name });
  act(() => { trigger.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 })); });
}

const siblings = {
  drillRoom: [{ value: 'PHOTO', hint: '12.0%' }, { value: 'ETCH', hint: '1.0%' }],
  drillStgroup: [{ value: 'A', hint: '4.0%' }, { value: 'B', hint: '2.0%' }],
};

it('shows the basis label beside the step value', () => {
  mount('/mars/bases?v=1&motion=Pump&basis=recipe', <DrillLayout />);
  expect(screen.getByRole('button', { name: 'Motion: Pump · Recipe' })).toBeTruthy();
});

it('shows the rejection notice and the recovered body at depth zero', async () => {
  mount('/mars/bases?v=1&motion=Pump&basis=secret', <DrillLayout><p>본문</p></DrillLayout>);
  expect(await screen.findByRole('status')).toHaveTextContent('나누기 기준을 사용할 수 없어 이전 단계로 이동했습니다.');
  expect(screen.queryByText(/secret/)).toBeNull();
  expect(screen.getByText('본문')).toBeTruthy();
  expect(window.location.search).toBe('?v=1');
});

describe('DrillLayout (06 §12.7, ADR-0025)', () => {
  it('names the selected drill path in order as the user enters levels and jumps back', () => {
    function Page() {
      const drill = useDrill();
      return <DrillLayout>
        <button type="button" onClick={() => drill.enter('drillRoom', 'ETCH')}>Enter process</button>
        <button type="button" onClick={() => drill.enter('drillStgroup', 'A')}>Enter group</button>
      </DrillLayout>;
    }
    const path = () => within(screen.getByRole('navigation', { name: '드릴 경로' }));
    const expectPath = (names: string[]) => {
      expect(path().getAllByRole('button').map(chip => chip.textContent)).toEqual(names);
      expect(path().getByRole('button', { current: 'step' })).toHaveAccessibleName(names.at(-1));
    };

    mount('/mars/labeled?v=1', <Page />);
    expect(screen.queryByRole('navigation', { name: '드릴 경로' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Enter process' }));
    expectPath(['전체', '공정: 공정명 ETCH']);
    fireEvent.click(screen.getByRole('button', { name: 'Enter group' }));
    expectPath(['전체', '공정: 공정명 ETCH', 'StGroup: A']);
    fireEvent.click(path().getByRole('button', { name: '공정: 공정명 ETCH' }));
    expectPath(['전체', '공정: 공정명 ETCH']);
    fireEvent.click(path().getByRole('button', { name: '전체' }));
    expect(screen.queryByRole('navigation', { name: '드릴 경로' })).toBeNull();
  });

  it('shows the display label in the path and for the checked sibling', async () => {
    mount('/mars/labeled?v=1&drillRoom=ETCH&drillStgroup=A', <DrillLayout siblings={siblings} />);
    expect(screen.getByRole('button', { name: '공정: 공정명 ETCH' })).toBeTruthy();
    openMenu('공정: 공정명 ETCH 바꾸기');
    expect((await screen.findByRole('menuitemradio', { name: /공정명 ETCH/ })).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('menuitemradio', { name: /PHOTO/ }));
    expect(window.location.search).toBe('?v=1&drillRoom=PHOTO');
  });

  it('includes the display label in the sibling trigger name when it equals the raw value', () => {
    mount('/mars/labeled?v=1&drillRoom=PHOTO', <DrillLayout siblings={siblings} />);
    expect(screen.getByRole('button', { name: '공정: PHOTO 바꾸기' })).toBeTruthy();
  });

  it('hides the path at depth 0 and shows the body', () => {
    mount('/mars/source?v=1', <DrillLayout><p>본문</p></DrillLayout>);
    expect(screen.queryByRole('navigation', { name: '드릴 경로' })).toBeNull();
    expect(screen.getByText('본문')).toBeTruthy();
  });

  it('without fill the output is the plain space-y-4 column; fill makes a bounded flex column with a growing body', () => {
    const view = mount('/mars/source?v=1&drillRoom=PHOTO', <DrillLayout><p>본문</p></DrillLayout>);
    const plain = view.container.innerHTML;
    expect(view.container.firstElementChild?.className).toBe('space-y-4');
    expect(view.container.firstElementChild?.lastElementChild?.tagName).toBe('P');
    view.unmount();
    const filled = mount('/mars/source?v=1&drillRoom=PHOTO', <DrillLayout fill><p>본문</p></DrillLayout>);
    const root = filled.container.firstElementChild!;
    expect(root.className).toBe('flex min-h-0 flex-1 flex-col gap-2');
    expect(root.lastElementChild?.className).toBe('flex min-h-0 flex-1 flex-col');
    expect(root.lastElementChild?.textContent).toBe('본문');
    expect(filled.container.innerHTML).not.toBe(plain);
  });

  it('renders the summary beside the path bar, outside the nav, with the full text as title', () => {
    const text = '공정 PHOTO · StGroup A · 매우 긴 요약 문장이 한 줄 안에서 말줄임표로 잘린다';
    mount('/mars/source?v=1&drillRoom=PHOTO&drillStgroup=A', <DrillLayout summary={text}><p>본문</p></DrillLayout>);
    const summary = screen.getByText(text);
    expect(summary.getAttribute('title')).toBe(text);
    expect(summary.className).toContain('truncate');
    expect(screen.getByRole('navigation', { name: '드릴 경로' }).contains(summary)).toBe(false);
    expect(summary.closest('[aria-live]')).toBeNull();
  });

  it('keeps a width share for the summary when the path bar wraps', () => {
    mount('/mars/source?v=1&drillRoom=PHOTO', <DrillLayout summary="요약"><p>본문</p></DrillLayout>);
    const summary = screen.getByText('요약');
    const nav = screen.getByRole('navigation', { name: '드릴 경로' });
    expect(summary.className).toEqual(expect.stringContaining('basis-48'));
    expect(summary.className).toEqual(expect.stringContaining('min-w-0'));
    expect(summary.className).toEqual(expect.stringContaining('flex-1'));
    expect(nav.className).toContain('min-w-0');
    expect(nav.parentElement).toHaveClass('flex-wrap');
  });

  it('keeps the bare path bar classes when there is no summary', () => {
    mount('/mars/source?v=1&drillRoom=PHOTO', <DrillLayout><p>본문</p></DrillLayout>);
    expect(screen.getByRole('navigation', { name: '드릴 경로' }).className).toBe('flex flex-wrap items-center gap-1 text-xs');
  });

  it('keeps the same nav and focused chip when a summary arrives after the first render', () => {
    const tree = (summary: string | null) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry}><DrillLayout summary={summary}><p>본문</p></DrillLayout></PlatformProvider></I18nProvider>;
    window.history.replaceState(null, '', '/mars/source?v=1&drillRoom=PHOTO');
    const view = render(tree(null));
    const chip = screen.getByRole('button', { name: '공정: PHOTO' });
    const nav = screen.getByRole('navigation', { name: '드릴 경로' });
    chip.focus();
    expect(document.activeElement).toBe(chip);
    view.rerender(tree('Module PHOTO · 1.00 초'));
    expect(screen.getByText('Module PHOTO · 1.00 초')).toBeTruthy();
    expect(screen.getByRole('button', { name: '공정: PHOTO' })).toBe(chip);
    expect(screen.getByRole('navigation', { name: '드릴 경로' })).toBe(nav);
    expect(document.activeElement).toBe(chip);
  });

  it('hides the summary at depth 0 like the path bar', () => {
    mount('/mars/source?v=1', <DrillLayout summary="요약"><p>본문</p></DrillLayout>);
    expect(screen.queryByText('요약')).toBeNull();
  });

  it('leaves a ReactNode summary to carry its own title', () => {
    mount('/mars/source?v=1&drillRoom=PHOTO', <DrillLayout summary={<span data-testid="node">노드</span>}><p>본문</p></DrillLayout>);
    const node = screen.getByTestId('node');
    expect(node.getAttribute('title')).toBeNull();
    expect(node.parentElement?.getAttribute('title')).toBeNull();
  });

  it('moves up from a chip and marks the last chip as the current step', () => {
    mount('/mars/source?v=1&drillRoom=PHOTO&drillStgroup=A', <DrillLayout siblings={siblings}><p>본문</p></DrillLayout>);
    expect(screen.getByRole('navigation', { name: '드릴 경로' })).toBeTruthy();
    const current = screen.getByRole('button', { name: 'StGroup: A' });
    expect(current.getAttribute('aria-current')).toBe('step');
    expect(screen.getByRole('button', { name: '공정: PHOTO' }).getAttribute('aria-current')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '공정: PHOTO' }));
    expect(window.location.search).toBe('?v=1&drillRoom=PHOTO');
    expect(screen.queryByRole('button', { name: 'StGroup: A' })).toBeNull();
    expect(screen.getByText('본문')).toBeTruthy();
  });

  it('switches a sibling from the menu and clears later steps', async () => {
    mount('/mars/source?v=1&drillRoom=PHOTO&drillStgroup=A', <DrillLayout siblings={siblings}><p>본문</p></DrillLayout>);
    openMenu('공정 바꾸기');
    expect((await screen.findByRole('menuitemradio', { name: /PHOTO/ })).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('menuitemradio', { name: /ETCH/ }));
    expect(window.location.search).toBe('?v=1&drillRoom=ETCH');
  });

  it('collapses depth 4 to All, a middle menu and the last two chips', async () => {
    mount('/mars/source?v=1&drillRoom=PHOTO&drillStgroup=A&drillLine=L1&drillEquipment=E1', <DrillLayout><p>본문</p></DrillLayout>);
    expect(screen.queryByRole('button', { name: '공정: PHOTO' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'StGroup: A' })).toBeNull();
    expect(screen.getByRole('button', { name: '라인: L1' }).getAttribute('aria-current')).toBeNull();
    expect(screen.getByRole('button', { name: '설비: E1' }).getAttribute('aria-current')).toBe('step');
    openMenu('가운데 단계');
    fireEvent.click(await screen.findByRole('menuitem', { name: '공정: PHOTO' }));
    expect(window.location.search).toBe('?v=1&drillRoom=PHOTO');
  });

  it('replaces the body on a format error and does not substitute a value', () => {
    mount('/mars/source?v=1&drillStgroup=LATE', <DrillLayout notFound={{ key: 'drillRoom', value: 'NOPE' }}><p>본문</p></DrillLayout>);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('StGroup 값 “LATE”: 앞 단계 없이 쓸 수 없습니다.');
    expect(alert.textContent).not.toContain('drillStgroup=');
    expect(screen.queryByText('본문')).toBeNull();
    expect(screen.queryByText(/없는 값/)).toBeNull();
    expect(window.location.search).toBe('?v=1&drillStgroup=LATE');
  });

  it('format error: the clear button removes the invalid step and focus goes to the title at depth 0', () => {
    mount('/mars/source?v=1&drillStgroup=LATE', <PlatformPage><DrillLayout><p>본문</p></DrillLayout></PlatformPage>);
    fireEvent.click(screen.getByRole('button', { name: '잘못된 단계 지우기' }));
    expect(new URLSearchParams(window.location.search).has('drillStgroup')).toBe(false);
    expect(screen.getByText('본문')).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.tagName).toBe('H1');
  });

  it('format error at depth 1: the clear button keeps the valid trail and focuses its step chip', () => {
    mount('/mars/source?v=1&drillRoom=PHOTO&drillLine=L1', <PlatformPage><DrillLayout><p>본문</p></DrillLayout></PlatformPage>);
    fireEvent.click(screen.getByRole('button', { name: '잘못된 단계 지우기' }));
    const params = new URLSearchParams(window.location.search);
    expect(params.get('drillRoom')).toBe('PHOTO');
    expect(params.has('drillLine')).toBe(false);
    expect(document.activeElement).not.toBe(document.body);
  });

  it('replaces the body when the step value is missing', () => {
    mount('/mars/source?v=1&drillRoom=PHOTO', <DrillLayout notFound={{ key: 'drillRoom', value: 'NOPE' }}><p>본문</p></DrillLayout>);
    const status = screen.getByRole('status');
    expect(status.textContent).toContain('이 조건에서 없는 값: NOPE');
    expect(screen.queryByText('본문')).toBeNull();
  });

  it('names the path and the sibling control in English', () => {
    storage.setItem('platform:lang', 'en');
    mount('/mars/source?v=1&drillRoom=PHOTO', <DrillLayout siblings={siblings}><p>Body</p></DrillLayout>);
    expect(screen.getByRole('navigation', { name: 'Drill path' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Change Process' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'All' })).toBeTruthy();
  });
});

describe('DrillLayout keeps a body child across drill steps (06 §12.7, #912)', () => {
  it('does not key or remount its body per step: a child declared in the same place keeps its instance and state', () => {
    let mounts = 0;
    function Panel() {
      const [seen] = useState(() => { mounts += 1; return mounts; });
      const [text, setText] = useState('');
      return <input aria-label="메모" value={text} data-seen={seen} onChange={event => setText(event.target.value)} />;
    }
    function Page() {
      const drill = useDrill();
      return <DrillLayout><Panel /><button onClick={() => drill.enter('drillStgroup', 'A')}>step</button></DrillLayout>;
    }
    mount('/mars/source?v=1&drillRoom=PHOTO', <Page />);
    const input = screen.getByRole('textbox', { name: '메모' });
    fireEvent.change(input, { target: { value: '남는다' } });
    fireEvent.click(screen.getByRole('button', { name: 'step' }));
    expect(window.location.search).toContain('drillStgroup=A');
    expect(screen.getByRole('textbox', { name: '메모' })).toBe(input);
    expect((input as HTMLInputElement).value).toBe('남는다');
    expect(mounts).toBe(1);
  });

  it('keeps the workspace and its shared panel mounted on drill down and back up', async () => {
    const observer = installResizeObserver();
    observer.resize(1200, 600);
    function Notes() {
      const [text, setText] = useState('');
      return <input aria-label="Notes" value={text} onChange={event => setText(event.target.value)} />;
    }
    const label = { ko: '공유 패널', en: 'Shared panel' };
    const panels: PanelWorkspaceProps['panels'] = [{ id: 'notes', title: label, primary: true, render: () => <Notes /> }];
    const presets = [{ id: 'default', label, layout: group(['notes']) }];
    function Page() {
      const drill = useDrill();
      return <DrillLayout>
        <button type="button" onClick={() => drill.enter('drillStgroup', 'A')}>Enter group</button>
        <PanelWorkspace panels={panels} presets={presets} initialPreset="default" initialMode="fit"
          persistKey="drill" persistenceScope={`depth-${drill.depth}`} label={label} />
      </DrillLayout>;
    }

    try {
      const view = mount('/mars/source?v=1&drillRoom=PHOTO', <Page />);
      const notes = await screen.findByRole('textbox', { name: 'Notes' });
      const workspace = () => view.container.querySelector('[data-panel-workspace]');
      const initialWorkspace = workspace();
      expect(initialWorkspace).toContainElement(notes);
      fireEvent.change(notes, { target: { value: 'Retain this note' } });

      fireEvent.click(screen.getByRole('button', { name: 'Enter group' }));
      expect(screen.getByRole('button', { current: 'step' })).toHaveAccessibleName('StGroup: A');
      expect(workspace()).toBe(initialWorkspace);
      expect(screen.getByRole('textbox', { name: 'Notes' })).toBe(notes);

      fireEvent.click(screen.getByRole('button', { name: '공정: PHOTO' }));
      expect(screen.getByRole('button', { current: 'step' })).toHaveAccessibleName('공정: PHOTO');
      expect(workspace()).toBe(initialWorkspace);
      expect(screen.getByRole('textbox', { name: 'Notes' })).toBe(notes);
      expect(notes).toHaveValue('Retain this note');
    } finally {
      cleanup();
      observer.restore();
    }
  });
});

it('keeps the Chart Frame title on the shown drill result while the next level loads', async () => {
  const endpoint = defineEndpoint<{ process: string; group: string | null }, string>({
    id: 'fixture.drill-title', menuId: 'source', paramKeys: { process: true, group: true }, permission: 'platform:view',
    requiresScope: false, context: {}, kinds: [], mergeTimeDomain: false,
  });
  const pending = new Map<string | null, (response: ApiResponse<string>) => void>();
  const queryAdapter = testAdapter({
    session: () => session,
    menuQuery: ({ params }: MenuQuery) => new Promise<ApiResponse<string>>(resolve => {
      pending.set((params as { group: string | null }).group, resolve);
    }),
  });
  const reply = async (group: string | null, data: string) => {
    await waitFor(() => expect(pending.has(group)).toBe(true));
    await act(async () => {
      pending.get(group)!({ outcome: 'ok', data, assessments: [], trust: null, correlationId: data });
    });
  };
  function Page() {
    const drill = useDrill();
    const params = { process: drill.levels[0]?.value ?? '', group: drill.levels[1]?.value ?? null };
    const query = useMenuQuery(endpoint, params, { keepPrevious: true });
    const shown = query.resultParams;
    const title = ['Trend', shown?.process, shown?.group].filter(Boolean).join(' › ');
    return <DrillLayout>
      <button type="button" onClick={() => drill.enter('drillStgroup', 'A')}>Enter group</button>
      <QueryView query={query}>{data => <>
        <AnalysisChartFrame chartId="drill-trend" title={title} unit="s" series={[]} xType="category" />
        <p>{data}</p>
      </>}</QueryView>
    </DrillLayout>;
  }

  window.history.replaceState(null, '', '/mars/source?v=1&drillRoom=PHOTO');
  render(<I18nProvider><PlatformProvider adapter={queryAdapter} registry={registry}><Page /></PlatformProvider></I18nProvider>);
  await reply(null, 'Process result');
  expect(await screen.findByRole('heading', { name: 'Trend › PHOTO' })).toBeVisible();

  fireEvent.click(screen.getByRole('button', { name: 'Enter group' }));
  expect(await screen.findByRole('status', { name: '이전 선택의 결과 · 갱신 중' })).toBeVisible();
  expect(screen.getByRole('button', { current: 'step' })).toHaveAccessibleName('StGroup: A');
  expect(screen.getByRole('heading', { name: 'Trend › PHOTO' })).toBeVisible();
  expect(screen.queryByRole('heading', { name: 'Trend › PHOTO › A' })).toBeNull();
  expect(screen.getByText('Process result')).toBeVisible();

  await reply('A', 'Group result');
  expect(await screen.findByRole('heading', { name: 'Trend › PHOTO › A' })).toBeVisible();
  expect(screen.getByText('Group result')).toBeVisible();
  expect(screen.queryByText('Process result')).toBeNull();
});

describe('ReturnLink (06 §22, ADR-0025)', () => {
  const accepted = '/mars/source?v=1&drillRoom=PHOTO&drillStgroup=A&drillLine=L1&drillEquipment=E';
  const target = `/mars/detail?v=1&returnTo=${encodeURIComponent(accepted)}`;

  function OpenDetail({ children }: { children: ReactNode }) {
    const { navigate, route } = usePlatform();
    return route?.menu.id === 'detail' ? children : <button onClick={() => navigate(target)}>Open detail</button>;
  }

  it.each([
    ['recorded', accepted, '← 생산성 개요 (PHOTO › A › L1 › E)', accepted],
    ['unrecorded', target, '← 이전 화면', accepted],
    ['parent fallback', '/mars/detail?v=1', '← 생산성 개요', '/mars/source?v=1'],
  ])('uses the visible text as the accessible name for a %s return', (kind, url, name, href) => {
    mount(url, <OpenDetail><ReturnLink /></OpenDetail>);
    if (kind === 'recorded') fireEvent.click(screen.getByRole('button', { name: 'Open detail' }));
    const link = screen.getByRole('link', { name });
    expect(link).toHaveTextContent(name);
    expect(link).toHaveAttribute('href', href);
  });

  it.each([
    ['standalone link', <ReturnLink />, '← labeled (공정명 ETCH › A)'],
    ['page return row', <PlatformPage>{null}</PlatformPage>, '← labeled로 돌아가기 (공정명 ETCH › A)'],
  ] as const)('combines formatted and raw drill steps in the %s after a recorded navigation', (_control, node, name) => {
    const href = '/mars/labeled?v=1&drillRoom=ETCH&drillStgroup=A';
    function Open() {
      const { navigate, route } = usePlatform();
      return route?.menu.id === 'detail' ? node : <button onClick={() => navigate(`/mars/detail?v=1&returnTo=${encodeURIComponent(href)}`)}>Open detail</button>;
    }
    mount(href, <Open />);
    fireEvent.click(screen.getByRole('button', { name: 'Open detail' }));
    expect(screen.getByRole('link', { name })).toHaveAttribute('href', href);
  });
});


const settleFocus = () => act(() => new Promise(resolve => setTimeout(resolve, 30)));
function FocusFixture() {
  const drill = useDrill();
  return <PlatformPage><DrillLayout siblings={siblings}>
    <button onClick={() => drill.enter('drillRoom', 'PHOTO')}>enter</button><button>unrelated</button>
  </DrillLayout></PlatformPage>;
}
it.each(['enter', 'parent', 'all', 'sibling', 'middle'])('focuses the exact drill destination after %s', async action => {
  const url = action === 'enter' ? '/mars/source?v=1' : action === 'middle'
    ? '/mars/source?v=1&drillRoom=PHOTO&drillStgroup=A&drillLine=L1&drillEquipment=E1'
    : '/mars/source?v=1&drillRoom=PHOTO&drillStgroup=A';
  mount(url, <FocusFixture />);
  if (action === 'enter') fireEvent.click(screen.getByRole('button', { name: 'enter' }));
  if (action === 'parent') fireEvent.click(screen.getByRole('button', { name: '공정: PHOTO' }));
  if (action === 'all') fireEvent.click(screen.getByRole('button', { name: '전체' }));
  if (action === 'sibling') { openMenu('공정 바꾸기'); fireEvent.click(await screen.findByRole('menuitemradio', { name: /ETCH/ })); }
  if (action === 'middle') { openMenu('가운데 단계'); fireEvent.click(await screen.findByRole('menuitem', { name: '공정: PHOTO' })); }
  await settleFocus();
  const destination = action === 'all' ? screen.getByRole('heading', { name: '생산성 개요' })
    : screen.getByRole('button', { name: action === 'sibling' ? '공정: ETCH' : '공정: PHOTO' });
  expect(destination).toHaveFocus();
  const unrelated = screen.getByRole('button', { name: 'unrelated' });
  unrelated.focus();
  fireEvent.click(screen.getByRole('button', { name: action === 'all' ? 'enter' : action === 'sibling' ? '공정: ETCH' : '공정: PHOTO' }));
  if (action !== 'all') { await settleFocus(); expect(unrelated).toHaveFocus(); }
});
it('focuses the destination page title when ReturnLink unmounts on navigation', async () => {
  function Routes() {
    const { route } = usePlatform();
    return route?.menu.id === 'detail'
      ? <PlatformPage key="detail"><ReturnLink /></PlatformPage>
      : <PlatformPage key="source"><p>destination</p></PlatformPage>;
  }
  mount('/mars/detail?v=1', <Routes />);
  const link = screen.getByRole('link', { name: '← 생산성 개요' });
  link.focus();
  fireEvent.click(link);
  await settleFocus();
  expect(link.isConnected).toBe(false);
  expect(screen.getByRole('heading', { name: '생산성 개요' })).toHaveFocus();
});

it.each(['loading', 'failure'])('uses the persistent page title when the drill body has no path during %s', async state => {
  function Fixture() {
    const drill = useDrill();
    return <PlatformPage>{drill.depth === 0
      ? <button onClick={() => drill.enter('drillRoom', 'PHOTO')}>enter</button>
      : <p role="status">{state}</p>}</PlatformPage>;
  }
  mount('/mars/source?v=1', <Fixture />);
  screen.getByRole('button', { name: 'enter' }).focus();
  fireEvent.click(screen.getByRole('button', { name: 'enter' }));
  await settleFocus();
  expect(screen.getByRole('heading', { name: '생산성 개요' })).toHaveFocus();
  expect(screen.getByRole('status')).toHaveTextContent(state);
});


it.each(['drill', 'return'])('preserves pending %s focus across a same-user session snapshot refresh', async kind => {
  let currentSession = session;
  const listeners = new Set<() => void>();
  const refreshAdapter = testAdapter({
    session: () => currentSession,
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
  });
  function Routes() {
    const { route } = usePlatform();
    const drill = useDrill();
    const [ready, setReady] = useState(false);
    return <>
      <button onClick={() => drill.enter('drillRoom', 'PHOTO')}>pending drill</button>
      <button onClick={() => setReady(true)}>resolve destination</button>
      {route?.menu.id === 'detail' ? <ReturnLink /> : ready && <PlatformPage>
        {kind === 'drill' ? <DrillLayout siblings={siblings}>destination</DrillLayout> : 'destination'}
      </PlatformPage>}
    </>;
  }
  window.history.replaceState(null, '', kind === 'return' ? '/mars/detail?v=1' : '/mars/source?v=1');
  render(<I18nProvider><PlatformProvider adapter={refreshAdapter} registry={registry}><Routes /></PlatformProvider></I18nProvider>);
  fireEvent.click(screen.getByRole(kind === 'return' ? 'link' : 'button', { name: kind === 'return' ? '← 생산성 개요' : 'pending drill' }));
  act(() => {
    currentSession = { ...session, user: { ...session.user } };
    listeners.forEach(listener => listener());
  });
  const resolve = screen.getByRole('button', { name: 'resolve destination' });
  resolve.focus();
  fireEvent.click(resolve);
  await settleFocus();
  expect(screen.getByRole(kind === 'drill' ? 'button' : 'heading', { name: kind === 'drill' ? '공정: PHOTO' : '생산성 개요' })).toHaveFocus();
});

it.each(['preset', 'reset', 'history', 'setPage', 'navigate'])('preserves Context control focus after %s changes drill keys', async action => {
  function ContextControls() {
    const { setGlobal, resetContext, setPage, navigate } = usePlatform();
    return <button aria-label="7일" onClick={() => {
      if (action === 'preset') setGlobal({ from: '2026-10-01T00:00:00', to: '2026-10-08T00:00:00' });
      if (action === 'reset') resetContext();
      if (action === 'setPage') setPage({ drillRoom: null, drillStgroup: null });
      if (action === 'navigate') navigate('/mars/source?v=1');
      if (action === 'history') {
        window.history.replaceState(null, '', '/mars/source?v=1&drillRoom=ETCH');
        window.dispatchEvent(new PopStateEvent('popstate'));
      }
    }}>7일</button>;
  }
  window.history.replaceState(null, '', '/mars/source?v=1&drillRoom=PHOTO&drillStgroup=A&from=2026-09-01T00:00:00&to=2026-09-08T00:00:00');
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} slots={{ contextBar: <ContextControls /> }}><PlatformPage><DrillLayout /></PlatformPage></PlatformProvider></I18nProvider>);
  const preset = screen.getByRole('button', { name: '7일' });
  preset.focus();
  fireEvent.click(preset);
  await settleFocus();
  expect(preset).toHaveFocus();
  expect(new URLSearchParams(window.location.search).get('drillStgroup')).toBeNull();
});


it.each(['defaults', 'metric defaults', 'other navigation', 'history', 'denied'])('binds cold ReturnLink focus to its navigation with %s', async action => {
  const coldRegistry = createRegistry({
    spaces: [testSpace()],
    groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
    menus: [
      entry({ id: 'home', path: '/', primary: true }),
      entry({ id: 'source', path: '/source', context: { ...noContext, time: 'apply' }, initializesMetric: action === 'metric defaults' }),
      entry({ id: 'plain', path: '/plain' }),
      entry({ id: 'detail', path: '/detail', parent: 'source', navHidden: true, pageKeys: ['returnTo'] }),
    ],
  });
  const target = action === 'metric defaults' ? '/mars/source?v=1&metricId=CT' : action === 'defaults' ? '/mars/source?v=1' : '/mars/source?v=1&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00';
  function Routes() {
    const { route, navigate, can } = usePlatform();
    const [ready, setReady] = useState(false);
    return <><button onClick={() => setReady(true)}>resolve destination</button>
      <button onClick={() => navigate('/mars/plain?v=1')}>other navigation</button>
      <button onClick={() => navigate(target)}>revisit</button>
      {route?.menu.id === 'detail' ? <PlatformPage key="detail"><ReturnLink /></PlatformPage>
        : ready && menuPermissions(route!.menu).every(can) ? <PlatformPage key={route!.menu.id}>destination</PlatformPage> : null}</>;
  }
  // A denied route must cancel even while no PlatformPage can consume the request.
  const deniedSession = testSession([]);
  let denied = action === 'denied';
  const listeners = new Set<() => void>();
  const coldAdapter = testAdapter({ publishedMetrics: () => [{ metricId: 'CT', publishedVersion: '7' }], session: () => denied ? deniedSession : session, subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); } });
  window.history.replaceState(null, '', `/mars/detail?v=1&returnTo=${encodeURIComponent(target)}`);
  render(<I18nProvider><PlatformProvider adapter={coldAdapter} registry={coldRegistry}><Routes /></PlatformProvider></I18nProvider>);
  const link = screen.getByRole('link', { name: /^←/ });
  link.focus();
  fireEvent.click(link);
  expect(window.location.pathname).toBe(action === 'denied' ? '/mars/home' : '/mars/source');
  if (action !== 'denied') expect(new URLSearchParams(window.location.search).get('from')).not.toBeNull();
  if (action === 'other navigation') {
    fireEvent.click(screen.getByRole('button', { name: 'other navigation' }));
    fireEvent.click(screen.getByRole('button', { name: 'revisit' }));
  }
  if (action === 'history') {
    act(() => {
      window.history.replaceState(null, '', target);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
  }
  act(() => { denied = false; for (const listener of listeners) listener(); });
  const resolve = screen.getByRole('button', { name: 'resolve destination' });
  resolve.focus();
  fireEvent.click(resolve);
  await settleFocus();
  if (action === 'metric defaults') expect(new URLSearchParams(window.location.search).get('metricVersion')).toBe('7');
  if (action === 'defaults' || action === 'metric defaults') expect(screen.getByRole('heading', { name: 'source' })).toHaveFocus();
  else expect(resolve).toHaveFocus();
});


it.each([true, false])('announces reverted Context exactly once after return: %s', changed => {
  function Fixture() {
    const { url } = usePlatform();
    const toasts = useToastsForTest();
    return <><ReturnLink /><output>{JSON.stringify({ toasts, url })}</output></>;
  }
  const origin = '/mars/source?v=1';
  mount(`/mars/detail?v=1${changed ? '&metricId=cycle_time&metricVersion=4' : ''}&returnTo=${encodeURIComponent(origin)}`, <Fixture />);
  expect(JSON.parse(screen.getByRole('status').textContent!).toasts).toHaveLength(0);
  fireEvent.click(screen.getByRole('link', { name: '← 이전 화면' }));
  const result = JSON.parse(screen.getByRole('status').textContent!);
  expect(result.url).toBe(origin);
  expect(result.toasts).toHaveLength(changed ? 1 : 0);
  if (changed) expect(result.toasts[0].text).toBe('출발 화면의 Context로 돌아왔습니다. 상세에서 바꾼 항목을 되돌렸습니다: 지표·버전');
});

it('announces reverted Scope exactly once after return', () => {
  function Fixture() {
    const { url } = usePlatform();
    const toasts = useToastsForTest();
    return <><ReturnLink /><output>{JSON.stringify({ toasts, url })}</output></>;
  }
  const origin = '/mars/source?v=1&scopeId=MEM';
  mount(`/mars/detail?v=1&scopeId=FDRY&returnTo=${encodeURIComponent(origin)}`, <Fixture />);
  expect(JSON.parse(screen.getByRole('status').textContent!).toasts).toHaveLength(0);
  fireEvent.click(screen.getByRole('link', { name: '← 이전 화면' }));
  const result = JSON.parse(screen.getByRole('status').textContent!);
  expect(result.url).toBe(origin);
  expect(result.toasts).toHaveLength(1);
  expect(result.toasts[0].text).toBe('출발 화면의 Context로 돌아왔습니다. 상세에서 바꾼 항목을 되돌렸습니다: Scope');
});


describe('unbounded drill path (#541)', () => {
  it('collapses six levels and keeps a keyboard path to a previous level', async () => {
    const deepKeys = ['a', 'b', 'c', 'd', 'e', 'f'];
    const deepRegistry = createRegistry({
      spaces: [testSpace()],
      groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
      menus: [entry({ id: 'home', path: '/', primary: true, pageKeys: deepKeys, contextResetKeys: deepKeys, drill: { levels: deepKeys.map(key => level(key, key, key)) } })],
    });
    window.history.replaceState(null, '', '/?v=1&a=1&b=2&c=3&d=4&e=5&f=6');
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={deepRegistry}><DrillLayout><p>Deep body</p></DrillLayout></PlatformProvider></I18nProvider>);
    expect(screen.queryByRole('button', { name: 'a: 1' })).toBeNull();
    const middle = screen.getByRole('button', { name: '가운데 단계' });
    fireEvent.keyDown(middle, { key: 'Enter' });
    const prior = await screen.findByRole('menuitem', { name: 'd: 4' });
    prior.focus(); fireEvent.keyDown(prior, { key: 'Enter' });
    expect(window.location.search).toBe('?v=1&a=1&b=2&c=3&d=4');
    expect(screen.getByRole('button', { name: 'd: 4' }).getAttribute('aria-current')).toBe('step');
    fireEvent.click(screen.getByRole('button', { name: '전체' }));
    expect(window.location.search).toBe('?v=1');
  });
});

describe('DrillLayout path row end holds the workspace top chips (#3999, owner decision 1A)', () => {
  const text = (ko: string) => ({ ko, en: ko });
  const panels: PanelWorkspaceProps['panels'] = [
    { id: 'base', title: text('기본'), primary: true, render: () => <Notes /> },
    { id: 'fold', title: text('접는 패널'), render: () => <p>접힌 본문</p> },
  ];
  const presets: PanelWorkspaceProps['presets'] = [{ id: 'default', label: text('기본'), layout: row([1, 1], group(['base']), group(['fold'])) }];
  let mounts = 0;
  function Notes() {
    const [seen] = useState(() => { mounts += 1; return mounts; });
    return <input aria-label="Notes" data-seen={seen} />;
  }
  function Tree({ summary, children }: { summary?: string; children?: ReactNode }) {
    return <DrillLayout fill {...(summary === undefined ? {} : { summary })}>
      <PanelWorkspace panels={panels} presets={presets} initialPreset="default" initialMode="fit" persistKey="drill" persistenceScope="end" label={text('작업 영역')} />
      {children}
    </DrillLayout>;
  }
  const chip = () => document.querySelector<HTMLElement>('[data-workspace-edge-panel="fold"]')!;
  const top = () => chip().closest<HTMLElement>('[data-workspace-edge="top"]')!;
  /** The top row's own element: the strip and the scroll buttons over its ends. */
  const topRow = () => top().parentElement!;
  const end = () => chip().closest<HTMLElement>('[data-drill-path-end]')!;
  const frame = () => document.querySelector<HTMLElement>('[data-workspace-frame]')!;
  const root = () => document.querySelector<HTMLElement>('[data-panel-workspace]')!;
  const floating = () => document.querySelector<HTMLElement>('[data-dock-floating="fold"]');
  const collapse = async () => {
    await userEvent.click(screen.getByRole('button', { name: '접는 패널 동작' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: '위로 접기' }));
    await waitFor(() => expect(chip()).not.toBeNull());
  };
  let observer = installResizeObserver();
  beforeEach(() => { observer = installResizeObserver(); observer.resize(1200, 600); mounts = 0; });
  afterEach(() => observer.restore());

  function Workspace({ name, nested }: { name: string; nested?: ReactNode }) {
    const declarations: PanelWorkspaceProps['panels'] = [
      { id: 'base', title: text(name), primary: true, render: () => <><p>{name} 본문</p>{nested}</> },
      { id: 'fold', title: text(`${name} 접기`), render: () => <p>{name} 접힌 본문</p> },
    ];
    return <PanelWorkspace panels={declarations} presets={presets} initialPreset="default" initialMode="fit"
      persistKey={name} persistenceScope="end" label={text(name)} />;
  }

  async function collapseNamed(name: string) {
    await userEvent.click(await screen.findByRole('button', { name: `${name} 접기 동작` }));
    await userEvent.click(await screen.findByRole('menuitem', { name: '위로 접기' }));
    return screen.findByRole('button', { name: `${name} 접기` });
  }

  it('keeps the focused path and the same host through claim, release and StrictMode replacement', async () => {
    function Fixture() {
      const [owner, setOwner] = useState<'first' | 'second' | null>(null);
      return <><button onClick={() => setOwner('first')}>Mount</button><button onClick={() => setOwner(null)}>Release</button>
        <button onClick={() => setOwner('second')}>Replace</button>
        <DrillLayout><StrictMode>{owner && <Workspace key={owner} name={owner} />}</StrictMode></DrillLayout></>;
    }
    mount('/mars/source?v=1&drillRoom=PHOTO', <Fixture />);
    const nav = screen.getByRole('navigation', { name: '드릴 경로' });
    const step = within(nav).getByRole('button', { current: 'step' });
    step.focus();
    fireEvent.click(screen.getByRole('button', { name: 'Mount' }));
    expect(step).toHaveFocus();
    const first = await collapseNamed('first');
    expect(screen.getByRole('navigation', { name: '드릴 경로' })).toBe(nav);
    const host = first.closest('[data-workspace-edge-slot]');
    expect(host).not.toBeNull();
    step.focus();
    fireEvent.click(screen.getByRole('button', { name: 'Release' }));
    expect(step).toHaveFocus();
    expect(host).toBeInTheDocument();
    expect(first).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Replace' }));
    const second = await collapseNamed('second');
    expect(host).toContainElement(second);
    expect(screen.getByRole('navigation', { name: '드릴 경로' })).toBe(nav);
  });

  it('keeps the chip host and returns peek focus across depth 0, where the summary is hidden', async () => {
    function Fixture() {
      const drill = useDrill();
      return <Tree summary="요약"><button onClick={() => drill.enter('drillRoom', 'PHOTO')}>Enter depth</button></Tree>;
    }
    mount('/mars/source?v=1&drillRoom=PHOTO', <Fixture />);
    await screen.findByRole('textbox', { name: 'Notes' });
    await collapse();
    const nav = screen.getByRole('navigation', { name: '드릴 경로' });
    const folded = chip();
    const host = folded.closest('[data-workspace-edge-slot]');
    await userEvent.click(folded);
    await waitFor(() => expect(floating()).not.toBeNull());
    fireEvent.click(within(nav).getByRole('button', { name: '전체' }));
    expect(screen.queryByRole('navigation', { name: '드릴 경로' })).toBeNull();
    expect(screen.queryByText('요약')).toBeNull();
    expect(host).toContainElement(folded);
    expect(chip()).toBe(folded);
    expect(floating()).not.toBeNull();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(folded).toHaveFocus());
    fireEvent.click(screen.getByRole('button', { name: 'Enter depth' }));
    expect(screen.getByRole('navigation', { name: '드릴 경로' })).toBe(nav);
    expect(screen.getByText('요약')).toBeVisible();
    expect(chip()).toBe(folded);
  });

  it('restores labels on the mounted toolbar when the path allocation widens', async () => {
    let allocation = 400;
    const realRect = HTMLElement.prototype.getBoundingClientRect;
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute('data-workspace-edge-measure')) return new DOMRect(0, 0, 320, 32);
      if (this.dataset.workspaceEdge === 'top') {
        // jsdom has no flex layout. Auto-width toolbars can expand only as far as their rendered contents.
        const intrinsic = this.querySelector('button[title]') ? 320 : 44;
        const width = this.classList.contains('w-full') ? allocation : Math.min(allocation, intrinsic);
        return new DOMRect(0, 0, width, 36);
      }
      return realRect.call(this);
    });
    try {
      mount('/mars/source?v=1&drillRoom=PHOTO', <Tree />);
      await screen.findByRole('textbox', { name: 'Notes' });
      await collapse();
      const folded = chip();
      expect(folded).toHaveAttribute('title', '접는 패널');
      allocation = 96;
      observer.touch(target => target === top(), allocation);
      expect(folded).not.toHaveAttribute('title');
      expect(folded).toHaveAccessibleName('접는 패널');
      allocation = 400;
      observer.touch(target => target === top(), allocation);
      expect(folded).toHaveAttribute('title', '접는 패널');
      expect(chip()).toBe(folded);
    } finally { rect.mockRestore(); }
  });

  function SiblingWorkspaces() {
    const [showFirst, setShowFirst] = useState(true);
    return <><button onClick={() => setShowFirst(value => !value)}>{showFirst ? 'Remove owner' : 'Remount owner'}</button>
      <DrillLayout>{showFirst && <Workspace name="first" />}<Workspace name="second" /></DrillLayout></>;
  }

  it.each(['closed', 'open'] as const)('keeps a focused fallback chip in place when the owner unmounts with peek %s', async peek => {
    mount('/mars/source?v=1&drillRoom=PHOTO', <SiblingWorkspaces />);
    const second = await collapseNamed('second');
    const fallback = second.closest('[data-panel-workspace]')!;
    expect(fallback).toBe(screen.getByText('second 본문').closest('[data-panel-workspace]'));
    const first = await collapseNamed('first');
    const host = first.closest('[data-workspace-edge-slot]');
    expect(host).not.toBeNull();
    expect(first).toHaveFocus();
    expect(second.closest('[data-workspace-edge-slot]')).toBeNull();
    // jsdom has no layout. Model the fallback chip moving when the preceding workspace goes away.
    const dockLeft = 20;
    const realRect = HTMLElement.prototype.getBoundingClientRect;
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute('data-dock-layout')) return new DOMRect(dockLeft, 0, 1200, 600);
      if (this.getAttribute('aria-label') === 'second 접기' && this.hasAttribute('data-workspace-edge-panel')) {
        const left = host?.querySelector('[data-workspace-edge-panel]') ? 100 : 500;
        return new DOMRect(left, 0, 32, 32);
      }
      return realRect.call(this);
    });
    try {
      if (peek === 'open') {
        await userEvent.click(second);
        await waitFor(() => expect(drawnBounds(floating()!, 1200, 600).x).toBe(80));
      } else {
        act(() => second.focus());
      }
      expect(second).toHaveFocus();
      // The owner disappears without an outside pointer event or moving focus to the fixture control.
      fireEvent.click(screen.getByRole('button', { name: 'Remove owner' }));
      if (peek === 'open') {
        const currentChip = screen.getByRole('button', { name: 'second 접기' });
        expect(currentChip).toHaveAttribute('aria-expanded', 'true');
        expect(currentChip.getBoundingClientRect().left - dockLeft).toBe(480);
        expect(drawnBounds(floating()!, 1200, 600).x).toBe(currentChip.getBoundingClientRect().left - dockLeft);
      }
      expect(second).toHaveFocus();
      expect(fallback).toContainElement(second);
      expect(host).toBeInTheDocument();
      expect(host).toBeEmptyDOMElement();
      if (peek === 'open') {
        await userEvent.keyboard('{Escape}');
        await waitFor(() => {
          expect(floating()).toBeNull();
          expect(second).toHaveFocus();
        });
      }
    } finally {
      rect.mockRestore();
    }
  });

  it('keeps the first sibling as owner when only its StrictMode effects replay', async () => {
    function Fixture() {
      const [show, setShow] = useState(false);
      return <><button onClick={() => setShow(true)}>Mount siblings</button>
        <DrillLayout><StrictMode>{show && <Workspace name="first" />}</StrictMode>{show && <Workspace name="second" />}</DrillLayout></>;
    }
    mount('/mars/source?v=1&drillRoom=PHOTO', <Fixture />);
    fireEvent.click(screen.getByRole('button', { name: 'Mount siblings' }));
    const first = await collapseNamed('first');
    const second = await collapseNamed('second');
    expect(first.closest('[data-workspace-edge-slot]')).not.toBeNull();
    expect(second.closest('[data-panel-workspace]')).toBe(screen.getByText('second 본문').closest('[data-panel-workspace]'));
  });

  it('lets a remounted workspace claim the free slot while a fallback sibling stays mounted', async () => {
    mount('/mars/source?v=1&drillRoom=PHOTO', <SiblingWorkspaces />);
    const second = await collapseNamed('second');
    const host = document.querySelector('[data-workspace-edge-slot]');
    expect(host).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Remove owner' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remount owner' }));
    const first = await collapseNamed('first');
    expect(host).toContainElement(first);
    expect(second).toBeInTheDocument();
  });

  it('keeps all nested workspaces in fallback rows until a nearer DrillLayout offers a new slot', async () => {
    mount('/mars/source?v=1&drillRoom=PHOTO', <DrillLayout>
      <Workspace name="outer" nested={<Workspace name="middle" nested={<>
        <Workspace name="third" />
        <DrillLayout><Workspace name="nearest" /></DrillLayout>
      </>} />} />
    </DrillLayout>);
    const third = await collapseNamed('third');
    expect(third.closest('[data-panel-workspace]')).toBe(screen.getByText('third 본문').closest('[data-panel-workspace]'));
    const outer = await collapseNamed('outer');
    expect(outer.closest('[data-panel-workspace]')).toBeNull();
    expect(outer).toHaveFocus();
    const nearest = await collapseNamed('nearest');
    const innerHost = nearest.closest('[data-workspace-edge-slot]');
    expect(innerHost).not.toBeNull();
    expect(innerHost?.closest('[data-panel-workspace]')).toBe(screen.getByText('middle 본문').closest('[data-panel-workspace]'));
    expect(innerHost).not.toBe(outer.closest('[data-workspace-edge-slot]'));
  });

  it('draws the top chips at the end of the path row, outside a frame without card classes, and remounts no panel', async () => {
    mount('/mars/source?v=1&drillRoom=PHOTO', <Tree />);
    await screen.findByRole('textbox', { name: 'Notes' });
    const notes = screen.getByRole('textbox', { name: 'Notes' });
    await collapse();
    const nav = screen.getByRole('navigation', { name: '드릴 경로' });
    expect(screen.getByRole('button', { current: 'step' })).toHaveAccessibleName('공정: PHOTO');
    expect(end().parentElement).toBe(nav.parentElement);
    expect(nav.nextElementSibling).toBe(end());
    expect(end()).toHaveClass('justify-end');
    expect(chip().textContent).toBe('접접는 패널');
    expect(root()).not.toContainElement(chip());
    expect(frame().className).not.toMatch(/rounded-card|border/);
    expect(screen.getByRole('textbox', { name: 'Notes' })).toBe(notes);
    expect(mounts).toBe(1);
  });

  it('depth 0: no chips leaves no row and no gap; chips show alone at the right end', async () => {
    const view = mount('/mars/source?v=1', <Tree />);
    await screen.findByRole('textbox', { name: 'Notes' });
    const layout = view.container.firstElementChild!;
    expect(Array.from(layout.children).filter(child => !child.hasAttribute('hidden'))).toHaveLength(1);
    const host = layout.querySelector('[data-workspace-edge-slot]');
    expect(host).not.toBeVisible();
    expect(document.querySelector('[data-drill-path-end]')).toBeNull();
    await collapse();
    expect(screen.queryByRole('navigation', { name: '드릴 경로' })).toBeNull();
    expect(Array.from(layout.children).filter(child => !child.hasAttribute('hidden'))).toHaveLength(2);
    expect(end().parentElement?.parentElement).toBe(layout);
    expect(end()).toContainElement(top());
    expect(host).toBe(topRow().parentElement);
    expect(end().previousElementSibling).not.toBeVisible();
  });

  it('keeps the summary before the chips', async () => {
    mount('/mars/source?v=1&drillRoom=PHOTO', <Tree summary="요약" />);
    await screen.findByRole('textbox', { name: 'Notes' });
    await collapse();
    const summary = screen.getByText('요약');
    expect(summary.parentElement).toBe(end());
    expect(topRow().parentElement).toHaveAttribute('data-workspace-edge-slot');
    expect(summary.compareDocumentPosition(top()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('gives the path the width: tight chips fall back to icons with the name in aria-label and title tooltip', async () => {
    const realRect = HTMLElement.prototype.getBoundingClientRect;
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute('data-workspace-edge-measure')) return new DOMRect(0, 0, 320, 32);
      if (this.dataset.workspaceEdge === 'top') return new DOMRect(0, 0, 40, 36);
      return realRect.call(this);
    });
    try {
      mount('/mars/source?v=1&drillRoom=PHOTO', <Tree />);
      await screen.findByRole('textbox', { name: 'Notes' });
      await collapse();
      await waitFor(() => expect(chip()).toHaveTextContent(/^접$/));
      expect(chip()).toHaveAttribute('aria-label', '접는 패널');
      expect(chip()).not.toHaveAttribute('title');
    } finally { rect.mockRestore(); }
  });

  it('a chip outside the workspace root still closes its peek on re-click, and Esc returns focus to it', async () => {
    mount('/mars/source?v=1&drillRoom=PHOTO', <Tree />);
    await screen.findByRole('textbox', { name: 'Notes' });
    await collapse();
    expect(root().contains(chip())).toBe(false);
    await userEvent.click(chip());
    await waitFor(() => expect(floating()).not.toBeNull());
    await userEvent.click(chip());
    await waitFor(() => expect(floating()).toBeNull());
    await userEvent.click(chip());
    await waitFor(() => expect(floating()).not.toBeNull());
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(floating()).toBeNull());
    expect(chip()).toHaveFocus();
    // Collapsing from the panel menu moves focus to that panel's chip, where it now sits.
    await userEvent.click(screen.getByRole('button', { name: '숨긴 패널 0' })).catch(() => undefined);
  });

  it('focus after a menu collapse lands on the chip in the path row', async () => {
    mount('/mars/source?v=1&drillRoom=PHOTO', <Tree />);
    await screen.findByRole('textbox', { name: 'Notes' });
    await collapse();
    expect(chip()).toHaveFocus();
  });

  it('a workspace nested in a panel draws its own plain row; the outer one keeps the path row', async () => {
    const inner: PanelWorkspaceProps['panels'] = [
      { id: 'inner', title: text('안쪽'), primary: true, render: () => <p>안쪽 본문</p> },
      { id: 'innerFold', title: text('안쪽 접는 패널'), render: () => <p>안쪽 접힌 본문</p> },
    ];
    const nested: PanelWorkspaceProps['panels'] = panels.map(panel => panel.id === 'base'
      ? { ...panel, render: () => <PanelWorkspace panels={inner} presets={[{ id: 'default', label: text('안쪽'), layout: row([1, 1], group(['inner']), group(['innerFold'])) }]} initialPreset="default" initialMode="fit" persistKey="inner" persistenceScope="end" label={text('안쪽 영역')} /> }
      : panel);
    mount('/mars/source?v=1&drillRoom=PHOTO', <DrillLayout fill>
      <PanelWorkspace panels={nested} presets={presets} initialPreset="default" initialMode="fit" persistKey="drill" persistenceScope="end" label={text('작업 영역')} />
    </DrillLayout>);
    await screen.findByText('안쪽 본문');
    await collapse();
    expect(end()).toContainElement(chip());
    await userEvent.click(screen.getByRole('button', { name: '안쪽 접는 패널 동작' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: '위로 접기' }));
    const innerChip = document.querySelector<HTMLElement>('[data-workspace-edge-panel="innerFold"]')!;
    await waitFor(() => expect(innerChip).not.toBeNull());
    const innerRoot = innerChip.closest<HTMLElement>('[data-panel-workspace]')!;
    expect(innerChip.closest('[data-drill-path-end]')).toBeNull();
    expect(innerChip.closest('[data-workspace-edge-row]')!.parentElement).toBe(innerRoot);
    expect(root()).toContainElement(innerRoot);
    expect(document.querySelectorAll('[data-workspace-edge="top"]')).toHaveLength(2);
    expect(end()).toContainElement(chip());
  });
});

describe('DrillLayout focus recovery on browser Back (#4819)', () => {
  it('moves focus to the current step chip when browser Back removes the focused step chip', async () => {
    const user = userEvent.setup();
    function Page() {
      const drill = useDrill();
      return <PlatformPage><DrillLayout>
        <button type="button" onClick={() => drill.enter('drillStgroup', 'A')}>enter-stgroup</button>
      </DrillLayout></PlatformPage>;
    }
    mount('/mars/source?v=1&drillRoom=PHOTO', <Page />);
    const enter = screen.getByRole('button', { name: 'enter-stgroup' });
    enter.focus();
    await user.keyboard('{Enter}');
    const secondChip = await screen.findByRole('button', { name: 'StGroup: A' });
    secondChip.focus();
    expect(secondChip).toHaveFocus();
    act(() => {
      window.history.replaceState(null, '', '/mars/source?v=1&drillRoom=PHOTO');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(screen.getByRole('button', { name: '공정: PHOTO' })).toHaveFocus();
  });

  it('moves focus to the page title when browser Back removes the last step chip', async () => {
    const user = userEvent.setup();
    function Page() {
      const drill = useDrill();
      return <PlatformPage><DrillLayout>
        <button type="button" onClick={() => drill.enter('drillRoom', 'PHOTO')}>enter-room</button>
      </DrillLayout></PlatformPage>;
    }
    mount('/mars/source?v=1', <Page />);
    const enter = screen.getByRole('button', { name: 'enter-room' });
    enter.focus();
    await user.keyboard('{Enter}');
    const firstChip = await screen.findByRole('button', { name: '공정: PHOTO' });
    firstChip.focus();
    expect(firstChip).toHaveFocus();
    act(() => {
      window.history.replaceState(null, '', '/mars/source?v=1');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(screen.getByRole('heading', { level: 1, name: '생산성 개요' })).toHaveFocus();
  });

  it('does not steal focus moved elsewhere when browser Back removes a step chip', async () => {
    const user = userEvent.setup();
    function Page() {
      const drill = useDrill();
      return <PlatformPage><DrillLayout>
        <button type="button" onClick={() => drill.enter('drillStgroup', 'A')}>enter-stgroup</button>
        <button type="button">stay-here</button>
      </DrillLayout></PlatformPage>;
    }
    mount('/mars/source?v=1&drillRoom=PHOTO', <Page />);
    const enter = screen.getByRole('button', { name: 'enter-stgroup' });
    enter.focus();
    await user.keyboard('{Enter}');
    await screen.findByRole('button', { name: 'StGroup: A' });
    const stay = screen.getByRole('button', { name: 'stay-here' });
    stay.focus();
    act(() => {
      window.history.replaceState(null, '', '/mars/source?v=1&drillRoom=PHOTO');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(stay).toHaveFocus();
  });

  it('moves focus to the current step chip when browser Back removes a step with an open sibling portal', async () => {
    mount('/mars/source?v=1&drillRoom=PHOTO&drillStgroup=A', <PlatformPage><DrillLayout siblings={siblings}><p>본문</p></DrillLayout></PlatformPage>);
    openMenu('StGroup 바꾸기');
    const option = await screen.findByRole('menuitemradio', { name: /A/ });
    option.focus();
    expect(option).toHaveFocus();
    act(() => {
      window.history.replaceState(null, '', '/mars/source?v=1&drillRoom=PHOTO');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(screen.getByRole('button', { name: '공정: PHOTO' })).toHaveFocus();
  });

  it('moves focus to the current step chip when browser Back removes the compressed middle-step menu while open', async () => {
    mount('/mars/source?v=1&drillRoom=PHOTO&drillStgroup=A&drillLine=L1&drillEquipment=E1', <PlatformPage><DrillLayout><p>본문</p></DrillLayout></PlatformPage>);
    openMenu('가운데 단계');
    const item = await screen.findByRole('menuitem', { name: '공정: PHOTO' });
    item.focus();
    expect(item).toHaveFocus();
    act(() => {
      window.history.replaceState(null, '', '/mars/source?v=1&drillRoom=PHOTO&drillStgroup=A');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(screen.getByRole('button', { name: 'StGroup: A' })).toHaveFocus();
  });

  it('keeps focus inside the open compressed menu when browser Back removes only its focused item at depth 5', async () => {
    const user = userEvent.setup();
    const deepKeys = ['a', 'b', 'c', 'd', 'e'];
    const deepRegistry = createRegistry({
      spaces: [testSpace()],
      groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
      menus: [
        entry({ id: 'home', path: '/', primary: true }),
        entry({ id: 'deep', path: '/deep', pageKeys: deepKeys, contextResetKeys: deepKeys, drill: { levels: deepKeys.map(key => level(key, key, key)) } }),
      ],
    });
    const stepOptions = vi.fn();
    window.history.replaceState(null, '', '/mars/deep?v=1&a=1&b=2&c=3&d=4&e=5');
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={deepRegistry}><PlatformPage><DrillLayout stepOptions={stepOptions}><p>본문</p></DrillLayout></PlatformPage></PlatformProvider></I18nProvider>);
    openMenu('가운데 단계');
    const third = await screen.findByRole('menuitem', { name: 'c: 3' });
    third.focus();
    expect(third).toHaveFocus();
    act(() => {
      window.history.replaceState(null, '', '/mars/deep?v=1&a=1&b=2&c=3&d=4');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    const menu = screen.getByRole('menu');
    expect(menu).toContainElement(document.activeElement as HTMLElement);
    expect(screen.queryByRole('menuitem', { name: 'c: 3' })).toBeNull();
    if (document.activeElement === menu) await user.keyboard('{Home}');
    await user.keyboard('{Enter}');
    expect(window.location.search).toBe('?v=1&a=1');
    expect(stepOptions).toHaveBeenCalledTimes(1);
    expect(stepOptions.mock.calls[0]?.[0].map((s: { key: string }) => s.key)).toEqual(['a']);
  });

  it.each([
    ['compressed', 'escape'],
    ['compressed', 'outside'],
    ['compressed', 'select'],
    ['sibling', 'escape'],
    ['sibling', 'outside'],
    ['sibling', 'select'],
  ] as const)('places focus after closing %s menu via %s', async (kind, how) => {
    const user = userEvent.setup();
    const withEquipment = { ...siblings, drillEquipment: [{ value: 'E1' }, { value: 'E2' }] };
    mount('/mars/source?v=1&drillRoom=PHOTO&drillStgroup=A&drillLine=L1&drillEquipment=E1',
      <PlatformPage><DrillLayout siblings={withEquipment}><button type="button">outside</button></DrillLayout></PlatformPage>);
    const triggerName = kind === 'compressed' ? '가운데 단계' : '설비 바꾸기';
    const outside = screen.getByRole('button', { name: 'outside' });
    openMenu(triggerName);
    const firstItem = kind === 'compressed'
      ? await screen.findByRole('menuitem', { name: '공정: PHOTO' })
      : await screen.findByRole('menuitemradio', { name: 'E2' });
    firstItem.focus();
    expect(firstItem).toHaveFocus();
    if (how === 'escape') {
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
      expect(screen.getByRole('button', { name: triggerName })).toHaveFocus();
    } else if (how === 'outside') {
      await act(async () => {
        outside.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }));
      });
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
      expect(screen.getByRole('button', { name: triggerName })).toHaveFocus();
    } else {
      await user.keyboard('{Enter}');
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
      const expectedStep = kind === 'compressed' ? '공정: PHOTO' : '설비: E2';
      expect(screen.getByRole('button', { name: expectedStep })).toHaveFocus();
    }
  });
});
