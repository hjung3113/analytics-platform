// @vitest-environment jsdom
import { StrictMode, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AlertDialog, AlertDialogContent, AlertDialogTitle } from '../components/shadcn/alert-dialog';
import { Dialog, DialogContent, DialogTitle } from '../components/shadcn/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../components/shadcn/dropdown-menu';
import { finishPopupFocusReturn, isFocusUnclaimed, listenForFocusClaim, notifyFocusLayoutSettled, registerFocusHome, setLastFocusHolder } from '../focusHome';
import { useFocusHome } from '../useFocusHome';

afterEach(cleanup);
/** Past every timer a closing layer uses to give focus back. */
const settle = () => act(async () => { for (let turn = 0; turn < 5; turn += 1) await new Promise(resolve => { setTimeout(resolve); }); });
function Home({ name, children }: { name: string; children: ReactNode }) { return <div {...useFocusHome<HTMLDivElement>()} data-testid={name}>{children}</div>; }
function Claims() { const own = useRef<HTMLButtonElement>(null); useLayoutEffect(() => own.current?.focus(), []); return <button ref={own} type="button">claims</button>; }
const button = (name: string) => screen.getByRole('button', { name });
const hasFocus = (node: Element) => document.activeElement === node;

it('adds no document listeners when a surface itself has focus and is the only home', () => {
  const frame = document.body.appendChild(document.createElement('iframe'));
  const doc = frame.contentDocument!;
  const surface = doc.body.appendChild(doc.createElement('div'));
  surface.tabIndex = -1;
  const listen = vi.spyOn(doc, 'addEventListener');
  try {
    surface.addEventListener('focusin', event => registerFocusHome(surface, surface, event));
    surface.focus();
    expect(doc.activeElement === surface).toBe(true);
    expect(listen.mock.calls.map(([type]) => type)).toEqual([]);
  } finally {
    listen.mockRestore();
    frame.remove();
  }
});

it.each(['during the next focus event', 'after removing the focused home without blur'])(
  'watches the newly focused control when the last holder registers %s', async registration => {
    const frame = document.body.appendChild(document.createElement('iframe'));
    const doc = frame.contentDocument!;
    const home = doc.body.appendChild(doc.createElement('div'));
    const control = doc.body.appendChild(doc.createElement('button'));
    const fallback = doc.body.appendChild(doc.createElement('button'));
    const choose = vi.fn(() => fallback);
    home.tabIndex = -1;
    home.addEventListener('focusin', event => registerFocusHome(home, home, event));
    let stop: (() => void) | undefined;
    const register = () => { stop = setLastFocusHolder(choose, doc); };
    try {
      home.focus();
      expect(doc.activeElement === home).toBe(true);
      if (registration === 'during the next focus event') {
        await Promise.resolve();
        control.addEventListener('focusin', register, { once: true });
        control.focus();
      } else {
        home.remove();
        control.focus();
        register();
      }
      await settle();
      expect(doc.activeElement === control).toBe(true);
      expect(choose).not.toHaveBeenCalled();
      control.remove();
      await settle();
      expect(choose).toHaveBeenCalledOnce();
      expect(doc.activeElement === fallback).toBe(true);
    } finally {
      stop?.();
      frame.remove();
    }
  },
);

it.each(['only home', 'area leaves during the wait', 'last holder unregisters during the wait', 'last holder is replaced during the wait'])(
  'reads no active element after the page closes with a popup return owed (%s)', async scenario => {
    const frame = document.body.appendChild(document.createElement('iframe'));
    const doc = frame.contentDocument!;
    const area = doc.body.appendChild(doc.createElement('div'));
    const popup = area.appendChild(doc.createElement('div'));
    const item = popup.appendChild(doc.createElement('button'));
    const choose = vi.fn(() => area);
    area.tabIndex = -1;
    if (scenario === 'area leaves during the wait') {
      area.addEventListener('focusin', event => registerFocusHome(area, event.target as Element, event));
    }
    popup.addEventListener('focusin', event => registerFocusHome(popup, item, event, true));
    const unregister = scenario.startsWith('last holder') ? setLastFocusHolder(choose, doc) : undefined;
    let unregisterReplacement: (() => void) | undefined;
    try {
      item.focus();
      expect(doc.activeElement === item).toBe(true);
      popup.remove();
      await Promise.resolve();
      expect(doc.activeElement === doc.body).toBe(true);
      expect(choose).not.toHaveBeenCalled();

      if (scenario === 'last holder is replaced during the wait') unregisterReplacement = setLastFocusHolder(choose, doc);
      else unregister?.();
      area.remove();
      await Promise.resolve();
      const reads = vi.spyOn(doc, 'activeElement', 'get');
      try {
        finishPopupFocusReturn(popup);
        await settle();
        expect(reads).not.toHaveBeenCalled();
        expect(choose).not.toHaveBeenCalled();
      } finally {
        reads.mockRestore();
      }
    } finally {
      unregisterReplacement?.();
      unregister?.();
      frame.remove();
    }
  },
);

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

