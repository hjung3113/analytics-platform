import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef, useRef, useState, type ComponentPropsWithRef } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { IconButton } from '../../IconButton';
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '../dialog';
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '../popover';
import { FocusTooltip, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../tooltip';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function mount(onEscapeKeyDown?: (event: KeyboardEvent) => void) {
  render(<FocusTooltip label="편집기 고정" onEscapeKeyDown={onEscapeKeyDown}><button type="button">pin</button></FocusTooltip>);
  return screen.getByRole('button', { name: 'pin' });
}

it('opens on keyboard focus only, not on pointer focus', () => {
  const button = mount();
  // jsdom answers `:focus-visible` for a click too; model the browser's pointer heuristic.
  const matches = vi.spyOn(button, 'matches').mockReturnValue(false);
  act(() => { button.focus(); });
  expect(screen.queryByRole('tooltip')).toBeNull();
  matches.mockReturnValue(true);
  act(() => { button.blur(); });
  fireEvent.keyDown(document.body, { key: 'Tab' });
  act(() => { button.focus(); });
  expect(screen.getByRole('tooltip')).toHaveTextContent('편집기 고정');
});

it('opens the focus tooltip without an entrance animation on Tab', async () => {
  const user = userEvent.setup();
  mount();
  await user.tab();

  const content = screen.getByRole('tooltip').closest('[data-state]');
  expect(content).toHaveAttribute('data-state', 'instant-open');
  expect(content).not.toHaveClass('data-[state=instant-open]:animate-in');
});

it('fades in on delayed hover and skips the entrance within the provider skip delay', () => {
  vi.useFakeTimers();
  render(
    <TooltipProvider delayDuration={100} skipDelayDuration={300} disableHoverableContent>
      <Tooltip>
        <TooltipTrigger>First</TooltipTrigger>
        <TooltipContent data-testid="first-content">First tooltip</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger>Second</TooltipTrigger>
        <TooltipContent data-testid="second-content">Second tooltip</TooltipContent>
      </Tooltip>
    </TooltipProvider>,
  );

  const first = screen.getByRole('button', { name: 'First' });
  fireEvent.pointerMove(first);
  expect(screen.queryByTestId('first-content')).toBeNull();
  act(() => vi.advanceTimersByTime(100));
  const delayed = screen.getByTestId('first-content');
  expect(delayed).toHaveAttribute('data-state', 'delayed-open');
  expect(delayed).toHaveClass(
    'data-[state=delayed-open]:animate-in',
    'data-[state=delayed-open]:fade-in-0',
    'data-[state=delayed-open]:animation-duration-base',
    'data-[state=delayed-open]:ease-enter',
  );

  fireEvent.pointerLeave(first);
  expect(screen.queryByTestId('first-content')).toBeNull();
  fireEvent.pointerMove(screen.getByRole('button', { name: 'Second' }));
  const instant = screen.getByTestId('second-content');
  expect(instant).toHaveAttribute('data-state', 'instant-open');
  expect(instant).not.toHaveClass('data-[state=instant-open]:animate-in');
});

it('closes on blur', () => {
  const button = mount();
  fireEvent.keyDown(document.body, { key: 'Tab' });
  act(() => { button.focus(); });
  // Radix links the tooltip to the trigger while open unless the trigger opts out.
  expect(button).not.toHaveAttribute('aria-describedby');
  expect(screen.getByRole('tooltip')).toBeInTheDocument();
  act(() => { button.blur(); });
  expect(screen.queryByRole('tooltip')).toBeNull();
});

it('Escape calls the handler, then closes', async () => {
  const user = userEvent.setup();
  const order: string[] = [];
  const seen: boolean[] = [];
  const button = mount(() => {
    order.push('handler');
    // Commit any update already queued in this keystroke: a close requested before the handler would show here.
    flushSync(() => {});
    seen.push(screen.queryByRole('tooltip') !== null && button.getAttribute('data-state') !== 'closed');
  });
  fireEvent.keyDown(document.body, { key: 'Tab' });
  act(() => { button.focus(); });
  await user.keyboard('{Escape}');
  expect(order).toEqual(['handler']);
  expect(seen).toEqual([true]);
  expect(screen.queryByRole('tooltip')).toBeNull();
});

it('closes on Escape without a handler', async () => {
  const user = userEvent.setup();
  const button = mount();
  fireEvent.keyDown(document.body, { key: 'Tab' });
  act(() => { button.focus(); });
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('tooltip')).toBeNull();
});

it('keeps the native title on the trigger and gives it no aria-describedby', () => {
  const button = mount();
  expect(button).toHaveAttribute('title', '편집기 고정');
  expect(button).not.toHaveAttribute('aria-describedby');
});

