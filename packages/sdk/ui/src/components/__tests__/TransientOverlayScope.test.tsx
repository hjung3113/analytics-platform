import { createRef, useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AlertDialog, AlertDialogContent, AlertDialogTitle, AlertDialogTrigger,
  Dialog, DialogContent, DialogContentBare, DialogTitle, DialogTrigger,
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
  FocusTooltip, Popover, PopoverContent, PopoverTrigger,
  Sheet, SheetContent, SheetTitle,
  Tooltip, TooltipContent, TooltipProvider, TooltipTrigger,
  TransientOverlayScope,
} from '../../index';
import { withScopedOverlay } from '../TransientOverlayScope';

afterEach(cleanup);

it.each([
  {
    name: 'AlertDialog',
    role: 'alertdialog',
    view: (open: boolean) => <AlertDialog open={open}>
      <AlertDialogContent><AlertDialogTitle>Exit lifecycle</AlertDialogTitle></AlertDialogContent>
    </AlertDialog>,
  },
  {
    name: 'Dialog',
    role: 'dialog',
    view: (open: boolean) => <Dialog open={open}>
      <DialogContent><DialogTitle>Exit lifecycle</DialogTitle></DialogContent>
    </Dialog>,
  },
  {
    name: 'bare Dialog',
    role: 'dialog',
    view: (open: boolean) => <Dialog open={open}>
      <DialogContentBare><DialogTitle>Exit lifecycle</DialogTitle></DialogContentBare>
    </Dialog>,
  },
  {
    name: 'Sheet',
    role: 'dialog',
    view: (open: boolean) => <Sheet open={open}>
      <SheetContent><SheetTitle>Exit lifecycle</SheetTitle></SheetContent>
    </Sheet>,
  },
])('retains the $name DOM node through the exit animation', async ({ role, view }) => {
  const enter = 'modal-test-enter';
  const exit = 'modal-test-exit';
  const getStyles = window.getComputedStyle.bind(window);
  // Radix keeps the computed styles from mount, so the animation name follows the node's state live.
  const styles = vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
    const computed = getStyles(element, pseudo);
    if (element.getAttribute('role') === role) {
      Object.defineProperty(computed, 'animationName', {
        get: () => element.getAttribute('data-state') === 'open' ? enter : exit,
      });
    }
    return computed;
  });
  try {
    const rendered = render(view(true));
    const content = screen.getByRole(role, { name: 'Exit lifecycle' });
    expect(content).toHaveAttribute('data-state', 'open');

    rendered.rerender(view(false));
    expect(content).toBeInTheDocument();
    expect(content).toHaveAttribute('data-state', 'closed');

    const end = new Event('animationend', { bubbles: true });
    Object.defineProperty(end, 'animationName', { value: exit });
    fireEvent(content, end);
    await waitFor(() => expect(content).not.toBeInTheDocument());
  } finally {
    styles.mockRestore();
  }
});

describe('retained owner transient portals', () => {
  it.each(['dialog', 'popover'])('closes an uncontrolled %s and cancels delayed autofocus while keeping ordinary state', async kind => {
    const autofocus = vi.fn();
    function Fixture({ active }: { active: boolean }) {
      const [value, setValue] = useState('kept');
      return <TransientOverlayScope active={active}>
        <input aria-label="local" value={value} onChange={e => setValue(e.target.value)} />
        {kind === 'dialog' ? <Dialog><DialogTrigger>open</DialogTrigger><DialogContent onCloseAutoFocus={autofocus}><DialogTitle>overlay</DialogTitle></DialogContent></Dialog>
          : <Popover><PopoverTrigger>open</PopoverTrigger><PopoverContent>overlay</PopoverContent></Popover>}
      </TransientOverlayScope>;
    }
    const view = render(<Fixture active />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'edited' } });
    fireEvent.click(screen.getByText('open'));
    expect(screen.getByText('overlay')).toBeInTheDocument();
    view.rerender(<Fixture active={false} />);
    expect(screen.queryByText('overlay')).toBeNull();
    await act(() => new Promise(resolve => setTimeout(resolve, 20)));
    expect(autofocus).not.toHaveBeenCalled();
    view.rerender(<Fixture active />);
    expect(screen.queryByText('overlay')).toBeNull();
    expect(screen.getByRole('textbox')).toHaveValue('edited');
    fireEvent.click(screen.getByText('open'));
    expect(screen.getByText('overlay')).toBeInTheDocument();
  });
});

