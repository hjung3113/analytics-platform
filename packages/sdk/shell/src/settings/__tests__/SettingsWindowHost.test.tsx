import { useEffect } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useUnsavedGuard } from '@ap/kernel';
import { useHostPlatform, useOverlayState, type HostPlatform } from '@ap/kernel/host';
import { memoryStorage } from '@ap/kernel/testing';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@ap/ui';
import { app, inShell, loaded, OPEN, page, press, server, settle } from './test-support';

const download = vi.hoisted(() => ({ count: 0 }));
vi.mock('../SettingsWindow', async original => {
  download.count++;
  return original();
});
vi.mock('../Preview', () => ({ Preview: () => <p>preview</p> }));

let platform: HostPlatform;
let palette = false;
const mounts = vi.fn();
function Covered({ guarded = false }: { guarded?: boolean }) {
  platform = useHostPlatform();
  palette = useOverlayState().paletteOpen;
  useUnsavedGuard(guarded);
  useEffect(() => { mounts(); }, []);
  return <main id="platform-main" tabIndex={-1}><input aria-label="covered field" /></main>;
}
const query = () => window.location.search;
const start = (url: string, children = <Covered />) => { window.history.replaceState(null, '', url); return render(app(server().adapter, { children })); };

beforeEach(() => {
   mounts.mockClear();
  vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('the personal settings window (#4648)', () => {
  // First in the file: the module is downloaded once for all tests.
  it('draws and downloads nothing while it is closed', async () => {
    start('/first?v=1&q=x');
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(download.count).toBe(0);
  });

  it('opens from the profile menu over the same screen, and Escape gives the focus back to the menu button', async () => {
    const user = userEvent.setup();
    start('/first?v=1&q=x');
    await user.type(screen.getByRole('textbox', { name: 'covered field' }), 'draft');
    await user.click(screen.getByRole('button', { name: 'profile' }));
    await user.click(screen.getByRole('menuitem', { name: '개인 설정' }));
    await loaded();
    expect(query()).toContain('personal-settings=1');
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: '개인 설정' })).toHaveFocus());
    await user.keyboard('{Escape}');
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(query()).toBe('?v=1&q=x');
    expect(screen.getByRole('button', { name: 'profile' })).toHaveFocus();
    expect(screen.getByRole('textbox', { name: 'covered field' })).toHaveValue('draft');
    expect(mounts).toHaveBeenCalledTimes(1);
  });

  it.each([['the back button of the browser', () => settle(() => window.history.back())], ['«돌아가기»', () => press('돌아가기')]])('closes by %s', async (_, close) => {
    start('/first?v=1&q=x');
    await settle(() => platform.setSettingsOpen(true));
    await loaded();
    await close();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(query()).toBe('?v=1&q=x');
    expect(screen.getByRole('button', { name: 'profile' })).toHaveFocus();
  });

  it('opens by its address, and hides what it covers from a screen reader and from Tab', async () => {
    const user = userEvent.setup();
    start(OPEN);
    await loaded();
    expect(screen.queryByRole('textbox', { name: 'covered field' })).toBeNull();
    const field = screen.getByLabelText('covered field');
    expect(field).toBeInTheDocument();
    expect(getComputedStyle(document.body).pointerEvents).toBe('none');
    for (let step = 0; step < 14; step++) { await user.tab(); expect(page()).toContainElement(document.activeElement as HTMLElement); }
    field.focus();
    expect(page()).toContainElement(document.activeElement as HTMLElement);
  });

  it('closes an open menu of the covered screen', async () => {
    start('/first?v=1&q=x', <><Covered /><DropdownMenu defaultOpen><DropdownMenuTrigger>more</DropdownMenuTrigger><DropdownMenuContent><DropdownMenuItem>row action</DropdownMenuItem></DropdownMenuContent></DropdownMenu></>);
    expect(await screen.findByText('row action')).toBeInTheDocument();
    await settle(() => platform.setSettingsOpen(true));
    expect(screen.queryByText('row action')).toBeNull();
  });

  it('keeps the shortcuts of the covered shell from acting', async () => {
    window.history.replaceState(null, '', OPEN);
    render(inShell(server().adapter, <Covered />));
    await loaded();
    const keys = () => { for (const init of [{ key: 'k', ctrlKey: true }, { key: 'k', metaKey: true }, { key: '[' }]) fireEvent.keyDown(document.activeElement!, init); };
    const sidebar = document.querySelector('[aria-label="주 메뉴"]');
    expect(sidebar).not.toBeNull();
    await settle(keys);
    expect(palette).toBe(false);
    expect(sidebar!.isConnected).toBe(true);
    // The same key works again once the window is closed, so the check above is not about a key nobody listens to.
    await press('돌아가기');
    await settle(() => { fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true }); });
    expect(palette).toBe(true);
  });

  it('closes a command palette that is open when the browser goes forward to it', async () => {
    window.history.replaceState(null, '', '/first?v=1&q=x');
    render(inShell(server().adapter, <Covered />));
    await settle(() => platform.setSettingsOpen(true));
    await loaded();
    await settle(() => window.history.back());
    await settle(() => { fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true }); });
    expect(palette).toBe(true);
    await settle(() => window.history.forward());
    await loaded();
    await settle();
    expect(palette).toBe(false);
    expect(document.querySelector('#palette-list')).toBeNull();
    expect(page()).toContainElement(document.activeElement as HTMLElement);
  });

  it('puts the layers of the covered screen, its toasts too, below itself only while it is open', async () => {
    start('/first?v=1&q=x');
    // jsdom paints nothing: the class makes each covered root a stacking context, which holds its layers below the window.
    const covered = screen.getByLabelText('covered field').closest('main')!.parentElement!;
    expect(covered.className).toBe('contents');
    await settle(() => platform.setSettingsOpen(true));
    await loaded();
    expect(covered).toHaveClass('contents', '*:isolate');
    await press('돌아가기');
    expect(covered.className).toBe('contents');
  });

  it('shows the leave question above itself; Escape answers that first, then closes the window', async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, '', '/first?v=1&q=x');
    render(inShell(server().adapter, <Covered guarded />));
    await settle(() => platform.setSettingsOpen(true));
    await loaded();
    await settle(() => { platform.navigate('/second'); });
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await settle();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(page()).toContainElement(document.activeElement as HTMLElement);
    await user.keyboard('{Escape}');
    await settle();
    expect(screen.queryByRole('dialog', { name: '개인 설정' })).toBeNull();
    expect(window.location.pathname).toMatch(/first$/);
  });

  it('takes back the focus that a leave question from the history hands to the covered screen', async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, '', '/second?v=1');
    const { adapter } = server();
    const shell = (guarded: boolean) => inShell(adapter, <Covered guarded={guarded} />);
    const { rerender } = render(shell(false));
    await settle(() => { platform.navigate('/first?v=1&q=x'); });
    rerender(shell(true));
    await settle(() => platform.setSettingsOpen(true));
    await loaded();
    await settle(() => window.history.go(-2));
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await settle();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(page()).toContainElement(document.activeElement as HTMLElement);
  });

  it('uses the Escape that closes it up, so a drawer of the covered screen stays open', async () => {
    const escape = vi.fn();
    const listen = (event: KeyboardEvent) => { if (event.key === 'Escape') escape(); };
    window.addEventListener('keydown', listen); document.addEventListener('keydown', listen);
    start(OPEN);
    await loaded();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await settle();
    window.removeEventListener('keydown', listen); document.removeEventListener('keydown', listen);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(escape).not.toHaveBeenCalled();
  });

  it('uses up a repeated Escape and closes with the next press', async () => {
    start(OPEN);
    await loaded();
    await settle(() => { fireEvent.keyDown(document.activeElement!, { key: 'Escape', repeat: true }); });
    expect(page()).toBeInTheDocument();
    await settle(() => { fireEvent.keyDown(document.activeElement!, { key: 'Escape' }); });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps the rest of the press that closed it from the screen below, which gets the next press', async () => {
    start(OPEN);
    await loaded();
    const below = vi.fn();
    try {
      await settle(() => { fireEvent.keyDown(document.activeElement!, { key: 'Escape' }); });
      expect(screen.queryByRole('dialog')).toBeNull();
      // As a chart drag that starts now listens: before every other layer.
      window.addEventListener('keydown', below, true);
      await settle(() => { fireEvent.keyDown(document.activeElement!, { key: 'Escape', repeat: true }); });
      expect(below).not.toHaveBeenCalled();
      await settle(() => { fireEvent.keyDown(document.activeElement!, { key: 'Escape' }); });
      await settle(() => { fireEvent.keyDown(document.activeElement!, { key: 'Escape', repeat: true }); });
      expect(below).toHaveBeenCalledTimes(2);
    } finally { window.removeEventListener('keydown', below, true); }
  });

  it('stops that Escape before it reaches the focused title', async () => {
    start(OPEN);
    await loaded();
    const title = screen.getByRole('heading', { level: 1, name: '개인 설정' });
    expect(title).toHaveFocus();
    const heard = vi.fn();
    title.addEventListener('keydown', heard);
    fireEvent.keyDown(title, { key: 'Escape' });
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(heard).not.toHaveBeenCalled();
  });
});
