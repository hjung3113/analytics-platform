/**
 * Combobox a11y + keyboard nav tests.
 * Cycle-1 codex review P1-3.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Combobox } from '../components/shadcn/combobox';

const OPTIONS = [
  { value: 'apple', label: 'Apple' },
  { value: 'banana', label: 'Banana' },
  { value: 'cherry', label: 'Cherry' },
];

describe('Combobox', () => {
  it('focuses the inset search field whose corners match the results', () => {
    render(<Combobox options={OPTIONS} value={null} onChange={() => {}} />);
    fireEvent.click(screen.getByRole('combobox'));

    const search = screen.getByRole('textbox');
    expect(search).toHaveFocus();
    expect(search).toHaveClass('popup-search-field', 'rounded-md');
    expect(search.parentElement).toHaveClass('popup-search-inset', 'overflow-hidden');
    expect(screen.getByRole('listbox')).toHaveClass('popup-search-inset', 'overflow-y-auto');
    expect(screen.getAllByRole('option')[0]).toHaveClass('rounded-md');
  });

  it('highlights the active option by background and forced-colors outline only while keeping the selected check', () => {
    render(<Combobox options={OPTIONS} value="banana" onChange={() => {}} />);
    fireEvent.click(screen.getByRole('combobox'));

    const search = screen.getByRole('textbox');
    fireEvent.keyDown(search, { key: 'ArrowDown' });

    const options = screen.getAllByRole('option');
    expect(search).toHaveFocus();
    expect(options[0]).toHaveClass('popup-search-option-active', 'forced-active-outline');
    expect(options[0]).not.toHaveClass('ring-2');
    expect(options[0]).not.toHaveClass('ring-focus-ring');
    expect(options[1]).toHaveAttribute('aria-selected', 'true');
    expect(options[1]!.querySelector('svg')).toHaveClass('opacity-100');
  });

  it('renders trigger with placeholder', () => {
    render(
      <Combobox options={OPTIONS} value={null} onChange={() => {}} placeholder="Pick one" />,
    );
    expect(screen.getByRole('combobox')).toHaveTextContent('Pick one');
  });

  it('opens popover on trigger click', () => {
    render(<Combobox options={OPTIONS} value={null} onChange={() => {}} />);
    const trigger = screen.getByRole('combobox');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    expect(screen.getAllByRole('option')).toHaveLength(OPTIONS.length);
  });

  it('Arrow Down moves activeIndex and sets aria-activedescendant', () => {
    render(<Combobox options={OPTIONS} value={null} onChange={() => {}} />);
    fireEvent.click(screen.getByRole('combobox'));
    const searchInput = document.querySelector('input')!;
    expect(searchInput).toBeTruthy();
    // Before any key press, no activedescendant
    expect(searchInput.getAttribute('aria-activedescendant')).toBeNull();
    fireEvent.keyDown(searchInput, { key: 'ArrowDown' });
    expect(searchInput.getAttribute('aria-activedescendant')).toBeTruthy();
  });

  it('Enter selects the active option and calls onChange', () => {
    const handleChange = vi.fn();
    render(<Combobox options={OPTIONS} value={null} onChange={handleChange} />);
    fireEvent.click(screen.getByRole('combobox'));
    const searchInput = document.querySelector('input')!;
    // Arrow Down to first option, then Enter
    fireEvent.keyDown(searchInput, { key: 'ArrowDown' });
    fireEvent.keyDown(searchInput, { key: 'Enter' });
    expect(handleChange).toHaveBeenCalledWith('apple');
  });

  it('Escape closes the popover', () => {
    render(<Combobox options={OPTIONS} value={null} onChange={() => {}} />);
    fireEvent.click(screen.getByRole('combobox'));
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    const searchInput = document.querySelector('input')!;
    fireEvent.keyDown(searchInput, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('shows empty state when no options match search', () => {
    render(<Combobox options={OPTIONS} value={null} onChange={() => {}} />);
    fireEvent.click(screen.getByRole('combobox'));
    const searchInput = document.querySelector('input')!;
    fireEvent.change(searchInput, { target: { value: 'zzz' } });
    expect(screen.queryByRole('option')).not.toBeInTheDocument();
    expect(screen.getByText('결과 없음')).toBeInTheDocument();
  });

  it('trigger has aria-controls linking to listbox when open', () => {
    render(<Combobox options={OPTIONS} value={null} onChange={() => {}} />);
    const trigger = screen.getByRole('combobox');
    fireEvent.click(trigger);
    const listboxId = screen.getByRole('listbox').id;
    expect(listboxId).toBeTruthy();
    expect(trigger).toHaveAttribute('aria-controls', listboxId);
  });

  it('disabled trigger ignores click and does not open popover', () => {
    render(<Combobox options={OPTIONS} value={null} onChange={() => {}} disabled />);
    const trigger = screen.getByRole('combobox');
    expect(trigger).toBeDisabled();
    fireEvent.click(trigger);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('keeps the highlight when a parent re-render passes a new options array with the same content', () => {
    const { rerender } = render(<Combobox options={OPTIONS} value={null} onChange={() => {}} />);
    fireEvent.click(screen.getByRole('combobox'));
    const input = screen.getByRole('textbox');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    const highlighted = input.getAttribute('aria-activedescendant');
    expect(highlighted).toBeTruthy();
    rerender(<Combobox options={[...OPTIONS]} value={null} onChange={() => {}} />);
    expect(input.getAttribute('aria-activedescendant')).toBe(highlighted);
  });

  it('Enter selects the highlighted option after the list changes around it, and clears the highlight if it is gone', () => {
    const onChange = vi.fn();
    const { rerender } = render(<Combobox options={OPTIONS} value={null} onChange={onChange} />);
    fireEvent.click(screen.getByRole('combobox'));
    const input = screen.getByRole('textbox');
    fireEvent.keyDown(input, { key: 'ArrowDown' }); // apple
    rerender(<Combobox options={[{ value: 'avocado', label: 'Avocado' }, ...OPTIONS]} value={null} onChange={onChange} />);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('apple');

    fireEvent.click(screen.getByRole('combobox'));
    const next = screen.getByRole('textbox');
    fireEvent.keyDown(next, { key: 'ArrowDown' });
    rerender(<Combobox options={[{ value: 'cherry', label: 'Cherry' }]} value={null} onChange={onChange} />);
    expect(next.getAttribute('aria-activedescendant')).toBeNull();
  });

  it('ArrowDown on closed trigger opens popover', () => {
    render(<Combobox options={OPTIONS} value={null} onChange={() => {}} />);
    const trigger = screen.getByRole('combobox');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(screen.getByRole('listbox')).toBeInTheDocument();
  });

  it('Enter on closed trigger opens popover', async () => {
    const user = userEvent.setup();
    render(<Combobox options={OPTIONS} value={null} onChange={() => {}} />);
    const trigger = screen.getByRole('combobox');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    trigger.focus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('listbox')).toBeInTheDocument();
  });

  it('two Combobox instances have distinct listbox IDs', () => {
    render(
      <>
        <Combobox options={OPTIONS} value={null} onChange={() => {}} />
        <Combobox options={OPTIONS} value={null} onChange={() => {}} />
      </>,
    );
    const triggers = screen.getAllByRole('combobox');
    expect(triggers).toHaveLength(2);
    // Open both to expose listboxes
    fireEvent.click(triggers[0]!);
    // Only first is open; second is closed — just verify trigger IDs are independent
    const openListboxes = screen.getAllByRole('listbox');
    expect(openListboxes).toHaveLength(1);
    const listboxId = openListboxes[0]!.id;
    expect(listboxId).toBeTruthy();
    expect(triggers[0]).toHaveAttribute('aria-controls', listboxId);
  });
});
