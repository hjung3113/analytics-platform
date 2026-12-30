import { useCallback, useRef } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { useFocusHome, useRowRemoval } from '../index';

afterEach(cleanup);

type Row = { id: string; busy?: boolean };
const [a, b, c] = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
const busy = (row: Row): Row => ({ ...row, busy: true });

/** A list inside a focus home, which `confirms` also makes the confirmation of that row. */
function List({ rows, confirms }: { rows: readonly Row[]; confirms?: string | undefined }) {
  const { ref: home, ...props } = useFocusHome<HTMLDivElement>();
  const removal = useRowRemoval();
  const ref = useCallback((node: HTMLDivElement | null) => {
    home.current = node;
    return confirms ? removal.confirmation(confirms)(node) : undefined;
  }, [home, removal, confirms]);
  return <div {...props} ref={ref} data-testid="home">
    {rows.map(row => <button type="button" key={row.id} disabled={row.busy} ref={removal.control(row.id)}>{row.id}</button>)}
  </div>;
}
const at = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const settle = async () => { await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0); }); }); };
function mount(confirms?: string) {
  const view = render(<List rows={[a, b, c]} confirms={confirms} />);
  return async (...rows: Row[]) => { view.rerender(<List rows={rows} confirms={confirms} />); await settle(); };
}
/** A browser takes the focus from a control that gets disabled; jsdom leaves it there. */
async function loseFocus(control: HTMLElement) {
  const { parentElement, nextSibling } = control;
  control.dispatchEvent(new FocusEvent('blur'));
  control.remove();
  parentElement!.insertBefore(control, nextSibling);
  await settle();
  expect(screen.getByTestId('home')).toHaveFocus();
}
async function sendFrom(row: Row, change: ReturnType<typeof mount>) {
  at(row.id).focus();
  fireEvent.click(at(row.id));
  await change(...[a, b, c].map(other => other === row ? busy(other) : other));
  await loseFocus(at(row.id));
}

it.each([
  ['with a pointer that moves no focus', () => { fireEvent.pointerDown(at('b')); fireEvent.click(at('b')); }],
  ['with a click alone', () => { fireEvent.click(at('b')); }],
])('hands on from the row acted on %s while the home holds the focus of another row', async (_, act) => {
  const change = mount();
  await sendFrom(a, change);
  act();
  await change(busy(a), c);
  expect(at('c')).toHaveFocus();
});

it('hands on from the row acted on after another row got its focus back', async () => {
  const change = mount();
  await sendFrom(a, change);
  await change(a, b, c);
  expect(at('a')).toHaveFocus();
  fireEvent.click(at('b'));
  await change(a, c);
  expect(at('c')).toHaveFocus();
});

it('does not take the temporary focus in the confirmation of another row for an act there', async () => {
  const change = mount('a');
  await sendFrom(b, change);
  await change(a, c);
  expect(at('c')).toHaveFocus();
});

it('gives nothing back to a waiting row once the focus went on from another one', async () => {
  const change = mount();
  await sendFrom(a, change);
  fireEvent.click(at('b'));
  await change(busy(a), c);
  await change(a, c);
  expect(at('c')).toHaveFocus();
});

it('keeps the held key blocked on the control of a list that gets the last focus, after it also got its own focus back', async () => {
  function WithAdd({ rows, adding }: { rows: readonly Row[]; adding?: boolean }) {
    const home = useFocusHome<HTMLDivElement>();
    const add = useRef<HTMLButtonElement>(null);
    const removal = useRowRemoval(add);
    return <div {...home} data-testid="home">
      <button type="button" ref={add} disabled={adding}>add</button>
      {rows.map(row => <button type="button" key={row.id} ref={removal.control(row.id)}>{row.id}</button>)}
    </div>;
  }
  const { rerender } = render(<WithAdd rows={[a]} />);
  at('add').focus();
  rerender(<WithAdd rows={[a]} adding />);
  await loseFocus(at('add'));
  rerender(<WithAdd rows={[a]} />);
  await settle();
  expect(at('add')).toHaveFocus();
  at('a').focus();
  fireEvent.click(at('a'));
  rerender(<WithAdd rows={[]} />);
  await settle();
  expect(at('add')).toHaveFocus();
  expect(fireEvent.keyDown(at('add'), { key: 'Enter', repeat: true })).toBe(false);
});