it('shows the label as the tooltip but keeps a given `title` as the native title (a short label over a full value)', () => {
  render(<FocusTooltip label="a1b2c3d4…" title="a1b2c3d4-0000-4000-8000-000000000001"><button type="button">이름</button></FocusTooltip>);
  const button = screen.getByRole('button', { name: '이름' });
  expect(button).toHaveAttribute('title', 'a1b2c3d4-0000-4000-8000-000000000001');
  fireEvent.keyDown(document.body, { key: 'Tab' });
  act(() => { button.focus(); });
  expect(screen.getByRole('tooltip')).toHaveTextContent('a1b2c3d4…');
  expect(screen.getByRole('tooltip')).not.toHaveTextContent('0000-4000');
});

it('keeps a description the trigger names while closed and open, once (#3763)', () => {
  render(<>
    <FocusTooltip label="0000-ID" describedBy="described"><button type="button">이름</button></FocusTooltip>
    <span id="described" hidden>0000-ID</span>
  </>);
  const button = screen.getByRole('button', { name: '이름' });
  expect(button).toHaveAttribute('aria-describedby', 'described');
  expect(button).toHaveAccessibleDescription('0000-ID');
  fireEvent.keyDown(document.body, { key: 'Tab' });
  act(() => { button.focus(); });
  expect(screen.getByRole('tooltip')).toHaveTextContent('0000-ID');
  // The open tooltip adds no second reference: the description is the id once.
  expect(button).toHaveAttribute('aria-describedby', 'described');
  expect(button).toHaveAccessibleDescription('0000-ID');
});

it('does not open or close another open tooltip when hovered', () => {
  vi.useFakeTimers();
  render(
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger>Other</TooltipTrigger>
        <TooltipContent>Other tooltip</TooltipContent>
      </Tooltip>
      <FocusTooltip label="편집기 고정"><button type="button">pin</button></FocusTooltip>
    </TooltipProvider>,
  );

  const other = screen.getByRole('button', { name: 'Other' });
  const pin = screen.getByRole('button', { name: 'pin' });
  act(() => { other.focus(); });
  expect(screen.getByRole('tooltip')).toHaveTextContent('Other tooltip');

  fireEvent.pointerMove(pin, { pointerType: 'mouse' });
  act(() => { vi.advanceTimersByTime(1000); });
  expect(screen.getByRole('tooltip')).toHaveTextContent('Other tooltip');
});

it.each([
  ...(['dialog', 'popover'] as const).flatMap(layer =>
    (['with trigger', 'without trigger'] as const).flatMap(mode =>
      (['Enter', 'Space', 'Escape'] as const).map(key => [layer, mode, key] as const))),
])('leaves no tooltip and passes the next Escape outside when a %s closes %s by %s', async (layer, mode, key) => {
  const user = userEvent.setup();
  const outsideEscape = vi.fn();
  const onDocumentEscape = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && !event.defaultPrevented) outsideEscape();
  };
  document.addEventListener('keydown', onDocumentEscape);

  function Fixture() {
    const [open, setOpen] = useState(false);
    const triggerRef = useRef<HTMLButtonElement>(null);
    if (layer === 'dialog' && mode === 'without trigger') {
      return <>
        <FocusTooltip label="도구 열기">
          <button ref={triggerRef} type="button" onClick={() => setOpen(true)}>open</button>
        </FocusTooltip>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent aria-describedby={undefined}>
            <DialogTitle>도구</DialogTitle>
            <button type="button" onClick={() => setOpen(false)}>확인</button>
          </DialogContent>
        </Dialog>
      </>;
    }
    if (layer === 'dialog') {
      return <Dialog open={open} onOpenChange={setOpen}>
        <FocusTooltip label="도구 열기">
          <DialogTrigger asChild><button type="button">open</button></DialogTrigger>
        </FocusTooltip>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>도구</DialogTitle>
          <button type="button" onClick={() => setOpen(false)}>확인</button>
        </DialogContent>
      </Dialog>;
    }
    if (mode === 'without trigger') {
      return <Popover open={open} onOpenChange={setOpen}>
        <PopoverAnchor asChild>
          <FocusTooltip label="도구 열기">
            <button ref={triggerRef} type="button" onClick={() => setOpen(true)}>open</button>
          </FocusTooltip>
        </PopoverAnchor>
        <PopoverContent aria-label="도구" onCloseAutoFocus={event => {
          event.preventDefault();
          triggerRef.current?.focus();
        }}>
          <button type="button" onClick={() => setOpen(false)}>확인</button>
        </PopoverContent>
      </Popover>;
    }
    return <Popover open={open} onOpenChange={setOpen}>
      <FocusTooltip label="도구 열기">
        <PopoverTrigger asChild><button type="button">open</button></PopoverTrigger>
      </FocusTooltip>
      <PopoverContent aria-label="도구">
        <button type="button" onClick={() => setOpen(false)}>확인</button>
      </PopoverContent>
    </Popover>;
  }

  try {
    render(<Fixture />);
    const trigger = screen.getByRole('button', { name: 'open' });
    await user.tab();
    expect(trigger).toHaveFocus();
    expect(screen.getByRole('tooltip')).toHaveTextContent('도구 열기');

    await user.keyboard('{Enter}');
    const close = screen.getByRole('button', { name: '확인' });
    await waitFor(() => expect(close).toHaveFocus());
    outsideEscape.mockClear();

    await user.keyboard(key === 'Space' ? ' ' : `{${key}}`);

    await waitFor(() => expect(trigger).toHaveFocus());
    expect.soft(screen.queryByRole('tooltip')).toBeNull();

    outsideEscape.mockClear();
    await user.keyboard('{Escape}');
    expect(outsideEscape).toHaveBeenCalledOnce();
  } finally {
    document.removeEventListener('keydown', onDocumentEscape);
  }
});

