import { Slottable } from '@radix-ui/react-slot';
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { renderToString } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { Button, type ButtonProps } from '../Button';
import { IconButton } from '../IconButton';
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '../shadcn/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../shadcn/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '../shadcn/popover';
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from '../shadcn/sheet';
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

it.each(['popover', 'dialog'] as const)('gives a focused tag the first Escape inside a %s', layer => {
  const tool = <IconButton label="Zoom">{icon}</IconButton>;
  render(layer === 'popover'
    ? <Popover defaultOpen><PopoverContent aria-label="Tools">{tool}</PopoverContent></Popover>
    : <Dialog defaultOpen><DialogContent aria-describedby={undefined}><DialogTitle>Tools</DialogTitle>{tool}</DialogContent></Dialog>);
  const button = screen.getByRole('button', { name: 'Zoom' });
  act(() => button.focus());
  expect(tags()).toHaveLength(1);
  const outerCapture = vi.fn();
  document.addEventListener('keydown', outerCapture, true);
  try {
    expect(escape(button)).toBe(false);
    expect(tags()).toHaveLength(0);
    expect(screen.getByRole('dialog', { name: 'Tools' })).toBeInTheDocument();
    fireEvent.keyDown(button, { key: 'Escape', repeat: true });
    expect(screen.getByRole('dialog', { name: 'Tools' })).toBeInTheDocument();
    expect(outerCapture).not.toHaveBeenCalled();
    fireEvent.keyUp(button, { key: 'Escape' });
    escape(button);
    expect(screen.queryByRole('dialog', { name: 'Tools' })).not.toBeInTheDocument();
  } finally {
    fireEvent.keyUp(button.isConnected ? button : document.body, { key: 'Escape' });
    document.removeEventListener('keydown', outerCapture, true);
  }
});

it.each(['composing', 'prevented'] as const)('leaves a focused tag open on a %s Escape', heldBy => {
  const user = vi.fn();
  render(<IconButton label="Zoom" onKeyDown={user}>{icon}</IconButton>);
  const button = screen.getByRole('button', { name: 'Zoom' });
  act(() => button.focus());
  const key = createEvent.keyDown(button, { key: 'Escape', isComposing: heldBy === 'composing' });
  if (heldBy === 'prevented') key.preventDefault();
  fireEvent(button, key);
  expect(user).toHaveBeenCalledOnce();
  expect(tags()).toHaveLength(1);
});

it.each([
  ['drawer', 'Escape'], ['drawer', 'Enter'], ['drawer', 'pointer'],
  ['dialog', 'Escape'], ['dialog', 'Enter'], ['dialog', 'pointer'],
  ['popover', 'Escape'], ['popover', 'Enter'], ['popover', 'pointer'],
] as const)('leaves the opener tag closed after a %s closes by %s', async (layer, closeWith) => {
  const user = userEvent.setup();
  const outsideEscape = vi.fn();
  const opener = <IconButton label="Open tools">{icon}</IconButton>;
  function PopoverFixture() {
    const [open, setOpen] = useState(false);
    return <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{opener}</PopoverTrigger>
      <PopoverContent aria-label="Tools"><button type="button" onClick={() => setOpen(false)}>닫기</button></PopoverContent>
    </Popover>;
  }
  render(<div onKeyDown={event => {
    if (event.key === 'Escape' && event.target === screen.getByRole('button', { name: 'Open tools', hidden: true })) outsideEscape();
  }}>
    {layer === 'drawer'
      ? <Sheet><SheetTrigger asChild>{opener}</SheetTrigger><SheetContent aria-describedby={undefined}><SheetTitle>Tools</SheetTitle></SheetContent></Sheet>
      : layer === 'dialog'
        ? <Dialog><DialogTrigger asChild>{opener}</DialogTrigger><DialogContent aria-describedby={undefined}><DialogTitle>Tools</DialogTitle></DialogContent></Dialog>
        : <PopoverFixture />}
  </div>);
  await user.tab();
  expect(tags()).toHaveLength(1);
  await user.keyboard('{Enter}');
  const close = screen.getByRole('button', { name: '닫기' });
  expect(close).toHaveFocus();
  if (closeWith === 'pointer') await user.click(close);
  else await user.keyboard(`{${closeWith}}`);
  const trigger = screen.getByRole('button', { name: 'Open tools' });
  await waitFor(() => expect(trigger).toHaveFocus());
  expect(tags()).toHaveLength(0);
  await user.keyboard('{Escape}');
  expect(outsideEscape).toHaveBeenCalledOnce();
});

