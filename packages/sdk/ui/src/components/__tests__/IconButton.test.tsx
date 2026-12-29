import { Slottable } from '@radix-ui/react-slot';
import { act, cleanup, createEvent, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { Button, type ButtonProps } from '../Button';
import { IconButton } from '../IconButton';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../shadcn/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '../shadcn/popover';
import { TransientOverlayScope } from '../TransientOverlayScope';

const reason = '되돌릴 변경이 없습니다.';
const icon = <svg aria-hidden />;
const tags = () => screen.queryAllByRole('tooltip', { hidden: true });
const hover = (button: HTMLElement, pointerType = 'mouse') => {
  const event = createEvent.pointerOver(button);
  Object.defineProperty(event, 'pointerType', { value: pointerType });
  fireEvent(button, event);
};
const leave = (button: HTMLElement) => { fireEvent.pointerOut(button, { pointerType: 'mouse' }); };
const tick = (ms: number) => act(() => vi.advanceTimersByTime(ms));
const escape = (target: HTMLElement) => fireEvent.keyDown(target, { key: 'Escape' });

afterEach(() => {
  cleanup();
  if (vi.isFakeTimers()) vi.advanceTimersByTime(301);
  vi.useRealTimers();
});

it('blocks activation at both slotted layers but leaves Tab and prevented pointerdown available', () => {
  const outerActivation = vi.fn(), innerActivation = vi.fn();
  const outerKeys = vi.fn(), innerKeys = vi.fn();
  const pointerDown = vi.fn((event: React.PointerEvent) => event.defaultPrevented);
  const tree = (disabledReason?: string) => <DropdownMenu>
    <DropdownMenuTrigger asChild onClickCapture={outerActivation} onKeyDownCapture={outerKeys} onKeyUp={outerActivation}>
      <Button asChild onPointerDownCapture={pointerDown}>
        <Slottable><IconButton label="되돌리기" disabledReason={disabledReason}
          onClick={innerActivation} onClickCapture={innerActivation} onKeyDownCapture={innerKeys}
          onKeyUp={innerActivation}>{icon}</IconButton></Slottable>
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent><DropdownMenuItem>가 항목</DropdownMenuItem></DropdownMenuContent>
  </DropdownMenu>;
  const view = render(tree(reason));
  const button = screen.getByRole('button', { name: '되돌리기' });

  fireEvent.click(button);
  for (const key of ['Enter', ' ', 'ArrowDown', 'ArrowUp']) {
    fireEvent.keyDown(button, { key });
    fireEvent.keyUp(button, { key });
  }
  fireEvent.keyDown(button, { key: 'Tab' });
  const press = createEvent.pointerDown(button, { button: 0, ctrlKey: false });
  fireEvent(button, press);

  expect(outerActivation).not.toHaveBeenCalled();
  expect(innerActivation).not.toHaveBeenCalled();
  expect(outerKeys.mock.calls.map(([event]) => event.key)).toEqual(['Tab']);
  expect(innerKeys.mock.calls.map(([event]) => event.key)).toEqual(['Tab']);
  expect(pointerDown).toHaveReturnedWith(true);
  expect(button).toHaveAttribute('aria-expanded', 'false');

  view.rerender(tree());
  fireEvent.click(button);
  expect(outerActivation).toHaveBeenCalledOnce();
  expect(innerActivation).toHaveBeenCalledTimes(2);
});

it.each(['own', 'outer'] as const)('combines the %s description with the disabled reason', source => {
  const description = { 'aria-describedby': 'details' };
  render(<>
    <p id="details">이전 보기로 이동합니다.</p>
    <DropdownMenu><DropdownMenuTrigger asChild {...(source === 'outer' ? description : {})}>
      <IconButton label="되돌리기" disabledReason={reason} {...(source === 'own' ? description : {})}>{icon}</IconButton>
    </DropdownMenuTrigger></DropdownMenu>
  </>);
  expect(screen.getByRole('button', { name: '되돌리기' }))
    .toHaveAccessibleDescription(`이전 보기로 이동합니다. ${reason}`);
});

it('drops a native title passed by an outer trigger', () => {
  render(<DropdownMenu><DropdownMenuTrigger asChild title="이전 이름">
    <IconButton label="행 높이 줄이기">{icon}</IconButton>
  </DropdownMenuTrigger></DropdownMenu>);
  expect(screen.getByRole('button', { name: '행 높이 줄이기' })).not.toHaveAttribute('title');
});

it.each([undefined, '', '다른 이름'])('owns its name when the outer label is %j', outerLabel => {
  render(<>
    <span id="outer-label">바깥 이름</span>
    <DropdownMenu><DropdownMenuTrigger asChild aria-label={outerLabel} aria-labelledby="outer-label">
      <IconButton label="시간 확대">{icon}</IconButton>
    </DropdownMenuTrigger></DropdownMenu>
  </>);
  const button = screen.getByRole('button', { name: '시간 확대' });
  expect(button).toHaveAttribute('aria-label', '시간 확대');
  expect(button).not.toHaveAttribute('aria-labelledby');
});

it('draws its own button through a Slottable even when an outer slot supplies Button controls', () => {
  const outer = { asChild: true, disabled: true, loading: true } as object;
  function WrappedIcon(props: React.ComponentProps<typeof IconButton>) {
    return <IconButton {...props} {...outer} />;
  }
  render(<DropdownMenu><DropdownMenuTrigger asChild>
    <Button asChild><Slottable>
      <WrappedIcon label="되돌리기" disabledReason={reason}>{icon}</WrappedIcon>
    </Slottable></Button>
  </DropdownMenuTrigger></DropdownMenu>);
  const button = screen.getByRole('button', { name: '되돌리기' });
  expect(button).toBeEnabled();
  expect(button).toHaveAttribute('aria-disabled', 'true');
  expect(button).toHaveAccessibleDescription(reason);
});

it.each(['pointer', 'Enter', 'ArrowDown'])('preserves the menu state and trigger ref for %s', async activation => {
  const outer = createRef<HTMLButtonElement>(), inner = createRef<HTMLButtonElement>();
  const user = userEvent.setup();
  render(<DropdownMenu>
    <DropdownMenuTrigger asChild ref={outer}><IconButton label="묶기" ref={inner}>{icon}</IconButton></DropdownMenuTrigger>
    <DropdownMenuContent><DropdownMenuItem>가 항목</DropdownMenuItem></DropdownMenuContent>
  </DropdownMenu>);
  const button = screen.getByRole('button', { name: '묶기' });
  expect(outer.current === button && inner.current === button).toBe(true);

  if (activation === 'pointer') await user.click(button);
  else {
    await user.tab();
    await user.keyboard(`{${activation}}`);
  }
  expect(screen.getByRole('menuitem', { name: '가 항목' })).toBeVisible();
  expect(button).toHaveAttribute('data-state', 'open');
  expect(tags()).toHaveLength(0);

  await user.keyboard('{Escape}');
  expect(button).toHaveFocus();
});

it('puts the name and the unavailable description in the server HTML', () => {
  const html = renderToString(<IconButton label="되돌리기" disabledReason={reason}>{icon}</IconButton>);
  const { container } = render(<div dangerouslySetInnerHTML={{ __html: html }} />);
  const button = within(container).getByRole('button', { name: '되돌리기' });
  expect(button).toHaveAttribute('aria-disabled', 'true');
  expect(button).toHaveAccessibleDescription(reason);
  expect(button).not.toHaveAttribute('title');
});

it('opens on mouse hover after 400 ms and closes on leave', () => {
  vi.useFakeTimers();
  render(<IconButton label="시간 확대" shortcut="+">{icon}</IconButton>);
  const button = screen.getByRole('button', { name: '시간 확대' });
  hover(button);
  tick(399);
  expect(tags()).toHaveLength(0);
  tick(1);
  expect(tags()).toHaveLength(1);
  expect(tags()[0]?.querySelector('kbd')).toHaveTextContent('+');
  leave(button);
  expect(tags()).toHaveLength(0);
});

it('opens immediately on keyboard focus with keycaps and the reason', async () => {
  const user = userEvent.setup();
  render(<IconButton label="되돌리기" shortcut="Ctrl+Z" disabledReason={reason}>{icon}</IconButton>);
  await user.tab();
  expect(screen.getByRole('button', { name: '되돌리기' })).toHaveFocus();
  expect(tags()).toHaveLength(1);
  expect([...tags()[0]!.querySelectorAll('kbd')].map(key => key.textContent)).toEqual(['Ctrl', 'Z']);
  expect(tags()[0]).toHaveTextContent(reason);
  await user.tab();
  expect(tags()).toHaveLength(0);
});

it('shares the warm interval across rows and waits again after a pause', () => {
  vi.useFakeTimers();
  render(<>
    <div><IconButton label="시간 확대">{icon}</IconButton><IconButton label="시간 축소">{icon}</IconButton></div>
    <div><IconButton label="행 높이 줄이기">{icon}</IconButton></div>
  </>);
  const zoomIn = screen.getByRole('button', { name: '시간 확대' });
  const zoomOut = screen.getByRole('button', { name: '시간 축소' });
  const rows = screen.getByRole('button', { name: '행 높이 줄이기' });

  hover(zoomIn);
  tick(400);
  leave(zoomIn);
  tick(100);
  hover(zoomOut);
  expect(tags()[0]).toHaveTextContent('시간 축소');
  // Starting the next hover wins even if the old owner has not received leave yet.
  hover(rows);
  leave(zoomOut);
  expect(tags()).toHaveLength(1);
  expect(tags()[0]).toHaveTextContent('행 높이 줄이기');

  leave(rows);
  tick(301);
  hover(zoomIn);
  expect(tags()).toHaveLength(0);
  tick(400);
  expect(tags()[0]).toHaveTextContent('시간 확대');
});

it.each(['leave', 'unmount', 'Escape', 'press', 'hide'] as const)('retires a pending hover on %s', end => {
  vi.useFakeTimers();
  const tree = (active: boolean) => <TransientOverlayScope active={active} keepModals>
    <IconButton label="시간 확대">{icon}</IconButton>
  </TransientOverlayScope>;
  const view = render(tree(true));
  const button = screen.getByRole('button', { name: '시간 확대' });
  hover(button);
  tick(200);

  if (end === 'leave') leave(button);
  if (end === 'unmount') {
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  }
  if (end === 'Escape') escape(button);
  if (end === 'press') fireEvent.pointerDown(button);
  if (end === 'hide') view.rerender(tree(false));

  tick(400);
  if (end === 'hide') view.rerender(tree(true));
  expect(tags()).toHaveLength(0);
  expect(vi.getTimerCount()).toBe(0);
});

it('does not open for touch', () => {
  vi.useFakeTimers();
  render(<IconButton label="시간 확대">{icon}</IconButton>);
  hover(screen.getByRole('button', { name: '시간 확대' }), 'touch');
  tick(400);
  expect(tags()).toHaveLength(0);
});

it.each(['press', 'Escape'])('dismisses an open tag on %s', end => {
  vi.useFakeTimers();
  render(<IconButton label="되돌리기" disabledReason={reason}>{icon}</IconButton>);
  const button = screen.getByRole('button', { name: '되돌리기' });
  hover(button);
  tick(400);
  expect(tags()).toHaveLength(1);
  if (end === 'press') fireEvent.pointerDown(button);
  else escape(button);
  expect(tags()).toHaveLength(0);
});

it('lets a focused popover close on the first Escape while a pointer tag is open', () => {
  vi.useFakeTimers();
  render(<>
    <Popover defaultOpen><PopoverTrigger>열기</PopoverTrigger>
      <PopoverContent><input aria-label="값" /></PopoverContent>
    </Popover>
    <IconButton label="시간 확대">{icon}</IconButton>
  </>);
  const input = screen.getByRole('textbox', { name: '값' });
  act(() => input.focus());
  hover(screen.getByRole('button', { name: '시간 확대' }));
  tick(400);
  expect(tags()).toHaveLength(1);
  expect(input).toHaveFocus();

  escape(input);
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  expect(tags()).toHaveLength(0);
});

function forbiddenProps(spread: ButtonProps) {
  // @ts-expect-error label owns the accessible name
  <IconButton label="이름" aria-label="다른 이름" />;
  // @ts-expect-error label owns the accessible name
  <IconButton label="이름" aria-labelledby="다른-이름" />;
  // @ts-expect-error native titles are excluded
  <IconButton label="이름" title="다른 이름" />;
  // @ts-expect-error IconButton draws the button itself
  <IconButton label="이름" asChild />;
  // @ts-expect-error use disabledReason
  <IconButton label="이름" disabled />;
  // @ts-expect-error loading is excluded
  <IconButton label="이름" loading />;
  // @ts-expect-error spreading Button props would admit the forbidden props
  <IconButton label="이름" {...spread} disabledReason={reason} />;
}
void forbiddenProps;
