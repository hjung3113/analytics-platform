import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { ToolbarSearchSizeProvider } from '../../toolbar/ToolbarSearchSizeProvider';
import { SearchInput } from '../SearchInput';
afterEach(cleanup);
it('renders toolbar search with an explicit name and one clear control', () => {
  const change = vi.fn();
  render(<SearchInput size="toolbar" aria-label="Find nodes" clearLabel="Clear search" placeholder="Search" value="needle" onValueChange={change} />);
  const input = screen.getByRole('searchbox', { name: 'Find nodes' });
  expect(input.className).toContain('h-8');
  expect(input.className).toContain('[&::-webkit-search-cancel-button]:appearance-none');
  fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
  expect(change).toHaveBeenCalledWith('');
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(change).toHaveBeenCalledTimes(2);
});

it('keeps the default tab order and native clear behavior when toolbar size is inherited', async () => {
  const user = userEvent.setup();
  const onCommit = vi.fn();
  function Search() {
    const [value, setValue] = useState('draft');
    return <SearchInput aria-label="Find nodes" value={value} onValueChange={setValue} onCommit={onCommit} />;
  }
  render(
    <ToolbarSearchSizeProvider>
      <Search />
      <button type="button">Next action</button>
    </ToolbarSearchSizeProvider>,
  );
  const input = screen.getByRole('searchbox', { name: 'Find nodes' });
  expect(input).toHaveAttribute('data-size', 'toolbar');

  await user.tab();
  expect(input).toHaveFocus();
  await user.tab();
  expect(screen.getByRole('button', { name: 'Next action' })).toHaveFocus();
  expect(onCommit).toHaveBeenCalledTimes(1);

  await user.tab({ shift: true });
  expect(input).toHaveFocus();
  expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
  expect(input.className).not.toContain('[&::-webkit-search-cancel-button]:appearance-none');
  // JSDOM does not render the native cancel control. Replay its input event.
  fireEvent.input(input, { target: { value: '' } });
  expect(input).toHaveValue('');
  expect(input).toHaveFocus();
  expect(onCommit).toHaveBeenCalledTimes(1);
});

it('takes an optional input ref and a key handler that runs first; preventDefault skips the built-in Escape clear', () => {
  const change = vi.fn();
  const ref = { current: null as HTMLInputElement | null };
  const keys = vi.fn((event: { key: string; preventDefault(): void }) => { if (event.key === 'Escape') event.preventDefault(); });
  render(<SearchInput size="toolbar" aria-label="Find nodes" value="needle" onValueChange={change} inputRef={ref} onKeyDown={keys} />);
  const input = screen.getByRole('searchbox', { name: 'Find nodes' });
  expect(ref.current).toBe(input);
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(keys).toHaveBeenCalledTimes(1);
  expect(change).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  expect(keys).toHaveBeenCalledTimes(2);
});