it('tells every listener of the focus event of a hold that nobody claimed the focus', async () => {
  const page = (control: boolean) => <Home name="home">{control && <button type="button">control</button>}<button type="button">other</button></Home>;
  const view = render(page(true));
  button('control').focus();
  const told: [string, boolean][] = [];
  const note = (event: Event) => { told.push([event.target === screen.getByTestId('home') ? 'home' : 'control', isFocusUnclaimed()]); };
  // The shell and a dock panel tell a hold from a move of the person by this answer, on the way down and on the way up.
  document.addEventListener('focusin', note, true);
  document.addEventListener('focusin', note);
  try {
    view.rerender(page(false));
    await settle();
    expect(told).toEqual([['home', true], ['home', true]]);
    button('other').focus();
    expect(told.slice(2)).toEqual([['control', false], ['control', false]]);
  } finally {
    document.removeEventListener('focusin', note, true);
    document.removeEventListener('focusin', note);
  }
});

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
  // The browser runs microtasks, and so the observer, between the blur and the arrival.
  await Promise.resolve();
  expect(hasFocus(document.body)).toBe(true);
  button('outside').focus();
  await settle();
  expect(hasFocus(button('outside'))).toBe(true);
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

it('does not take focus back after a portal control goes and the person moves', async () => {
  const page = (shown: boolean) => <><Home name="home">{shown && createPortal(<button type="button">option</button>, document.body)}</Home><button type="button">outside</button></>;
  const view = render(page(true));
  button('option').focus();
  view.rerender(page(false));
  button('outside').focus();
  button('outside').blur();
  await settle();
  expect(hasFocus(document.body)).toBe(true);
});

it('does not focus a replacement node when a home is remounted with a new key', async () => {
  function KeyedHome({ homeKey, shown }: { homeKey: number; shown: boolean }) {
    const home = useFocusHome<HTMLDivElement>();
    return <div key={homeKey} {...home} data-testid={`home-${homeKey}`}>{shown && createPortal(<button type="button">option</button>, document.body)}</div>;
  }
  const view = render(<KeyedHome homeKey={1} shown />);
  button('option').focus();
  view.rerender(<KeyedHome homeKey={2} shown={false} />);
  await settle();
  expect(hasFocus(screen.getByTestId('home-2'))).toBe(false);
});

it('gives focus to the inner home even when its portal host lies in the outer home DOM', async () => {
  function PortalInOuter({ shown }: { shown: boolean }) {
    const [host, setHost] = useState<HTMLDivElement | null>(null);
    return <Home name="outer"><div ref={setHost} /><Home name="inner">{shown && host && createPortal(<button type="button">option</button>, host)}</Home></Home>;
  }
  const view = render(<PortalInOuter shown />);
  button('option').focus();
  view.rerender(<PortalInOuter shown={false} />);
  await settle();
  expect(hasFocus(screen.getByTestId('inner'))).toBe(true);
});

it.each<[string, (node: HTMLElement) => void]>([
  ['presses', node => { fireEvent.pointerDown(node); }],
  ['types', node => { fireEvent.keyDown(node, { key: 'Enter' }); }],
])('ends the hold when the person %s on the held home itself', async (_what, actOn) => {
  const page = (shown: boolean) => <Home name="home">{shown && <button type="button">control</button>}</Home>;
  const view = render(page(true));
  button('control').focus();
  view.rerender(page(false));
  await settle();
  const home = screen.getByTestId('home');
  expect(hasFocus(home)).toBe(true);
  expect(isFocusUnclaimed()).toBe(true);
  fireEvent.keyDown(home, { key: 'Shift' });
  expect(isFocusUnclaimed()).toBe(true);
  actOn(home);
  expect(isFocusUnclaimed()).toBe(false);
});

it('keeps the hold when the control goes while the window is blurred and comes back', async () => {
  const page = (shown: boolean) => <Home name="home">{shown && <button type="button">control</button>}</Home>;
  const view = render(page(true));
  button('control').focus();
  fireEvent.blur(button('control'));
  view.rerender(page(false));
  await settle();
  const home = screen.getByTestId('home');
  expect(hasFocus(home)).toBe(true);
  window.dispatchEvent(new FocusEvent('focus'));
  fireEvent.focus(home);
  expect(hasFocus(home)).toBe(true);
  expect(isFocusUnclaimed()).toBe(true);
});

it('never moves focus behind an open dialog when a confirm dialog over it closes', async () => {
  const page = (confirm: boolean, field = true) => <Home name="home"><Dialog open><DialogContent aria-describedby={undefined}><DialogTitle>title</DialogTitle>{field && <button type="button">field</button>}
    <AlertDialog open={confirm}><AlertDialogContent aria-describedby={undefined}><AlertDialogTitle>confirm</AlertDialogTitle><button type="button">keep</button></AlertDialogContent></AlertDialog></DialogContent></Dialog></Home>;
  const view = render(page(false));
  button('field').focus();
  view.rerender(page(true));
  await waitFor(() => expect(screen.getByRole('alertdialog').contains(document.activeElement)).toBe(true));
  const went: EventTarget[] = [];
  const note = (event: FocusEvent) => { if (event.target) went.push(event.target); };
  document.addEventListener('focusin', note, true);
  view.rerender(page(false, false));
  await settle();
  document.removeEventListener('focusin', note, true);
  expect(went).not.toContain(screen.getByTestId('home'));
  expect(screen.getByTestId('home').contains(document.activeElement)).toBe(false);
});

