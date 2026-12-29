import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Activity, StrictMode, useLayoutEffect, useRef, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '../components/shadcn/dialog';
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

/** Rows told apart by their place, as in a form's list. */
function ByPlace({ rows }: { rows: string[] }) {
  const control = useRowFocus();
  return rows.map((row, at) => <button key={at} type="button" ref={control} aria-label={`remove ${row}`} />);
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

  /** A key as a browser sends it: Enter presses the button that has the focus, and presses it again with each repeat. */
  const enter = async (repeat = false) => {
    await act(async () => {
      const on = document.activeElement as HTMLElement;
      if (fireEvent.keyDown(on, { key: 'Enter', repeat }) && on instanceof HTMLButtonElement) on.click();
    });
  };
  const release = () => { fireEvent.keyUp(document.activeElement!, { key: 'Enter' }); };

  it('a held Enter removes one row, and the next press after it is released removes the next', async () => {
    render(<List rows={['a', 'b', 'c', 'd']} />);
    button('remove b').focus();
    await enter();
    await enter(true);
    await enter(true);
    expect([focused(), screen.queryAllByRole('button', { name: /^remove/ }).length]).toEqual(['remove c', 3]);
    release();
    await enter();
    expect([focused(), screen.queryAllByRole('button', { name: /^remove/ }).length]).toEqual(['remove d', 2]);
  });

  it('a held Enter does not press the place after the only row either, nor what listens to the key there', async () => {
    const pressed = vi.fn();
    render(<div onClick={event => { if ((event.target as HTMLElement).textContent === 'add') pressed(); }} onKeyDown={event => { if (event.repeat) pressed(); }}><List rows={['a']} /></div>);
    button('remove a').focus();
    await enter();
    await enter(true);
    expect([focused(), pressed.mock.calls.length]).toEqual(['add', 0]);
    release();
    await enter();
    expect(pressed).toHaveBeenCalledTimes(1);
  });

  it('a new press works although the release was not seen, and other keys repeat as they do', async () => {
    render(<List rows={['a', 'b', 'c']} />);
    button('remove a').focus();
    await enter();
    expect(fireEvent.keyDown(document.activeElement!, { key: 'Tab', repeat: true })).toBe(true);
    await enter();
    await enter(true);
    expect(focused()).toBe('remove c');
  });

  it('a held Enter removes one row also where the rows are told apart by their place and the pressed button stays', async () => {
    function Places() {
      const [rows, setRows] = useState(['a', 'b', 'c', 'd']);
      const control = useRowFocus();
      return <>{rows.map((_, at) => <button key={at} type="button" ref={control} aria-label={`remove ${at}`} onClick={() => { setRows(list => list.filter((_, other) => other !== at)); }} />)}</>;
    }
    render(<Places />);
    button('remove 1').focus();
    await enter();
    await enter(true);
    expect([focused(), screen.getAllByRole('button').length]).toEqual(['remove 1', 3]);
  });

  it.each([true, false])('a row removed through the dialog its control opened hands the focus on, also where both leave at once (dialog closes first: %s)', async first => {
    function Rows({ rows, open }: { rows: string[]; open: string | null }) {
      const control = useRowFocus();
      return <>{rows.map(row => <Dialog key={row} open={open === row}>
        <DialogTrigger ref={control} aria-label={`remove ${row}`} />
        <DialogContent><DialogTitle>sure</DialogTitle><button type="button">yes {row}</button></DialogContent>
      </Dialog>)}</>;
    }
    const view = render(<Rows rows={['a', 'b', 'c']} open={null} />);
    button('remove b').focus();
    await act(async () => { view.rerender(<Rows rows={['a', 'b', 'c']} open="b" />); });
    button('yes b').focus();
    if (first) await act(async () => { view.rerender(<Rows rows={['a', 'b', 'c']} open={null} />); });
    await act(async () => { view.rerender(<Rows rows={['a', 'c']} open={null} />); await new Promise(done => { setTimeout(done, 0); }); });
    expect(focused()).toBe('remove c');
  });

  it('a press while nobody has the focus counts as the focus on that row', async () => {
    render(<List rows={['a', 'b', 'c']} />);
    await act(async () => { fireEvent.click(button('remove b')); });
    expect(focused()).toBe('remove c');
  });

  it('a press while nobody has the focus goes to the next row also where rows are told apart by their place', async () => {
    const view = render(<ByPlace rows={['a', 'b', 'c']} />);
    await act(async () => { fireEvent.click(screen.getAllByRole('button')[1]!); });
    await act(async () => { view.rerender(<ByPlace rows={['a', 'c']} />); });
    expect(focused()).toBe('remove c');
  });

  it('goes to the next row as the dialog closes when the row left before it', async () => {
    function Asked({ rows, asking }: { rows: string[]; asking: string | null }) {
      const control = useRowFocus();
      return <>{rows.map(row => <button key={row} type="button" ref={control} aria-label={`remove ${row}`} aria-controls={asking === row ? 'ask' : undefined} />)}
        {asking && <div id="ask"><button type="button">yes</button><button type="button">no</button></div>}</>;
    }
    const view = render(<Asked rows={['a', 'b', 'c']} asking="b" />);
    button('yes').focus();
    await act(async () => { view.rerender(<Asked rows={['a', 'c']} asking="b" />); });
    expect(focused()).toBe('yes');
    button('no').focus();
    await act(async () => { view.rerender(<Asked rows={['a', 'c']} asking={null} />); });
    expect(focused()).toBe('remove c');
  });

  it('a row that left while the surface was hidden gives no focus as the surface is shown again', async () => {
    const view = render(<Activity mode="visible"><List rows={['a', 'b', 'c']} keep /></Activity>);
    button('remove b').focus();
    await act(async () => { view.rerender(<Activity mode="hidden"><List rows={['a', 'b', 'c']} keep /></Activity>); });
    (document.activeElement as HTMLElement).blur();
    await act(async () => { view.rerender(<Activity mode="hidden"><List rows={['a', 'c']} keep /></Activity>); });
    await act(async () => { view.rerender(<Activity mode="visible"><List rows={['a', 'c']} keep /></Activity>); });
    expect(document.activeElement).toBe(document.body);
  });

  it.each([
    ['the last shown row', ['a', 'b'], 'b', ['a', 'c'], 'remove c'],
    ['the first shown row', ['a', 'b'], 'a', ['x', 'b'], 'remove x'],
  ])('goes to a row that moves into the place of %s', async (_, rows, row, after, target) => {
    const view = render(<List rows={rows} keep />);
    button(`remove ${row}`).focus();
    await act(async () => { view.rerender(<List rows={after} keep />); });
    expect(focused()).toBe(target);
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
