import { StrictMode, useState, type ReactNode } from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { installResizeObserver } from '../../dock/__tests__/harness';
import { useReportQueryBarStatus } from '../../filters/QueryBarStatus';
import { PanelWorkspace } from '../../workspace/PanelWorkspace';
import { DrillLayout, type DrillSiblings } from '../DrillLayout';
import { PlatformPage } from '../PlatformPage';
import { WorkspaceQueryBarRow } from '../WorkspaceQueryBar';

const observer = installResizeObserver();
afterAll(() => observer.restore());

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  observer.resize(1200, 600);
  window.history.replaceState(null, '', '/');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });

function makeRegistry({ navHidden = false } = {}) {
  return createRegistry({
    spaces: [testSpace()],
    groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
    menus: [
      {
        id: 'home', group: groupId('overview'), primary: true, path: '/', navHidden,
        label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, icon: House,
        permission: 'platform:view', requiresScope: false,
        context: { ...noContext, time: 'apply' }, query: { mode: 'apply' },
        features: { export: false, savedView: false, annotate: false, compare: false },
        pageType: 'analysis', pageKeys: [],
      },
      {
        id: 'drill', group: groupId('overview'), path: '/drill',
        label: { ko: '드릴', en: 'Drill' }, description: { ko: '', en: '' }, icon: House,
        permission: 'platform:view', requiresScope: false,
        context: noContext,
        features: { export: false, savedView: false, annotate: false, compare: false },
        pageType: 'overview', pageKeys: ['drillRoom', 'drillStgroup'], contextResetKeys: ['drillRoom', 'drillStgroup'],
        drill: {
          levels: [
            { key: 'drillRoom', label: { ko: '공정', en: 'Process' } },
            { key: 'drillStgroup', label: { ko: 'StGroup', en: 'StGroup' } },
          ],
        },
      },
    ],
  });
}

function QueryBarSlot({ showHandle = true }: { showHandle?: boolean }) {
  useReportQueryBarStatus({ folded: true, editing: false, reasonKeys: [] });
  const [pinTarget, setPinTarget] = useState<HTMLDivElement | null>(null);
  return <>
    <section aria-label="조회 조건">
      <WorkspaceQueryBarRow render={active => active
        ? <WorkspaceQueryBarRow line={{
            query: [], queryOpen: false, queryEditorId: 'q', onQueryChip: () => {},
            queryHandle: showHandle ? <button type="button">조회 조건</button> : null,
            actions: null, pinnedTarget: pinTarget, chip: { query: '', page: '' },
          }} />
        : <WorkspaceQueryBarRow />} />
    </section>
    <div ref={setPinTarget} />
  </>;
}

function Workspace() {
  return <PanelWorkspace persistKey="detach-focus" label={{ ko: '작업 영역', en: 'Workspace' }} initialPreset="default" initialMode="fit"
    panels={[{ id: 'chart', primary: true, title: { ko: '차트', en: 'Chart' }, render: () => <p>chart</p> }]}
    presets={[{ id: 'default', label: { ko: '기본', en: 'Default' }, layout: { type: 'group', panels: ['chart'] } }]} />;
}