it('takes focus when an autoFocus control leaves in Strict Mode', async () => {
  const page = (shown: boolean) => <StrictMode><Home name="home">{shown && <button type="button" autoFocus>control</button>}</Home></StrictMode>;
  const view = render(page(true));
  expect(hasFocus(button('control'))).toBe(true);
  view.rerender(page(false));
  await settle();
  expect(hasFocus(screen.getByTestId('home'))).toBe(true);
});

it('leaves no document listeners after a key-remounted home holds and is removed', async () => {
  function KeyedHome({ homeKey, shown, mounted }: { homeKey: number; shown: boolean; mounted: boolean }) {
    const home = useFocusHome<HTMLDivElement>();
    return mounted ? <div key={homeKey} {...home} data-testid={`home-${homeKey}`}>{shown && <button type="button">control</button>}</div> : null;
  }
  const view = render(<KeyedHome homeKey={1} shown mounted />);
  view.rerender(<KeyedHome homeKey={2} shown mounted />);
  const counts = { focusin: 0, blur: 0, pointerdown: 0, mousedown: 0, keydown: 0 };
  const isTracked = (type: string): type is keyof typeof counts => Object.hasOwn(counts, type);
  const origAdd = document.addEventListener.bind(document);
  const origRemove = document.removeEventListener.bind(document);
  const addSpy = vi.spyOn(document, 'addEventListener').mockImplementation((type, listener, options) => {
    if (isTracked(type)) counts[type] += 1;
    return origAdd(type, listener, options);
  });
  const removeSpy = vi.spyOn(document, 'removeEventListener').mockImplementation((type, listener, options) => {
    if (isTracked(type)) counts[type] -= 1;
    return origRemove(type, listener, options);
  });
  try {
    button('control').focus();
    view.rerender(<KeyedHome homeKey={2} shown={false} mounted />);
    await settle();
    expect(hasFocus(screen.getByTestId('home-2'))).toBe(true);
    expect(counts).toEqual({ focusin: 1, blur: 1, pointerdown: 1, mousedown: 1, keydown: 1 });
    view.rerender(<KeyedHome homeKey={2} shown={false} mounted={false} />);
    await settle();
    expect(counts).toEqual({ focusin: 0, blur: 0, pointerdown: 0, mousedown: 0, keydown: 0 });
  } finally {
    addSpy.mockRestore();
    removeSpy.mockRestore();
  }
});

it('does not let the outer home take focus when the inner home hands it to a named button', async () => {
  function HandOff({ shown }: { shown: boolean }) {
    const named = useRef<HTMLButtonElement>(null);
    const inner = useFocusHome<HTMLDivElement>();
    return <>
      <Home name="outer">
        <div {...inner} data-testid="inner" onFocus={event => { inner.onFocus(event); if (event.target === event.currentTarget) named.current?.focus(); }}>
          {shown && <button type="button">control</button>}
        </div>
      </Home>
      <button ref={named} type="button">named</button>
    </>;
  }
  const view = render(<HandOff shown />);
  button('control').focus();
  view.rerender(<HandOff shown={false} />);
  await settle();
  expect(hasFocus(button('named'))).toBe(true);
  expect(isFocusUnclaimed()).toBe(false);
});

it('gives focus to the home when a Tab destination is removed with the control', async () => {
  function Pair() {
    const [shown, setShown] = useState(true);
    return <Home name="home">
      {shown && <>
        <button type="button" onBlur={() => { flushSync(() => setShown(false)); }}>first</button>
        <button type="button">second</button>
      </>}
    </Home>;
  }
  render(<Pair />);
  button('first').focus();
  act(() => { button('second').focus(); });
  await settle();
  expect(hasFocus(screen.getByTestId('home'))).toBe(true);
});

it('lets a Tab destination keep focus when only the leaving control is removed', async () => {
  function Pair() {
    const [firstShown, setFirstShown] = useState(true);
    return <Home name="home">
      {firstShown && <button type="button" onBlur={() => { flushSync(() => setFirstShown(false)); }}>first</button>}
      <button type="button">second</button>
    </Home>;
  }
  render(<Pair />);
  button('first').focus();
  act(() => { button('second').focus(); });
  await settle();
  expect(hasFocus(button('second'))).toBe(true);
});

it('hands focus to the outer home when a held inner home is removed', async () => {
  const page = (inner: boolean, control: boolean) => <Home name="outer">{inner && <Home name="inner">{control && <button type="button">control</button>}</Home>}</Home>;
  const view = render(page(true, true));
  button('control').focus();
  view.rerender(page(true, false));
  await settle();
  expect(hasFocus(screen.getByTestId('inner'))).toBe(true);
  expect(isFocusUnclaimed()).toBe(true);
  view.rerender(page(false, false));
  await settle();
  expect(hasFocus(screen.getByTestId('outer'))).toBe(true);
  expect(isFocusUnclaimed()).toBe(true);
});

