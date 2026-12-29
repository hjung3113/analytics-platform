import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { GlobalContextBar } from '../GlobalContextBar';

const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'live' })],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{
    id: 'live', group: groupId('overview'), primary: true, label: { ko: 'live', en: 'live' }, description: { ko: '', en: '' },
    path: '/live', icon: House, permission: 'platform:view', requiresScope: false, pageType: 'analysis',
    context: { ...noContext, time: 'apply', roomNames: 'apply' }, query: { mode: 'live' },
    features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: ['grain'],
  }],
});

const settle = () => act(async () => { await new Promise(resolve => { setTimeout(resolve, 30); }); });

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  localStorage.setItem('platform:lang', 'ko');
  Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: vi.fn(async () => { throw new Error('denied'); }) },
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(window, 'isSecureContext');
  Reflect.deleteProperty(navigator, 'clipboard');
  window.history.replaceState(null, '', '/');
});

function mountLive() {
  const session = testSession(['platform:view']);
  const adapter = testAdapter({ session: () => session, validateScope: async () => ({ status: 'valid', scopeId: 'MEM', grantedRooms: ['PHOTO'] }) });
  window.history.replaceState(null, '', '/mars/live?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00');
  render(
    <I18nProvider>
      <PlatformProvider registry={registry} adapter={adapter}>
        <input aria-label="outside input" />
        <GlobalContextBar />
      </PlatformProvider>
    </I18nProvider>,
  );
}

describe('ShareControl fallback popover focus (#5024)', () => {
  it('keeps focus on an outside input when ShareFallback closes on an outside press', async () => {
    const user = userEvent.setup();
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn(async () => { throw new Error('denied'); }) },
    });
    mountLive();

    await user.click(screen.getByRole('button', { name: '현재 조건 공유' }));
    await screen.findByRole('dialog', { name: '현재 조건 링크를 복사하지 못했습니다.' });

    const outside = screen.getByRole('textbox', { name: 'outside input' });
    await user.click(outside);
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: '현재 조건 링크를 복사하지 못했습니다.' })).toBeNull(); });
    await settle();

    expect(document.activeElement === outside).toBe(true);
    await user.type(outside, 'abc');
    expect(outside).toHaveValue('abc');
  });

  it('returns focus to the share trigger on Escape', async () => {
    const user = userEvent.setup();
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn(async () => { throw new Error('denied'); }) },
    });
    mountLive();

    const trigger = screen.getByRole('button', { name: '현재 조건 공유' });
    await user.click(trigger);
    await screen.findByRole('dialog', { name: '현재 조건 링크를 복사하지 못했습니다.' });

    await user.keyboard('{Escape}');
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: '현재 조건 링크를 복사하지 못했습니다.' })).toBeNull(); });
    await settle();

    expect(document.activeElement === trigger).toBe(true);
  });

  it('still retries copy when Retry is clicked', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('denied'))
      .mockResolvedValueOnce(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    mountLive();

    await user.click(screen.getByRole('button', { name: '현재 조건 공유' }));
    const dialog = await screen.findByRole('dialog', { name: '현재 조건 링크를 복사하지 못했습니다.' });
    await user.click(within(dialog).getByRole('button', { name: '다시 시도' }));
    await waitFor(() => { expect(writeText).toHaveBeenCalledTimes(2); });
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: '현재 조건 링크를 복사하지 못했습니다.' })).toBeNull(); });
  });
});