it('rapid hide/show does not revive an outgoing dialog autofocus handoff', async () => {
  const autofocus = vi.fn();
  const viewOf = (active: boolean) => <TransientOverlayScope active={active}><Dialog defaultOpen><DialogContent onCloseAutoFocus={autofocus}><DialogTitle>rapid</DialogTitle></DialogContent></Dialog></TransientOverlayScope>;
  const view = render(viewOf(true));
  view.rerender(viewOf(false));
  view.rerender(viewOf(true));
  await act(() => new Promise(resolve => setTimeout(resolve, 20)));
  expect(autofocus).not.toHaveBeenCalled();
  expect(screen.queryByText('rapid')).toBeNull();
});

it('requests close once on hide while a controlled caller keeps open and rerenders with a new callback', () => {
  const requests: boolean[] = [];
  function Fixture({ active, tick }: { active: boolean; tick: number }) {
    return <TransientOverlayScope active={active}>
      <Popover open onOpenChange={next => { requests.push(next); }}><PopoverTrigger>open {tick}</PopoverTrigger><PopoverContent>overlay</PopoverContent></Popover>
    </TransientOverlayScope>;
  }
  const view = render(<Fixture active tick={0} />);
  view.rerender(<Fixture active={false} tick={1} />);
  view.rerender(<Fixture active={false} tick={2} />);
  view.rerender(<Fixture active={false} tick={3} />);
  expect(requests).toEqual([false]);
  expect(screen.queryByText('overlay')).toBeNull();
});