it('ignores controls portalled into another document', async () => {
  const iframe = document.body.appendChild(document.createElement('iframe'));
  const other = iframe.contentDocument!;
  const page = (shown: boolean) => <Home name="home">{shown && createPortal(<button type="button">foreign</button>, other.body)}</Home>;
  const addSpy = vi.spyOn(document, 'addEventListener');
  const view = render(page(true));
  try {
    const foreign = other.querySelector('button')!;
    foreign.focus();
    expect(addSpy.mock.calls.some(([type]) => type === 'focusin')).toBe(false);
    view.rerender(page(false));
    await settle();
    expect(hasFocus(screen.getByTestId('home'))).toBe(false);
  } finally {
    view.unmount();
    addSpy.mockRestore();
    iframe.remove();
  }
});

it.each([true, false])('ends the earlier loss when an inner home passes focus to a named button (removes=%s)', async removes => {
  function HandOff({ shown }: { shown: boolean }) {
    const named = useRef<HTMLButtonElement>(null);
    const [namedShown, setNamedShown] = useState(true);
    const inner = useFocusHome<HTMLDivElement>();
    return <>
      <Home name="outer">
        <div {...inner} data-testid="inner" onFocus={event => { inner.onFocus(event); if (event.target === event.currentTarget) named.current?.focus(); }}>
          {shown && <button type="button">control</button>}
        </div>
      </Home>
      <Home name="named-home">
        {namedShown && <button ref={named} type="button" onFocus={() => { if (removes) flushSync(() => setNamedShown(false)); }}>named</button>}
      </Home>
    </>;
  }
  const view = render(<HandOff shown />);
  button('control').focus();
  view.rerender(<HandOff shown={false} />);
  await settle();
  if (removes) {
    expect(hasFocus(screen.getByTestId('named-home'))).toBe(true);
    expect(hasFocus(screen.getByTestId('outer'))).toBe(false);
    expect(isFocusUnclaimed()).toBe(true);
  } else {
    expect(hasFocus(button('named'))).toBe(true);
    expect(isFocusUnclaimed()).toBe(false);
  }
});

it('takes focus after the turn when a connected destination refuses focus and leaves nothing behind when every home goes', async () => {
  const page = (shown: boolean, homeMounted = true) => <>
    {homeMounted && <Home name="home">{shown && <button type="button">control</button>}</Home>}
    <button type="button" disabled>dest</button>
  </>;
  const view = render(page(true));
  button('control').focus();
  fireEvent.blur(button('control'), { relatedTarget: button('dest') });
  button('dest').focus();
  view.rerender(page(false));
  await settle();
  expect(hasFocus(screen.getByTestId('home'))).toBe(true);
  expect(isFocusUnclaimed()).toBe(true);
  view.unmount();
  await settle();

  let activeObservers = 0;
  const counts = { focusin: 0, blur: 0, pointerdown: 0, mousedown: 0, keydown: 0 };
  const isTracked = (type: string): type is keyof typeof counts => Object.hasOwn(counts, type);
  const origObserve = MutationObserver.prototype.observe;
  const origDisconnect = MutationObserver.prototype.disconnect;
  const origAdd = document.addEventListener.bind(document);
  const origRemove = document.removeEventListener.bind(document);
  const observeSpy = vi.spyOn(MutationObserver.prototype, 'observe').mockImplementation(function (this: MutationObserver, target, options) {
    activeObservers += 1;
    return origObserve.call(this, target, options);
  });
  const disconnectSpy = vi.spyOn(MutationObserver.prototype, 'disconnect').mockImplementation(function (this: MutationObserver) {
    activeObservers -= 1;
    return origDisconnect.call(this);
  });
  const addSpy = vi.spyOn(document, 'addEventListener').mockImplementation((type, listener, options) => {
    if (isTracked(type)) counts[type] += 1;
    return origAdd(type, listener, options);
  });
  const removeSpy = vi.spyOn(document, 'removeEventListener').mockImplementation((type, listener, options) => {
    if (isTracked(type)) counts[type] -= 1;
    return origRemove(type, listener, options);
  });
  const view2 = render(page(true, true));
  try {
    button('control').focus();
    fireEvent.blur(button('control'), { relatedTarget: button('dest') });
    button('dest').focus();
    view2.rerender(page(false, false));
    await settle();
    expect(activeObservers).toBe(0);
    expect(counts).toEqual({ focusin: 0, blur: 0, pointerdown: 0, mousedown: 0, keydown: 0 });
  } finally {
    view2.unmount();
    observeSpy.mockRestore();
    disconnectSpy.mockRestore();
    addSpy.mockRestore();
    removeSpy.mockRestore();
  }
});

it('takes nothing when a refused destination is removed after the person presses an area that takes no focus', async () => {
  const page = (shown: boolean, destShown: boolean) => <>
    <Home name="home">{shown && <button type="button">control</button>}</Home>
    <div data-testid="plain">plain</div>
    {destShown && <button type="button" disabled>dest</button>}
  </>;
  const view = render(page(true, true));
  button('control').focus();
  fireEvent.blur(button('control'), { relatedTarget: button('dest') });
  button('dest').focus();
  view.rerender(page(false, true));
  await settle();
  fireEvent.pointerDown(screen.getByTestId('plain'));
  (document.activeElement as HTMLElement | null)?.blur?.();
  expect(hasFocus(document.body)).toBe(true);
  view.rerender(page(false, false));
  await settle();
  expect(hasFocus(document.body)).toBe(true);
});

