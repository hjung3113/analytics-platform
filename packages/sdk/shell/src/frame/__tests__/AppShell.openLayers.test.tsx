import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { House } from 'lucide-react';
import { useState, type ReactNode, type SyntheticEvent } from 'react';
import { createPortal } from 'react-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { Dialog, DialogContent, DialogTitle, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, Popover, PopoverContent, PopoverTrigger } from '@ap/ui';
import { AppShell } from '../AppShell';

const registry = createRegistry({
  spaces: [testSpace({ id: spaceId('mars'), label: { ko: '분석', en: 'Analytics' }, homeMenuId: 'home' })],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view' as const,
    requiresScope: false, context: noContext, pageType: 'overview' as const, features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
});

type Case = { drawn: 'inside' | 'from outside'; hosted?: boolean; opener?: boolean; together?: boolean; stays?: boolean };
/** `from outside`: the query editor and the page conditions draw the content of their popover through a portal, so the popover is no React parent of it. */
function Screen({ drawn, opener = true, together = false, stays = false }: Case) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [popover, setPopover] = useState(true);
  const [dialog, setDialog] = useState(false);
  const [gone, setGone] = useState<string | null>(null);
  // As those popovers do: an event of the content is not outside, whoever draws it.
  const [owned] = useState(() => new WeakSet<Event>());
  const own = (event: SyntheticEvent) => { owned.add(event.nativeEvent); };
  const shown = (name: string, node: ReactNode) => gone !== name && node;
  const content = <>
    {(opener || !gone) && <button type="button" onClick={() => { setDialog(true); }}>opener</button>}
    {shown('chip', <button type="button" onClick={() => { setGone('chip'); }}>chip</button>)}
    <DropdownMenu>
      {shown('menu', <DropdownMenuTrigger>menu</DropdownMenuTrigger>)}
      <DropdownMenuContent><DropdownMenuItem onSelect={() => { setGone('menu'); }}>item</DropdownMenuItem></DropdownMenuContent>
    </DropdownMenu>
    <Dialog open={dialog}>
      <DialogContent aria-describedby={undefined} onCloseAutoFocus={event => {
        event.preventDefault();
        // The target picker gives the focus back a timer after its window is gone.
        if (opener) setTimeout(() => { screen.queryByRole('button', { name: 'opener' })?.focus(); });
      }}>
        <DialogTitle>window</DialogTitle>
        <button type="button" onClick={() => { setDialog(false); setGone('dialog'); if (together) setPopover(false); }}>apply</button>
      </DialogContent>
    </Dialog>
  </>;
  return <>
    {shown('own', <button type="button" onClick={() => { setGone('own'); }}>own</button>)}
    <div role="dialog" aria-modal="false" aria-label="drawer">{shown('drawn', <button type="button" onClick={() => { setGone('drawn'); }}>drawn</button>)}</div>
    <Popover open={popover} onOpenChange={setPopover}>
      <PopoverTrigger>trigger</PopoverTrigger>
      <PopoverContent data-testid="popover" onInteractOutside={event => { if (stays || owned.has(event.detail.originalEvent)) event.preventDefault(); }}>
        {drawn === 'inside' ? content : <div ref={setHost} />}
      </PopoverContent>
    </Popover>
    {drawn === 'from outside' && host && popover && <div className="contents" onFocusCapture={own} onPointerDownCapture={own}>{createPortal(content, host)}</div>}
  </>;
}

/** A window that the host draws beside the shell. */
function HostWindow() {
  const [open, setOpen] = useState(true);
  return <Dialog open={open}><DialogContent aria-describedby={undefined} onCloseAutoFocus={event => { event.preventDefault(); }}>
    <DialogTitle>host</DialogTitle><button type="button" onClick={() => { setOpen(false); }}>host apply</button>
  </DialogContent></Dialog>;
}

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** Past every timer a closing layer uses to give focus back. */
const settle = () => act(async () => { for (let turn = 0; turn < 6; turn += 1) await new Promise(resolve => { setTimeout(resolve); }); });
const button = (name: string) => screen.getByRole('button', { name });
const at = () => document.activeElement?.getAttribute('data-testid') ?? (document.activeElement?.id || document.activeElement?.textContent);
const popoverOpen = () => screen.queryByTestId('popover') !== null;
async function mount(props: Case) {
  window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
  const session = testSession(['platform:view']);
  render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry}>
    <AppShell><Screen {...props} /></AppShell>
    {props.hosted && <HostWindow />}
  </PlatformProvider></I18nProvider>);
  await screen.findByTestId('popover');
  await settle();
}
const press = async (control: HTMLElement) => { act(() => { control.focus(); }); fireEvent.click(control); await settle(); };

describe.each(['inside', 'from outside'] as const)('a popover whose content is drawn %s', drawn => {
  it('stays open as a window over it closes, and the opener gets the focus', async () => {
    await mount({ drawn });
    await press(button('opener'));
    await press(button('apply'));
    expect([popoverOpen(), at()]).toEqual([true, 'opener']);
  });

  it('takes the focus when the opener of the window is gone', async () => {
    await mount({ drawn, opener: false });
    await press(button('opener'));
    await press(button('apply'));
    expect([popoverOpen(), at()]).toEqual([true, 'popover']);
  });

  it('takes the focus of a control in it that goes away', async () => {
    await mount({ drawn });
    await press(button('chip'));
    expect([popoverOpen(), at()]).toEqual([true, 'popover']);
  });

  it('takes the focus when a menu closes and its button is gone', async () => {
    await mount({ drawn });
    act(() => { button('menu').focus(); });
    fireEvent.keyDown(button('menu'), { key: 'Enter' });
    await press(await screen.findByRole('menuitem', { name: 'item' }));
    expect([popoverOpen(), at()]).toEqual([true, 'popover']);
  });

  it('leaves the focus to the screen when it closes with the window', async () => {
    await mount({ drawn, together: true, opener: false });
    await press(button('opener'));
    await press(button('apply'));
    expect(popoverOpen()).toBe(false);
    expect(['platform-main', 'trigger']).toContain(at());
  });
});

it('the front one that is still open takes the focus, not an older one or a closing one', async () => {
  await mount({ drawn: 'from outside', opener: false });
  const layer = (state: string) => {
    const node = document.createElement('div');
    node.setAttribute('role', 'dialog');
    node.dataset.state = state;
    node.dataset.testid = state;
    node.tabIndex = -1;
    return node;
  };
  // Portals follow each other in the body. A closing one stays while it fades out.
  const older = layer('open');
  const closing = layer('closed');
  document.body.prepend(older);
  document.body.append(closing);
  try {
    await press(button('opener'));
    await press(button('apply'));
    expect(at()).toBe('popover');
  } finally { older.remove(); closing.remove(); }
});

it('takes the focus as a window of the host over it closes', async () => {
  await mount({ drawn: 'from outside', stays: true, hosted: true });
  await press(button('host apply'));
  expect([popoverOpen(), at()]).toEqual([true, 'popover']);
});

it.each([['the screen', 'own'], ['a drawer', 'drawn']])('a popover that stays open beside the screen takes no focus that was lost in %s', async (_, control) => {
  await mount({ drawn: 'from outside', stays: true });
  await press(button(control));
  expect([popoverOpen(), at()]).toEqual([true, 'platform-main']);
});
