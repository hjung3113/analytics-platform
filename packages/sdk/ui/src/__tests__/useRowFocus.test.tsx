import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Activity, StrictMode, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '../components/shadcn/dialog';
import { useFocusHome } from '../useFocusHome';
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

  /** The server has not answered: the pressed button is disabled, and a home around the list keeps the focus, or nobody does. */
  async function waiting(inHome: boolean) {
    function Page({ rows }: { rows: string[] }) {
      const home = useFocusHome<HTMLDivElement>();
      return <><div {...(inHome ? home : {})} data-testid="page"><List rows={rows} keep disableOnPress /></div><p>empty</p></>;
    }
    const view = render(<Page rows={['a', 'b', 'c']} />);
    button('remove b').focus();
    fireEvent.keyDown(button('remove b'), { key: 'Enter' });
    await press('remove b');
    // jsdom leaves the focus on a control that gets disabled; a browser sends blur and gives it to nobody.
    await act(async () => {
      const pressed = document.activeElement!, next = pressed.nextSibling, row = pressed.parentNode!;
      pressed.dispatchEvent(new FocusEvent('blur'));
      pressed.remove();
      row.insertBefore(pressed, next);
    });
    expect(document.activeElement).toBe(inHome ? screen.getByTestId('page') : document.body);
    return async () => { await act(async () => { view.rerender(<Page rows={['a', 'c']} />); }); };
  }
  /** What a browser does for a press on something that takes no focus. */
  const pressEmpty = (click = true) => {
    const empty = screen.getByText('empty');
    fireEvent.pointerDown(empty);
    fireEvent.mouseDown(empty);
    (document.activeElement as HTMLElement).blur();
    if (click) fireEvent.click(empty);
  };
  const nothing = () => {};

  it.each([
    ['nothing', true, nothing, 'remove c'],
    ['nothing', false, nothing, 'remove c'],
    ['the repeats of the held key', true, () => { fireEvent.keyDown(document.activeElement!, { key: 'Enter', repeat: true }); }, 'remove c'],
    ['a press on an empty place', true, () => { pressEmpty(); }, null],
    ['a press on an empty place', false, () => { pressEmpty(); }, null],
    ['a press that ends without a click, as a drag does', true, () => { pressEmpty(false); }, null],
    ['a press that ends without a click, as a drag does', false, () => { pressEmpty(false); }, null],
    ['a key', false, () => { fireEvent.keyDown(document.body, { key: 'ArrowDown' }); }, null],
    ['a key, and the focus lost after it', true, () => {
      fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
      (document.activeElement as HTMLElement).blur();
    }, null],
  ] as const)('while the answer is awaited, %s (in a focus home: %s)', async (_, inHome, does, target) => {
    const answer = await waiting(inHome);
    await act(async () => { does(); });
    await answer();
    if (target) expect(focused()).toBe(target);
    else expect(document.activeElement).toBe(document.body);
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

  it.each([
    ['only moves the focus', () => { button('no').focus(); }, 'remove c'],
    ['presses its button', () => { fireEvent.pointerDown(button('no')); button('no').focus(); fireEvent.click(button('no')); }, 'remove c'],
    ['presses its button where a button takes no focus', () => { fireEvent.pointerDown(button('no')); (document.activeElement as HTMLElement).blur(); fireEvent.click(button('no')); }, 'remove c'],
    ['presses its button with a key', () => { button('no').focus(); fireEvent.keyDown(button('no'), { key: 'Enter' }); fireEvent.click(button('no')); }, 'remove c'],
    ['was on another row in between', () => { button('remove a').focus(); button('no').focus(); }, 'remove c'],
    ['presses a key that does nothing', () => { fireEvent.keyDown(button('yes'), { key: 'ArrowDown' }); }, null],
  ] as const)('goes to the next row as the dialog closes when the row left before it, and the person %s', async (_, does, target) => {
    function Asked({ rows, asking }: { rows: string[]; asking: string | null }) {
      const control = useRowFocus();
      return <>{rows.map(row => <button key={row} type="button" ref={control} aria-label={`remove ${row}`} aria-controls={asking === row ? 'ask' : undefined} />)}
        {asking && <div id="ask"><button type="button">yes</button><button type="button">no</button></div>}</>;
    }
    const view = render(<Asked rows={['a', 'b', 'c', 'd']} asking="b" />);
    button('yes').focus();
    await act(async () => { view.rerender(<Asked rows={['a', 'c', 'd']} asking="b" />); });
    expect(focused()).toBe('yes');
    act(does);
    await act(async () => { view.rerender(<Asked rows={['a', 'c', 'd']} asking={null} />); });
    if (target) expect(focused()).toBe(target);
    else expect(document.activeElement).toBe(document.body);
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

  describe('a row inside what another row opened', () => {
    /** Row b stands in the region of row a, and the form of b is drawn elsewhere in the document. */
    function Nested({ rows }: { rows: string[] }) {
      const control = useRowFocus();
      const stop = (event: FormEvent) => { event.preventDefault(); };
      const remove = (row: string, form?: string) => rows.includes(row)
        && <button type={form ? 'submit' : 'button'} form={form} ref={control} aria-label={row} aria-controls={`form-${row}`} />;
      return <>
        {remove('z')}{remove('a')}
        {rows.includes('a') && <form id="form-a" onSubmit={stop}>{remove('b', 'form-a')}</form>}
        {remove('c')}
        {rows.includes('b') && <form id="form-b" onSubmit={stop}><input aria-label="reason" /><button type="submit" aria-label="confirm" /></form>}
        <button type="submit" form="form-b" aria-label="outside confirm" />
        <form id="shared" onSubmit={stop} />
      </>;
    }
    const at = (name: string) => document.querySelector<HTMLElement>(`[aria-label="${name}"]`)!;
    const formB = () => document.querySelector<HTMLFormElement>('#form-b')!;
    const nothing = () => {};

    it.each<[string, () => void, string | null]>([
      ['its button, which submits the form of the outer row', () => { fireEvent.click(at('b')); }, 'c'],
      ['the focus on its button', () => { at('b').focus(); }, 'c'],
      ['the button of its form', () => { fireEvent.click(at('confirm')); }, 'c'],
      ['a button of its form that stands outside', () => { fireEvent.click(at('outside confirm')); }, 'c'],
      ['a shortcut that names the button', () => { formB().requestSubmit(at('confirm')); }, 'c'],
      ['a shortcut that names no button', () => { formB().requestSubmit(); }, 'c'],
      ['a submit of a form of no row', () => { fireEvent.click(at('b')); document.querySelector<HTMLFormElement>('#shared')!.requestSubmit(); }, null],
      ['nothing', nothing, null],
    ])('hands the focus to its own neighbour after %s', (_, act_, target) => {
      const view = render(<Nested rows={['z', 'a', 'b', 'c']} />);
      act(act_);
      view.rerender(<Nested rows={['z', 'a', 'c']} />);
      expect(document.activeElement?.getAttribute('aria-label') ?? null).toBe(target);
    });

    it('hands the focus past the outer row that leaves with it', () => {
      const view = render(<Nested rows={['z', 'a', 'b', 'c']} />);
      fireEvent.click(at('confirm'));
      view.rerender(<Nested rows={['z', 'c']} />);
      expect(document.activeElement).toBe(at('c'));
    });
  });

  /**
   * Every order of two things (`AP_ROW_FOCUS_ORDERS=3` for three) a browser reports while the server has not answered, after the
   * control of row a, or the form it opened, was used to remove it.
   * The person is on a row from the moment the focus arrives there or a click or submit happens there, until one of these happens
   * elsewhere or a new press or key begins. Only that row, once it has left with nobody having the focus, hands the focus on.
   */
  it.each([
    ['its button', true], ['its button', false], ['its submit button', true], ['the home in its form', true], ['the home in its form', false],
  ] as const)('hands the focus on only for the row the person is still on, in every order of events (from %s, in a focus home: %s)', async (start, inHome) => {
    function Page({ rows, sending = false }: { rows: string[]; sending?: boolean }) {
      const home = useFocusHome<HTMLDivElement>();
      const inForm = useFocusHome<HTMLDivElement>();
      const control = useRowFocus();
      return <><form id="rows" onSubmit={event => { event.preventDefault(); }}><div {...(inHome ? home : {})}>{rows.map(row => <button key={row} type={start === 'its submit button' ? 'submit' : 'button'} ref={control} aria-label={row} aria-controls={`form-${row}`} />)}</div></form>
        {rows.includes('a') && <form id="form-a"><div {...inForm}><input aria-label="reason" disabled={sending} /></div></form>}
        <form id="other"><button type="button" aria-label="elsewhere" /></form><p aria-label="empty" /></>;
    }
    const at = (name: string) => document.querySelector<HTMLElement>(`[aria-label="${name}"]`)!;
    /** `by`: the control that submits; none for a submit by code, as after a shortcut. */
    const submit = (id: string, by?: string) => { fireEvent(document.getElementById(id)!, new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: by ? at(by) : null })); };
    const rowOf = (name: string) => name === 'reason' ? 'a' : /^[abc]$/.test(name) ? name : null;
    type Person = { on: string | null };
    const arrive = (name: string) => (person: Person) => {
      if (document.activeElement === at(name) || at(name).matches(':disabled')) return;
      at(name).focus();
      person.on = rowOf(name);
    };
    const down = (name: string) => (person: Person) => { fireEvent.pointerDown(at(name)); person.on = null; };
    const click = (name: string) => (person: Person) => { fireEvent.click(at(name)); person.on = rowOf(name); };
    const key = (init: KeyboardEventInit, begins: boolean) => (person: Person) => {
      fireEvent.keyDown(document.activeElement!, init);
      if (begins) person.on = null;
    };
    const events: Record<string, (person: Person) => void> = {
      'focus a': arrive('a'), 'focus b': arrive('b'), 'focus the form': arrive('reason'), 'focus elsewhere': arrive('elsewhere'),
      'focus to nobody': () => { if (document.activeElement?.matches('button, input')) (document.activeElement as HTMLElement).blur(); },
      'press empty': down('empty'), 'press b': down('b'),
      'click a': click('a'), 'click b': click('b'), 'click empty': click('empty'), 'click elsewhere': click('elsewhere'),
      'submit the form': person => { submit('form-a'); person.on = 'a'; },
      'submit the rows by b': person => { submit('rows', 'b'); person.on = 'b'; },
      'submit another form': person => { submit('other', 'elsewhere'); person.on = null; },
      key: key({ key: 'ArrowDown' }, true), repeat: key({ key: 'Enter', repeat: true }, false), shift: key({ key: 'Shift' }, false),
    };
    const names = Object.keys(events);
    const wrong: string[] = [];
    let orders = 0;
    for (const first of names) for (const second of names) for (const third of process.env.AP_ROW_FOCUS_ORDERS === '3' ? names : [null]) for (const left of ['a', 'ab']) {
      orders += 1;
      const view = render(<Page rows={['a', 'b', 'c']} />);
      const person: Person = { on: 'a' };
      if (start !== 'the home in its form') {
        at('a').focus();
        fireEvent.keyDown(at('a'), { key: 'Enter' });
        fireEvent.click(at('a'));
      } else {
        const field = at('reason'), parent = field.parentNode!;
        field.focus();
        fireEvent.keyDown(field, { key: 'Enter' });
        submit('form-a');
        view.rerender(<Page rows={['a', 'b', 'c']} sending />);
        // As a browser does for a control that gets disabled; jsdom leaves the focus on it.
        field.dispatchEvent(new FocusEvent('blur'));
        field.remove();
        parent.append(field);
        for (let turn = 0; turn < 4; turn += 1) await Promise.resolve();
        if (document.activeElement !== parent) throw new Error('the home in the form does not hold the focus');
      }
      for (const name of [first, second, third]) if (name) act(() => { events[name]!(person); });
      const before = document.activeElement?.getAttribute('aria-label') ?? null;
      const stays = before === 'elsewhere' || before === 'c' || (before === 'b' && left === 'a');
      const rows = ['a', 'b', 'c'].filter(row => !left.includes(row));
      view.rerender(<Page rows={rows} />);
      // A row that stays has its own control take the focus, as where rows are told apart by their place.
      const expected = stays ? before : person.on && left.includes(person.on) ? rows[0] : person.on;
      const now = document.activeElement?.getAttribute('aria-label') ?? null;
      if (now !== expected) wrong.push(`${[first, second, third].filter(Boolean).join(' > ')}, ${left} leaves: ${now}, not ${expected}`);
      cleanup();
    }
    expect(wrong.slice(0, 5), `${wrong.length} of ${orders} orders`).toEqual([]);
  }, 60_000);
});