it('holds focus when a second move without a destination happens in the same turn as removal', async () => {
  const page = (shown: boolean) => <>
    <Home name="home">{shown && <button type="button">control</button>}</Home>
    <button type="button" disabled>dest</button>
  </>;
  const view = render(page(true));
  const control = button('control');
  control.focus();
  fireEvent.blur(control, { relatedTarget: button('dest') });
  control.blur();
  view.rerender(page(false));
  await settle();
  expect(hasFocus(screen.getByTestId('home'))).toBe(true);
});

// jsdom does not send the native blur when a focused element changes eligibility.
function loseFocus(control: HTMLElement, change: () => void) {
  control.blur();
  change();
}

it.each(['hidden', 'inert', 'disabled', 'display', 'visibility'])('holds focus when a control becomes %s without leaving its home', async attribute => {
  render(<Home name="home"><section><button type="button">control</button></section></Home>);
  const control = button('control');
  control.focus();
  loseFocus(control, () => {
    if (attribute === 'display') control.closest('section')!.style.display = 'none';
    else if (attribute === 'visibility') control.style.visibility = 'hidden';
    else if (attribute === 'inert') control.parentElement!.setAttribute(attribute, '');
    else control.setAttribute(attribute, '');
  });
  await settle();
  expect(hasFocus(screen.getByTestId('home'))).toBe(true);
});

it.each(['none', 'Shift', 'a held Enter', 'Tab', 'pointerdown', 'mousedown', 'focus'] as const)(
  'returns an enabled control only while its transferred hold stands (%s)', async interaction => {
    render(<><Home name="outer">
      <Home name="inner"><fieldset><button type="button">control</button></fieldset></Home>
    </Home><button type="button">outside</button></>);
    const control = button('control');
    const fieldset = control.closest('fieldset')!;
    const inner = screen.getByTestId('inner');
    const outer = screen.getByTestId('outer');
    control.focus();
    loseFocus(control, () => { fieldset.disabled = true; });
    await settle();
    expect(hasFocus(inner)).toBe(true);
    // The inner home becomes inert while the control still waits to be enabled.
    loseFocus(inner, () => inner.setAttribute('inert', ''));
    await settle();
    expect(hasFocus(outer)).toBe(true);
    if (interaction === 'Shift' || interaction === 'Tab') fireEvent.keyDown(outer, { key: interaction });
    if (interaction === 'a held Enter') fireEvent.keyDown(outer, { key: 'Enter', repeat: true });
    if (interaction === 'pointerdown') fireEvent.pointerDown(outer);
    if (interaction === 'mousedown') fireEvent.mouseDown(outer);
    if (interaction === 'focus') button('outside').focus();
    inner.removeAttribute('inert');
    fieldset.disabled = false;
    await settle();
    expect(hasFocus(interaction === 'focus' ? button('outside') : ['none', 'Shift', 'a held Enter'].includes(interaction) ? control : outer)).toBe(true);
  },
);

it.each(['hidden', 'inert', 'aria-hidden', 'layout'] as const)(
  'asks the last holder again when %s settles after a loss outside any home', async covering => {
    render(<><button type="button">control</button><section><button type="button">fallback</button></section></>);
    const fallback = button('fallback');
    const layer = fallback.parentElement!;
    if (covering !== 'layout') layer.setAttribute(covering, 'true');
    let candidate = covering === 'layout' ? null : fallback;
    const choose = vi.fn(() => candidate);
    const remove = setLastFocusHolder(choose);
    const report = vi.fn();
    const stop = listenForFocusClaim(document, report);
    try {
      const control = button('control');
      control.focus();
      loseFocus(control, () => { control.hidden = true; });
      await Promise.resolve();
      expect(choose).not.toHaveBeenCalled();
      await settle();
      expect(choose).toHaveBeenCalledTimes(1);
      expect(hasFocus(document.body)).toBe(true);
      if (covering === 'layout') {
        candidate = fallback;
        notifyFocusLayoutSettled();
      } else layer.removeAttribute(covering);
      await settle();
      expect(choose).toHaveBeenCalledTimes(2);
      expect(hasFocus(fallback)).toBe(true);
      expect(isFocusUnclaimed()).toBe(true);
      expect(report).toHaveBeenCalledTimes(1);
    } finally { stop(); remove(); }
  },
);

it('does not replay an old loss when the last holder is installed or replaced', async () => {
  render(<><button type="button">control</button><button type="button">fallback</button></>);
  const control = button('control');
  const choose = vi.fn(() => button('fallback'));
  control.focus();
  loseFocus(control, () => { control.hidden = true; });
  const removeFirst = setLastFocusHolder(choose);
  const removeSecond = setLastFocusHolder(choose);
  removeFirst();
  try {
    notifyFocusLayoutSettled();
    await settle();
    expect(choose).not.toHaveBeenCalled();
    control.hidden = false;
    control.focus();
    loseFocus(control, () => { control.hidden = true; });
    removeSecond();
    await settle();
    expect(choose).not.toHaveBeenCalled();
  } finally { removeSecond(); }
});

