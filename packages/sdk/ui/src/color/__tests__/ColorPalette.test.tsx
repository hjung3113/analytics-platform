import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ColorPalette, type ColorPaletteEntry } from '../ColorPalette';

const palette = Array.from({ length: 24 }, (_, i) => ({
  id: String(i), name: `Preset ${i}`, color: 'currentColor', used: i === 0,
}));

const own = (...colors: string[]): ColorPaletteEntry[] => colors.map(color => ({ id: color, name: color, color }));

function openPalette(ownColors: readonly ColorPaletteEntry[] = []) {
  const onOwnRemove = vi.fn();
  const onOwnPick = vi.fn();
  const tree = (colors: readonly ColorPaletteEntry[], seed: `#${string}` = '#ffffff') => <ColorPalette trigger={<button type="button">Colours</button>} palette={palette}
    ownColors={colors} value="0" seed={seed} labels={{
      popover: 'Pick colour', grid: 'Presets', add: 'Add', pick: 'Native', hex: 'Hex', apply: 'Apply',
      remove: color => `Remove ${color}`,
    }}
    onPick={vi.fn()} onOwnPick={onOwnPick} onOwnRemove={onOwnRemove} onPreview={vi.fn()} />;
  const { rerender } = render(tree(ownColors));
  fireEvent.click(screen.getByRole('button', { name: 'Colours' }));
  return { onOwnPick, onOwnRemove, show: (...args: Parameters<typeof tree>) => rerender(tree(...args)) };
}

it.each([0, 9])('places Add immediately after %i personal colours in the same columns as presets', count => {
  const colors = Array.from({ length: count }, (_, i) => `#00000${i}`);
  openPalette(own(...colors));
  const presetGrid = screen.getByRole('radio', { name: 'Preset 0' }).parentElement?.parentElement;
  const addCell = screen.getByRole('button', { name: 'Add' }).parentElement;
  const ownGrid = addCell?.parentElement;
  expect(Boolean(ownGrid?.classList.contains('grid-cols-8') && presetGrid?.classList.contains('grid-cols-8'))).toBe(true);
  expect(Array.from(ownGrid?.children ?? [])).toHaveLength(count + 1);
  expect(ownGrid?.lastElementChild === addCell).toBe(true);
  expect(Array.from(ownGrid?.querySelectorAll('[role=radio]') ?? []).map(radio => radio.getAttribute('aria-label'))).toEqual(colors);
});

it.each(['Delete', 'Backspace'])('offers corner removal and removes the focused personal colour with %s', key => {
  const { onOwnRemove, show } = openPalette(own('#345678'));
  const swatch = screen.getByRole('radio', { name: '#345678' });
  const remove = within(swatch.parentElement!).getByRole('button', { name: 'Remove #345678' });
  expect(remove).toHaveClass('absolute', 'size-4', 'opacity-0', 'group-hover:opacity-100', 'group-focus-within:opacity-100');
  fireEvent.keyDown(swatch, { key });
  expect(onOwnRemove).toHaveBeenCalledExactlyOnceWith('#345678');
  show([]);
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

const named = (name: string) => screen.getByRole('radio', { name });
const hasFocus = (element: Element) => document.activeElement === element;

it.each([
  ['the next colour', ['#000001', '#000003'], '#000003'],
  ['the previous colour when no later one is left', ['#000001'], '#000001'],
])('moves focus to %s when the focused swatch leaves the list from outside', (_, left, next) => {
  const { show } = openPalette(own('#000001', '#000002', '#000003'));
  act(() => named('#000002').focus());
  show(own(...left));
  expect(hasFocus(named(next))).toBe(true);
  expect(named(next)).toHaveAttribute('tabindex', '0');
});

it('moves focus to Add when the last own swatch leaves the list from outside', () => {
  const { show } = openPalette(own('#000001'));
  act(() => named('#000001').focus());
  show([]);
  expect(hasFocus(screen.getByRole('button', { name: 'Add' }))).toBe(true);
});

it('leaves focus that had moved on from the removed swatch', () => {
  const { show } = openPalette(own('#000001', '#000002'));
  act(() => named('#000001').focus());
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  const hex = screen.getByRole('textbox', { name: 'Hex' });
  expect(hasFocus(hex)).toBe(true);
  show(own('#000002'));
  expect(hasFocus(hex)).toBe(true);
});

it('keeps a swatch and its focus when its removal is refused', () => {
  openPalette(own('#000001', '#000002'));
  fireEvent.click(screen.getByRole('button', { name: 'Remove #000001' }));
  expect(hasFocus(named('#000001'))).toBe(true);
});

it('leaves focus on a swatch that stays while another one leaves the list', () => {
  const { show } = openPalette(own('#000001', '#000002', '#000003'));
  act(() => named('#000002').focus());
  show(own('#000001', '#000002'));
  expect(hasFocus(named('#000002'))).toBe(true);
});

it('says and marks that another owner uses an own colour', () => {
  openPalette([{ id: '#000001', name: '#000001 in use', color: '#000001', used: true }]);
  expect(named('#000001 in use').parentElement?.querySelector('[data-used-dot]') !== null).toBe(true);
  expect(screen.getByRole('button', { name: 'Remove #000001' })).toBeInTheDocument();
});

it('marks the field untouched until its first edit, also when the opening code is typed back', () => {
  const { show } = openPalette();
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  const hex = screen.getByRole('textbox', { name: 'Hex' });
  const untouched = () => hex.closest('[data-untouched]')?.getAttribute('data-untouched');
  expect(untouched()).toBe('true');
  show([], '#123456');
  expect(hex).toHaveValue('#123456');
  expect(untouched()).toBe('true');
  fireEvent.change(hex, { target: { value: '#12345' } });
  expect(untouched()).toBe('false');
  fireEvent.change(hex, { target: { value: '#123456' } });
  expect(untouched()).toBe('false');
});