function trackDocumentKeydowns() {
  const active = new Set<EventListenerOrEventListenerObject>();
  const origAdd = document.addEventListener.bind(document);
  const origRemove = document.removeEventListener.bind(document);
  const add = vi.spyOn(document, 'addEventListener').mockImplementation((type, listener, options) => {
    if (type === 'keydown' && listener) active.add(listener);
    origAdd(type, listener, options);
  });
  const remove = vi.spyOn(document, 'removeEventListener').mockImplementation((type, listener, options) => {
    if (type === 'keydown' && listener) active.delete(listener);
    origRemove(type, listener, options);
  });
  return {
    count: () => active.size,
    restore: () => { add.mockRestore(); remove.mockRestore(); },
  };
}

it.each([
  { keepModals: false, state: 'pending' },
  { keepModals: false, state: 'open' },
  { keepModals: true, state: 'pending' },
  { keepModals: true, state: 'open' },
] as const)('clears a $state tag, timer and keydown listener when scope (keepModals=$keepModals) hides', ({ keepModals, state }) => {
  vi.useFakeTimers();
  const tree = (active: boolean) => <TransientOverlayScope active={active} keepModals={keepModals}>
    <IconButton label="시간 확대">{icon}</IconButton>
  </TransientOverlayScope>;
  const view = render(tree(true));
  const keydowns = trackDocumentKeydowns();
  try {
    const button = screen.getByRole('button', { name: '시간 확대' });
    hover(button);
    tick(state === 'open' ? 400 : 200);
    if (state === 'open') expect(tags()).toHaveLength(1);
    expect(keydowns.count()).toBe(1);

    view.rerender(tree(false));
    tick(400);
    expect(tags()).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(keydowns.count()).toBe(0);

    view.rerender(tree(true));
    expect(tags()).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(keydowns.count()).toBe(0);
  } finally {
    keydowns.restore();
  }
});

it('still shows its tag inside an open dialog', () => {
  vi.useFakeTimers();
  render(<Dialog defaultOpen>
    <DialogContent>
      <DialogTitle>열린 대화상자</DialogTitle>
      <IconButton label="시간 확대">{icon}</IconButton>
    </DialogContent>
  </Dialog>);
  hover(screen.getByRole('button', { name: '시간 확대' }));
  tick(400);
  expect(tags()).toHaveLength(1);
  expect(tags()[0]).toHaveTextContent('시간 확대');
});

it.each(['pointer', 'focus'] as const)('cleans up tag, timer and keydown listener when %s callback replaces the button synchronously', source => {
  vi.useFakeTimers();
  function Fixture() {
    const [version, setVersion] = useState(0);
    const replace = () => { flushSync(() => setVersion(v => v + 1)); };
    return version === 0
      ? <IconButton key="first" label="시간 확대"
          onPointerEnter={source === 'pointer' ? replace : undefined}
          onFocus={source === 'focus' ? replace : undefined}>{icon}</IconButton>
      : <button key="second" type="button">대체 단추</button>;
  }
  render(<Fixture />);
  const keydowns = trackDocumentKeydowns();
  try {
    const button = screen.getByRole('button', { name: '시간 확대' });
    if (source === 'pointer') {
      hover(button);
      expect(vi.getTimerCount()).toBe(0);
      tick(400);
    } else {
      act(() => button.focus());
    }
    expect(screen.getByRole('button', { name: '대체 단추' })).toBeInTheDocument();
    expect(tags()).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(keydowns.count()).toBe(0);
  } finally {
    keydowns.restore();
  }
});

it('gates double click and middle click across own and slotted capture and bubble handlers', () => {
  const outerDblCap = vi.fn(), outerDbl = vi.fn();
  const innerDblCap = vi.fn(), innerDbl = vi.fn();
  const outerAuxCap = vi.fn(), outerAux = vi.fn();
  const innerAuxCap = vi.fn(), innerAux = vi.fn();
  const tree = (disabledReason?: string) => <Button asChild
    onDoubleClickCapture={outerDblCap} onDoubleClick={outerDbl}
    onAuxClickCapture={outerAuxCap} onAuxClick={outerAux}>
    <Slottable><IconButton label="되돌리기" disabledReason={disabledReason}
      onDoubleClickCapture={innerDblCap} onDoubleClick={innerDbl}
      onAuxClickCapture={innerAuxCap} onAuxClick={innerAux}>{icon}</IconButton></Slottable>
  </Button>;
  const view = render(tree(reason));
  const button = screen.getByRole('button', { name: '되돌리기' });

  fireEvent.doubleClick(button);
  fireEvent(button, new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }));

  for (const fn of [outerDblCap, outerDbl, innerDblCap, innerDbl, outerAuxCap, outerAux, innerAuxCap, innerAux]) {
    expect(fn).not.toHaveBeenCalled();
  }

  view.rerender(tree());
  fireEvent.doubleClick(button);
  fireEvent(button, new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }));

  for (const fn of [outerDblCap, outerDbl, innerDblCap, innerDbl, outerAuxCap, outerAux, innerAuxCap, innerAux]) {
    expect(fn).toHaveBeenCalledOnce();
  }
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