it.each(['none', 'mousedown', 'claim'] as const)(
  'classifies capture blur after removal and gives the next focus arrival priority (%s)', async interaction => {
    render(<><button type="button">fallback</button><button type="button">outside</button></>);
    const fallback = button('fallback');
    const outside = button('outside');
    const choose = vi.fn(() => fallback);
    const remove = setLastFocusHolder(choose);
    const control = document.body.appendChild(document.createElement('button'));
    try {
      control.focus();
      loseFocus(control, () => control.remove());
      if (interaction === 'mousedown') fireEvent.mouseDown(document.body);
      if (interaction === 'claim') outside.focus();
      await settle();
      expect(choose).toHaveBeenCalledTimes(interaction === 'none' ? 1 : 0);
      expect(hasFocus(interaction === 'none' ? fallback : interaction === 'claim' ? outside : document.body)).toBe(true);
    } finally { remove(); }
  },
);

it('watches the current control when the last holder is installed, and watches a held control once claimed', async () => {
  render(<><button type="button">control</button><button type="button">fallback</button><button type="button">next</button></>);
  const control = button('control');
  const fallback = button('fallback');
  const next = button('next');
  control.focus();
  let candidate = fallback;
  const remove = setLastFocusHolder(() => candidate);
  try {
    loseFocus(control, () => { control.hidden = true; });
    await settle();
    expect(hasFocus(fallback)).toBe(true);
    fireEvent.keyDown(fallback, { key: 'Enter' });
    expect(isFocusUnclaimed()).toBe(false);
    candidate = next;
    loseFocus(fallback, () => { fallback.hidden = true; });
    await settle();
    expect(hasFocus(next)).toBe(true);
  } finally { remove(); }
  expect(isFocusUnclaimed()).toBe(false);
});

it.each(['Shift', 'Tab', 'mousedown'] as const)(
  'keeps a waiting disabled-control return only while the loss stands (%s)', async interaction => {
    render(<button type="button">control</button>);
    const control = button('control');
    const choose = vi.fn(() => null);
    const remove = setLastFocusHolder(choose);
    try {
      control.focus();
      loseFocus(control, () => control.setAttribute('disabled', ''));
      await settle();
      expect(choose).toHaveBeenCalledTimes(1);
      expect(hasFocus(document.body)).toBe(true);
      if (interaction === 'mousedown') fireEvent.mouseDown(document.body);
      else fireEvent.keyDown(document.body, { key: interaction });
      control.removeAttribute('disabled');
      await settle();
      expect(hasFocus(interaction === 'Shift' ? control : document.body)).toBe(true);
    } finally { remove(); }
  },
);

it.each(['explicit blur', 'refocus', 'press'] as const)('ends a disabled control return on %s', async interaction => {
  render(<Home name="home"><button type="button">control</button></Home>);
  const control = screen.getByRole<HTMLButtonElement>('button', { name: 'control' });
  const home = screen.getByTestId('home');
  const report = vi.fn();
  const stop = listenForFocusClaim(document, report);
  try {
    control.focus();
    loseFocus(control, () => { control.disabled = true; });
    await settle();
    expect(home).toHaveFocus();
    report.mockClear();
    if (interaction === 'explicit blur') {
      control.disabled = false;
      home.blur();
    } else if (interaction === 'refocus') {
      home.blur();
      home.focus();
      control.disabled = false;
    } else {
      fireEvent.pointerDown(home);
      fireEvent.mouseDown(home);
      control.disabled = false;
    }
    await settle();
    expect(interaction === 'explicit blur' ? document.body : home).toHaveFocus();
    expect(report.mock.calls).toEqual(interaction === 'explicit blur' ? [] : [[home, interaction === 'press']]);
  } finally { stop(); }
});

it('watches the destination of a synchronous redirect, even when an older focusin arrives later', async () => {
  render(<><button type="button">first</button><button type="button">destination</button><button type="button">fallback</button></>);
  const first = button('first');
  const destination = button('destination');
  const remove = setLastFocusHolder(() => button('fallback'));
  try {
    first.addEventListener('focus', () => destination.focus());
    first.focus();
    expect(destination).toHaveFocus();
    loseFocus(destination, () => { destination.hidden = true; });
    await settle();
    expect(button('fallback')).toHaveFocus();
  } finally { remove(); }
});

it('serves an existing home chain without offering its departure to a newly registered fallback', async () => {
  render(<><Home name="home"><button type="button">control</button></Home><button type="button">fallback</button></>);
  const control = button('control');
  control.focus();
  loseFocus(control, () => screen.getByTestId('home').setAttribute('inert', ''));
  const choose = vi.fn(() => button('fallback'));
  const remove = setLastFocusHolder(choose);
  try {
    await settle();
    expect(choose).not.toHaveBeenCalled();
    expect(document.body).toHaveFocus();
  } finally { remove(); }
});

it('recovers in the microtask when the named destination is already gone', async () => {
  const page = (shown: boolean) => <><Home name="home">{shown && <button type="button">control</button>}</Home>{shown && <button type="button">destination</button>}</>;
  const view = render(page(true));
  const control = button('control');
  const destination = button('destination');
  control.focus();
  fireEvent.blur(control, { relatedTarget: destination });
  view.rerender(page(false));
  await Promise.resolve();
  expect(screen.getByTestId('home')).toHaveFocus();
});

