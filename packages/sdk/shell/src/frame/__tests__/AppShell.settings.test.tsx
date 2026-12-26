import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { click, eachTabsApp, go, main, names, open, start, strip } from '../../tabs/__tests__/test-support';

vi.mock('../../settings/Preview', () => ({ Preview: () => <p>preview</p> }));

eachTabsApp();
beforeEach(() => { vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }); });

const profile = () => screen.getByRole('button', { name: '사용자 메뉴' });
const settings = () => screen.queryByRole('dialog', { name: '개인 설정' });
async function openSettings() {
  const user = userEvent.setup();
  await user.click(profile());
  await user.click(screen.getByRole('menuitem', { name: '개인 설정' }));
  await within(settings()!).findByRole('radiogroup', { name: '언어' });
}
const closings: [string, () => Promise<void>][] = [
  ['«돌아가기»', () => click(within(settings()!).getByRole('button', { name: '돌아가기' }))],
  ['the back button of the browser', () => go(() => { window.history.back(); })],
];

describe('the settings window in the shell (#4648)', () => {
  it.each(closings)('opens from the user menu, and %s returns the focus to its button', async (_, close) => {
    await start('/mars/a?v=1&part=x');
    expect(settings()).toBeNull();
    const address = window.location.search;
    await openSettings();
    expect(window.location.search).not.toBe(address);
    expect(settings()).toContainElement(document.activeElement as HTMLElement);
    await close();
    await waitFor(() => { expect(settings()).toBeNull(); });
    expect(profile()).toHaveFocus();
    expect(window.location.search).toBe(address);
  });

  it.each(closings)('keeps the tab strip, the shown tab and the side screen mounted until %s closes it', async (_, close) => {
    await start('/mars/a?v=1');
    await open('b');
    await act(async () => { main.setSide({ menuId: 'c', params: {}, query: '?v=1' }); });
    // The side screen's body is its own download.
    await screen.findByLabelText('c note');
    const note = (id: string) => screen.getByLabelText<HTMLInputElement>(`${id} note`);
    fireEvent.change(note('b'), { target: { value: 'draft b' } });
    fireEvent.change(note('c'), { target: { value: 'draft c' } });
    const parts = () => [strip(), document.getElementById('platform-main'), document.querySelector('[data-side-screen]'), note('b'), note('c')];
    const [before, tabs] = [parts(), names()];
    expect(before).not.toContain(null);
    const same = () => parts().map((part, index) => part === before[index]);
    await openSettings();
    expect(same()).toEqual([true, true, true, true, true]);
    await close();
    await waitFor(() => { expect(settings()).toBeNull(); });
    expect(same()).toEqual([true, true, true, true, true]);
    expect([names(), note('b').value, note('c').value]).toEqual([tabs, 'draft b', 'draft c']);
  });
});
