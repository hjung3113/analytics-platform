import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode, useLayoutEffect, useRef, useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { Dialog, DialogContent, DialogTitle } from '../components/shadcn/dialog';
import { useRowFocus } from '../useRowFocus';

afterEach(cleanup);

/** `keep`: the row stays until the test removes it, as with a server that has not answered. */
function List({ rows: given, keep = false, disableOnPress = false }: { rows: string[]; keep?: boolean; disableOnPress?: boolean }) {
  const [gone, setGone] = useState<string[]>([]);
  const [pressed, setPressed] = useState<string | null>(null);
  const add = useRef<HTMLButtonElement>(null);
  const control = useRowFocus(add);
  return <div>
    <ul>{given.filter(row => !gone.includes(row)).map(row => <li key={row}>{row}
      <button type="button" ref={control} aria-label={`remove ${row}`} disabled={disableOnPress && pressed === row}
        onClick={() => { setPressed(row); if (!keep) setGone(list => [...list, row]); }} />
    </li>)}</ul>
    <button type="button" ref={add}>add</button>
    <button type="button">elsewhere</button>
  </div>;
}

const button = (name: string) => screen.getByRole('button', { name });
const focused = () => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent;
const press = async (name: string) => { button(name).focus(); await act(async () => { fireEvent.click(button(name)); }); };

describe('useRowFocus (#5063)', () => {
  it.each([
    ['the next row', ['a', 'b', 'c'], 'b', 'remove c'],
    ['the previous row after the last one', ['a', 'b', 'c'], 'c', 'remove b'],
    ['the place the list names after the only one', ['a'], 'a', 'add'],
  ])('goes to %s', async (_, rows, row, target) => {
    render(<StrictMode><List rows={rows} /></StrictMode>);
    await press(`remove ${row}`);
    expect(focused()).toBe(target);
  });

  it('goes on row after row', async () => {
    render(<List rows={['a', 'b', 'c']} />);
    await press('remove a');
    await press('remove b');
    expect(focused()).toBe('remove c');
  });

  it.each([false, true])('goes to the next row when the row leaves only after an answer (button disabled meanwhile: %s)', async disabled => {
    const view = render(<List rows={['a', 'b', 'c']} keep disableOnPress={disabled} />);
    await press('remove b');
    // A browser takes the focus away from a control that gets disabled.
    if (disabled) (document.activeElement as HTMLElement).blur();
    await act(async () => { view.rerender(<List rows={['a', 'c']} keep disableOnPress={disabled} />); });
    expect(focused()).toBe('remove c');
  });

  it.each(['elsewhere', 'remove a'])('keeps the focus the person moved to «%s» meanwhile', async name => {
    const view = render(<List rows={['a', 'b', 'c']} keep />);
    await press('remove b');
    button(name).focus();
    await act(async () => { view.rerender(<List rows={['a', 'c']} keep />); });
    expect(focused()).toBe(name);
  });

  it('keeps the focus another part takes in the commit that removes the row', async () => {
    function Notice() { const ref = useRef<HTMLButtonElement>(null); useLayoutEffect(() => { ref.current?.focus(); }, []); return <button ref={ref} type="button">notice</button>; }
    const view = render(<><List rows={['a', 'b']} keep /></>);
    button('remove a').focus();
    await act(async () => { view.rerender(<><List rows={['b']} keep /><Notice /></>); });
    expect(focused()).toBe('notice');
  });

  it('is done when the commit is, before anything that watches the document', () => {
    render(<List rows={['a', 'b', 'c']} />);
    button('remove b').focus();
    fireEvent.click(button('remove b'));
    expect(focused()).toBe('remove c');
  });

  it('goes to the next row in a dialog, which takes a lost focus to itself', async () => {
    render(<Dialog open><DialogContent><DialogTitle>members</DialogTitle><List rows={['a', 'b', 'c']} /></DialogContent></Dialog>);
    await press('remove b');
    expect(focused()).toBe('remove c');
  });

  it('knows rows a dialog draws later than the component that lists them', async () => {
    function Members() {
      const [rows, setRows] = useState(['a', 'b', 'c']);
      const control = useRowFocus();
      return <Dialog open><DialogContent><DialogTitle>members</DialogTitle>{rows.map(row =>
        <button key={row} type="button" ref={control} aria-label={`remove ${row}`} onClick={() => { setRows(list => list.filter(other => other !== row)); }} />)}</DialogContent></Dialog>;
    }
    render(<Members />);
    await press('remove b');
    expect(focused()).toBe('remove c');
  });

  it('knows the rows although every render gives their controls a new ref', async () => {
    function Unstable({ rows }: { rows: string[] }) {
      const control = useRowFocus();
      return <>{rows.map(row => <button key={row} type="button" ref={node => control(node)} aria-label={`remove ${row}`} />)}</>;
    }
    const view = render(<Unstable rows={['a', 'b', 'c']} />);
    button('remove b').focus();
    await act(async () => { view.rerender(<Unstable rows={['a', 'b', 'c']} />); });
    expect(focused()).toBe('remove b');
    await act(async () => { view.rerender(<Unstable rows={['a', 'c']} />); });
    expect(focused()).toBe('remove c');
  });

  it('keeps a focus that moved without an event, as in a window that is not active', async () => {
    render(<><List rows={['a', 'b', 'c']} /><button type="button">outside</button></>);
    button('remove b').focus();
    const silence = (event: Event) => { event.stopImmediatePropagation(); };
    window.addEventListener('focusin', silence, true);
    try {
      button('outside').focus();
      await act(async () => { fireEvent.click(button('remove b')); });
    } finally { window.removeEventListener('focusin', silence, true); }
    expect(document.activeElement).toBe(button('outside'));
  });

  it('skips rows that leave together', async () => {
    const view = render(<List rows={['a', 'b', 'c', 'd']} keep />);
    button('remove b').focus();
    await act(async () => { view.rerender(<List rows={['a', 'd']} keep />); });
    expect(focused()).toBe('remove d');
  });

  it('takes no focus for a row that never had it', async () => {
    const view = render(<List rows={['a', 'b']} keep />);
    await act(async () => { view.rerender(<List rows={['a']} keep />); });
    expect(document.activeElement).toBe(document.body);
  });

  it('takes no focus when the person has left the list and then nobody has the focus', async () => {
    const view = render(<List rows={['a', 'b']} keep />);
    button('remove b').focus();
    button('elsewhere').focus();
    button('elsewhere').blur();
    await act(async () => { view.rerender(<List rows={['a']} keep />); });
    expect(document.activeElement).toBe(document.body);
  });

  it('takes no focus when the whole list leaves', async () => {
    const view = render(<List rows={['a', 'b']} />);
    button('remove a').focus();
    await act(async () => { view.unmount(); });
    expect(document.activeElement).toBe(document.body);
  });
});