describe('WorkspaceQueryBar page.extension detach focus fallback (#3684 site 1)', () => {
  function mountLine({ showHandle = true, strict = false } = {}) {
    let setHasExtension: ((next: boolean) => void) | undefined;
    function Host() {
      const [hasExtension, update] = useState(true);
      setHasExtension = update;
      return <PlatformPage layout="fill"
        contextExtension={hasExtension ? <label>메모<input type="text" aria-label="페이지 메모" /></label> : null}
        queryBarExtension={{ appliedPageSummary: [] }}>
        <Workspace />
      </PlatformPage>;
    }
    const registry = makeRegistry();
    const ui: ReactNode = <I18nProvider>
      <PlatformProvider adapter={adapter} registry={registry} slots={{ contextBar: <QueryBarSlot showHandle={showHandle} /> }}>
        <Host />
      </PlatformProvider>
    </I18nProvider>;
    render(strict ? <StrictMode>{ui}</StrictMode> : ui);
    return { setHasExtension: (next: boolean) => act(() => setHasExtension?.(next)) };
  }

  it('moves focus to the query bar first enabled button when the focused page conditions trigger disappears', async () => {
    const { setHasExtension } = mountLine();
    const trigger = await screen.findByRole('button', { name: '페이지 조건' });
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    setHasExtension(false);

    expect(screen.queryByRole('button', { name: '페이지 조건' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '조회 조건' }));
  });

  it('moves focus to the query bar first enabled button when page.extension disappears while its popover holds focus', async () => {
    const user = userEvent.setup();
    const { setHasExtension } = mountLine();
    const trigger = await screen.findByRole('button', { name: '페이지 조건' });
    await user.click(trigger);
    const input = await screen.findByLabelText('페이지 메모');
    input.focus();
    expect(document.activeElement).toBe(input);

    setHasExtension(false);

    expect(screen.queryByRole('button', { name: '페이지 조건' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '조회 조건' }));
  });

  it('moves focus to the query bar first enabled button when page.extension disappears while pinned inline holds focus', async () => {
    const user = userEvent.setup();
    const { setHasExtension } = mountLine();
    const trigger = await screen.findByRole('button', { name: '페이지 조건' });
    await user.click(trigger);
    await user.click(await screen.findByRole('button', { name: '편집기 고정' }));
    const input = await screen.findByLabelText('페이지 메모');
    input.focus();
    expect(document.activeElement).toBe(input);

    setHasExtension(false);

    expect(screen.queryByRole('button', { name: '페이지 조건' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '조회 조건' }));
  });

  it('falls back to the workspace layout button when the query handle is absent', async () => {
    const { setHasExtension } = mountLine({ showHandle: false });
    const trigger = await screen.findByRole('button', { name: '페이지 조건' });
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    setHasExtension(false);

    expect(screen.queryByRole('button', { name: '페이지 조건' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '배치' }));
  });

  it('falls back to page content when page.extension disappears and no enabled button remains on the query row', async () => {
    let setHasExtension: ((next: boolean) => void) | undefined;
    function BareLineHost() {
      const [hasExtension, update] = useState(true);
      setHasExtension = update;
      return <PlatformPage layout="flow"
        contextExtension={hasExtension ? <label>메모<input type="text" aria-label="페이지 메모" /></label> : null}
        queryBarExtension={{ appliedPageSummary: [] }}>
        <p>body</p>
      </PlatformPage>;
    }
    const liveRegistry = createRegistry({
      spaces: [testSpace()],
      groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
      menus: [{
        id: 'home', group: groupId('overview'), primary: true, path: '/',
        label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, icon: House,
        permission: 'platform:view', requiresScope: false,
        context: noContext,
        features: { export: false, savedView: false, annotate: false, compare: false },
        pageType: 'overview', pageKeys: [],
      }],
    });
    render(<I18nProvider>
      <PlatformProvider adapter={adapter} registry={liveRegistry} slots={{ contextBar: <QueryBarSlot showHandle={false} /> }}>
        <BareLineHost />
      </PlatformProvider>
    </I18nProvider>);
    const trigger = await screen.findByRole('button', { name: '페이지 조건' });
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    act(() => setHasExtension?.(false));

    expect(screen.queryByRole('button', { name: '페이지 조건' })).toBeNull();
    expect(document.querySelector('[data-workspace-query-row] button:not(:disabled)')).toBeNull();
    expect(document.activeElement).toBe(document.querySelector('[data-platform-page-content]'));
  });

  it('leaves focus on body in StrictMode when the trigger was blurred before page.extension disappeared', async () => {
    const { setHasExtension } = mountLine({ strict: true });
    const trigger = await screen.findByRole('button', { name: '페이지 조건' });
    trigger.focus();
    trigger.blur();
    expect(document.activeElement).toBe(document.body);

    setHasExtension(false);

    expect(screen.queryByRole('button', { name: '페이지 조건' })).toBeNull();
    expect(document.activeElement).toBe(document.body);
  });
});

