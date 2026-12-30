// @vitest-environment jsdom
import { useState, type ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { isFocusUnclaimed, listenForFocusClaim } from '../../../focusHome';
import { useFocusHome } from '../../../useFocusHome';
import { TransientOverlayScope } from '../../TransientOverlayScope';
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from '../alert-dialog';
import { Dialog, DialogClose, DialogContent, DialogContentBare, DialogDescription, DialogTitle, DialogTrigger } from '../dialog';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuPortal, DropdownMenuSub,
  DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from '../dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '../popover';
import { Select, SelectContent, SelectItem, SelectTrigger } from '../select';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '../sheet';

afterEach(cleanup);

const button = (name: string) => screen.getByRole('button', { name });
const item = (name: string) => screen.getByRole('menuitem', { name });
const focused = (element: Element) => waitFor(() => {
  expect(document.activeElement === element, `focus on ${element.getAttribute('role') ?? element.tagName} ${element.textContent}`).toBe(true);
}, { timeout: 500 });
const focus = (element: HTMLElement) => act(() => { element.focus(); });

function FocusArea({ children }: { children: ReactNode }) {
  return <section {...useFocusHome()} data-testid="area">{children}</section>;
}

function Menu({ modal = false, leaving, onSelect }: {
  modal?: boolean;
  leaving: boolean;
  onSelect?: () => void;
}) {
  return <DropdownMenu modal={modal}>
    <DropdownMenuTrigger>Actions</DropdownMenuTrigger>
    <DropdownMenuContent>
      <DropdownMenuItem onSelect={onSelect}>First</DropdownMenuItem>
      {leaving && <DropdownMenuItem>Leaving</DropdownMenuItem>}
      <DropdownMenuItem onSelect={onSelect}>Last</DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>;
}

async function openMenu(name = 'Actions') {
  const trigger = button(name);
  focus(trigger);
  fireEvent.keyDown(trigger, { key: 'ArrowDown' });
  return screen.findByRole('menu', { name });
}

it.each([['ArrowDown', 'First'], ['ArrowUp', 'Last']])('holds a non-modal menu after item removal and resumes with %s', async (key, destination) => {
  const view = render(<FocusArea><Menu leaving /></FocusArea>);
  const menu = await openMenu();
  focus(item('Leaving'));
  view.rerender(<FocusArea><Menu leaving={false} /></FocusArea>);

  await focused(menu);
  expect(isFocusUnclaimed()).toBe(true);
  fireEvent.keyDown(menu, { key });
  await focused(item(destination));
  expect(isFocusUnclaimed()).toBe(false);
});

it.each([
  { modal: true, key: 'Enter' },
  { modal: true, key: ' ' },
  { modal: false, key: 'Enter' },
])('does not select another item on repeated $key (modal: $modal)', async ({ modal, key }) => {
  const onSelect = vi.fn();
  const view = render(<Menu modal={modal} leaving onSelect={onSelect} />);
  await openMenu();
  const leaving = item('Leaving');
  focus(leaving);
  await act(async () => { view.rerender(<Menu modal={modal} leaving={false} onSelect={onSelect} />); });
  fireEvent.keyDown(document.activeElement!, { key, repeat: true });
  expect(onSelect).not.toHaveBeenCalled();
});

function NestedMenu({ sub, inner }: { sub: boolean; inner: boolean }) {
  return <FocusArea><DropdownMenu modal={false}>
    <DropdownMenuTrigger>Actions</DropdownMenuTrigger>
    <DropdownMenuContent>
      <DropdownMenuItem>Parent choice</DropdownMenuItem>
      {sub && <DropdownMenuSub>
        <DropdownMenuSubTrigger>More actions</DropdownMenuSubTrigger>
        <DropdownMenuPortal>
          <DropdownMenuSubContent>
            {inner && <DropdownMenuItem>Inner choice</DropdownMenuItem>}
            <DropdownMenuItem>Remaining choice</DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuPortal>
      </DropdownMenuSub>}
    </DropdownMenuContent>
  </DropdownMenu></FocusArea>;
}

it.each([true, false])('recovers focus once with the submenu still mounted: %s', async sub => {
  const view = render(<NestedMenu sub inner />);
  const menu = await openMenu();
  const entry = item('More actions');
  focus(entry);
  fireEvent.keyDown(entry, { key: 'ArrowRight' });
  await focused(item('Inner choice'));
  const submenu = screen.getByRole('menu', { name: 'More actions' });
  const arrivals = vi.fn();
  const stop = listenForFocusClaim(document, arrivals);
  const note = vi.fn();
  document.addEventListener('focusin', note);
  try {
    view.rerender(<NestedMenu sub={sub} inner={false} />);
    await focused(sub ? submenu : menu);
    expect(note).toHaveBeenCalledTimes(1);
    expect(arrivals).not.toHaveBeenCalled();
  } finally {
    stop();
    document.removeEventListener('focusin', note);
  }
});

it.each(['choice', 'tree removal'])('moves focus once after submenu %s closes the parent too', async action => {
  function Page({ shown }: { shown: boolean }) {
    return <section {...useFocusHome()} data-testid="surviving-area">{shown && <NestedMenu sub inner />}</section>;
  }
  const view = render(<Page shown />);
  await openMenu();
  const entry = item('More actions');
  focus(entry);
  fireEvent.keyDown(entry, { key: 'ArrowRight' });
  const choice = item('Inner choice');
  await focused(choice);
  const destination = action === 'choice' ? button('Actions') : screen.getByTestId('surviving-area');
  const arrivals: EventTarget[] = [];
  const note = (event: FocusEvent) => { if (event.target) arrivals.push(event.target); };
  document.addEventListener('focusin', note);
  try {
    if (action === 'choice') fireEvent.click(choice);
    else view.rerender(<Page shown={false} />);
    await focused(destination);
    expect(arrivals.map(target => target === destination)).toEqual([true]);
  } finally {
    document.removeEventListener('focusin', note);
  }
});

const dialogKinds = [
  ['dialog', (children: ReactNode) => <Dialog open><DialogContent>
    <DialogTitle>Surface</DialogTitle><DialogDescription>Details</DialogDescription>{children}
  </DialogContent></Dialog>],
  ['bare dialog', (children: ReactNode) => <Dialog open><DialogContentBare>
    <DialogTitle>Surface</DialogTitle><DialogDescription>Details</DialogDescription>{children}
  </DialogContentBare></Dialog>],
  ['alert dialog', (children: ReactNode) => <AlertDialog open><AlertDialogContent>
    <AlertDialogTitle>Surface</AlertDialogTitle><AlertDialogDescription>Details</AlertDialogDescription>
    <AlertDialogCancel>Cancel</AlertDialogCancel>{children}
  </AlertDialogContent></AlertDialog>],
  ['sheet', (children: ReactNode) => <Sheet open><SheetContent>
    <SheetTitle>Surface</SheetTitle><SheetDescription>Details</SheetDescription>{children}
  </SheetContent></Sheet>],
] as const;

it.each(dialogKinds)('%s holds focus when a nested portal and its trigger both leave', async (kind, dialog) => {
  const view = render(dialog(<Menu leaving />));
  await openMenu();
  focus(item('Leaving'));
  view.rerender(dialog(null));

  await focused(screen.getByRole(kind === 'alert dialog' ? 'alertdialog' : 'dialog', { name: 'Surface' }));
  expect(isFocusUnclaimed()).toBe(true);
});

function OpenPopover({ children, modal = false }: { children: ReactNode; modal?: boolean }) {
  return <Popover open modal={modal}><PopoverTrigger>Options</PopoverTrigger>
    <PopoverContent aria-label="Options">{children}</PopoverContent>
  </Popover>;
}

it('holds a non-modal popover after a focused control leaves', async () => {
  const view = render(<OpenPopover><button type="button">Leaving</button></OpenPopover>);
  const content = await screen.findByRole('dialog', { name: 'Options' });
  focus(button('Leaving'));
  view.rerender(<OpenPopover>{null}</OpenPopover>);

  await focused(content);
  expect(isFocusUnclaimed()).toBe(true);
});

it('holds a popover until its disabled control can take focus again', async () => {
  const page = (disabled: boolean) => <OpenPopover>
    <button type="button" tabIndex={0} disabled={disabled}>Action</button>
  </OpenPopover>;
  const view = render(page(false));
  const content = await screen.findByRole('dialog', { name: 'Options' });
  const action = button('Action');
  focus(action);
  view.rerender(page(true));
  // In jsdom the explicit tab index lets blur() emulate the browser losing focus here.
  act(() => { action.blur(); });
  await focused(content);
  expect(isFocusUnclaimed()).toBe(true);

  view.rerender(page(false));
  await focused(action);
});

it('keeps a disabled select option programmatically focusable', async () => {
  const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
  const page = (disabled: boolean) => <Select open defaultValue="one">
    <SelectTrigger aria-label="Options" />
    <SelectContent><SelectItem value="one" disabled={disabled}>One</SelectItem></SelectContent>
  </Select>;
  try {
    const view = render(page(false));
    const option = await screen.findByRole('option', { name: 'One' });
    focus(option);
    view.rerender(page(true));
    expect(option).toHaveAttribute('aria-disabled', 'true');
    expect(option).toHaveAttribute('tabindex', '-1');
  } finally {
    if (scroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scroll);
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  }
});

it.each(['dialog', 'area'])('keeps Select focus inside its list in a %s when the option is disabled or removed', async owner => {
  const page = (option: 'enabled' | 'disabled' | 'removed') => {
    const select = <Select>
      <SelectTrigger aria-label="Options" />
      <SelectContent aria-label="Options">
        {option !== 'removed' && <SelectItem value="one" disabled={option === 'disabled'}>One</SelectItem>}
        <SelectItem value="two">Two</SelectItem>
      </SelectContent>
    </Select>;
    return owner === 'dialog' ? dialogKinds[0][1](select) : <FocusArea>{select}</FocusArea>;
  };
  const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
  const arrivals: EventTarget[] = [];
  const note = (event: FocusEvent) => { if (event.target) arrivals.push(event.target); };
  try {
    const view = render(page('enabled'));
    const trigger = screen.getByRole('combobox', { name: 'Options' });
    focus(trigger);
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const list = await screen.findByRole('listbox', { name: 'Options' });
    const option = screen.getByRole('option', { name: 'One' });
    focus(option);
    view.rerender(page('disabled'));
    expect(option).toHaveAttribute('aria-disabled', 'true');
    expect(option).toHaveAttribute('tabindex', '-1');
    await focused(option);

    document.addEventListener('focusin', note);
    view.rerender(page('removed'));
    await focused(list);
    expect(arrivals.map(target => target === list)).toEqual([true]);

    arrivals.length = 0;
    fireEvent.keyDown(list, { key: 'Escape' });
    await focused(trigger);
    expect(arrivals.map(target => target === trigger)).toEqual([true]);
  } finally {
    document.removeEventListener('focusin', note);
    if (scroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scroll);
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  }
});

it.each(['Escape', 'choice'])('closes a menu and gives focus back after %s', async action => {
  render(<Menu leaving />);
  const menu = await openMenu();
  if (action === 'Escape') fireEvent.keyDown(menu, { key: 'Escape' });
  else fireEvent.click(item('First'));
  await waitFor(() => expect(menu.isConnected).toBe(false));
  await focused(button('Actions'));
});

it('lets an outside press close a non-modal menu and keeps the new focus', async () => {
  render(<><Menu leaving /><button type="button">Outside</button></>);
  const menu = await openMenu();
  const outside = button('Outside');
  fireEvent.pointerDown(outside, { pointerType: 'mouse', button: 0 });
  focus(outside);
  await waitFor(() => expect(menu.isConnected).toBe(false));
  await focused(outside);
});

it('gives focus to the surviving area when the menu and trigger leave', async () => {
  const view = render(<FocusArea><Menu leaving /></FocusArea>);
  await openMenu();
  focus(item('Leaving'));
  view.rerender(<FocusArea>{null}</FocusArea>);
  await focused(screen.getByTestId('area'));
});

it('runs the consumer focus handler once before the area handles the same event', async () => {
  const order: string[] = [];
  render(<div onFocus={() => order.push('area')}>
    <Popover open><PopoverTrigger>Options</PopoverTrigger>
      <PopoverContent onFocus={() => order.push('consumer')}><button type="button">Action</button></PopoverContent>
    </Popover>
  </div>);
  await focused(button('Action'));
  order.length = 0;
  await act(async () => { button('Action').blur(); button('Action').focus(); });
  expect(order).toEqual(['consumer', 'area']);
});

it('keeps focused menu items in place when they become disabled', async () => {
  const page = (disabled: boolean) => <DropdownMenu open modal={false}>
    <DropdownMenuContent><DropdownMenuItem disabled={disabled}>Option</DropdownMenuItem></DropdownMenuContent>
  </DropdownMenu>;
  const view = render(page(false));
  const option = await screen.findByRole('menuitem', { name: 'Option' });
  focus(option);
  view.rerender(page(true));
  expect(option).toHaveAttribute('aria-disabled', 'true');
  expect(option).toHaveAttribute('tabindex');
  await focused(option);
});

it('leaves focus on the area when a popup focused on open disappears', async () => {
  const page = (show: boolean) => <FocusArea>{show && <OpenPopover>{null}</OpenPopover>}</FocusArea>;
  const view = render(page(true));
  await focused(await screen.findByRole('dialog', { name: 'Options' }));
  view.rerender(page(false));
  await focused(screen.getByTestId('area'));
});

it('lets a force-mounted dialog keep focus at close and recovers to the area after removal', async () => {
  const page = (open: boolean, mounted: boolean) => <FocusArea>{mounted && <Dialog open={open}>
    <DialogContent forceMount>
      <DialogTitle>Surface</DialogTitle><DialogDescription>Details</DialogDescription>
      <button type="button">Action</button>
    </DialogContent>
  </Dialog>}</FocusArea>;
  const view = render(page(true, true));
  const action = await screen.findByRole('button', { name: 'Action' });
  await focused(action);
  view.rerender(page(false, true));
  await focused(action);
  view.rerender(page(false, false));
  await focused(screen.getByTestId('area'));
});

it('does not return focus into a hidden overlay scope', async () => {
  const page = (active: boolean) => <FocusArea><TransientOverlayScope active={active}><Menu leaving /></TransientOverlayScope></FocusArea>;
  const view = render(page(true));
  const menu = await openMenu();
  focus(item('Leaving'));
  view.rerender(page(false));
  await waitFor(() => expect(menu.isConnected).toBe(false));
  await focused(screen.getByTestId('area'));
});

it.each([true, false])('honors the modal boundary when the background claims held focus (modal: %s)', async modal => {
  const page = (show: boolean) => <><button type="button" data-testid="outside">Outside</button>
    <OpenPopover modal={modal}>{show && <button type="button">Leaving</button>}</OpenPopover>
  </>;
  const view = render(page(true));
  const content = await screen.findByRole('dialog', { name: 'Options' });
  focus(button('Leaving'));
  view.rerender(page(false));
  await focused(content);
  expect(isFocusUnclaimed()).toBe(true);
  const outside = screen.getByTestId('outside');
  focus(outside);
  await focused(modal ? content : outside);
});

const closeCases = [
  ['popover', 'Escape'],
  ['popover', 'timer'],
  ['popover', 'answer'],
  ['popover in a popover', 'Escape'],
  ['popover in an area', 'Escape'],
  ['popover', 'consumer'],
  ['popover', 'held'],
  ['menu', 'Escape'],
  ['menu', 'choice'],
  ['submenu', 'Escape'],
  ['submenu', 'ArrowLeft'],
  ['select', 'Escape'],
  ['select', 'choice'],
  ['dialog', 'Escape'],
  ['dialog', 'button'],
] as const;

function ClosingPopover({ answer, consumer, held }: { answer: Promise<void>; consumer: boolean; held: boolean }) {
  const [open, setOpen] = useState(false);
  const [control, setControl] = useState(held);
  return <>
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger>Trigger</PopoverTrigger>
      <PopoverContent
        aria-label="Inner"
        onCloseAutoFocus={consumer ? event => {
          event.preventDefault();
          button('Destination').focus();
        } : undefined}
        onKeyDown={event => {
          if (event.key === 'F2') setTimeout(() => setOpen(false), 0);
          if (event.key === 'F3') void answer.then(() => setOpen(false));
          if (event.key === 'F4') setControl(false);
        }}
      >
        {control && <button type="button">Temporary control</button>}
      </PopoverContent>
    </Popover>
    {consumer && <button type="button">Destination</button>}
  </>;
}

it.each(closeCases)('returns directly from %s on %s', async (kind, action) => {
  const arrivals: string[] = [];
  const note = (event: FocusEvent) => {
    const target = event.target as HTMLElement;
    arrivals.push(target.dataset.testid === 'area' ? 'Area' : target.getAttribute('aria-label') ?? target.textContent ?? '');
  };
  const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
  let deliverAnswer = () => {};
  const answer = new Promise<void>(resolve => { deliverAnswer = resolve; });
  const popup = () => {
    if (kind === 'dialog') return <Dialog>
      <DialogTrigger>Trigger</DialogTrigger>
      <DialogContent aria-label="Inner">
        <DialogTitle>Inner</DialogTitle><DialogDescription>Details</DialogDescription>
        <DialogClose>Close popup</DialogClose>
      </DialogContent>
    </Dialog>;
    if (kind === 'select') return <Select defaultValue="one">
      <SelectTrigger aria-label="Trigger" />
      <SelectContent aria-label="Inner"><SelectItem value="one">One</SelectItem></SelectContent>
    </Select>;
    if (kind === 'menu' || kind === 'submenu') return <DropdownMenu>
      <DropdownMenuTrigger>Trigger</DropdownMenuTrigger>
      <DropdownMenuContent aria-label="Inner">
        {kind === 'submenu' ? <DropdownMenuSub>
          <DropdownMenuSubTrigger>More actions</DropdownMenuSubTrigger>
          <DropdownMenuPortal><DropdownMenuSubContent>
            <DropdownMenuItem>Sub choice</DropdownMenuItem>
          </DropdownMenuSubContent></DropdownMenuPortal>
        </DropdownMenuSub> : <DropdownMenuItem>Choice</DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>;
    return <ClosingPopover answer={answer} consumer={action === 'consumer'} held={action === 'held'} />;
  };
  const wrap = (children: ReactNode) => {
    if (kind === 'popover in an area') return <FocusArea>{children}</FocusArea>;
    if (kind === 'popover in a popover') return <OpenPopover>{children}</OpenPopover>;
    return dialogKinds[0][1](children);
  };
  render(wrap(popup()));
  try {
    const trigger = screen.getByRole(kind === 'select' ? 'combobox' : 'button', { name: 'Trigger' });
    focus(trigger);
    if (kind.endsWith('menu') || kind === 'select') fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    else fireEvent.click(trigger);
    const role = kind === 'select' ? 'listbox' : kind.endsWith('menu') ? 'menu' : 'dialog';
    const content = await screen.findByRole(role, { name: role === 'menu' ? 'Trigger' : 'Inner' });
    let origin: HTMLElement = content;
    if (action === 'held') {
      const control = button('Temporary control');
      focus(control);
      fireEvent.keyDown(control, { key: 'F4' });
      await focused(content);
      expect(isFocusUnclaimed()).toBe(true);
    } else if (kind === 'submenu') {
      const entry = item('More actions');
      focus(entry);
      fireEvent.keyDown(entry, { key: 'ArrowRight' });
      origin = await screen.findByRole('menuitem', { name: 'Sub choice' });
    } else if (kind === 'menu') origin = item('Choice');
    else if (kind === 'select') origin = screen.getByRole('option', { name: 'One' });
    else if (kind === 'dialog') origin = button('Close popup');
    focus(origin);
    await focused(origin);
    document.addEventListener('focusin', note);
    if (action === 'timer') fireEvent.keyDown(origin, { key: 'F2' });
    else if (action === 'answer') {
      fireEvent.keyDown(origin, { key: 'F3' });
      await act(async () => { deliverAnswer(); });
    } else if (action === 'choice' || action === 'button') fireEvent.click(origin);
    else fireEvent.keyDown(origin, { key: action === 'consumer' || action === 'held' ? 'Escape' : action });

    if (action === 'ArrowLeft') await focused(item('More actions'));
    else if (action === 'consumer') await focused(button('Destination'));
    else await focused(trigger);
    expect(arrivals).toEqual([action === 'ArrowLeft' ? 'More actions' : action === 'consumer' ? 'Destination' : 'Trigger']);
  } finally {
    document.removeEventListener('focusin', note);
    if (scroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scroll);
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  }
});

it('gives a surviving area one focus arrival after both the popup and its trigger leave', async () => {
  const page = (show: boolean) => <FocusArea>{show && <OpenPopover>{null}</OpenPopover>}</FocusArea>;
  const view = render(page(true));
  await focused(await screen.findByRole('dialog', { name: 'Options' }));
  const area = screen.getByTestId('area');
  const arrivals = vi.fn();
  area.addEventListener('focusin', arrivals);
  view.rerender(page(false));
  await Promise.resolve();
  expect(arrivals).not.toHaveBeenCalled();
  await focused(area);
  expect(arrivals).toHaveBeenCalledTimes(1);
});
