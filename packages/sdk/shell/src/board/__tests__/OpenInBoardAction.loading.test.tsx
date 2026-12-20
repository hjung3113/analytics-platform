import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, expect, it, vi } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { reloadApp } from '../../frame/reload';

vi.mock('../../frame/reload', () => ({ reloadApp: vi.fn() }));

let releaseImport: (() => void) | undefined;

async function setup({ loadPart, guard = false }: {
  loadPart?: () => Promise<{ default: () => null }>;
  guard?: boolean;
} = {}) {
  vi.resetModules();
  const attempt = vi.fn();
  let finish!: (error?: Error) => void;
  const gate = new Promise<void>((resolve, reject) => {
    finish = error => { if (error) reject(error); else resolve(); };
  });
  releaseImport = finish;
  let renderError: Error | undefined;
  vi.doMock('../OpenInBoardDialog', async importOriginal => {
    attempt();
    await gate;
    const { default: Body } = await importOriginal<typeof import('../OpenInBoardDialog')>();
    return { default: (props: Parameters<typeof Body>[0]) => {
      if (renderError) throw renderError;
      return <Body {...props} />;
    } };
  });
  const [
    { createRegistry, I18nProvider, PlatformProvider, screenModule, useUnsavedGuard },
    { memoryStorage, noContext, testAdapter, testSession, testSpace },
    { PlatformPage },
    { OpenInBoardAction },
    { screenPart },
    { useLeaveRequest },
  ] = await Promise.all([
    import('@ap/kernel'),
    import('@ap/kernel/testing'),
    import('@ap/components'),
    import('../OpenInBoardAction'),
    import('../../frame/screenPart'),
    import('@ap/kernel/host'),
  ]);
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  window.history.replaceState(null, '', '/mars/fixture');
  function FixturePage() {
    useUnsavedGuard(guard);
    const leave = useLeaveRequest();
    return <PlatformPage><p>page body</p>
      {leave && <button onClick={leave.confirm}>Confirm leaving</button>}
    </PlatformPage>;
  }
  const registry = createRegistry({
    spaces: [testSpace({ homeMenuId: 'fixture' })],
    groups: [{ id: groupId('fixture'), label: { ko: '그룹', en: 'Group' }, icon: House, space: spaceId('mars') }],
    menus: [{
      id: 'fixture', group: groupId('fixture'), label: { ko: '화면', en: 'Screen' }, description: { ko: '', en: '' },
      path: '/fixture', icon: House, primary: true, permission: 'platform:view', requiresScope: false, context: { ...noContext, time: 'apply' },
      pageType: 'analysis', features: { export: false, savedView: false, annotate: false, compare: false, board: true }, pageKeys: [],
      component: screenModule(async () => ({ default: FixturePage })),
    }],
  });
  const session = testSession(['platform:view']);
  const Part = loadPart && screenPart(loadPart);
  const Outlet = guard ? (await import('../../routing/RouteOutlet')).RouteOutlet : FixturePage;
  render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry}
    slots={{ boardEntry: <OpenInBoardAction /> }}><Outlet />{Part && <Part />}</PlatformProvider></I18nProvider>);
  const more = await screen.findByRole('button', { name: '더보기' });
  const openMenu = () => {
    fireEvent.click(more);
    return screen.getByRole('button', { name: '분석 보드에 열기…' });
  };
  return {
    more, openMenu, attempt,
    finish: async (error?: Error) => {
      await waitFor(() => expect(attempt).toHaveBeenCalledTimes(1));
      await act(async () => {
        finish(error);
        await vi.dynamicImportSettled();
      });
    },
    setRenderError: (error?: Error) => { renderError = error; },
  };
}

afterEach(async () => {
  // A dismissal or failing assertion may leave an import in flight. Drain it before replacing the mock.
  await act(async () => {
    releaseImport?.();
    await vi.dynamicImportSettled();
  });
  releaseImport = undefined;
  cleanup();
  vi.doUnmock('../OpenInBoardDialog');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.mocked(reloadApp).mockClear();
  window.history.replaceState(null, '', '/');
});

const name = '분석 보드에 열기';

