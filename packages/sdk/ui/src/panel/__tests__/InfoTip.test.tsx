/// <reference types="@testing-library/jest-dom" />
import userEvent from '@testing-library/user-event';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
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

  it('keeps a scrollable tip open when the pointer leaves during keyboard reading and handles Tab, Shift+Tab and Escape (#4694)', async () => {
    const user = userEvent.setup();
    const scrollSpy = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.getAttribute('role') === 'region' ? 400 : 20;
    });
    const clientSpy = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.getAttribute('role') === 'region' ? 120 : 20;
    });
    try {
      render(<>
        <button type="button">이전</button>
        <InfoTip label="도움말" scrollable><p>긴 도움말 내용</p></InfoTip>
        <button type="button">다음</button>
        <p>밖</p>
      </>);
      const before = screen.getByRole('button', { name: '이전' });
      const trigger = screen.getByRole('button', { name: '도움말' });
      const next = screen.getByRole('button', { name: '다음' });

      // Hover, Tab from previous control to trigger, Tab into overflowing reading area, then move pointer away.
      before.focus();
      await user.hover(trigger);
      const region = await screen.findByRole('region', { name: '도움말' });
      expect(region).toHaveAttribute('tabindex', '0');

      await user.tab();
      expect(trigger).toHaveFocus();
      await user.tab();
      expect(region).toHaveFocus();

      await user.unhover(trigger);
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 200)); });
      expect(screen.getByRole('region', { name: '도움말' })).toBeInTheDocument();
      expect(region).toHaveFocus();

      // Shift+Tab from reading area returns focus to the trigger.
      await user.tab({ shift: true });
      expect(trigger).toHaveFocus();

      // Tab back into reading area, then Escape returns focus to trigger and closes.
      await user.tab();
      expect(region).toHaveFocus();
      await user.keyboard('{Escape}');
      expect(trigger).toHaveFocus();
      expect(screen.queryByRole('region', { name: '도움말' })).toBeNull();

      // Reopen via blur + focus, Tab in, then Tab out moves to the next control after trigger.
      await user.tab();
      expect(next).toHaveFocus();
      await user.tab({ shift: true });
      expect(trigger).toHaveFocus();
      const reopened = await screen.findByRole('region', { name: '도움말' });
      await user.tab();
      expect(reopened).toHaveFocus();
      fireEvent.keyDown(reopened, { key: 'Tab' });
      expect(screen.queryByRole('region', { name: '도움말' })).toBeNull();
    } finally {
      scrollSpy.mockRestore();
      clientSpy.mockRestore();
    }
  });

  it('does not make a short scrollable tip a Tab stop at the end of the page (#4694)', async () => {
    const user = userEvent.setup();
    render(<>
      <button type="button">이전</button>
      <InfoTip label="짧은 도움말" scrollable><p>짧은 내용</p></InfoTip>
    </>);
    const trigger = screen.getByRole('button', { name: '짧은 도움말' });
    await user.tab();
    await user.tab();
    expect(trigger).toHaveFocus();
    const region = await screen.findByRole('region', { name: '짧은 도움말' });
    expect(region).not.toHaveAttribute('tabindex');
  });

  it('opens a scrollable tip on touch and closes on an outside tap (#4694)', async () => {
    const user = userEvent.setup();
    render(<><InfoTip label="도움말" scrollable><p>터치 도움말</p></InfoTip><p>밖</p></>);
    const trigger = screen.getByRole('button', { name: '도움말' });
    await user.pointer([{ keys: '[TouchA]', target: trigger }]);
    expect(await screen.findByRole('region', { name: '도움말' })).toHaveTextContent('터치 도움말');
    await user.pointer([{ keys: '[TouchA]', target: screen.getByText('밖') }]);
    expect(screen.queryByRole('region', { name: '도움말' })).toBeNull();
  });
});
