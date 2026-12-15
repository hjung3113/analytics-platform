import { act, fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { MultiCombobox, type MultiComboboxProps } from '../multi-combobox.js';

const options = [
  { value: 'a', label: 'Alpha', description: 'First item' },
  { value: 'b', label: 'Beta', disabled: true },
  { value: 'c', label: 'Gamma' },
];
const text = {
  label: 'Items', listboxLabel: 'Available items', emptyText: 'No matches',
  selectedSummaryLabel: (n: number) => `Selected items ${n}`,
  moreLabel: 'Load more', clearAllLabel: 'Clear all',
  removeLabel: (label: string) => `Remove ${label}`,
  loadingText: 'Loading items', retryLabel: 'Retry',
};
function Harness({ maxSelected, maxSelectedText, ...props }: Partial<MultiComboboxProps> = {}) {
  const [values, setValues] = useState<readonly string[]>([]);
  const common = { ...text, options, values, onValuesChange: setValues, ...props, label: props.label ?? text.label };
  return maxSelected === undefined
    ? <MultiCombobox {...common} />
    : <MultiCombobox {...common} maxSelected={maxSelected} maxSelectedText={maxSelectedText ?? 'Selection limit'} />;
}
function open() {
  fireEvent.click(screen.getByRole('button', { name: 'Items' }));
  return screen.getByRole('combobox');
}

it.each([
  { key: 'ArrowUp', state: 'below cap', name: 'Gamma', values: [] },
  { key: 'ArrowDown', state: 'below cap', name: /Alpha/, values: [] },
  { key: 'ArrowUp', state: 'at cap', name: /Alpha/, values: ['a'] },
  { key: 'ArrowDown', state: 'at cap', name: 'Gamma', values: ['c'] },
])('MultiCombobox closed arrow starts at eligible edge ($key, $state)', ({ key, name, values }) => {
  const change = vi.fn();
  render(<Harness values={values} maxSelected={1} onValuesChange={change} options={[
    { value: 'start', label: 'Disabled start', disabled: true },
    ...options,
    { value: 'end', label: 'Disabled end', disabled: true },
  ]} />);

  fireEvent.keyDown(screen.getByRole('button', { name: 'Items' }), { key });
  const input = screen.getByRole('combobox');
  expect(input).toHaveFocus();
  expect.soft(input).toHaveAttribute('aria-activedescendant', screen.getByRole('option', { name }).id);
  expect(change).not.toHaveBeenCalled();
});

it('MultiCombobox cap marks and skips additions and allows removal', () => {
  render(<Harness maxSelected={1} maxSelectedText="Choose at most one" />);
  const input = open();
  const alpha = screen.getByRole('option', { name: /Alpha/ });
  const beta = screen.getByRole('option', { name: 'Beta' });
  const gamma = screen.getByRole('option', { name: 'Gamma' });
  fireEvent.click(alpha);

  expect(screen.getByRole('note')).toBeVisible();
  expect.soft(input).toHaveAccessibleDescription('Choose at most one');
  expect.soft(gamma).toHaveAccessibleDescription('Choose at most one');
  expect.soft(gamma).toHaveAttribute('aria-disabled', 'true');
  expect(beta).toHaveAttribute('aria-disabled', 'true');
  expect(beta).not.toHaveAccessibleDescription();
  expect(alpha).not.toHaveAttribute('aria-disabled', 'true');

  fireEvent.mouseEnter(alpha);
  fireEvent.mouseEnter(gamma);
  expect.soft(input).toHaveAttribute('aria-activedescendant', alpha.id);
  fireEvent.click(gamma);
  expect(gamma).toHaveAttribute('aria-selected', 'false');
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  expect.soft(input).toHaveAttribute('aria-activedescendant', alpha.id);
  fireEvent.keyDown(input, { key: 'ArrowUp' });
  expect.soft(input).toHaveAttribute('aria-activedescendant', alpha.id);
  fireEvent.keyDown(input, { key: 'End' });
  expect.soft(input).toHaveAttribute('aria-activedescendant', alpha.id);
  fireEvent.keyDown(input, { key: 'Home' });
  expect(input).toHaveAttribute('aria-activedescendant', alpha.id);
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(alpha).toHaveAttribute('aria-selected', 'false');
  expect(input).toHaveFocus();
});

it('MultiCombobox cap restores eligibility after deselection', () => {
  render(<Harness maxSelected={1} />);
  const input = open();
  const alpha = screen.getByRole('option', { name: /Alpha/ });
  const beta = screen.getByRole('option', { name: 'Beta' });
  const gamma = screen.getByRole('option', { name: 'Gamma' });
  fireEvent.mouseEnter(gamma);
  expect(input).toHaveAttribute('aria-activedescendant', gamma.id);
  fireEvent.click(alpha);
  expect.soft(input).not.toHaveAttribute('aria-activedescendant');
  expect.soft(gamma).toHaveAttribute('aria-disabled', 'true');
  fireEvent.click(alpha);
  expect(screen.queryByRole('note')).not.toBeInTheDocument();
  expect(input).not.toHaveAccessibleDescription();
  expect.soft(input).not.toHaveAttribute('aria-activedescendant');
  expect(gamma).not.toHaveAttribute('aria-disabled', 'true');
  expect(gamma).not.toHaveAccessibleDescription();
  expect(beta).toHaveAttribute('aria-disabled', 'true');

  fireEvent.mouseEnter(gamma);
  expect(input).toHaveAttribute('aria-activedescendant', gamma.id);
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(gamma).toHaveAttribute('aria-selected', 'true');
  expect.soft(alpha).toHaveAttribute('aria-disabled', 'true');
  expect(gamma).not.toHaveAttribute('aria-disabled', 'true');
  expect(screen.getByRole('note')).toHaveTextContent('Selection limit');
});

it.each(['ArrowUp', 'ArrowDown'])('MultiCombobox cap zero case (%s)', key => {
  const change = vi.fn();
  const { rerender } = render(<Harness maxSelected={0} onValuesChange={change} />);
  fireEvent.keyDown(screen.getByRole('button', { name: 'Items' }), { key });
  const input = screen.getByRole('combobox');
  expect(input).toHaveFocus();
  expect.soft(input).not.toHaveAttribute('aria-activedescendant');
  const alpha = screen.getByRole('option', { name: /Alpha/ });
  const beta = screen.getByRole('option', { name: 'Beta' });
  expect.soft(alpha).toHaveAttribute('aria-disabled', 'true');
  expect.soft(alpha).toHaveAccessibleDescription('Selection limit');
  expect(beta).toHaveAttribute('aria-disabled', 'true');
  expect(beta).not.toHaveAccessibleDescription();
  fireEvent.keyDown(input, { key: 'Home' });
  expect.soft(input).not.toHaveAttribute('aria-activedescendant');
  fireEvent.click(alpha);
  expect(change).not.toHaveBeenCalled();

  rerender(<Harness maxSelected={0} values={['a', 'b']} onValuesChange={change} />);
  expect(alpha).not.toHaveAttribute('aria-disabled', 'true');
  expect(beta).toHaveAttribute('aria-disabled', 'true');
  fireEvent.click(beta);
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(alpha);
  expect(change).toHaveBeenCalledExactlyOnceWith(['b']);
});

describe('MultiCombobox', () => {
  it('focuses the inset search field whose corners match the results', () => {
    render(<Harness />);
    const search = open();

    expect(search).toHaveFocus();
    expect(search).toHaveClass('popup-search-field', 'rounded-md');
    expect(search.parentElement).toHaveClass('popup-search-inset', 'overflow-hidden');
    expect(screen.getByRole('listbox')).toHaveClass('popup-search-inset', 'overflow-y-auto');
    expect(screen.getAllByRole('option')[0]).toHaveClass('rounded-md');
  });

  it('highlights the active option by background and forced-colors outline only while keeping the selected check', () => {
    render(<Harness values={['c']} onValuesChange={vi.fn()} />);
    const search = open();

    fireEvent.keyDown(search, { key: 'ArrowDown' });

    const options = screen.getAllByRole('option');
    expect(search).toHaveFocus();
    expect(options[0]).toHaveClass('popup-search-option-active', 'forced-active-outline');
    expect(options[0]).not.toHaveClass('ring-2');
    expect(options[0]).not.toHaveClass('ring-focus-ring');
    expect(options[2]).toHaveAttribute('aria-selected', 'true');
    expect(options[2]!.querySelector('svg')).toHaveClass('opacity-100');
  });

  it('keeps in-field clearing opt-in and returns focus to the trigger (#1995)', () => {
    const onClear = vi.fn();
    const props = { ...text, options, values: ['a'], onValuesChange: vi.fn() };
    const { rerender } = render(<MultiCombobox {...props} />);
    expect(screen.queryByRole('button', { name: 'Reset items' })).toBeNull();
    rerender(<MultiCombobox {...props} clearAction={{ label: 'Reset items', onClear }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Reset items' }));
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(props.onValuesChange).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Items' })).toHaveFocus();
    expect(screen.queryByRole('dialog')).toBeNull();
    rerender(<MultiCombobox {...props} disabled clearAction={{ label: 'Reset items', onClear }} />);
    expect(screen.getByRole('button', { name: 'Reset items' })).toBeDisabled();
  });

  it('keeps the 40px default and gives the opt-in compact density the 32px toolbar height (#1939)', () => {
    const { rerender } = render(<Harness />);
    const field = () => screen.getByRole('button', { name: 'Items' }).closest('div[class*="min-h-"]')!;
    expect(field().className).toContain('min-h-10');
    expect(field().className).not.toContain('min-h-8');
    rerender(<Harness density="compact" />);
    expect(field().className).toContain('min-h-8');
  });

  it('shrinks the selected chips and the +N button in compact density so a one-line selection stays 32px (#1939)', () => {
    const chips = (density?: 'compact') => {
      render(<Harness density={density} maxVisibleChips={1} />);
      open();
      fireEvent.click(screen.getByRole('option', { name: /Alpha/ }));
      fireEvent.click(screen.getByRole('option', { name: /Gamma/ }));
      fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Escape' });
      return [screen.getByRole('button', { name: 'Remove Alpha' }), screen.getByRole('button', { name: 'Selected items 2' })];
    };
    for (const button of chips('compact')) { expect(button.className).toContain('h-5'); expect(button.className).not.toContain('h-8'); }
  });
  it.each(['label', 'aria-labelledby'] as const)('names the dialog with %s and keeps both opening controls aligned across views', naming => {
    const accessibleName = naming === 'label' ? 'Items' : 'External items';
    const namingProps = naming === 'label' ? { label: 'Items' } : { 'aria-labelledby': 'external-items' };
    render(<><span id="external-items">External items</span>
      <MultiCombobox {...text} {...namingProps} options={options} values={['a', 'b', 'c']} onValuesChange={vi.fn()} /></>);
    const trigger = screen.getByRole('button', { name: accessibleName });
    const summaryTrigger = screen.getByRole('button', { name: 'Selected items 3' });
    fireEvent.click(summaryTrigger);
    const dialog = screen.getByRole('dialog', { name: accessibleName });
    expect(dialog.id).not.toBe('');
    for (const button of [trigger, summaryTrigger]) {
      expect(button).toHaveAttribute('aria-haspopup', 'dialog');
      expect(button).toHaveAttribute('aria-controls', dialog.id);
    }
    expect(within(dialog).getByRole('region', { name: 'Selected items 3' })).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Available items' }));
    expect(screen.getByRole('dialog', { name: accessibleName })).toBe(dialog);
    for (const button of [trigger, summaryTrigger]) {
      expect(button).toHaveAttribute('aria-controls', dialog.id);
      expect(button).toHaveAttribute('aria-expanded', 'true');
    }
    const input = within(dialog).getByRole('combobox', { name: accessibleName });
    expect(input).toHaveAttribute('aria-controls', within(dialog).getByRole('listbox').id);
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input).toHaveAttribute('aria-activedescendant', within(dialog).getByRole('option', { name: /Alpha/ }).id);
  });

  it('keeps focus on the next control after outside dismissal and restores the trigger on Escape', async () => {
    render(<><Harness /><input aria-label="Next field" /></>);
    open();
    const next = screen.getByRole('textbox', { name: 'Next field' });
    act(() => next.focus());
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    // FocusScope schedules close autofocus after unmount.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
    expect(next).toHaveFocus();
    const input = open();
    fireEvent.keyDown(input, { key: 'Escape' });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Items' })).toHaveFocus());
  });

  it('avoids linear selection scans when rendering and navigating a large selected page', () => {
    const page = Array.from({ length: 128 }, (_, index) => ({ value: `item-${index}`, label: `Item ${index}` }));
    const values = page.map(option => option.value);
    const includes = vi.spyOn(values, 'includes');
    try {
      render(<MultiCombobox {...text} options={page} values={values} onValuesChange={vi.fn()} />);
      const input = open();
      fireEvent.keyDown(input, { key: 'ArrowDown' });
      expect(screen.getAllByRole('option', { selected: true })).toHaveLength(128);
      expect(includes).not.toHaveBeenCalled();
    } finally {
      includes.mockRestore();
    }
  });

  it('adds and removes controlled values without closing the popover', () => {
    render(<Harness />);
    const input = open();
    fireEvent.click(screen.getByRole('option', { name: /Alpha/ }));
    expect(screen.getByRole('option', { name: /Alpha/ })).toHaveAttribute('aria-selected', 'true');
    expect(input).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Alpha' }));
    expect(screen.getByRole('option', { name: /Alpha/ })).toHaveAttribute('aria-selected', 'false');
  });
  it('keeps off-page selections and shows every selected value independently of search', () => {
    const change = vi.fn();
    const props = { ...text, values: ['a', 'c', 'z'], onValuesChange: change, getLabel: (value: string) => value === 'z' ? 'Zeta' : 'Alpha saved' };
    const { rerender } = render(<MultiCombobox {...props} options={options} />);
    rerender(<MultiCombobox {...props} options={[options[2]!]} search="unmatched" />);
    expect(change).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Remove Alpha saved' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Selected items 3' }));
    const summary = screen.getByRole('region', { name: 'Selected items 3' });
    expect(within(summary).getByText('Zeta')).toBeInTheDocument();
    expect(within(summary).getByText('Gamma')).toBeInTheDocument();
    fireEvent.click(within(summary).getByRole('button', { name: 'Remove Zeta' }));
    expect(change).toHaveBeenLastCalledWith(['a', 'c']);
    fireEvent.click(within(summary).getByRole('button', { name: 'Clear all' }));
    expect(change).toHaveBeenLastCalledWith([]);
    fireEvent.click(screen.getByRole('button', { name: 'Available items' }));
    expect(screen.getByRole('option', { name: 'Gamma' })).toBeInTheDocument();
  });
  it('moves and scrolls active options, toggles with Enter/Space, removes with Backspace and returns focus on Escape', async () => {
    const scroll = vi.fn();
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scroll;
    try {
      render(<Harness />);
      const trigger = screen.getByRole('button', { name: 'Items' });
      fireEvent.keyDown(trigger, { key: 'ArrowDown' });
      const input = screen.getByRole('combobox');
      const alpha = screen.getByRole('option', { name: /Alpha/ });
      const gamma = screen.getByRole('option', { name: 'Gamma' });
      expect(input).toHaveAttribute('aria-activedescendant', alpha.id);
      expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });
      fireEvent.keyDown(input, { key: 'ArrowDown' });
      expect(input).toHaveAttribute('aria-activedescendant', gamma.id);
      expect(gamma).toHaveAttribute('aria-selected', 'false');
      expect(scroll.mock.instances.at(-1)).toBe(gamma);
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(gamma).toHaveAttribute('aria-selected', 'true');
      expect(input).toHaveFocus();
      fireEvent.keyDown(input, { key: ' ' });
      expect(gamma).toHaveAttribute('aria-selected', 'false');
      fireEvent.keyDown(input, { key: 'Home' });
      expect(input).toHaveAttribute('aria-activedescendant', alpha.id);
      fireEvent.keyDown(input, { key: 'End' });
      expect(input).toHaveAttribute('aria-activedescendant', gamma.id);
      fireEvent.keyDown(input, { key: 'ArrowUp' });
      expect(input).toHaveAttribute('aria-activedescendant', alpha.id);
      fireEvent.keyDown(input, { key: 'Enter' });
      fireEvent.keyDown(input, { key: 'Backspace' });
      expect(alpha).toHaveAttribute('aria-selected', 'false');
      fireEvent.keyDown(input, { key: 'Escape' });
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
      await waitFor(() => expect(trigger).toHaveFocus());
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
    }
  });

  it('keeps search focus while requesting and appending another page', () => {
    const load = vi.fn();
    const props = { ...text, options: [options[0]!], values: ['a'], onValuesChange: vi.fn(), hasMore: true, onLoadMore: load };
    const { rerender } = render(<MultiCombobox {...props} />);
    const input = open();
    const more = screen.getByRole('button', { name: 'Load more' });
    more.focus();
    fireEvent.click(more);
    expect(load).toHaveBeenCalledTimes(1);
    expect(input).toHaveFocus();
    rerender(<MultiCombobox {...props} loading />);
    expect(screen.getByRole('button', { name: 'Load more' })).toBeDisabled();
    expect(input).toHaveFocus();
    rerender(<MultiCombobox {...props} options={options} hasMore={false} />);
    expect(screen.getAllByRole('option')).toHaveLength(3);
    expect(screen.getByRole('option', { name: /Alpha/ })).toHaveAttribute('aria-selected', 'true');
    expect(input).toHaveFocus();
  });

  it.each(['loading', 'error', 'empty'] as const)('shows the caller-supplied %s state', state => {
    const retry = vi.fn();
    render(<Harness options={[]} loading={state === 'loading'} error={state === 'error' ? 'Could not load' : undefined} onRetry={retry} />);
    open();
    if (state === 'loading') {
      expect(screen.getByRole('status')).toHaveTextContent('Loading items');
      expect(screen.getByRole('listbox')).toHaveAttribute('aria-busy', 'true');
    } else if (state === 'error') {
      expect(screen.getByRole('alert')).toHaveTextContent('Could not load');
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(retry).toHaveBeenCalledTimes(1);
    } else expect(screen.getByText('No matches')).toBeInTheDocument();
    if (state !== 'empty') expect(screen.queryByText('No matches')).not.toBeInTheDocument();
  });

  it('locally filters by label and preserves selection on a nonempty-search Backspace', () => {
    render(<Harness values={['a']} onValuesChange={vi.fn()} />);
    const input = open();
    fireEvent.change(input, { target: { value: 'gAm' } });
    expect(screen.getAllByRole('option')).toHaveLength(1);
    expect(screen.getByRole('option', { name: 'Gamma' })).toBeInTheDocument();
    fireEvent.keyDown(input, { key: 'Backspace' });
    expect(screen.getByRole('button', { name: 'Remove Alpha' })).toBeInTheDocument();
    fireEvent.change(input, { target: { value: 'missing' } });
    expect(screen.getByText('No matches')).toBeInTheDocument();
  });

  it('reports controlled search without applying a second local filter', () => {
    const changeSearch = vi.fn();
    const { rerender } = render(<Harness search="not a label" onSearchChange={changeSearch} />);
    const input = open();
    expect(screen.getAllByRole('option')).toHaveLength(3);
    fireEvent.change(input, { target: { value: 'next' } });
    expect(changeSearch).toHaveBeenLastCalledWith('next');
    expect(input).toHaveValue('not a label');
    rerender(<Harness search="next" onSearchChange={changeSearch} options={[options[2]!]} />);
    expect(input).toHaveValue('next');
    expect(screen.getAllByRole('option')).toHaveLength(1);
  });

  it('exposes caller labels, error wiring and multiselection semantics', () => {
    render(<><span id="items-label">External label</span><p id="items-help">Help</p>
      <Harness label={undefined} aria-labelledby="items-label" aria-invalid="true" aria-describedby="items-help" /></>);
    const trigger = screen.getByRole('button', { name: 'External label' });
    expect(trigger).toHaveAttribute('aria-invalid', 'true');
    expect(trigger).toHaveAttribute('aria-describedby', 'items-help');
    fireEvent.click(trigger);
    const input = screen.getByRole('combobox', { name: 'External label' });
    expect(input).toHaveAttribute('aria-expanded', 'true');
    expect(input).toHaveAttribute('aria-controls', screen.getByRole('listbox').id);
    expect(screen.getByRole('listbox', { name: 'Available items' })).toHaveAttribute('aria-multiselectable', 'true');
    expect(screen.getByRole('option', { name: 'Beta' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('blocks disabled interaction and explains the selection limit while allowing removal', () => {
    const change = vi.fn();
    const { rerender } = render(<Harness disabled onValuesChange={change} />);
    expect(screen.getByRole('button', { name: 'Items' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Items' }));
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    rerender(<Harness values={['a']} maxSelected={1} maxSelectedText="Choose at most one" onValuesChange={change} />);
    open();
    expect(screen.getByRole('note')).toHaveTextContent('Choose at most one');
    fireEvent.click(screen.getByRole('option', { name: 'Gamma' }));
    fireEvent.click(screen.getByRole('option', { name: 'Beta' }));
    expect(change).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('option', { name: /Alpha/ }));
    expect(change).toHaveBeenCalledWith([]);
  });

});

// #2215: Safari sends the confirming Enter after compositionend with isComposing already false; it does not toggle.
it('does not toggle on the Enter Safari sends right after compositionend (#2215)', () => {
  render(<Harness />);
  fireEvent.keyDown(screen.getByRole('button', { name: 'Items' }), { key: 'ArrowDown' });
  const input = screen.getByRole('combobox');
  const alpha = screen.getByRole('option', { name: /Alpha/ });
  fireEvent.compositionStart(input);
  fireEvent.compositionEnd(input);
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(alpha).toHaveAttribute('aria-selected', 'false');
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(alpha).toHaveAttribute('aria-selected', 'true');
});