describe('DrillLayout SiblingMenu detach focus fallback (#3684 site 2)', () => {
  const initialSiblings: DrillSiblings = {
    drillRoom: [{ value: 'PHOTO', hint: '12.0%' }, { value: 'ETCH', hint: '1.0%' }],
  };

  function mountDrill({ strict = false } = {}) {
    window.history.replaceState(null, '', '/mars/drill?v=1&drillRoom=PHOTO');
    let setSiblings: ((next: DrillSiblings) => void) | undefined;
    function Host() {
      const [siblings, update] = useState<DrillSiblings>(initialSiblings);
      setSiblings = update;
      return <DrillLayout siblings={siblings}><p>body</p></DrillLayout>;
    }
    const registry = makeRegistry();
    const ui: ReactNode = <I18nProvider>
      <PlatformProvider adapter={adapter} registry={registry}><Host /></PlatformProvider>
    </I18nProvider>;
    render(strict ? <StrictMode>{ui}</StrictMode> : ui);
    return { setSiblings: (next: DrillSiblings) => act(() => setSiblings?.(next)) };
  }

  it('moves focus to the step chip when the focused sibling menu trigger disappears', () => {
    const { setSiblings } = mountDrill();
    const trigger = screen.getByRole('button', { name: '공정 바꾸기' });
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    setSiblings({ drillRoom: [] });

    expect(screen.queryByRole('button', { name: '공정 바꾸기' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '공정: PHOTO' }));
  });

  it('moves focus to the step chip when sibling options disappear while the sibling menu is open and focused', async () => {
    const { setSiblings } = mountDrill();
    const trigger = screen.getByRole('button', { name: '공정 바꾸기' });
    act(() => { trigger.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 })); });
    const item = await screen.findByRole('menuitemradio', { name: /PHOTO/ });
    item.focus();
    expect(document.activeElement).toBe(item);

    setSiblings({ drillRoom: [] });

    expect(screen.queryByRole('button', { name: '공정 바꾸기' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '공정: PHOTO' }));
  });

  it('leaves focus on body in StrictMode when the sibling trigger was blurred before options disappeared', () => {
    const { setSiblings } = mountDrill({ strict: true });
    const trigger = screen.getByRole('button', { name: '공정 바꾸기' });
    trigger.focus();
    trigger.blur();
    expect(document.activeElement).toBe(document.body);

    setSiblings({ drillRoom: [] });

    expect(screen.queryByRole('button', { name: '공정 바꾸기' })).toBeNull();
    expect(document.activeElement).toBe(document.body);
  });
});

describe('PlatformPage favorite button detach focus fallback (#3684 site 3)', () => {
  function mountFavorite({ strict = false } = {}) {
    const visibleRegistry = makeRegistry({ navHidden: false });
    const hiddenRegistry = makeRegistry({ navHidden: true });
    let setHidden: ((next: boolean) => void) | undefined;
    function Host() {
      const [hidden, update] = useState(false);
      setHidden = update;
      return <PlatformProvider adapter={adapter} registry={hidden ? hiddenRegistry : visibleRegistry}>
        <PlatformPage title="홈"><p>본문</p></PlatformPage>
      </PlatformProvider>;
    }
    const ui: ReactNode = <I18nProvider><Host /></I18nProvider>;
    render(strict ? <StrictMode>{ui}</StrictMode> : ui);
    return { setHidden: (next: boolean) => act(() => setHidden?.(next)) };
  }

  it('moves focus to the page heading without opening its tooltip when the focused favorite button disappears', async () => {
    const { setHidden } = mountFavorite();
    const favorite = screen.getByRole('button', { name: '화면을 즐겨찾기에 추가' });
    favorite.focus();
    expect(document.activeElement).toBe(favorite);

    setHidden(true);

    await waitFor(() => expect(screen.queryByRole('button', { name: '화면을 즐겨찾기에 추가' })).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: '홈' }));
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('leaves focus on body in StrictMode when the favorite button was blurred before disappearing', () => {
    const { setHidden } = mountFavorite({ strict: true });
    const favorite = screen.getByRole('button', { name: '화면을 즐겨찾기에 추가' });
    favorite.focus();
    favorite.blur();
    expect(document.activeElement).toBe(document.body);

    setHidden(true);

    expect(screen.queryByRole('button', { name: '화면을 즐겨찾기에 추가' })).toBeNull();
    expect(document.activeElement).toBe(document.body);
  });
});