it('settles every three-event sequence and releases idle resources', async () => {
  const events = ['focus A', 'focus B', 'blur', 'remove', 'disable', 'enable', 'press',
    'remove home', 'set fallback', 'remove fallback'] as const;
  type Place = 'A' | 'B' | 'home' | 'fallback' | 'body';
  const frame = document.body.appendChild(document.createElement('iframe'));
  const doc = frame.contentDocument!;
  const listeners = new Set<string>();
  const observing = new Set<MutationObserver>();
  const add = doc.addEventListener.bind(doc);
  const remove = doc.removeEventListener.bind(doc);
  const observe = MutationObserver.prototype.observe;
  const disconnect = MutationObserver.prototype.disconnect;
  const spies = [
    vi.spyOn(doc, 'addEventListener').mockImplementation((type, listener, options) => {
      if (['focusin', 'blur', 'pointerdown', 'mousedown', 'keydown'].includes(type)) listeners.add(type);
      add(type, listener, options);
    }),
    vi.spyOn(doc, 'removeEventListener').mockImplementation((type, listener, options) => {
      listeners.delete(type);
      remove(type, listener, options);
    }),
    vi.spyOn(MutationObserver.prototype, 'observe').mockImplementation(function (this: MutationObserver, target, options) {
      if (target === doc) observing.add(this);
      observe.call(this, target, options);
    }),
    vi.spyOn(MutationObserver.prototype, 'disconnect').mockImplementation(function (this: MutationObserver) {
      observing.delete(this);
      disconnect.call(this);
    }),
  ];
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const flush = async () => {
    await Promise.resolve();
    await Promise.resolve();
    vi.runOnlyPendingTimers();
    await Promise.resolve();
  };
  let stopFallback: (() => void) | undefined;
  try {
    for (const first of events) for (const second of events) for (const third of events) {
      const home = doc.createElement('div');
      const a = doc.createElement('button');
      const b = doc.createElement('button');
      const fallback = doc.createElement('button');
      home.tabIndex = -1;
      home.append(a);
      doc.body.append(home, b, fallback);
      home.addEventListener('focusin', event => registerFocusHome(home, event.target as Element, event));
      const nodes = { A: a, B: b, home, fallback, body: doc.body };
      let expected: Place = 'A';
      let held = false;
      let returnToA = false;
      a.focus();

      const afterLoss = (place: Place): Place => {
        if (place !== 'A' && !held && !stopFallback) return 'body';
        if (place === 'A' && home.isConnected) return 'home';
        return stopFallback ? 'fallback' : 'body';
      };
      for (const step of [first, second, third]) {
        const before = expected;
        switch (step) {
          case 'focus A':
          case 'focus B': {
            const place = step === 'focus A' ? 'A' : 'B';
            if (nodes[place].isConnected && !nodes[place].disabled) {
              nodes[place].focus();
              expected = place;
              held = returnToA = false;
            }
            break;
          }
          case 'blur':
            nodes[before].blur();
            expected = 'body';
            held = returnToA = false;
            break;
          case 'remove':
            if (before === 'A' || before === 'B') {
              nodes[before].remove();
              expected = afterLoss(before);
              held = expected !== 'body';
            }
            break;
          case 'disable':
            if (before === 'A') a.blur();
            a.disabled = true;
            if (before === 'A') {
              expected = afterLoss(before);
              held = expected !== 'body';
              returnToA = true;
            }
            break;
          case 'enable':
            a.disabled = false;
            if (a.isConnected && returnToA) {
              expected = 'A';
              held = returnToA = false;
            }
            break;
          case 'press':
            nodes[before].dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
            held = returnToA = false;
            break;
          case 'remove home':
            home.remove();
            if (before === 'A' || before === 'home') {
              expected = afterLoss(before);
              held = expected !== 'body';
            }
            returnToA = false;
            break;
          case 'set fallback':
            if (stopFallback && before === 'fallback') held = returnToA = false;
            stopFallback = setLastFocusHolder(() => fallback, doc);
            break;
          case 'remove fallback':
            if (stopFallback && before === 'fallback') held = returnToA = false;
            stopFallback?.();
            stopFallback = undefined;
            break;
        }
        await flush();
        const trace = [first, second, third, 'at', step].join(' / ');
        expect(doc.activeElement === nodes[expected], trace).toBe(true);
        expect(isFocusUnclaimed(doc), trace).toBe(held || expected === 'body');
        if (!stopFallback && !held && (expected === 'body' || expected === 'B')) {
          expect(listeners.size, trace).toBe(0);
          expect(observing.size, trace).toBe(0);
          expect(vi.getTimerCount(), trace).toBe(0);
        }
      }

      stopFallback?.();
      stopFallback = undefined;
      doc.body.replaceChildren();
      await flush();
      expect(listeners.size).toBe(0);
      expect(observing.size).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    }
  } finally {
    stopFallback?.();
    frame.remove();
    for (const spy of spies) spy.mockRestore();
    vi.useRealTimers();
  }
}, 20_000);

