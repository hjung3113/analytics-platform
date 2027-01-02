import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ColorPalette } from '../ColorPalette';
import type { HexColor } from '../ColorField';

const palette = Array.from({ length: 24 }, (_, i) => ({
  id: String(i), name: `Preset ${i}`, color: 'currentColor', used: i === 0,
}));

function openPalette(ownColors: HexColor[] = []) {
  const onOwnRemove = vi.fn();
  const onOwnPick = vi.fn();
  render(<ColorPalette trigger={<button type="button">Colours</button>} palette={palette}
    ownColors={ownColors} value="0" seed="#ffffff" labels={{
      popover: 'Pick colour', grid: 'Presets', add: 'Add', pick: 'Native', hex: 'Hex', apply: 'Apply',
      remove: color => `Remove ${color}`,
    }}
    onPick={vi.fn()} onOwnPick={onOwnPick} onOwnRemove={onOwnRemove} onPreview={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Colours' }));
  return { onOwnPick, onOwnRemove };
}

it.each([0, 9])('places Add immediately after %i personal colours in the same columns as presets', count => {
  const colors = Array.from({ length: count }, (_, i): HexColor => `#00000${i}`);
  openPalette(colors);
  const presetGrid = screen.getByRole('radio', { name: 'Preset 0' }).parentElement?.parentElement;
  const addCell = screen.getByRole('button', { name: 'Add' }).parentElement;
  const ownGrid = addCell?.parentElement;
  expect(Boolean(ownGrid?.classList.contains('grid-cols-8') && presetGrid?.classList.contains('grid-cols-8'))).toBe(true);
  expect(Array.from(ownGrid?.children ?? [])).toHaveLength(count + 1);
  expect(ownGrid?.lastElementChild === addCell).toBe(true);
  expect(Array.from(ownGrid?.querySelectorAll('[role=radio]') ?? []).map(radio => radio.getAttribute('aria-label'))).toEqual(colors);
});

it.each(['Delete', 'Backspace'])('offers corner removal and removes the focused personal colour with %s', key => {
  const { onOwnRemove } = openPalette(['#345678']);
  const swatch = screen.getByRole('radio', { name: '#345678' });
  const remove = within(swatch.parentElement!).getByRole('button', { name: 'Remove #345678' });
  expect(remove).toHaveClass('absolute', 'size-4', 'opacity-0', 'group-hover:opacity-100', 'group-focus-within:opacity-100');
  fireEvent.keyDown(swatch, { key });
  expect(onOwnRemove).toHaveBeenCalledExactlyOnceWith('#345678');
  expect(document.activeElement === screen.getByRole('button', { name: 'Add' })).toBe(true);
});

it('reserves a separate row with a gap for the used marker below the selected swatch', () => {
  openPalette();
  const selected = screen.getByRole('radio', { checked: true });
  const dot = selected.parentElement?.querySelector('[data-used-dot]');
  expect(dot?.previousElementSibling === selected).toBe(true);
  expect(dot).toHaveClass('mt-1.5');
  expect(selected).toHaveClass('aria-checked:ring-2');
});

it('only enables Apply for a valid change from the current colour', () => {
  const { onOwnPick } = openPalette();
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  const hex = screen.getByRole('textbox', { name: 'Hex' });
  const apply = screen.getByRole('button', { name: 'Apply' });
  expect(hex).toHaveValue('#ffffff');
  expect(apply).toBeDisabled();
  fireEvent.change(hex, { target: { value: 'invalid' } });
  expect(apply).toBeDisabled();
  fireEvent.change(hex, { target: { value: 'FFFFFF' } });
  expect(apply).toBeDisabled();
  fireEvent.change(hex, { target: { value: 'ABCDEF' } });
  expect(apply).toBeEnabled();
  fireEvent.click(apply);
  expect(onOwnPick).toHaveBeenCalledExactlyOnceWith('#abcdef');
});
