import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { flushSync } from 'react-dom';
import type * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FocusTooltip, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../tooltip';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '../popover';
import { TransientOverlayScope } from '../../TransientOverlayScope';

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
  act(() => { button.focus(); });
  await user.keyboard('{Escape}');
  expect(order).toEqual(['handler']);
  expect(seen).toEqual([true]);
  expect(screen.queryByRole('tooltip')).toBeNull();
});

it('closes on Escape without a handler', async () => {
  const user = userEvent.setup();
  const button = mount();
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
  act(() => { button.focus(); });
  expect(screen.getByRole('tooltip')).toHaveTextContent('0000-ID');
  // The open tooltip adds no second reference: the description is the id once.
  expect(button).toHaveAttribute('aria-describedby', 'described');
  expect(button).toHaveAccessibleDescription('0000-ID');
});

describe('hover="instant", shortcut and disabledReason (#4922)', () => {
  const hoverName = () => document.querySelector('[data-pointer-tooltip]');
  // jsdom drops `pointerType`; React derives pointerenter from pointerover.
  const enter = (target: Element, pointerType: 'mouse' | 'touch' = 'mouse') => {
    const event = new MouseEvent('pointerover', { bubbles: true });
    Object.defineProperty(event, 'pointerType', { value: pointerType });
    fireEvent(target, event);
  };
  function mountInstant(props: Partial<React.ComponentProps<typeof FocusTooltip>> = {}, onClick = vi.fn()) {
    render(<FocusTooltip label="시간 확대" hover="instant" {...props}><button type="button" onClick={onClick}><svg /></button></FocusTooltip>);
    return { button: screen.getByRole('button', { name: '시간 확대' }), onClick };
  }

  it('names the control, drops the native title and shows the name on pointer enter without a delay', () => {
    const { button } = mountInstant({ shortcut: 'Ctrl+휠' });
    expect(button).not.toHaveAttribute('title');
    expect(hoverName()).toBeNull();
    enter(button);
    expect(hoverName()).toHaveTextContent('시간 확대');
    expect(hoverName()!.querySelector('kbd')).toHaveTextContent('Ctrl+휠');
    fireEvent.pointerLeave(button, { pointerType: 'mouse' });
    expect(hoverName()).toBeNull();
  });

  it('wraps a long name inside the window, on focus and on pointer (#4748)', async () => {
    render(<FocusTooltip label="긴 이름" hover="instant"><button type="button">열기</button></FocusTooltip>);
    fireEvent.pointerEnter(screen.getByRole('button'), { pointerType: 'mouse' });
    expect(document.querySelector('[data-pointer-tooltip]')).toHaveClass('max-w-(--radix-popper-available-width)', 'wrap-anywhere');
    await userEvent.tab();
    expect(document.querySelector('[data-pointer-tooltip]')).toBeNull();
    expect(document.querySelector('[data-radix-popper-content-wrapper] > [data-state]')).toHaveClass('max-w-(--radix-tooltip-content-available-width)', 'wrap-anywhere');
  });
  it('leaves the first Escape to the popover that has keyboard focus, and closes with it (#3753, #3800)', async () => {
    const user = userEvent.setup();
    render(<>
      <Popover defaultOpen><PopoverTrigger>열기</PopoverTrigger><PopoverContent aria-label="편집기"><input aria-label="값" /></PopoverContent></Popover>
      <FocusTooltip label="시간 확대" hover="instant"><button type="button"><svg /></button></FocusTooltip>
    </>);
    act(() => { screen.getByRole('textbox', { name: '값' }).focus(); });
    enter(screen.getByRole('button', { name: '시간 확대', hidden: true }));
    expect(hoverName()).not.toBeNull();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(hoverName()).toBeNull();
  });

  it('does not open for touch, closes on press, and never shows beside the focus tooltip', () => {
    const { button } = mountInstant();
    enter(button, 'touch');
    expect(hoverName()).toBeNull();
    enter(button);
    expect(hoverName()).not.toBeNull();
    fireEvent.pointerDown(button, { pointerType: 'mouse' });
    expect(hoverName()).toBeNull();
    act(() => { button.focus(); });
    enter(button);
    expect(screen.getByRole('tooltip')).toHaveTextContent('시간 확대');
    expect(hoverName()).toBeNull();
  });

  it('closes the pointer name when its retained content is hidden', () => {
    const ui = (active: boolean) => <TransientOverlayScope active={active} keepModals>
      <FocusTooltip label="시간 확대" hover="instant"><button type="button"><svg /></button></FocusTooltip>
    </TransientOverlayScope>;
    const view = render(ui(true));
    enter(screen.getByRole('button'));
    expect(hoverName()).not.toBeNull();
    view.rerender(ui(false));
    expect(hoverName()).toBeNull();
    view.rerender(ui(true));
    expect(hoverName()).toBeNull();
  });

  it('keeps an unavailable control in the tab order, says why and holds its action', async () => {
    const user = userEvent.setup();
    const { button, onClick } = mountInstant({ disabledReason: '더 확대할 수 없음', describedBy: 'hint' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toBeDisabled();
    expect(button).toHaveClass('opacity-50');
    expect(button).toHaveAccessibleDescription('더 확대할 수 없음');
    expect(button.getAttribute('aria-describedby')).toMatch(/^hint /);
    await user.tab();
    expect(button).toHaveFocus();
    expect(screen.getByRole('tooltip')).toHaveTextContent('더 확대할 수 없음');
    await user.keyboard('{Enter}');
    await user.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it.each([undefined, '지금은 고를 수 없음'])('a menu trigger opens by press and key only without a reason (%s)', async disabledReason => {
    const user = userEvent.setup();
    render(<DropdownMenu modal={false}>
      <FocusTooltip label="묶기" hover="instant" disabledReason={disabledReason}><DropdownMenuTrigger><svg /></DropdownMenuTrigger></FocusTooltip>
      <DropdownMenuContent><DropdownMenuItem>Module</DropdownMenuItem></DropdownMenuContent>
    </DropdownMenu>);
    const trigger = screen.getByRole('button', { name: '묶기' });
    const opened: string[] = [];
    const tried = async (name: string, act_: () => Promise<void>) => {
      await act_();
      if (screen.queryByRole('menu')) { opened.push(name); await user.keyboard('{Escape}'); }
    };
    await tried('press', () => user.click(trigger));
    for (const key of ['Enter', ' ', 'ArrowDown']) await tried(key, async () => { act(() => { trigger.focus(); }); await user.keyboard(`{${key}}`); });
    expect(opened).toEqual(disabledReason ? [] : ['press', 'Enter', ' ', 'ArrowDown']);
  });

  it('reaches the button inside an `asChild` trigger: its handlers, every description and its native title', async () => {
    const user = userEvent.setup();
    const [click, up, key] = [vi.fn(), vi.fn(), vi.fn((event: React.KeyboardEvent) => event.key)];
    render(<>
      <DropdownMenu modal={false}>
        <FocusTooltip label="묶기" hover="instant" describedBy="given" disabledReason="지금은 고를 수 없음">
          <DropdownMenuTrigger asChild onClickCapture={click} onKeyDownCapture={key}><button type="button" title="원래 이름" aria-describedby="own" onClickCapture={click} onKeyDownCapture={key} onKeyUp={up}><svg /></button></DropdownMenuTrigger>
        </FocusTooltip>
        <DropdownMenuContent><DropdownMenuItem>Module</DropdownMenuItem></DropdownMenuContent>
      </DropdownMenu>
      <span id="own" hidden>자기 설명</span><span id="given" hidden>받은 설명</span>
    </>);
    const trigger = screen.getByRole('button', { name: '묶기' });
    expect(trigger).toHaveAccessibleDescription('자기 설명 받은 설명 지금은 고를 수 없음');
    expect(trigger).toHaveAttribute('aria-disabled', 'true');
    expect(trigger).not.toHaveAttribute('title');
    await user.click(trigger);
    act(() => { trigger.focus(); });
    await user.keyboard('{Enter}{ }{ArrowDown}');
    expect(up).not.toHaveBeenCalled();
    await user.keyboard('{Tab}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(click).not.toHaveBeenCalled();
    // A key that does not press the control still reaches the handlers of both elements.
    expect(key.mock.results.map(result => result.value as string)).toEqual(['Tab', 'Tab']);
  });

  it('holds its own capture handler and the form it would submit', async () => {
    const user = userEvent.setup();
    const [submit, capture] = [vi.fn((event: React.FormEvent) => event.preventDefault()), vi.fn()];
    render(<form onSubmit={submit}>
      <FocusTooltip label="저장" disabledReason="바뀐 것이 없음"><button type="submit" onClickCapture={capture}>저장</button></FocusTooltip>
    </form>);
    await user.click(screen.getByRole('button'));
    act(() => { screen.getByRole('button').focus(); });
    await user.keyboard('{Enter}');
    expect(submit).not.toHaveBeenCalled();
    expect(capture).not.toHaveBeenCalled();
  });

  it('reads its own description with the reason, and drops its own native title', () => {
    render(<>
      <FocusTooltip label="시간 확대" hover="instant" describedBy="own" disabledReason="끝까지 확대함"><button type="button" title="옛 이름" aria-describedby="own"><svg /></button></FocusTooltip>
      <span id="own">Ctrl+휠</span>
    </>);
    const button = screen.getByRole('button', { name: '시간 확대' });
    expect(button).toHaveAccessibleDescription('Ctrl+휠 끝까지 확대함');
    expect(button).not.toHaveAttribute('title');
  });

  // How a layer passes its name, and the name it gives: `absent` is not passed. Radix Slot lets a passed `undefined` replace an outer layer's name.
  const outerNames = [['absent', undefined], [undefined, undefined], ['바깥 이름', '바깥 이름']] as const;
  const ownNames = [['absent', undefined], [undefined, undefined], ['자기 이름', '자기 이름']] as const;
  // `ariaLabel` is what ends up on the control: the innermost name a layer gives, else the label once the native `title` is gone, else nothing.
  type Row = [hover: 'title' | 'instant', layer: 'button' | 'trigger', outer: string | undefined, own: string | undefined, name: string, ariaLabel: string | undefined];
  const rows: Row[] = [];
  for (const hover of ['title', 'instant'] as const)
    for (const [layer, outers] of [['button', [['absent', undefined]]], ['trigger', outerNames]] as const)
      for (const [outer, outerName] of outers)
        for (const [own, ownName] of ownNames) {
          const ariaLabel = ownName ?? outerName ?? (hover === 'instant' ? '시간 확대' : undefined);
          rows.push([hover, layer, outer, own, ariaLabel ?? '시간 확대', ariaLabel]);
        }
  it.each(rows)('names the control (%s hover, %s, outer %s, own %s): %s', (hover, layer, outer, own, name, ariaLabel) => {
    const button = <button type="button" {...(own !== 'absent' && { 'aria-label': own })}><svg aria-hidden /></button>;
    render(<DropdownMenu modal={false}>
      <FocusTooltip label="시간 확대" hover={hover}>
        {layer === 'button' ? button : <DropdownMenuTrigger asChild {...(outer !== 'absent' && { 'aria-label': outer })}>{button}</DropdownMenuTrigger>}
      </FocusTooltip>
    </DropdownMenu>);
    const control = screen.getByRole('button');
    expect(control).toHaveAccessibleName(name);
    expect(control.getAttribute('aria-label')).toBe(ariaLabel ?? null);
  });

  it.each([['title', 'button'], ['instant', 'button'], ['title', 'trigger'], ['instant', 'trigger']] as const)('keeps an empty name that a layer defines (%s hover, %s)', (hover, layer) => {
    const button = <button type="button" aria-label=""><svg aria-hidden /></button>;
    render(<DropdownMenu modal={false}>
      <FocusTooltip label="시간 확대" hover={hover}>
        {layer === 'button' ? button : <DropdownMenuTrigger asChild aria-label="바깥 이름">{button}</DropdownMenuTrigger>}
      </FocusTooltip>
    </DropdownMenu>);
    expect(screen.getByRole('button')).toHaveAttribute('aria-label', '');
  });

  it('acts when no reason is given', async () => {
    const user = userEvent.setup();
    const { button, onClick } = mountInstant();
    expect(button).not.toHaveAttribute('aria-disabled');
    await user.click(button);
    expect(onClick).toHaveBeenCalledOnce();
  });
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