it('gives nothing back to a last holder that only held the focus of a removed control', async () => {
  const [control, first, second] = ['control', 'first', 'second'].map(name => {
    const button = document.createElement('button');
    button.textContent = name;
    document.body.append(button);
    return button;
  }) as [HTMLButtonElement, HTMLButtonElement, HTMLButtonElement];
  const lose = async (button: HTMLButtonElement, how: () => void) => {
    how();
    // jsdom sends no blur for a control that goes or is disabled, and a disabled one keeps the focus.
    button.dispatchEvent(new FocusEvent('blur'));
    if (button.isConnected) { const next = button.nextSibling; button.remove(); document.body.insertBefore(button, next); }
    await settle();
  };
  let choice = first;
  const stop = setLastFocusHolder(() => choice);
  try {
    control.focus();
    await lose(control, () => { control.remove(); });
    expect(first).toHaveFocus();
    choice = second;
    await lose(first, () => { first.disabled = true; });
    expect(second).toHaveFocus();
    first.disabled = false;
    await settle();
    expect(second).toHaveFocus();
  } finally {
    stop();
    for (const button of [control, first, second]) button.remove();
  }
});

describe('a control that gets its focus back after its request', () => {
  /** Row a sends its request with Enter: its button is disabled, and the home holds the focus until the button is enabled again. */
  const send = async () => {
    const pressed = vi.fn();
    // A browser marks the clicks a person causes, also one that an assistive technology sends alone; jsdom can not, so it is told here.
    const clicks: ((event: Pick<MouseEvent, 'target' | 'isTrusted'>) => void)[] = [];
    const add = document.addEventListener.bind(document);
    vi.spyOn(document, 'addEventListener').mockImplementation((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
      if (type === 'click') clicks.push(listener as (typeof clicks)[number]);
      add(type, listener, options);
    });
    render(<Home name="home"><button type="button" onClick={pressed}>a</button><button type="button">b</button><textarea aria-label="note" /></Home>);
    const a = button('a') as HTMLButtonElement;
    a.focus();
    a.disabled = true;
    a.dispatchEvent(new FocusEvent('blur'));
    const next = a.nextSibling;
    a.remove();
    screen.getByTestId('home').insertBefore(a, next);
    await settle();
    expect(hasFocus(screen.getByTestId('home'))).toBe(true);
    return {
      pressed,
      click: (target: Element, isTrusted: boolean) => { for (const listener of clicks) listener({ target, isTrusted }); },
      answer: async () => { a.disabled = false; await settle(); },
    };
  };
  /** The default action of Enter on a button, which jsdom leaves out. */
  const enter = (repeat: boolean, key = 'Enter') => {
    const target = document.activeElement!;
    const taken = fireEvent.keyDown(target, { key, repeat });
    if (taken) fireEvent.click(target);
    return taken;
  };
  afterEach(() => { vi.restoreAllMocks(); });

  it.each([false, true])('is not pressed again by the key still held, only by a new press (a repeat came before the answer: %s)', async early => {
    const { pressed, answer } = await send();
    if (early) enter(true);
    await answer();
    expect(hasFocus(button('a'))).toBe(true);
    enter(true);
    enter(true);
    expect(pressed).not.toHaveBeenCalled();
    enter(false);
    expect(pressed).toHaveBeenCalledTimes(1);
    enter(true);
    expect(pressed).toHaveBeenCalledTimes(1);
  });

  it.each([['input', false, true], ['textarea', true, true]] as const)('a held key in a %s that got the focus back types but submits nothing', async (tag, entersLine, types) => {
    function Field() {
      const home = useFocusHome<HTMLDivElement>();
      const Tag = tag;
      return <div {...home} tabIndex={-1}><Tag aria-label="restored" /></div>;
    }
    render(<Field />);
    const field = screen.getByRole<HTMLInputElement>('textbox', { name: 'restored' });
    field.focus();
    field.disabled = true;
    field.dispatchEvent(new FocusEvent('blur'));
    const home = field.parentElement!;
    field.remove();
    home.append(field);
    await settle();
    expect(hasFocus(home)).toBe(true);
    field.disabled = false;
    await settle();
    expect(hasFocus(field)).toBe(true);
    expect(fireEvent.keyDown(field, { key: 'Enter', repeat: true })).toBe(entersLine);
    expect(fireEvent.keyDown(field, { key: ' ', repeat: true })).toBe(types);
    expect(fireEvent.keyDown(field, { key: 'Enter' })).toBe(true);
  });

  it('leaves the repeats of the held key to the field the person went to', async () => {
    const { answer } = await send();
    await answer();
    screen.getByRole('textbox', { name: 'note' }).focus();
    expect(enter(true)).toBe(true);
    // Coming back is the person's own move.
    button('a').focus();
    expect(enter(true)).toBe(true);
  });

  it('a new press of one key leaves the repeats of the other one blocked', async () => {
    const { pressed, answer } = await send();
    await answer();
    enter(false, ' ');
    expect(pressed).toHaveBeenCalledTimes(1);
    enter(true);
    expect(pressed).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a person clicked another control', 'b', true, false],
    ['code clicked something, as for a download', 'b', false, true],
  ] as const)('after %s without a press', async (_, target, isTrusted, back) => {
    const { click, answer } = await send();
    click(button(target), isTrusted);
    // The hold stands: whoever hands the focus on next still finds it free.
    expect(isFocusUnclaimed()).toBe(true);
    await answer();
    expect(hasFocus(button('a'))).toBe(back);
    expect(isFocusUnclaimed()).toBe(!back);
  });
});