it.each([
  { layer: 'popover', tag: 'FocusTooltip' },
  { layer: 'dialog', tag: 'IconButton' },
])('keeps the $layer trigger’s $tag closed when ArrowDown closes the popup', async ({ layer }) => {
  const user = userEvent.setup();
  const outsideEscape = vi.fn();
  const onDocumentKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && !event.defaultPrevented) outsideEscape();
  };

  function Fixture() {
    const [open, setOpen] = useState(false);
    const triggerRef = useRef<HTMLButtonElement>(null);
    const closeOnArrow = (event: React.KeyboardEvent) => {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setOpen(false);
      }
    };

    if (layer === 'popover') return <Popover open={open} onOpenChange={setOpen}>
      <FocusTooltip label="도구 열기">
        <PopoverTrigger>도구 열기</PopoverTrigger>
      </FocusTooltip>
      <PopoverContent aria-label="도구" onKeyDown={closeOnArrow}>
        <button type="button">확인</button>
      </PopoverContent>
    </Popover>;

    return <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><IconButton ref={triggerRef} label="도구 열기" /></DialogTrigger>
      <DialogContent aria-describedby={undefined} onKeyDown={closeOnArrow} onCloseAutoFocus={event => {
        event.preventDefault();
        triggerRef.current?.focus();
      }}>
        <DialogTitle>도구</DialogTitle>
        <button type="button">확인</button>
      </DialogContent>
    </Dialog>;
  }

  document.addEventListener('keydown', onDocumentKeyDown);
  try {
    render(<Fixture />);
    const trigger = screen.getByRole('button', { name: '도구 열기' });
    await user.tab();
    expect(trigger).toHaveFocus();
    expect(screen.getByRole('tooltip', { hidden: true })).toHaveTextContent('도구 열기');
    await user.keyboard('{Enter}');
    const close = screen.getByRole('button', { name: '확인' });
    expect(close).toHaveFocus();

    vi.useFakeTimers();
    fireEvent.keyDown(close, { key: 'ArrowDown' });
    await act(() => vi.runAllTimersAsync());

    expect(trigger).toHaveFocus();
    expect.soft(screen.queryByRole('tooltip', { hidden: true }) === null).toBe(true);
    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(outsideEscape).toHaveBeenCalledOnce();
  } finally {
    document.removeEventListener('keydown', onDocumentKeyDown);
  }
});

it.each(['Tab', 'Shift+Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'] as const)(
  'opens at once when %s moves focus to the control',
  async key => {
    const user = userEvent.setup();
    function Fixture() {
      const targetRef = useRef<HTMLButtonElement>(null);
      return <div onKeyDown={event => {
        if (event.key === key && key !== 'Tab') {
          event.preventDefault();
          targetRef.current?.focus();
        }
      }}>
        <button type="button">before</button>
        <FocusTooltip label="편집기 고정">
          <button ref={targetRef} type="button">pin</button>
        </FocusTooltip>
        <button type="button">after</button>
      </div>;
    }
    render(<Fixture />);
    const before = screen.getByRole('button', { name: 'before' });
    const pin = screen.getByRole('button', { name: 'pin' });
    const after = screen.getByRole('button', { name: 'after' });

    if (key === 'Tab') {
      act(() => { before.focus(); });
      await user.tab();
    } else if (key === 'Shift+Tab') {
      act(() => { after.focus(); });
      await user.tab({ shift: true });
    } else {
      act(() => { before.focus(); });
      fireEvent.keyDown(before, { key });
    }
    expect(pin).toHaveFocus();
    expect(screen.getByRole('tooltip')).toHaveTextContent('편집기 고정');
  },
);

