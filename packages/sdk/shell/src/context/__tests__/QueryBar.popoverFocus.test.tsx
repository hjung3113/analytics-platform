import { useLayoutEffect, useRef, useState } from 'react';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { PaneQueryDraftProvider, PaneScreenProvider, type PaneScreen } from '@ap/kernel/host';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { GlobalContextBar } from '../GlobalContextBar';

const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{
    id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' },
    path: '/', icon: House, permission: 'platform:view', requiresScope: false,
    context: { ...noContext, time: 'apply', roomNames: 'apply' },
    query: { mode: 'apply', required: { context: ['time'] } },
    pageKeys: ['grain'], pageType: 'analysis',
    features: { export: false, savedView: false, annotate: false, compare: false },
  }, {
    id: 'other', group: groupId('overview'), label: { ko: '다른 화면', en: 'Other' }, description: { ko: '', en: '' },
    path: '/other', icon: House, permission: 'platform:view', requiresScope: false,
    context: { ...noContext, time: 'apply', roomNames: 'apply' },
    query: { mode: 'apply', required: { context: ['time'] } },
    pageKeys: ['grain'], pageType: 'analysis',
    features: { export: false, savedView: false, annotate: false, compare: false },
  }],
});

const settle = () => act(async () => { await new Promise(resolve => { setTimeout(resolve, 30); }); });

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

function NewScreenTarget() {
  const target = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => { target.current?.focus(); }, []);
  return <button ref={target} type="button">new screen target</button>;
}

function mountBoardBar(onChange = vi.fn()) {
  const session = testSession(['platform:view']);
  const adapter = testAdapter({ session: () => session });
  const initial: PaneScreen = { menuId: 'home', params: {}, query: '?scopeId=MEM&roomNames=PHOTO&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00' };
  let setPaneScreen: (next: PaneScreen) => void = () => {};
  function Harness() {
    const [pane, setPane] = useState<PaneScreen>(initial);
    setPaneScreen = setPane;
    const screens = { p1: pane };
    return (
      <I18nProvider>
        <PlatformProvider registry={registry} adapter={adapter}>
          <input aria-label="outside input" />
          <PaneQueryDraftProvider screens={screens}>
            <PaneScreenProvider paneId="p1" screen={pane} onChange={(next, how) => { onChange(next, how); setPane(next); }} onLeave={() => {}}>
              <GlobalContextBar />
              {pane.menuId !== initial.menuId && <NewScreenTarget />}
            </PaneScreenProvider>
          </PaneQueryDraftProvider>
        </PlatformProvider>
      </I18nProvider>
    );
  }
  window.history.replaceState(null, '', '/?scopeId=MEM');
  render(<Harness />);
  return { onChange, replaceScreen: (next: PaneScreen) => act(() => { setPaneScreen(next); }) };
}

describe('QueryBar board conditions popover focus (#5024)', () => {
  it('keeps focus on an outside input when the board conditions popover closes on an outside press', async () => {
    const user = userEvent.setup();
    mountBoardBar();

    const opener = screen.getByRole('button', { name: '조회 조건 펼치기' });
    await user.click(opener);
    await screen.findByRole('button', { name: '닫기' });

    const outside = screen.getByRole('textbox', { name: 'outside input' });
    await user.click(outside);
    await waitFor(() => { expect(screen.queryByRole('button', { name: '닫기' })).toBeNull(); });
    await settle();

    expect(document.activeElement === outside).toBe(true);
    await user.type(outside, 'abc');
    expect(outside).toHaveValue('abc');
  });

  it('returns focus to the disclosure button on Escape', async () => {
    const user = userEvent.setup();
    mountBoardBar();

    const opener = screen.getByRole('button', { name: '조회 조건 펼치기' });
    await user.click(opener);
    await screen.findByRole('button', { name: '닫기' });

    await user.keyboard('{Escape}');
    await waitFor(() => { expect(screen.queryByRole('button', { name: '닫기' })).toBeNull(); });
    await settle();

    expect(document.activeElement === screen.getByRole('button', { name: '조회 조건 펼치기' })).toBe(true);
  });

  it('returns focus to the disclosure button on Close click', async () => {
    const user = userEvent.setup();
    mountBoardBar();

    await user.click(screen.getByRole('button', { name: '조회 조건 펼치기' }));
    const close = await screen.findByRole('button', { name: '닫기' });
    await user.click(close);
    await waitFor(() => { expect(screen.queryByRole('button', { name: '닫기' })).toBeNull(); });
    await settle();

    expect(document.activeElement === screen.getByRole('button', { name: '조회 조건 펼치기' })).toBe(true);
  });

  it('keeps focus on an outside input when the folded actions menu closes on an outside press', async () => {
    const user = userEvent.setup();
    mountBoardBar();

    const more = screen.getByRole('button', { name: '조회 조건 동작' });
    await user.click(more);
    await screen.findByRole('menu');

    const outside = screen.getByRole('textbox', { name: 'outside input' });
    await user.click(outside);
    await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull(); });
    await settle();

    expect(document.activeElement === outside).toBe(true);
  });

  it('applies changes and closes cleanly from the board popover', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    mountBoardBar(onChange);

    await user.click(screen.getByRole('button', { name: '조회 조건 펼치기' }));
    await user.click(await screen.findByRole('button', { name: '최근 7일' }));
    const dialog = screen.getByRole('dialog');
    const apply = within(dialog).getByRole('button', { name: '적용' });
    await waitFor(() => expect(apply).toBeEnabled());
    await user.click(apply);
    expect(onChange).toHaveBeenCalledTimes(1);
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull(); });
    await settle();
    expect(document.activeElement === screen.getByRole('button', { name: '조회 조건 펼치기' })).toBe(true);
  });

  it('does not steal focus from a new screen when the pane address is replaced while the popover is open', async () => {
    const user = userEvent.setup();
    const { replaceScreen } = mountBoardBar();

    await user.click(screen.getByRole('button', { name: '조회 조건 펼치기' }));
    await screen.findByRole('button', { name: '닫기' });

    replaceScreen({ menuId: 'other', params: {}, query: '?scopeId=MEM&roomNames=PHOTO&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00' });
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull(); });
    await settle();

    expect(document.activeElement === screen.getByRole('button', { name: 'new screen target' })).toBe(true);
  });
});
