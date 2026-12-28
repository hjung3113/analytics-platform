// @vitest-environment jsdom
import { StrictMode, useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { AlertDialog, AlertDialogContent, AlertDialogTitle } from '../components/shadcn/alert-dialog';
import { Dialog, DialogContent, DialogTitle } from '../components/shadcn/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../components/shadcn/dropdown-menu';
import { useFocusHome } from '../useFocusHome';

afterEach(cleanup);
/** Past every timer a closing layer uses to give focus back. */
const settle = () => act(async () => { for (let turn = 0; turn < 5; turn += 1) await new Promise(resolve => { setTimeout(resolve); }); });
function Home({ name, children }: { name: string; children: ReactNode }) { return <div {...useFocusHome<HTMLDivElement>()} data-testid={name}>{children}</div>; }
function Claims() { const own = useRef<HTMLButtonElement>(null); useLayoutEffect(() => own.current?.focus(), []); return <button ref={own} type="button">claims</button>; }
const button = (name: string) => screen.getByRole('button', { name });
const hasFocus = (node: Element) => document.activeElement === node;

for (const strict of [false, true]) {
  const show = (node: ReactNode) => strict ? <StrictMode>{node}</StrictMode> : node;
  it.each(['control', 'option'])(`takes focus when the focused %s goes${strict ? ' in Strict Mode' : ''}`, async name => {
    const page = (shown: boolean) => show(<Home name="home">{shown && <><button type="button">control</button>{createPortal(<button type="button">option</button>, document.body)}</>}</Home>);
    const view = render(page(true));
    button(name).focus();
    view.rerender(page(false));
    await settle();
    expect(hasFocus(screen.getByTestId('home'))).toBe(true);
  });
}

it('gives focus to the innermost home that stays', async () => {
  const page = (inner: boolean, control: boolean) => <Home name="outer">{inner && <Home name="inner">{control && <button type="button">control</button>}</Home>}</Home>;
  const view = render(page(true, true));
  button('control').focus();
  view.rerender(page(true, false));
  await settle();
  expect(hasFocus(screen.getByTestId('inner'))).toBe(true);
  view.rerender(page(false, false));
  await settle();
  expect(hasFocus(screen.getByTestId('outer'))).toBe(true);
});

it('leaves focus that was claimed in the same commit, moved outside, or given up by the person', async () => {
  const page = (shown: boolean, claims = false) => <><Home name="home">{shown && <button type="button">control</button>}</Home><button type="button">outside</button>{claims && <Claims />}</>;
  const view = render(page(true));
  button('control').focus();
  view.rerender(page(false, true));
  await settle();
  expect(hasFocus(button('claims'))).toBe(true);

  view.rerender(page(true));
  button('control').focus();
  button('outside').focus();
  view.rerender(page(false));
  await settle();
  expect(hasFocus(button('outside'))).toBe(true);

  view.rerender(page(true));
  button('control').focus();
  button('control').blur();
  await settle();
  view.rerender(page(false));
  await settle();
  expect(hasFocus(document.body)).toBe(true);
});

it('keeps watching while the person is in another window', async () => {
  const page = (shown: boolean) => <Home name="home">{shown && <button type="button">control</button>}</Home>;
  const view = render(page(true));
  button('control').focus();
  // The window that loses focus sends blur, and the document keeps its active element.
  fireEvent.blur(button('control'));
  await settle();
  view.rerender(page(false));
  await settle();
  expect(hasFocus(screen.getByTestId('home'))).toBe(true);
});

it('does not cancel a move of the person when the control goes as it loses focus', async () => {
  const page = (shown: boolean) => <><Home name="home">{shown && <button type="button">control</button>}</Home><button type="button">outside</button></>;
  const view = render(page(true));
  const control = button('control');
  control.focus();
  fireEvent.blur(control, { relatedTarget: button('outside') });
  view.rerender(page(false));
  await settle();
  expect(hasFocus(document.body)).toBe(true);
});

it('lets a closing dialog give focus back to the control that opened it', async () => {
  const page = (open: boolean, opener = true) => <Home name="home">{opener && <button type="button">opener</button>}
    <Dialog open={open}><DialogContent aria-describedby={undefined}><DialogTitle>title</DialogTitle><button type="button">inside</button></DialogContent></Dialog></Home>;
  const view = render(page(false));
  for (const stays of [true, false]) {
    button('opener').focus();
    view.rerender(page(true));
    await waitFor(() => expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true));
    view.rerender(page(false, stays));
    await settle();
    expect(hasFocus(stays ? button('opener') : screen.getByTestId('home'))).toBe(true);
  }
});

it('leaves focus in the dialog that is still open when a confirmation over it closes', async () => {
  const page = (confirm: boolean) => <Home name="home"><Dialog open><DialogContent aria-describedby={undefined}><DialogTitle>title</DialogTitle><button type="button">field</button>
    <AlertDialog open={confirm}><AlertDialogContent aria-describedby={undefined}><AlertDialogTitle>confirm</AlertDialogTitle><button type="button">keep</button></AlertDialogContent></AlertDialog></DialogContent></Dialog></Home>;
  const view = render(page(false));
  button('field').focus();
  view.rerender(page(true));
  await waitFor(() => expect(screen.getByRole('alertdialog').contains(document.activeElement)).toBe(true));
  view.rerender(page(false));
  await settle();
  expect(hasFocus(button('field'))).toBe(true);
});

it('takes focus once when the menu item that was chosen takes its own trigger away', async () => {
  const page = (shown: boolean) => <Home name="home">{shown && <DropdownMenu open><DropdownMenuTrigger>menu</DropdownMenuTrigger>
    <DropdownMenuContent><DropdownMenuItem>item</DropdownMenuItem></DropdownMenuContent></DropdownMenu>}</Home>;
  const view = render(page(true));
  screen.getByRole('menuitem').focus();
  const went: EventTarget[] = [];
  const note = (event: FocusEvent) => { if (event.target) went.push(event.target); };
  document.addEventListener('focusin', note);
  view.rerender(page(false));
  await settle();
  document.removeEventListener('focusin', note);
  expect(went).toHaveLength(1);
  expect(went[0] === screen.getByTestId('home')).toBe(true);
});

it('passes focus to the next home outside when the nearest one is hidden', async () => {
  const page = (shown: boolean) => <Home name="outer"><div hidden={!shown}><Home name="inner">{shown && <button type="button">control</button>}</Home></div></Home>;
  const view = render(page(true));
  button('control').focus();
  // jsdom has no layout and focuses hidden elements, which a browser refuses.
  const inner = screen.getByTestId('inner');
  const focus = inner.focus.bind(inner);
  inner.focus = options => { if (!inner.closest('[hidden]')) focus(options); };
  view.rerender(page(false));
  await settle();
  expect(hasFocus(screen.getByTestId('outer'))).toBe(true);
});