describe('keepModals option for reading passes', () => {
  // Focus passes through a trigger when a detail opens. A tooltip left open there takes the Escape meant for the detail (#4648).
  it('closes a tooltip whose trigger gains and loses focus in one batch', () => {
    const onOpenChange = vi.fn();
    render(<TransientOverlayScope active keepModals>
      <TooltipProvider><Tooltip onOpenChange={onOpenChange}><TooltipTrigger>trigger</TooltipTrigger><TooltipContent portal>tip</TooltipContent></Tooltip></TooltipProvider>
      <button type="button">next</button>
    </TransientOverlayScope>);
    act(() => { screen.getByRole('button', { name: 'trigger' }).focus(); });
    expect(screen.getByRole('tooltip')).toHaveTextContent('tip');
    act(() => { screen.getByRole('button', { name: 'next' }).focus(); });
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(onOpenChange.mock.calls).toEqual([[true], [false]]);
    onOpenChange.mockClear();
    act(() => {
      screen.getByRole('button', { name: 'trigger' }).focus();
      screen.getByRole('button', { name: 'next' }).focus();
    });
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(onOpenChange.mock.calls).toEqual([[true], [false]]);
  });

  it('closes a tooltip swept in one batch during the skip window without disturbing an open tooltip', () => {
    const onOpenChange = vi.fn();
    render(<TransientOverlayScope active keepModals>
      <TooltipProvider>
        <Tooltip><TooltipTrigger>primer</TooltipTrigger><TooltipContent portal>primer tip</TooltipContent></Tooltip>
        <Tooltip onOpenChange={onOpenChange}><TooltipTrigger>trigger</TooltipTrigger><TooltipContent portal>tip</TooltipContent></Tooltip>
      </TooltipProvider>
      <button type="button">next</button>
    </TransientOverlayScope>);
    const primer = screen.getByRole('button', { name: 'primer' });
    const trigger = screen.getByRole('button', { name: 'trigger' });
    const next = screen.getByRole('button', { name: 'next' });

    act(() => { primer.focus(); });
    act(() => { next.focus(); });
    act(() => {
      fireEvent.pointerMove(trigger, { pointerType: 'mouse' });
      fireEvent.pointerLeave(trigger, { pointerType: 'mouse' });
    });
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(onOpenChange.mock.calls).toEqual([[true], [false]]);

    onOpenChange.mockClear();
    act(() => { trigger.focus(); });
    expect(screen.getByRole('tooltip')).toHaveTextContent('tip');
    fireEvent(trigger, new MouseEvent('pointerout', { bubbles: true, clientX: 0, clientY: 0 }));
    fireEvent(trigger, new MouseEvent('pointerleave', { bubbles: false, clientX: 0, clientY: 0 }));
    expect(screen.getByRole('tooltip')).toHaveTextContent('tip');
    expect(onOpenChange.mock.calls).toEqual([[true]]);
  });

  it('does not leave a tooltip to consume Escape when a pointer sweeps after a batched blur past the skip window', async () => {
    render(<TransientOverlayScope active keepModals>
      <TooltipProvider skipDelayDuration={20}>
        <Tooltip><TooltipTrigger>trigger</TooltipTrigger><TooltipContent portal>tip</TooltipContent></Tooltip>
      </TooltipProvider>
      <button type="button">next</button>
    </TransientOverlayScope>);
    const trigger = screen.getByRole('button', { name: 'trigger' });
    const next = screen.getByRole('button', { name: 'next' });

    act(() => {
      trigger.focus();
      next.focus();
    });
    await act(() => new Promise(resolve => setTimeout(resolve, 40)));
    act(() => {
      fireEvent.pointerMove(trigger, { pointerType: 'mouse' });
      fireEvent.pointerLeave(trigger, { pointerType: 'mouse' });
    });
    expect(screen.queryByRole('tooltip')).toBeNull();
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    act(() => { document.dispatchEvent(escape); });
    expect(escape.defaultPrevented).toBe(false);
  });

  it.each(['pointer', 'focus'] as const)('keeps an uncontrolled tooltip opened by %s closed after scope hide and show', async via => {
    function Fixture({ active }: { active: boolean }) {
      return <TransientOverlayScope active={active} keepModals>
        <TooltipProvider delayDuration={0}>
          <Tooltip><TooltipTrigger>trigger</TooltipTrigger><TooltipContent portal>tip</TooltipContent></Tooltip>
        </TooltipProvider>
      </TransientOverlayScope>;
    }
    const view = render(<Fixture active />);
    const trigger = screen.getByRole('button', { name: 'trigger' });
    if (via === 'pointer') fireEvent.pointerMove(trigger, { pointerType: 'mouse' });
    else act(() => { trigger.focus(); });
    await waitFor(() => expect(screen.getByRole('tooltip')).toHaveTextContent('tip'));
    view.rerender(<Fixture active={false} />);
    expect(screen.queryByRole('tooltip')).toBeNull();
    view.rerender(<Fixture active />);
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('requests close once from a controlled tooltip caller when the scope hides', () => {
    const requests: boolean[] = [];
    function Fixture({ active, tick }: { active: boolean; tick: number }) {
      return <TransientOverlayScope active={active} keepModals>
        <TooltipProvider>
          <Tooltip open onOpenChange={next => { requests.push(next); }}>
            <TooltipTrigger>trigger {tick}</TooltipTrigger>
            <TooltipContent portal>tip</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </TransientOverlayScope>;
    }
    const view = render(<Fixture active tick={0} />);
    expect(screen.getByRole('tooltip')).toHaveTextContent('tip');
    view.rerender(<Fixture active={false} tick={1} />);
    view.rerender(<Fixture active={false} tick={2} />);
    expect(requests).toEqual([false]);
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it.each(['tooltip', 'focus-tooltip'] as const)('closes opted-in %s under a hard-hidden ancestor', kind => {
    function Fixture({ active }: { active: boolean }) {
      return <TransientOverlayScope active={active}>
        <div hidden={!active} inert={!active}>
          <TransientOverlayScope active keepModals>
            {kind === 'tooltip'
              ? <TooltipProvider><Tooltip defaultOpen><TooltipTrigger>trigger</TooltipTrigger><TooltipContent portal>tip</TooltipContent></Tooltip></TooltipProvider>
              : <FocusTooltip label="tip"><button type="button">trigger</button></FocusTooltip>}
          </TransientOverlayScope>
        </div>
      </TransientOverlayScope>;
    }
    const view = render(<Fixture active />);
    const trigger = screen.getByRole('button', { name: 'trigger' });
    if (kind === 'focus-tooltip') {
      fireEvent.keyDown(document.body, { key: 'Tab' });
      act(() => trigger.focus());
    }
    expect(screen.getByRole('tooltip')).toHaveTextContent('tip');
    view.rerender(<Fixture active={false} />);
    expect(screen.queryByRole('tooltip', { hidden: true })).toBeNull();
  });

  it.each([
    { behavior: 'stays closed when the caller withholds the request', requested: false },
    { behavior: 'opens during the hold when the caller supplies the request', requested: true },
  ])('$behavior for a caller-controlled modal', ({ requested }) => {
    const onOpen = vi.fn();
    function Fixture({ active, open }: { active: boolean; open: boolean }) {
      return <>
        <input aria-label="Visible surface" />
        <TransientOverlayScope active={active} keepModals>
          <div hidden={!active} inert={!active}>
            <Dialog open={open}>
              <DialogContent onOpenAutoFocus={onOpen}>
                <DialogTitle>Controlled draft</DialogTitle><input aria-label="Draft input" />
              </DialogContent>
            </Dialog>
          </div>
        </TransientOverlayScope>
      </>;
    }
    const view = render(<Fixture active open={false} />);
    const visible = screen.getByRole('textbox', { name: 'Visible surface' });
    act(() => visible.focus());
    view.rerender(<Fixture active={false} open={false} />);
    expect(screen.queryByRole('dialog', { hidden: true })).toBeNull();
    expect(visible).toHaveFocus();

    // Open during the hold only to check compatibility with the original modal path.
    view.rerender(<Fixture active={false} open={requested} />);
    if (requested) {
      expect(screen.getByRole('dialog', { name: 'Controlled draft' })).toHaveAttribute('data-state', 'open');
      expect(screen.getByRole('textbox', { name: 'Draft input' })).toHaveFocus();
      expect(onOpen).toHaveBeenCalledTimes(1);
    } else {
      expect(screen.queryByRole('dialog', { hidden: true })).toBeNull();
      expect(visible).toHaveFocus();
      expect(onOpen).not.toHaveBeenCalled();
    }
  });

  it('preserves open drafts and actions started inside a visible draft', () => {
    function Fixture({ active }: { active: boolean }) {
      return <TransientOverlayScope active={active} keepModals>
        <Dialog defaultOpen>
          <DialogContent><DialogTitle>Open draft</DialogTitle><input aria-label="Draft" />
            <AlertDialog>
              <AlertDialogTrigger>Confirm draft</AlertDialogTrigger>
              <AlertDialogContent><AlertDialogTitle>Confirmation</AlertDialogTitle></AlertDialogContent>
            </AlertDialog>
          </DialogContent>
        </Dialog>
      </TransientOverlayScope>;
    }
    const view = render(<Fixture active />);
    const draft = screen.getByRole('textbox', { name: 'Draft' });
    view.rerender(<Fixture active={false} />);
    expect(screen.getByRole('textbox', { name: 'Draft' })).toBe(draft);
    fireEvent.change(draft, { target: { value: 'edited while held' } });
    expect(draft).toHaveValue('edited while held');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm draft' }));
    expect(screen.getByRole('alertdialog', { name: 'Confirmation' })).toBeInTheDocument();
  });

  it.each(['popover', 'menu', 'tooltip', 'focus-tooltip'] as const)('closes %s when inactive even with keepModals', kind => {
    function Fixture({ active }: { active: boolean }) {
      return <TransientOverlayScope active={active} keepModals>
        {kind === 'popover' && <Popover defaultOpen><PopoverTrigger>pop</PopoverTrigger><PopoverContent>pop-content</PopoverContent></Popover>}
        {kind === 'menu' && <DropdownMenu defaultOpen><DropdownMenuTrigger>menu</DropdownMenuTrigger><DropdownMenuContent><DropdownMenuItem>menu-item</DropdownMenuItem></DropdownMenuContent></DropdownMenu>}
        {kind === 'tooltip' && <TooltipProvider><Tooltip defaultOpen><TooltipTrigger>tip</TooltipTrigger><TooltipContent portal>tip-content</TooltipContent></Tooltip></TooltipProvider>}
        {kind === 'focus-tooltip' && <FocusTooltip label="focus-tip"><button type="button" data-focus-btn>focus-btn</button></FocusTooltip>}
      </TransientOverlayScope>;
    }

    const expected = kind === 'popover' ? 'pop-content' : kind === 'menu' ? 'menu-item' : kind === 'tooltip' ? 'tip-content' : 'focus-tip';
    const view = render(<Fixture active />);
    if (kind === 'focus-tooltip') {
      const focusBtn = document.querySelector<HTMLButtonElement>('button[data-focus-btn]')!;
      fireEvent.keyDown(document.body, { key: 'Tab' });
      act(() => { focusBtn.focus(); });
    }
    expect(screen.getAllByText(expected).length).toBeGreaterThan(0);

    view.rerender(<Fixture active={false} />);
    expect(screen.queryByText(expected)).toBeNull();
  });

  it('keeps dialog and alert-dialog open and mounted with typed input when keepModals is true', () => {
    function Fixture({ active }: { active: boolean }) {
      const [reason, setReason] = useState('');
      return <TransientOverlayScope active={active} keepModals>
        <Dialog defaultOpen>
          <DialogContent>
            <DialogTitle>kept-dialog</DialogTitle>
            <input aria-label="dialog-input" value={reason} onChange={e => setReason(e.target.value)} />
          </DialogContent>
        </Dialog>
        <AlertDialog defaultOpen>
          <AlertDialogContent><AlertDialogTitle>kept-alert</AlertDialogTitle></AlertDialogContent>
        </AlertDialog>
      </TransientOverlayScope>;
    }

    const view = render(<Fixture active />);
    const input = screen.getByLabelText<HTMLInputElement>('dialog-input');
    fireEvent.change(input, { target: { value: 'draft text' } });

    view.rerender(<Fixture active={false} />);
    const keptInput = screen.getByLabelText<HTMLInputElement>('dialog-input');
    expect(keptInput).toBe(input);
    expect(keptInput.value).toBe('draft text');
    expect(screen.getByText('kept-alert')).toBeInTheDocument();
  });

  it('preserves the same open Sheet and input during a soft hold', () => {
    const fixture = (active: boolean) => <TransientOverlayScope active={active} keepModals>
      <Sheet defaultOpen>
        <SheetContent>
          <SheetTitle>Draft sheet</SheetTitle>
          <input aria-label="Sheet draft" />
        </SheetContent>
      </Sheet>
    </TransientOverlayScope>;
    const view = render(fixture(true));
    const panel = screen.getByRole('dialog', { name: 'Draft sheet' });
    const field = screen.getByRole('textbox', { name: 'Sheet draft' });
    fireEvent.change(field, { target: { value: 'Draft stays here' } });
    view.rerender(fixture(false));
    expect(screen.getByRole('dialog', { name: 'Draft sheet' })).toBe(panel);
    expect(screen.getByRole('textbox', { name: 'Sheet draft' })).toBe(field);
    expect(field).toHaveValue('Draft stays here');
  });

  it('still closes a kept dialog when an enclosing surface scope hides everything without keepModals', () => {
    function Fixture({ outerActive, innerActive }: { outerActive: boolean; innerActive: boolean }) {
      return <TransientOverlayScope active={outerActive}>
        <TransientOverlayScope active={innerActive} keepModals>
          <Dialog defaultOpen>
            <DialogContent><DialogTitle>nested-dialog</DialogTitle></DialogContent>
          </Dialog>
        </TransientOverlayScope>
      </TransientOverlayScope>;
    }

    const view = render(<Fixture outerActive innerActive />);
    expect(screen.getByText('nested-dialog')).toBeInTheDocument();
    view.rerender(<Fixture outerActive innerActive={false} />);
    expect(screen.getByText('nested-dialog')).toBeInTheDocument();
    view.rerender(<Fixture outerActive={false} innerActive={false} />);
    expect(screen.queryByText('nested-dialog')).toBeNull();
  });
});

describe('modal lifecycle during a reading pass', () => {
  const title = 'Held draft';
  const exit = 'held-modal-exit';

  function modelExitAnimation(role: string) {
    const getStyles = window.getComputedStyle.bind(window);
    // Radix reads a live animation name from the styles it captured on mount.
    return vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
      const computed = getStyles(element, pseudo);
      if (element.getAttribute('role') === role) {
        Object.defineProperty(computed, 'animationName', {
          get: () => element.getAttribute('data-state') === 'open' ? 'held-modal-enter' : exit,
        });
      }
      return computed;
    });
  }

  function finishExit(content: HTMLElement) {
    const end = new Event('animationend', { bubbles: true });
    Object.defineProperty(end, 'animationName', { value: exit });
    fireEvent(content, end);
  }

  async function flushAutofocus() {
    // Radix dispatches unmount autofocus in a zero-delay timer.
    await act(() => new Promise<void>(resolve => setTimeout(resolve, 0)));
  }

  it.each([
    {
      name: 'AlertDialog',
      role: 'alertdialog',
      view: (open: boolean, close: () => void) => <AlertDialog open={open}>
        <AlertDialogContent onCloseAutoFocus={close}><AlertDialogTitle>{title}</AlertDialogTitle></AlertDialogContent>
      </AlertDialog>,
    },
    {
      name: 'Dialog',
      role: 'dialog',
      view: (open: boolean, close: () => void) => <Dialog open={open}>
        <DialogContent onCloseAutoFocus={close}><DialogTitle>{title}</DialogTitle></DialogContent>
      </Dialog>,
    },
    {
      name: 'bare Dialog',
      role: 'dialog',
      view: (open: boolean, close: () => void) => <Dialog open={open}>
        <DialogContentBare onCloseAutoFocus={close}><DialogTitle>{title}</DialogTitle></DialogContentBare>
      </Dialog>,
    },
    {
      name: 'Sheet',
      role: 'dialog',
      view: (open: boolean, close: () => void) => <Sheet open={open}>
        <SheetContent onCloseAutoFocus={close}><SheetTitle>{title}</SheetTitle></SheetContent>
      </Sheet>,
    },
  ])('keeps the same $name through its held exit and runs close autofocus after it', async ({ role, view }) => {
    const styles = modelExitAnimation(role);
    const onClose = vi.fn();
    function Scene({ active, open }: { active: boolean; open: boolean }) {
      return <TransientOverlayScope active={active} keepModals>{view(open, onClose)}</TransientOverlayScope>;
    }
    try {
      const rendered = render(<Scene active open />);
      const content = screen.getByRole(role, { name: title });
      rendered.rerender(<Scene active={false} open />);
      expect(screen.getByRole(role, { name: title })).toBe(content);
      expect(content).toHaveAttribute('data-state', 'open');

      rendered.rerender(<Scene active={false} open={false} />);
      await flushAutofocus();
      expect(content).toBeInTheDocument();
      expect(content).toHaveAttribute('data-state', 'closed');
      expect(onClose).not.toHaveBeenCalled();

      finishExit(content);
      await waitFor(() => expect(content).not.toBeInTheDocument());
      await flushAutofocus();
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      styles.mockRestore();
    }
  });

  it('keeps the same force-mounted Dialog closed and connected after the held exit', async () => {
    const styles = modelExitAnimation('dialog');
    const onClose = vi.fn();
    function Scene({ active, open }: { active: boolean; open: boolean }) {
      return <TransientOverlayScope active={active} keepModals>
        <Dialog open={open}>
          <DialogContent forceMount onCloseAutoFocus={onClose}><DialogTitle>{title}</DialogTitle></DialogContent>
        </Dialog>
      </TransientOverlayScope>;
    }
    try {
      const rendered = render(<Scene active open />);
      const content = screen.getByRole('dialog', { name: title });
      rendered.rerender(<Scene active={false} open />);
      expect(screen.getByRole('dialog', { name: title })).toBe(content);

      rendered.rerender(<Scene active={false} open={false} />);
      expect(content).toBeInTheDocument();
      expect(content).toHaveAttribute('data-state', 'closed');
      await flushAutofocus();
      expect(onClose).not.toHaveBeenCalled();

      finishExit(content);
      await flushAutofocus();
      expect(screen.getByRole('dialog', { hidden: true })).toBe(content);
      expect(content).toHaveAttribute('data-state', 'closed');
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      styles.mockRestore();
    }
  });

  it('removes an open Dialog on hard concealment and preserves outside focus', async () => {
    const styles = modelExitAnimation('dialog');
    const onClose = vi.fn();
    function Scene({ visible, active }: { visible: boolean; active: boolean }) {
      return <>
        <input aria-label="Visible surface" />
        <TransientOverlayScope active={visible}>
          <div hidden={!visible} inert={!visible}>
            <TransientOverlayScope active={active} keepModals>
              <Dialog open>
                <DialogContent onCloseAutoFocus={onClose}>
                  <DialogTitle>{title}</DialogTitle><input aria-label="Draft input" />
                </DialogContent>
              </Dialog>
            </TransientOverlayScope>
          </div>
        </TransientOverlayScope>
      </>;
    }
    try {
      const rendered = render(<Scene visible active />);
      const content = screen.getByRole('dialog', { name: title });
      rendered.rerender(<Scene visible active={false} />);
      expect(screen.getByRole('dialog', { name: title })).toBe(content);
      expect(screen.getByRole('textbox', { name: 'Draft input' })).toHaveFocus();

      rendered.rerender(<Scene visible={false} active={false} />);
      expect(content).not.toBeInTheDocument();
      const visible = screen.getByRole('textbox', { name: 'Visible surface' });
      act(() => visible.focus());
      await flushAutofocus();
      expect(visible).toHaveFocus();
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      styles.mockRestore();
    }
  });
});

it.each(['tooltip', 'focus-tooltip'] as const)('preserves %s under a legacy inactive scope', kind => {
  function Fixture({ active }: { active: boolean }) {
    return <TransientOverlayScope active={active}>
      {kind === 'tooltip'
        ? <TooltipProvider><Tooltip defaultOpen><TooltipTrigger>trigger</TooltipTrigger><TooltipContent portal>legacy tip</TooltipContent></Tooltip></TooltipProvider>
        : <FocusTooltip label="legacy tip"><button type="button">trigger</button></FocusTooltip>}
    </TransientOverlayScope>;
  }
  const view = render(<Fixture active />);
  const trigger = screen.getByRole('button', { name: 'trigger' });
  if (kind === 'focus-tooltip') {
    fireEvent.keyDown(document.body, { key: 'Tab' });
    act(() => trigger.focus());
  }
  expect(screen.getByRole('tooltip')).toHaveTextContent('legacy tip');
  view.rerender(<Fixture active={false} />);
  expect(screen.getByRole('tooltip')).toHaveTextContent('legacy tip');
});

it.each(['bare', 'alert'] as const)('forwards the Radix semantics and ref to the %s asChild host', kind => {
  const host = createRef<HTMLDivElement>();
  const child = <div data-testid="dialog-host"><DialogTitle>Slotted dialog</DialogTitle></div>;
  render(kind === 'bare'
    ? <Dialog defaultOpen><DialogContentBare asChild ref={host}>{child}</DialogContentBare></Dialog>
    : <AlertDialog defaultOpen><AlertDialogContent asChild ref={host}>{child}</AlertDialogContent></AlertDialog>);
  const content = screen.getByTestId('dialog-host');
  expect(content).toHaveAttribute('role', kind === 'alert' ? 'alertdialog' : 'dialog');
  expect(content).toHaveAccessibleName('Slotted dialog');
  expect(host.current).toBe(content);
});

it('leaves the overlays under it alone when only its parent renders again', () => {
  let rendered = 0;
  const Root = withScopedOverlay(() => { rendered += 1; return null; });
  const overlay = <Root />;
  const view = (active: boolean) => <TransientOverlayScope active={active}>{overlay}</TransientOverlayScope>;
  const { rerender } = render(view(true));
  const first = rendered;
  rerender(view(true));
  expect(rendered).toBe(first);
  rerender(view(false));
  expect(rendered).toBeGreaterThan(first);
});
