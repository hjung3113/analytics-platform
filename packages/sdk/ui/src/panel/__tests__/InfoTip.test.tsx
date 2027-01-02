/// <reference types="@testing-library/jest-dom" />
import { useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import userEvent from '@testing-library/user-event';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Dialog, DialogContent, DialogTitle } from '../../components/shadcn/dialog.js';
import { Tooltip, TooltipContent, TooltipProvider, ClickTooltipTrigger } from '../../components/shadcn/tooltip.js';
import { TransientOverlayScope } from '../../components/TransientOverlayScope.js';
import { InfoTip } from '../InfoTip.js';

describe('InfoTip (#2300)', () => {
  it('is a button named by label and described by a persistent sr-only paragraph', () => {
    render(<InfoTip label="설명">조회 기준 설명</InfoTip>);
    const button = screen.getByRole('button', { name: '설명' });
    const text = screen.getByText('조회 기준 설명');
    expect(button).toHaveAttribute('type', 'button');
    expect(text).toHaveClass('sr-only');
    expect(button).toHaveAttribute('aria-describedby', text.id);
    expect(button).toHaveAccessibleDescription('조회 기준 설명');
  });

  it('holds a block description without nesting it in a paragraph (#2364 review)', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<InfoTip label="설명"><ul><li>집계 기준</li></ul></InfoTip>);
    const list = screen.getByRole('list', { hidden: true });
    expect(list.closest('p')).toBeNull();
    expect(screen.getByRole('button', { name: '설명' })).toHaveAccessibleDescription('집계 기준');
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it('uses the given description id so a section can point at the same paragraph', () => {
    render(<section aria-describedby="d1"><InfoTip label="설명" descriptionId="d1">기준</InfoTip></section>);
    expect(document.getElementById('d1')).toHaveTextContent('기준');
    expect(screen.getByRole('button', { name: '설명' })).toHaveAttribute('aria-describedby', 'd1');
  });

  it('wraps a long token inside its width bound instead of clipping it (#3764)', async () => {
    const user = userEvent.setup();
    render(<InfoTip label="설명">EQUIPMENT_0123456789_ABCDEFGHIJ_LONG_OBJECT_ID</InfoTip>);
    await user.tab();
    const content = (await screen.findByRole('tooltip')).closest<HTMLElement>('[data-side]')!;
    expect(content).toHaveClass('max-w-72', 'wrap-anywhere');
  });

  it('opens its tooltip on focus and closes on Escape', async () => {
    const user = userEvent.setup();
    render(<InfoTip label="설명">조회 기준 설명</InfoTip>);
    await user.tab();
    expect(screen.getByRole('button', { name: '설명' })).toHaveFocus();
    expect(await screen.findByRole('tooltip')).toHaveTextContent('조회 기준 설명');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('opens on a click, and a click keeps what hover has opened (#4560)', async () => {
    const user = userEvent.setup();
    render(<><InfoTip label="설명">조회 기준 설명</InfoTip><p>밖</p></>);
    const button = screen.getByRole('button', { name: '설명' });
    await user.hover(button);
    expect(await screen.findByRole('tooltip')).toBeInTheDocument();
    await user.pointer({ keys: '[MouseLeft>]', target: button });
    expect(screen.getByRole('tooltip')).toBeInTheDocument();
    await user.pointer({ keys: '[/MouseLeft]', target: button });
    expect(screen.getByRole('tooltip')).toHaveTextContent('조회 기준 설명');
    await user.click(screen.getByText('밖'));
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('closes on Escape and gives way to Tab while its button is held (#4694)', async () => {
    const user = userEvent.setup();
    render(<><InfoTip label="설명">조회 기준 설명</InfoTip><InfoTip label="다른 설명">다른 글</InfoTip></>);
    const button = screen.getByRole('button', { name: '설명' });
    await user.tab();
    await user.pointer({ keys: '[MouseLeft>]', target: button });
    expect(screen.getByRole('tooltip')).toHaveTextContent('조회 기준 설명');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('tooltip')).toBeNull();
    await user.pointer({ keys: '[/MouseLeft]', target: button });
    expect(screen.getByRole('tooltip')).toHaveTextContent('조회 기준 설명');
    await user.pointer({ keys: '[MouseLeft>]', target: button });
    await user.tab();
    expect(screen.getByRole('tooltip')).toHaveTextContent('다른 글');
  });

  it('closes on the first Escape after a press that the owner of the button cancelled (#4694)', async () => {
    const user = userEvent.setup();
    render(<InfoTip label="설명" onPointerDown={event => { event.preventDefault(); }}>조회 기준 설명</InfoTip>);
    await user.tab();
    await user.pointer({ keys: '[MouseRight]', target: screen.getByRole('button', { name: '설명' }) });
    expect(screen.getByRole('tooltip')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('closes on the first Escape after its own press handler moved the focus to it (#4694)', async () => {
    const user = userEvent.setup();
    render(<InfoTip label="설명" onPointerDown={event => { const button = event.currentTarget; flushSync(() => { button.focus(); }); }}>조회 기준 설명</InfoTip>);
    await user.pointer({ keys: '[MouseRight]', target: screen.getByRole('button', { name: '설명' }) });
    expect(screen.getByRole('tooltip')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it.each(['none', 'plain', 'held'] as const)('a press keeps a tooltip that keeps its own open state, and every close is told (scope %s) (#4694)', async scope => {
    const user = userEvent.setup();
    const changes: boolean[] = [];
    const pressed = vi.fn();
    const tip = <TooltipProvider><Tooltip defaultOpen onOpenChange={open => { changes.push(open); }}>
      <ClickTooltipTrigger onClickOpen={() => {}} onPointerDown={pressed}>설명</ClickTooltipTrigger><TooltipContent>글</TooltipContent>
    </Tooltip></TooltipProvider>;
    render(scope === 'none' ? tip : <TransientOverlayScope active keepModals={scope === 'held'}>{tip}</TransientOverlayScope>);
    const button = screen.getByRole('button', { name: '설명' });
    await user.pointer({ keys: '[MouseLeft>]', target: button });
    expect(pressed).toHaveBeenCalledOnce();
    expect(screen.getByRole('tooltip')).toBeInTheDocument();
    expect(changes).not.toContain(false);
    await user.pointer({ keys: '[/MouseLeft]', target: button });
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(changes.at(-1)).toBe(false);
  });

  it.each(['nothing', 'the pressed label', 'the option'])('tells the owner of a tooltip about a press outside, not about a press on its own trigger that changes %s (#4694)', async changes => {
    const user = userEvent.setup();
    function Owner() {
      const [open, setOpen] = useState(true);
      const [pressed, setPressed] = useState(false);
      return <><TooltipProvider><Tooltip open={open}>
        <ClickTooltipTrigger onClickOpen={pressed && changes === 'the option' ? undefined : () => { setOpen(true); }}
          onPointerDown={() => { if (changes !== 'nothing') flushSync(() => { setPressed(true); }); }}>
          <span key={changes === 'the pressed label' ? String(pressed) : ''}>설명</span>
        </ClickTooltipTrigger>
        <TooltipContent portal onPointerDownOutside={() => { setOpen(false); }}>글</TooltipContent>
      </Tooltip></TooltipProvider><p>밖</p></>;
    }
    render(<Owner />);
    await user.pointer({ keys: '[MouseLeft>]', target: screen.getByText('설명') });
    expect(screen.getByRole('tooltip')).toBeInTheDocument();
    await user.pointer({ keys: '[/MouseLeft]' });
    await user.click(screen.getByText('밖'));
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('tells the owner about a press on a panel that the trigger draws elsewhere on the page (#4694)', async () => {
    const user = userEvent.setup();
    const outside = vi.fn();
    const opened = vi.fn();
    render(<TooltipProvider><Tooltip open>
      <ClickTooltipTrigger onClickOpen={opened}>설명{createPortal(<p>다른 판</p>, document.body)}</ClickTooltipTrigger>
      <TooltipContent portal onPointerDownOutside={outside}>글</TooltipContent>
    </Tooltip></TooltipProvider>);
    await user.pointer({ keys: '[MouseLeft>]', target: screen.getByText('다른 판') });
    expect(outside).toHaveBeenCalledOnce();
    await user.pointer({ keys: '[/MouseLeft]' });
    expect(opened).not.toHaveBeenCalled();
    await user.pointer({ keys: '[MouseLeft]', target: screen.getByRole('button', { name: /설명/ }) });
    expect(outside).toHaveBeenCalledOnce();
    expect(opened).toHaveBeenCalledOnce();
  });

  it.each([[false, false], [false, true], [true, false], [true, true]])('keeps the focused button when it starts or stops opening on a click (asChild %s, from %s) (#4694)', async (asChild, from) => {
    const user = userEvent.setup();
    const ui = (opens: boolean) => <TooltipProvider><Tooltip>
      <ClickTooltipTrigger asChild={asChild} onClickOpen={opens ? () => {} : undefined}>{asChild ? <button type="button">설명</button> : '설명'}</ClickTooltipTrigger>
      <TooltipContent>글</TooltipContent>
    </Tooltip></TooltipProvider>;
    const view = render(ui(from));
    await user.tab();
    const button = screen.getByRole('button', { name: '설명' });
    view.rerender(ui(!from));
    expect(button).toHaveFocus();
    await user.pointer({ keys: '[MouseLeft>]', target: button });
    // Without the option a press closes the tooltip, as before.
    expect(screen.queryAllByRole('tooltip')).toHaveLength(from ? 0 : 1);
  });

  it.each([false, true])('closes when an owner moves the focus or hides the scope inside the press itself (held scope %s) (#4694)', async keepModals => {
    const user = userEvent.setup();
    let during = () => {};
    function Owner() {
      const [active, setActive] = useState(true);
      return <div onPointerDown={() => { during(); }}>
        <TransientOverlayScope active={active} keepModals={keepModals}><InfoTip label="설명">조회 기준 설명</InfoTip></TransientOverlayScope>
        <button type="button" onFocus={() => { setActive(true); }} onBlur={() => { setActive(false); }}>밖</button>
      </div>;
    }
    render(<Owner />);
    const press = { keys: '[MouseRight]', target: screen.getByRole('button', { name: '설명' }) };
    await user.tab();
    expect(screen.getByRole('tooltip')).toBeInTheDocument();
    during = () => { screen.getByRole('button', { name: '밖' }).focus(); };
    screen.getByRole('button', { name: '설명' }).addEventListener('mousedown', event => { event.preventDefault(); });
    await user.pointer(press);
    expect(screen.getByRole('button', { name: '밖' })).toHaveFocus();
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('stays closed when its scope is hidden and shown again inside the press itself (#4694)', async () => {
    const user = userEvent.setup();
    let show = (_: boolean) => {};
    function Owner() {
      const [active, setActive] = useState(true);
      show = setActive;
      return <div onPointerDown={() => { flushSync(() => { setActive(false); }); }}>
        <TransientOverlayScope active={active} keepModals><InfoTip label="설명">조회 기준 설명</InfoTip></TransientOverlayScope>
      </div>;
    }
    render(<Owner />);
    await user.tab();
    await user.pointer({ keys: '[MouseRight]', target: screen.getByRole('button', { name: '설명' }) });
    act(() => { show(true); });
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('takes the place of a tip open by hover when Enter opens it again, so one Escape leaves none (#4694)', async () => {
    const user = userEvent.setup();
    render(<><InfoTip label="설명">조회 기준 설명</InfoTip><InfoTip label="다른 설명">다른 글</InfoTip></>);
    await user.tab();
    await user.hover(screen.getByRole('button', { name: '다른 설명' }));
    await waitFor(() => { expect(screen.getByRole('tooltip')).toHaveTextContent('다른 글'); });
    await user.keyboard('{Enter}');
    expect(screen.getByRole('tooltip')).toHaveTextContent('조회 기준 설명');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(screen.getByRole('button', { name: '설명' })).toHaveFocus();
  });

  it('stays closed after its scope hides it while its button is held (#4694)', async () => {
    const user = userEvent.setup();
    const ui = (visible: boolean) => <><TransientOverlayScope active={visible} keepModals><InfoTip label="설명">조회 기준 설명</InfoTip></TransientOverlayScope><button type="button">밖</button></>;
    const view = render(ui(true));
    await user.tab();
    await user.pointer({ keys: '[MouseLeft>]', target: screen.getByRole('button', { name: '설명' }) });
    view.rerender(ui(false));
    act(() => { screen.getByRole('button', { name: '밖' }).focus(); });
    view.rerender(ui(true));
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('opens on a tap, which has no hover, and closes on a tap outside (#4560)', async () => {
    const user = userEvent.setup();
    render(<><InfoTip label="설명">조회 기준 설명</InfoTip><p>밖</p></>);
    const button = screen.getByRole('button', { name: '설명' });
    await user.pointer([{ keys: '[TouchA]', target: button }]);
    expect(screen.getByRole('tooltip')).toHaveTextContent('조회 기준 설명');
    await user.pointer([{ keys: '[TouchA]', target: button }]);
    expect(screen.getByRole('tooltip')).toBeInTheDocument();
    await user.pointer([{ keys: '[TouchA]', target: screen.getByText('밖') }]);
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  describe('a tip longer than the window (#4694)', () => {
    const box = () => document.querySelector<HTMLElement>('[data-scrolled-by-button]')!;
    const long = () => {
      vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(400);
      vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100);
    };
    afterEach(() => { vi.restoreAllMocks(); });

    it('scrolls with the keys of its button, which keeps the focus, until Tab leaves it', async () => {
      long();
      const user = userEvent.setup();
      render(<><InfoTip label="도움말"><p>긴 도움말</p></InfoTip><button type="button">다음</button></>);
      const button = screen.getByRole('button', { name: '도움말' });
      await user.tab();
      await screen.findByRole('tooltip');
      const tops: number[] = [];
      for (const key of ['ArrowDown', 'PageDown', 'End', 'ArrowDown', 'ArrowUp', 'PageUp', 'Home', 'ArrowUp']) { await user.keyboard(`{${key}}`); tops.push(box().scrollTop); }
      expect(tops).toEqual([40, 130, 300, 300, 260, 170, 0, 0]);
      expect(button).toHaveFocus();
      await user.tab();
      expect(screen.getByRole('button', { name: '다음' })).toHaveFocus();
      expect(screen.queryByRole('tooltip')).toBeNull();
    });

    it('closes on the first Escape and on a press outside after reading', async () => {
      long();
      const user = userEvent.setup();
      render(<><InfoTip label="도움말">긴 도움말</InfoTip><p>밖</p></>);
      const button = screen.getByRole('button', { name: '도움말' });
      await user.click(button);
      await user.keyboard('{ArrowDown}{Escape}');
      expect(screen.queryByRole('tooltip')).toBeNull();
      expect(button).toHaveFocus();
      await user.click(button);
      await user.keyboard('{ArrowDown}');
      await user.click(screen.getByText('밖'));
      expect(screen.queryByRole('tooltip')).toBeNull();
    });

    it('gives way to the next tip after reading, like a short one, so one Escape leaves none open', async () => {
      long();
      const user = userEvent.setup();
      render(<><InfoTip label="도움말">긴 도움말</InfoTip><InfoTip label="다른 도움말">다른 글</InfoTip></>);
      await user.tab();
      await user.keyboard('{End}');
      expect(box().scrollTop).toBe(300);
      await user.hover(screen.getByRole('button', { name: '다른 도움말' }));
      await waitFor(() => { expect(screen.getByRole('tooltip')).toHaveTextContent('다른 글'); });
      await user.keyboard('{Escape}');
      expect(screen.queryByRole('tooltip')).toBeNull();
    });

    it('scrolls inside a dialog, whose focus stays in it', async () => {
      long();
      const user = userEvent.setup();
      render(<Dialog open><DialogContent aria-describedby={undefined}><DialogTitle>창</DialogTitle><InfoTip label="도움말">긴 도움말</InfoTip></DialogContent></Dialog>);
      const button = screen.getByRole('button', { name: '도움말' });
      await user.click(button);
      await user.keyboard('{End}');
      expect(box().scrollTop).toBe(300);
      expect(button).toHaveFocus();
    });
  });

  it('leaves the scroll keys to the page while the tip is short or closed', () => {
    render(<InfoTip label="설명">짧은 설명</InfoTip>);
    const button = screen.getByRole('button', { name: '설명' });
    expect(fireEvent.keyDown(button, { key: 'PageDown' })).toBe(true);
    act(() => { button.focus(); });
    expect(fireEvent.keyDown(button, { key: 'PageDown' })).toBe(true);
  });
});
