import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Editor } from '@tiptap/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import RichEditorImpl from '../RichEditorImpl';

const settle = () => act(async () => { await new Promise(resolve => { setTimeout(resolve, 30); }); });

async function mountWithOutsideInput() {
  let editor: Editor | null = null;
  const rendered = render(
    <div>
      <input aria-label="outside input" />
      <RichEditorImpl
        surface="voc-description"
        ariaLabel="본문"
        toolbarStickyOffset={48}
        toolbar={(live, api) => { editor = live; return api.renderControls?.(); }}
      />
    </div>,
  );
  await screen.findByRole('textbox', { name: '본문' });
  await waitFor(() => expect(editor).not.toBeNull());
  return { ...rendered, editor: editor!, toolbar: screen.getByRole('toolbar', { name: '본문 서식' }) };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('RichEditorToolbar link popover focus (#5024)', () => {
  it('keeps focus on an outside input when the overflow-opened link popover closes on an outside press', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return { width: this.hasAttribute('data-toolbar-row') ? 140 : 28, height: 28, x: 0, y: 0, top: 0, bottom: 28, left: 0, right: 140, toJSON() {} };
    });

    const { toolbar } = await mountWithOutsideInput();
    const row1 = toolbar.querySelector('[data-toolbar-row="1"]') as HTMLElement;
    await user.click(within(row1).getByRole('button', { name: '더보기' }));
    await user.click(screen.getByRole('menuitem', { name: '링크' }));
    const linkInput = await screen.findByRole('textbox', { name: '링크 주소' });
    await waitFor(() => expect(document.activeElement === linkInput).toBe(true));

    const outside = screen.getByRole('textbox', { name: 'outside input' });
    await user.click(outside);
    await waitFor(() => { expect(screen.queryByRole('textbox', { name: '링크 주소' })).toBeNull(); });
    await settle();

    expect(document.activeElement === outside).toBe(true);
    await user.type(outside, 'abc');
    expect(outside).toHaveValue('abc');
  });

  it('returns focus to the overflow button on Escape', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return { width: this.hasAttribute('data-toolbar-row') ? 140 : 28, height: 28, x: 0, y: 0, top: 0, bottom: 28, left: 0, right: 140, toJSON() {} };
    });

    const { toolbar } = await mountWithOutsideInput();
    const row1 = toolbar.querySelector('[data-toolbar-row="1"]') as HTMLElement;
    const more = within(row1).getByRole('button', { name: '더보기' });
    await user.click(more);
    await user.click(screen.getByRole('menuitem', { name: '링크' }));
    const linkInput = await screen.findByRole('textbox', { name: '링크 주소' });
    await waitFor(() => expect(document.activeElement === linkInput).toBe(true));

    await user.keyboard('{Escape}');
    await waitFor(() => { expect(screen.queryByRole('textbox', { name: '링크 주소' })).toBeNull(); });
    await settle();

    expect(document.activeElement === more).toBe(true);
  });

  it('still applies a valid link from the popover', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return { width: this.hasAttribute('data-toolbar-row') ? 140 : 28, height: 28, x: 0, y: 0, top: 0, bottom: 28, left: 0, right: 140, toJSON() {} };
    });

    const { editor, toolbar } = await mountWithOutsideInput();
    act(() => { editor.commands.setContent('<p>hello</p>'); editor.commands.selectAll(); });
    const row1 = toolbar.querySelector('[data-toolbar-row="1"]') as HTMLElement;
    await user.click(within(row1).getByRole('button', { name: '더보기' }));
    await user.click(screen.getByRole('menuitem', { name: '링크' }));
    const linkInput = await screen.findByRole('textbox', { name: '링크 주소' });
    await user.type(linkInput, 'https://example.test');
    await user.click(screen.getByRole('button', { name: '적용' }));
    expect(editor.getAttributes('link').href).toBe('https://example.test');
  });

  it('keeps focus on an outside input when the direct link popover closes on an outside press', async () => {
    const user = userEvent.setup();
    const { toolbar } = await mountWithOutsideInput();

    await user.click(within(toolbar).getByRole('button', { name: '링크' }));
    const linkInput = await screen.findByRole('textbox', { name: '링크 주소' });
    await waitFor(() => expect(document.activeElement === linkInput).toBe(true));

    const outside = screen.getByRole('textbox', { name: 'outside input' });
    await user.click(outside);
    await waitFor(() => { expect(screen.queryByRole('textbox', { name: '링크 주소' })).toBeNull(); });
    await settle();

    expect(document.activeElement === outside).toBe(true);
  });
});
