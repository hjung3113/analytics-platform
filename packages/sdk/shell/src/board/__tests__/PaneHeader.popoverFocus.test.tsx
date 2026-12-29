import { createRef } from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { PaneHeader } from '../PaneHeader';

const settle = () => act(async () => { await new Promise(resolve => { setTimeout(resolve, 30); }); });

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mountHeader(onEditContext = vi.fn()) {
  const trigger = createRef<HTMLButtonElement | null>();
  const afterMenuClose = createRef<(() => void) | null>();
  render(
    <I18nProvider>
      <input aria-label="outside input" />
      <PaneHeader
        number={1}
        selected
        systemLabel={null}
        menuName="알파"
        active
        signal={{
          compared: true,
          differing: [],
          same: [{ key: 'scope', value: 'S1', raw: 'S1', differs: false }],
          rows: [{ key: 'scope', value: 'S1', raw: 'S1', differs: false }],
        }}
        hasPrevious={false}
        applyAllOff={null}
        duplicateOff={null}
        menuTrigger={trigger}
        onSelect={() => {}}
        onBack={() => {}}
        onApplyAll={() => {}}
        onOpenFull={() => {}}
        onReplace={() => {}}
        onDuplicate={() => {}}
        onClear={() => {}}
        onEditContext={onEditContext}
        afterMenuClose={afterMenuClose}
      />
    </I18nProvider>,
  );
  return { onEditContext };
}

describe('PaneHeader Context popover focus (#5024)', () => {
  it('keeps focus on an outside input when the Context popover closes on an outside press', async () => {
    const user = userEvent.setup();
    mountHeader();

    const opener = screen.getByRole('button', { name: '칸 1의 같은 조건 1개' });
    await user.click(opener);
    await screen.findByRole('dialog', { name: '칸 1의 분석 Context' });

    const outside = screen.getByRole('textbox', { name: 'outside input' });
    await user.click(outside);
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: '칸 1의 분석 Context' })).toBeNull(); });
    await settle();

    expect(document.activeElement === outside).toBe(true);
    await user.type(outside, 'abc');
    expect(outside).toHaveValue('abc');
  });

  it('returns focus to the trigger on Escape', async () => {
    const user = userEvent.setup();
    mountHeader();

    const opener = screen.getByRole('button', { name: '칸 1의 같은 조건 1개' });
    await user.click(opener);
    await screen.findByRole('dialog', { name: '칸 1의 분석 Context' });

    await user.keyboard('{Escape}');
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: '칸 1의 분석 Context' })).toBeNull(); });
    await settle();

    expect(document.activeElement === opener).toBe(true);
  });

  it('moves focus to the context editor on Edit in bar click without returning to the trigger', async () => {
    const user = userEvent.setup();
    const onEditContext = vi.fn(() => {
      screen.getByRole('textbox', { name: 'outside input' }).focus();
    });
    mountHeader(onEditContext);

    const opener = screen.getByRole('button', { name: '칸 1의 같은 조건 1개' });
    await user.click(opener);
    const dialog = await screen.findByRole('dialog', { name: '칸 1의 분석 Context' });

    await user.click(screen.getByRole('button', { name: 'Context 바에서 편집' }));
    await waitFor(() => { expect(screen.queryByRole('dialog', { name: '칸 1의 분석 Context' })).toBeNull(); });
    await settle();

    expect(onEditContext).toHaveBeenCalledTimes(1);
    expect(document.activeElement === screen.getByRole('textbox', { name: 'outside input' })).toBe(true);
    expect(dialog).not.toBeInTheDocument();
  });
});