it('keeps the child ref working and tracks a portal document from mount', () => {
  const objectRef = createRef<HTMLButtonElement>();
  const callbackRef = vi.fn();
  const frame = document.createElement('iframe');
  document.body.append(frame);
  const frameDoc = frame.contentDocument!;
  try {
    render(<>
      <FocusTooltip label="객체 참조"><button ref={objectRef} type="button">obj</button></FocusTooltip>
      <FocusTooltip label="콜백 참조"><button ref={callbackRef} type="button">cb</button></FocusTooltip>
      {createPortal(
        <FocusTooltip label="프레임 이름표"><button type="button">frame-btn</button></FocusTooltip>,
        frameDoc.body,
      )}
    </>);

    expect(objectRef.current).toBe(screen.getByRole('button', { name: 'obj' }));
    expect(callbackRef).toHaveBeenCalledWith(screen.getByRole('button', { name: 'cb' }));

    const frameBtn = frameDoc.querySelector<HTMLButtonElement>('button')!;
    fireEvent.keyDown(document.body, { key: 'Tab' });
    act(() => { frameBtn.focus(); });
    expect(screen.queryByRole('tooltip')).toBeNull();
    act(() => { frameBtn.blur(); });

    fireEvent.keyDown(frameDoc.body, { key: 'Tab' });
    act(() => { frameBtn.focus(); });
    expect(screen.getByRole('tooltip')).toHaveTextContent('프레임 이름표');
  } finally {
    cleanup();
    frame.remove();
  }
});

it('tracks the replacement control under the same name tag', () => {
  const frame = document.createElement('iframe');
  document.body.append(frame);
  const frameDoc = frame.contentDocument!;
  function Control({ inFrame, ...props }: ComponentPropsWithRef<'button'> & { inFrame: boolean }) {
    const button = <button type="button" {...props}>{inFrame ? 'New control' : 'Old control'}</button>;
    return inFrame ? createPortal(button, frameDoc.body) : button;
  }
  try {
    const fixture = (replaced: boolean) => (
      <FocusTooltip label="Tool"><Control inFrame={replaced} /></FocusTooltip>
    );
    const view = render(fixture(false));
    expect(screen.getByRole('button', { name: 'Old control' })).toBeInTheDocument();
    view.rerender(fixture(true));
    const button = frameDoc.querySelector('button')!;
    act(() => { button.focus(); });
    expect(screen.queryByRole('tooltip')).toBeNull();
    act(() => { button.blur(); });
    fireEvent.keyDown(frameDoc.body, { key: 'Tab' });
    act(() => { button.focus(); });
    expect(screen.getByRole('tooltip')).toHaveTextContent('Tool');
  } finally {
    cleanup();
    frame.remove();
  }
});

it('keeps the tag closed when focus returns after leaving the window', async () => {
  vi.useFakeTimers();
  const button = mount();
  fireEvent.keyDown(document.body, { key: 'Tab' });
  act(() => { button.focus(); });
  expect(screen.getByRole('tooltip')).toBeInTheDocument();

  fireEvent.blur(window);
  act(() => { button.blur(); });
  await act(() => vi.runAllTimersAsync());
  fireEvent.focus(window);
  act(() => { button.focus(); });
  expect(button).toHaveFocus();
  expect(screen.queryByRole('tooltip')).toBeNull();
});

it.each(['Delete', 'PageUp', 'PageDown', 'f'])('keeps the tag closed when code moves focus on %s', key => {
  const button = mount();
  const moveFocus = () => button.focus();
  // A different key can arrive while the previous navigation key is still being handled.
  fireEvent.keyDown(document.body, { key: 'Tab' });
  document.body.addEventListener('keydown', moveFocus, { once: true });
  fireEvent.keyDown(document.body, { key });
  expect(button).toHaveFocus();
  expect(screen.queryByRole('tooltip')).toBeNull();
});

it('keeps the tag closed when focus moves after navigation has finished', async () => {
  vi.useFakeTimers();
  const button = mount();
  fireEvent.keyDown(document.body, { key: 'Tab' });
  await act(() => vi.runAllTimersAsync());
  act(() => { button.focus(); });
  expect(button).toHaveFocus();
  expect(screen.queryByRole('tooltip')).toBeNull();
});
