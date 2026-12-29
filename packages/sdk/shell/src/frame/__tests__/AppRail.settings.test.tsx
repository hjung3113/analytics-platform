import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { I18nProvider, PlatformProvider } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { AppRail, AppShell } from '../../index';
import { registry, server } from '../../settings/__tests__/test-support';

vi.mock('../../settings/Preview', () => ({ Preview: () => <p>preview</p> }));

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
  vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  window.history.replaceState(null, '', '/first?v=1&q=x');
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const mount = (children: ReactNode) => render(<I18nProvider><PlatformProvider registry={registry} adapter={server().adapter}>{children}</PlatformProvider></I18nProvider>);
/** Also one that another dialog hides from the accessibility tree. */
const dialogs = () => document.querySelectorAll('[role="dialog"]');
async function pickSettings() {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: '사용자 메뉴' }));
  await user.click(screen.getByRole('menuitem', { name: '개인 설정' }));
  return user;
}
async function openSettings() {
  const user = await pickSettings();
  const settings = await screen.findByRole('dialog', { name: '개인 설정' });
  await within(settings).findByRole('radiogroup', { name: '언어' });
  return { user, settings };
}

describe('the settings window of the rail (#4648)', () => {
  it('opens from a rail that no shell surrounds, changes language and motion, and gives the focus back', async () => {
    mount(<><AppRail /><main>own layout</main></>);
    const { user, settings } = await openSettings();
    await user.click(within(settings).getByRole('radio', { name: '움직임 줄이기' }));
    expect(within(settings).getByRole('radio', { name: '움직임 줄이기' })).toBeChecked();
    await user.click(within(settings).getByRole('radio', { name: 'English' }));
    expect(document.documentElement.lang).toBe('en');
    await user.click(within(settings).getByRole('radio', { name: '한국어' }));
    await user.click(within(settings).getByRole('button', { name: '돌아가기' }));
    await waitFor(() => { expect(dialogs()).toHaveLength(0); });
    expect(screen.getByRole('button', { name: '사용자 메뉴' })).toHaveFocus();
    expect(window.location.search).toBe('?v=1&q=x');
  });

  it('is only one under the shell', async () => {
    mount(<AppShell><p>screen</p></AppShell>);
    await pickSettings();
    expect(dialogs()).toHaveLength(1);
  });
});