it('focuses a named modal on activation and Escape returns focus before the import settles', async () => {
  const { more, openMenu, finish } = await setup();
  fireEvent.click(openMenu());
  const dialog = screen.getByRole('dialog', { name });
  expect(dialog.contains(document.activeElement)).toBe(true);
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  await waitFor(() => expect(more).toHaveFocus());
  await finish();
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('stays dismissed when the held import resolves after Cancel', async () => {
  const { more, openMenu, finish } = await setup();
  fireEvent.click(openMenu());
  const cancel = screen.getByRole('button', { name: '취소' });
  fireEvent.click(cancel);
  await waitFor(() => expect(more).toHaveFocus());
  await finish();
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('shares one import and one dialog surface across a double activation and the content handoff', async () => {
  const { openMenu, attempt, finish } = await setup();
  expect(attempt).not.toHaveBeenCalled();
  const action = openMenu();
  act(() => {
    action.click();
    action.click();
  });
  const [pending] = screen.getAllByRole('dialog', { name });
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
  within(pending).getByRole('button', { name: '취소' }).focus();
  await finish();
  const radio = await within(pending).findByRole('radio', { name: '새 시트' });
  expect(radio).toBeChecked();
  expect(radio).toHaveFocus();
  expect(screen.getByRole('dialog', { name })).toBe(pending);
  expect(attempt).toHaveBeenCalledTimes(1);
});

it('keeps focus on the close button when the destination choices arrive', async () => {
  const { openMenu, finish } = await setup();
  fireEvent.click(openMenu());
  const dialog = screen.getByRole('dialog', { name });
  const close = within(dialog).getByRole('button', { name: '닫기' });
  close.focus();
  await finish();
  expect(await within(dialog).findByRole('radio', { name: '새 시트' })).toBeVisible();
  expect(close).toHaveFocus();
});

it('keeps a cached import failure in the dialog with working reload and dismissal', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const { more, openMenu, attempt, finish } = await setup();
  fireEvent.click(openMenu());
  const pending = screen.queryByRole('dialog', { name });
  await finish(new ReferenceError('fixture import evaluation failed'));
  await screen.findByText('항목을 불러오지 못했습니다.');
  const failed = screen.getByRole('dialog', { name });
  expect(failed).toBe(pending);
  expect(failed.contains(document.activeElement)).toBe(true);
  fireEvent.click(within(failed).getByRole('button', { name: '새로고침' }));
  expect(reloadApp).toHaveBeenCalledTimes(1);
  fireEvent.click(within(failed).getByRole('button', { name: '취소' }));
  await waitFor(() => expect(more).toHaveFocus());
  expect(attempt).toHaveBeenCalledTimes(1);
});

it('retries a loaded body render without reloading the document or importing again', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const { openMenu, finish, setRenderError, attempt } = await setup();
  fireEvent.click(openMenu());
  setRenderError(new Error('fixture render failed'));
  await finish();
  const retry = await screen.findByRole('button', { name: '다시 시도' });
  const dialog = screen.getByRole('dialog', { name });
  setRenderError();
  fireEvent.click(retry);
  expect(await within(dialog).findByRole('radio', { name: '새 시트' })).toBeVisible();
  expect(screen.getByRole('dialog', { name })).toBe(dialog);
  expect(reloadApp).not.toHaveBeenCalled();
  expect(attempt).toHaveBeenCalledTimes(1);
});

it('downloads the destination choices only when the dialog is asked for', async () => {
  const { openMenu, attempt, finish } = await setup();
  const action = openMenu();
  await act(() => vi.dynamicImportSettled());
  // A download nobody asked for could fail on its own: the Host would announce a new version and the dialog would inherit the failure.
  expect(attempt).not.toHaveBeenCalled();
  fireEvent.click(action);
  await finish();
  expect(attempt).toHaveBeenCalledTimes(1);
  expect(await screen.findByRole('radio', { name: '새 시트' })).toBeVisible();
});

it('reloads a failed import in another screen part without attempting the cached module again', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const load = vi.fn().mockRejectedValue(new ReferenceError('fixture shared evaluation failed'));
  await setup({ loadPart: load });
  fireEvent.click(await screen.findByRole('button', { name: '다시 시도' }));
  expect(reloadApp).toHaveBeenCalledTimes(1);
  expect(load).toHaveBeenCalledTimes(1);
});

it('keeps the source live for the leave guard and gives the board arrival focus on approval', async () => {
  const { openMenu, finish } = await setup({ guard: true });
  fireEvent.click(openMenu());
  await finish();
  const dialog = screen.getByRole('dialog', { name });
  fireEvent.click(await within(dialog).findByRole('button', { name: '열기' }));
  expect(window.location.pathname).toBe('/mars/fixture');
  expect(screen.queryByRole('dialog', { name })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Confirm leaving' }));
  const heading = await screen.findByRole('heading', { name: '분석 보드' });
  expect(window.location.pathname).toBe('/board');
  await waitFor(() => expect(heading).toHaveFocus());
});
