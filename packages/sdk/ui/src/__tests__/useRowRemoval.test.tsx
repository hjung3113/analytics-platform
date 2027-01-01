import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { Activity, StrictMode, useLayoutEffect, useRef, useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '../components/shadcn/dialog';
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogTitle, AlertDialogTrigger } from '../components/shadcn/alert-dialog';
import { SurfacePauseScope } from '../SurfacePauseScope';
import { isFocusUnclaimed } from '../focusHome';
import { useFocusHome } from '../useFocusHome';
import { useRowRemoval } from '../useRowRemoval';

afterEach(cleanup);

const a = { name: 'a' }, b = { name: 'b' }, c = { name: 'c' }, d = { name: 'd' }, x = { name: 'x' };
const all = [a, b, c];
const at = (name: string) => {
  const element = document.querySelector<HTMLElement>(`[aria-label="${name}"]`);
  if (!element) throw new Error(`Missing ${name}`);
  return element;
};
const focus = () => document.activeElement?.getAttribute('aria-label') ?? null;
const blur = () => { (document.activeElement as HTMLElement).blur(); };
const click = (name: string) => { fireEvent.click(at(name)); };
const key = (value: string, repeat = false) => fireEvent.keyDown(document.activeElement!, { key: value, repeat });
const release = (value: string) => { fireEvent.keyUp(document.activeElement!, { key: value }); };
const pressKey = (value: string, repeat = false) => {
  const target = document.activeElement;
  if (key(value, repeat) && target instanceof HTMLButtonElement) fireEvent.click(target);
};
const ticks = async () => { await act(async () => {}); };
const timer = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); }); };

interface ListProps {
  rows?: typeof all;
  positional?: boolean;
  home?: boolean;
  submit?: boolean;
  asking?: typeof a;
  disabled?: typeof a;
  withoutControl?: typeof a;
  onRemove?: (row: typeof a) => void;
  notice?: boolean;
  listKey?: string;
  hideReason?: boolean;
}

function Notice() {
  const ref = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => { ref.current?.focus(); }, []);
  return <button type="button" aria-label="notice" ref={ref} />;
}

function List({ rows = all, positional, home, submit, asking, disabled, withoutControl, onRemove, notice, hideReason }: ListProps) {
  const fallback = useRef<HTMLButtonElement>(null);
  const parent = useFocusHome<HTMLDivElement>();
  const formHome = useFocusHome<HTMLDivElement>();
  const registered = useRowRemoval(fallback);
  return <>
    <div {...(home ? parent : {})} tabIndex={-1} aria-label="home">
      <form onSubmit={event => { event.preventDefault(); }}>
        {rows.map((row, index) => <div key={positional ? index : row.name} aria-label={`box-${row.name}`} tabIndex={-1}>
          {withoutControl !== row && <button type={submit ? 'submit' : 'button'} aria-label={row.name}
            aria-controls={`ask-${row.name}`} ref={registered.control(positional ? row : row.name)}
            disabled={disabled === row} onClick={() => onRemove?.(row)} />}
        </div>)}
      </form>
      {asking && <form id={`ask-${asking.name}`} ref={registered.confirmation(positional ? asking : asking.name)}
        onSubmit={event => { event.preventDefault(); }}>
        <div {...(home ? formHome : {})} aria-label="form-home">{!hideReason && <input aria-label="reason" />}</div>
        <button type="submit" aria-label="yes" /><button type="button" aria-label="no" />
      </form>}
      <button type="button" aria-label="add" ref={fallback} />
    </div>
    <button type="button" aria-label="outside" />
    <p aria-label="empty" />
    {notice && <Notice />}
  </>;
}

function list(initial: ListProps = {}) {
  let props = initial;
  const draw = () => <List {...props} key={props.listKey} />;
  const view = render(draw());
  return {
    change(next: ListProps) { props = { ...props, ...next }; view.rerender(draw()); },
    unmount: view.unmount,
  };
}

/** A click/submit claims a row. An outside press/click or fresh navigation key releases it.
 * Arrivals only determine whether focus is available or about to disappear. */
const events = [
  ['arrive at a', () => { at('a').focus(); }, 'keep'],
  ['arrive in confirmation', () => { at('reason').focus(); }, 'keep'],
  ['arrive outside', () => { at('outside').focus(); }, 'keep'],
  ['focus becomes vacant', blur, 'keep'],
  ['press empty', () => { fireEvent.pointerDown(at('empty')); }, 'release'],
  ['press b', () => { fireEvent.pointerDown(at('b')); }, 'keep'],
  ['click a', () => { click('a'); }, 'a'],
  ['click outside', () => { click('outside'); }, 'release'],
  ['submit confirmation', () => { act(() => { (at('reason').closest('form')!).requestSubmit(); }); }, 'b'],
  ['navigation key', () => { key('ArrowDown'); }, 'key'],
] as const;

const starts = ['button', 'submit button', 'confirmation'] as const;
const configurations = [false, true].flatMap(positional => [false, true].flatMap(home =>
  starts.map(start => ({ positional, home, start }))));

it.each(configurations)('every event order from $start (positional $positional, home $home)', ({ start, home, positional }) => {
  const mismatches: string[] = [];
  const depth = process.env.AP_ROW_REMOVAL_ORDERS === '3' ? events : [null];
  for (const first of events) for (const second of events) for (const third of depth) {
    try {
      const view = list({ positional, home, submit: start === 'submit button', asking: b });
      const initial = start === 'confirmation' ? 'yes' : 'b';
      at(initial).focus();
      click(initial);
      let owner: string | null = 'b';
      for (const event of [first, second, third]) {
        if (!event) continue;
        const [, run, effect] = event;
        run();
        if (effect === 'a' || effect === 'b') owner = effect;
        if (effect === 'release' || (effect === 'key' && !['reason', 'yes'].includes(focus() ?? ''))) owner = null;
        if (event[0] === 'press b' && owner !== 'b') owner = null;
      }
      const before = focus();
      const confirmationFocused = before === 'reason' || before === 'yes';
      // A positional button for B remains in the document as C. The confirmation always leaves the document.
      const stays = before === 'outside' || (owner !== 'b' && before === 'a');
      const handoff = owner === 'b' || confirmationFocused || (!positional && before === 'b');
      const expected = stays ? before : handoff || (positional && before === 'b') ? 'c' : null;
      view.change({ rows: [a, c], asking: undefined });
      if (focus() !== expected) mismatches.push(`${[first[0], second[0], third?.[0]].filter(Boolean).join(' > ')}: ${focus()} expected ${expected}`);
    } finally {
      cleanup();
    }
  }
  expect(mismatches.slice(0, 8), `${mismatches.length} mismatches`).toEqual([]);
}, 120_000);

it.each([
  { name: '1 outside press, no click', act: () => { fireEvent.pointerDown(at('empty')); }, expected: null },
  { name: '1 outside press and click', act: () => { fireEvent.pointerDown(at('empty')); click('empty'); }, expected: null },
  { name: '2 fresh key with vacant focus', act: () => { key('ArrowDown'); }, expected: null },
  { name: '2 fresh key followed by a focused detach', act: () => { at('b').focus(); key('ArrowDown'); }, expected: 'c' },
  { name: '5 assistive click elsewhere', act: () => { click('outside'); }, expected: null },
  { name: '16 another removal control gets focus back', act: () => { at('a').focus(); }, expected: 'c' },
  { name: '16 a claimed ancestor holds focus', act: () => { at('home').focus(); }, expected: 'c' },
  { name: '20 failed request and retry', act: () => { click('b'); }, expected: 'c' },
  { name: '29 second mouse button (mousedown only)', act: () => { fireEvent.mouseDown(at('empty'), { button: 2, buttons: 3 }); }, expected: null },
])('$name', ({ act: actElse, expected }) => {
  const view = list();
  click('b');
  expect(focus()).toBe(null);
  actElse();
  view.change({ rows: [a, c] });
  expect(focus()).toBe(expected);
});

it.each([false, true])('3 interrupted press on B after A (focus landed on B: %s)', landed => {
  const view = list();
  click('a');
  fireEvent.pointerDown(at('b'));
  if (landed) at('b').focus();
  fireEvent.pointerUp(at('empty'));
  view.change({ rows: [c] });
  expect(focus()).toBe(landed ? 'c' : null);
});

it.each(['row first', 'dialog first', 'together'])('4/12 Ctrl+Enter submits and the row and confirmation leave %s', async order => {
  const view = list({ asking: b });
  at('reason').focus();
  fireEvent.keyDown(at('reason'), { key: 'Enter', ctrlKey: true });
  act(() => { at('reason').closest('form')!.requestSubmit(); });
  if (order === 'row first') {
    view.change({ rows: [a, c] });
    expect(focus()).toBe('reason');
    at('no').focus();
    fireEvent.pointerDown(at('no'));
    key('ArrowDown');
    click('yes');
  }
  if (order === 'dialog first') view.change({ asking: undefined });
  view.change({ rows: [a, c], asking: undefined });
  await ticks();
  expect(focus()).toBe('c');
});

it.each(['registered submit control', 'external submitter', 'requestSubmit with submitter', 'requestSubmit without submitter'])(
  '7 %s claims the row before React handles removal', mode => {
    function Form() {
      const [rows, setRows] = useState(all);
      const registered = useRowRemoval();
      const remove = () => { setRows([a, c]); };
      const confirmation = mode !== 'registered submit control' && rows.includes(b);
      return <>
        <form onSubmit={event => { event.preventDefault(); remove(); }}>{rows.map(row =>
          <button key={row.name} type="submit" ref={registered.control(row.name)} aria-label={row.name} aria-controls="ask-b" />)}</form>
        {confirmation && <form id="ask-b" ref={registered.confirmation('b')} onSubmit={event => { event.preventDefault(); remove(); }}>
          <button type="submit" aria-label="yes" />
        </form>}
        <button type="submit" form="ask-b" aria-label="outside" />
      </>;
    }
    render(<Form />);
    if (mode === 'registered submit control') click('b');
    else if (mode === 'external submitter') click('outside');
    else act(() => { at('yes').closest('form')!.requestSubmit(mode === 'requestSubmit with submitter' ? at('yes') : undefined); });
    expect(focus()).toBe('c');
  },
);

it('6 a press and fresh key inside a confirmation with a held focus home keep the owner', async () => {
  const view = list({ asking: b, home: true });
  click('yes');
  at('reason').focus();
  view.change({ hideReason: true });
  await ticks();
  expect(focus()).toBe('form-home');
  expect(isFocusUnclaimed()).toBe(true);
  fireEvent.pointerDown(at('no'));
  key('ArrowDown');
  view.change({ rows: [a, c] });
  at('form-home').blur();
  view.change({ asking: undefined });
  expect(focus()).toBe('c');
});

it('8 the innermost registered element claims a bubbling event', () => {
  function Nested({ showOuter = true }: { showOuter?: boolean }) {
    const [draw, setDraw] = useState(true);
    const outer = useRowRemoval();
    const inner = useRowRemoval();
    return <>
      <button type="button" ref={outer.control('neighbour')} aria-label="outer-neighbour" />
      {showOuter && <><button type="button" ref={outer.control('outer')} aria-label="outer" aria-controls="outer-form" />
      <div ref={outer.confirmation('outer')} id="outer-form">
        {draw && <button type="button" ref={inner.control('b')} aria-label="b" onClick={() => { setDraw(false); }} />}
        <button type="button" ref={inner.control('c')} aria-label="c" />
      </div></>}
    </>;
  }
  const view = render(<Nested />);
  click('b');
  expect(focus()).toBe('c');
  blur();
  view.rerender(<Nested showOuter={false} />);
  expect(focus()).toBe(null);
});

it('9 a reused confirmation belongs to its current registration', () => {
  const view = list({ asking: a });
  const original = at('yes');
  click('a');
  view.change({ asking: b });
  expect(at('yes')).toBe(original);
  click('yes');
  view.change({ rows: [a, c], asking: undefined });
  expect(focus()).toBe('c');
});

it('10 removing a different keyed row does not move vacant focus', () => {
  const view = list();
  click('b');
  view.change({ rows: [b, c] });
  expect(focus()).toBe(null);
  view.change({ rows: [c] });
  expect(focus()).toBe('c');
});

it('11 transfers focus to a reused positional slot', () => {
  const view = list({ positional: true });
  const original = at('b');
  click('b');
  view.change({ rows: [a, c] });
  expect(at('c')).toBe(original);
  expect(focus()).toBe('c');
});

it('13 preserves focus taken by a sibling during the removal commit', () => {
  const view = list();
  click('b');
  view.change({ rows: [a, c], notice: true });
  expect(focus()).toBe('notice');
});

it.each([false, true])('13 Radix %s (AlertDialog when true) closes in its own commit before its return timer', async alert => {
  const Root = alert ? AlertDialog : Dialog;
  const Content = alert ? AlertDialogContent : DialogContent;
  const Title = alert ? AlertDialogTitle : DialogTitle;
  const Description = alert ? AlertDialogDescription : DialogDescription;
  const Trigger = alert ? AlertDialogTrigger : DialogTrigger;
  let close = () => {};
  function Confirmation({ registered }: { registered: ReturnType<typeof useRowRemoval> }) {
    const [open, setOpen] = useState(false);
    close = () => { setOpen(false); };
    return <Root open={open} onOpenChange={setOpen}>
      <Trigger aria-label="open" />
      <Content ref={registered.confirmation('b')} id="ask-b">
        <Title>Confirm</Title><Description>Remove the row</Description>
        {alert ? <AlertDialogCancel aria-label="yes" /> : <button type="button" aria-label="yes" />}
      </Content>
    </Root>;
  }
  function Page({ removed }: { removed: boolean }) {
    const registered = useRowRemoval();
    return <>
      {!removed && <button type="button" ref={registered.control('b')} aria-label="b" aria-controls="ask-b" />}
      <button type="button" ref={registered.control('c')} aria-label="c" />
      <Confirmation registered={registered} />
    </>;
  }
  const view = render(<Page removed={false} />);
  click('open');
  // Keep the trigger for the timer, but remove its ability to reclaim focus.
  at('open').setAttribute('disabled', '');
  at('yes').focus();
  act(() => { fireEvent.submit(at('yes')); });
  view.rerender(<Page removed />);
  expect(focus()).toBe('yes');
  act(close);
  await ticks();
  expect(focus()).toBe('c');
  await timer();
  expect(focus()).toBe('c');
});

it('13 same-commit Radix close can focus a neighbour while hideOthers still marks it aria-hidden', async () => {
  function Page() {
    const [removed, setRemoved] = useState(false);
    const registered = useRowRemoval();
    return <>
      {!removed && <Dialog defaultOpen>
        <DialogTrigger ref={registered.control('b')} aria-label="b" />
        <DialogContent ref={registered.confirmation('b')} id="ask-b">
          <DialogTitle>Confirm</DialogTitle><DialogDescription>Remove the row</DialogDescription>
          <button type="button" aria-label="yes" onClick={() => { setRemoved(true); }} />
        </DialogContent>
      </Dialog>}
      <button type="button" ref={registered.control('c')} aria-label="c" />
    </>;
  }
  render(<Page />);
  const neighbour = at('c');
  const hiddenAtFocus = vi.fn();
  neighbour.addEventListener('focus', () => { hiddenAtFocus(neighbour.closest('[aria-hidden="true"]') !== null); });
  click('yes');
  expect(hiddenAtFocus).toHaveBeenCalledWith(true);
  await timer();
  expect(focus()).toBe('c');
});

it.each(['Enter', ' '])('14 held %j cannot press confirmation, neighbour, or fallback, and releases', async value => {
  const view = list({ asking: b });
  at('b').focus();
  pressKey(value);
  expect(key(value, true)).toBe(false);
  view.change({ rows: [a, c] });
  at('yes').focus();
  expect(key(value, true)).toBe(false);
  view.change({ asking: undefined });
  expect(focus()).toBe('c');
  expect(key(value, true)).toBe(false);
  release(value);
  expect(key(value, true)).toBe(false);
  view.change({ rows: [c] });
  at('c').focus();
  pressKey(value);
  view.change({ rows: [] });
  expect(focus()).toBe('add');
  expect(key(value, true)).toBe(false);
  expect(key('Tab', true)).toBe(true);
  expect(key(value)).toBe(true);
  expect(key(value, true)).toBe(false);
  await ticks();
});

it('14 an outside field receives repeats after a fresh navigation key or pointer press', () => {
  render(<><List /><input aria-label="field" /></>);
  at('b').focus();
  pressKey('Enter');
  key('Tab');
  at('field').focus();
  expect(key('Enter', true)).toBe(true);
  at('b').focus();
  pressKey('Enter');
  fireEvent.pointerDown(at('field'));
  at('field').focus();
  expect(key('Enter', true)).toBe(true);
});

it.each([false, true])('15 Activity retires pending work (confirmation open %s)', confirmation => {
  const draw = (mode: 'visible' | 'hidden', rows: typeof all, asking?: typeof a) =>
    <Activity mode={mode}><List rows={rows} asking={asking} /></Activity>;
  const view = render(draw('visible', all, confirmation ? b : undefined));
  click(confirmation ? 'yes' : 'b');
  view.rerender(draw('hidden', all, confirmation ? b : undefined));
  view.rerender(draw('hidden', [a, c]));
  view.rerender(draw('visible', [a, c]));
  expect(focus()).toBe(null);
});

it('17/18 restoration inside another row does not take ownership', () => {
  const view = list({ asking: a, home: true });
  at('reason').focus();
  click('b');
  at('a').focus();
  view.change({ rows: [a, c] });
  expect(focus()).toBe('c');
});

it.each([false, true])('19 focused removal without an act (with confirmation %s)', confirm => {
  const view = list({ asking: confirm ? b : undefined });
  at(confirm ? 'reason' : 'b').focus();
  view.change({ rows: [a, c] });
  expect(focus()).toBe(confirm ? 'reason' : 'c');
  if (confirm) view.change({ asking: undefined });
  expect(focus()).toBe('c');
});

it.each([
  { rows: [a, b, c, d], target: 'c' },
  { rows: [a, c, b, d], target: 'd' },
])('19 delayed close without an act uses the departed row’s position ($target)', ({ rows, target }) => {
  const view = list({ rows, asking: b });
  at('reason').focus();
  view.change({ rows: [a, c, d] });
  expect(focus()).toBe('reason');
  // Both cases now have exactly the same registrations and focus.
  view.change({ asking: undefined });
  expect(focus()).toBe(target);
});

it.each([
  { before: [a, b, c, d], left: b, after: [a, d], target: 'd' },
  { before: [a, b], left: b, after: [a, c], target: 'c' },
  { before: [a, b], left: a, after: [x, b], target: 'x' },
  { before: [a, b], left: b, after: [a], target: 'a' },
  { before: [b], left: b, after: [], target: 'add' },
])('21 after removing $left.name, focus goes to $target', ({ before, left, after, target }) => {
  const view = list({ rows: before });
  at(left.name).focus();
  view.change({ rows: after });
  expect(focus()).toBe(target);
});

it('22 ref replacement on a connected node creates no departure, and a new list inherits no owner', () => {
  const view = list();
  at('b').focus();
  view.change({ rows: [a, b, c] });
  expect(focus()).toBe('b');
  blur();
  view.change({ rows: [a, c] });
  expect(focus()).toBe(null);
  click('a');
  view.change({ listKey: 'new list', rows: [c] });
  expect(focus()).toBe(null);
});

it.each([false, true])('23 a second press in a disabled control’s box preserves the owner (click follows: %s)', clicked => {
  const view = list();
  click('b');
  view.change({ disabled: b });
  const bounds = vi.spyOn(at('b'), 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 10, 20, 20));
  fireEvent.mouseDown(at('box-b'), { clientX: 15, clientY: 15 });
  if (clicked) fireEvent.click(at('box-b'), { clientX: 15, clientY: 15, detail: 2 });
  view.change({ rows: [a, c] });
  expect(focus()).toBe('c');
  bounds.mockRestore();
});

it.each([[a, x, b, c], [c, a, b, x]])('24 takes the order from the last commit that drew B (%j)', (...rows) => {
  const view = list();
  click('b');
  view.change({ rows });
  view.change({ rows: rows.filter(row => row !== b) });
  expect(focus()).toBe(rows[3]!.name);
});

it.each([a, b])('25 the latest act wins when $name answers first', first => {
  const view = list();
  click('a');
  click('b');
  view.change({ rows: all.filter(row => row !== first) });
  expect(focus()).toBe(first === a ? null : 'c');
  view.change({ rows: [c] });
  expect(focus()).toBe('c');
});

it.each([false, true])('26 restored A leaves during pending B (B disabled: %s)', disabled => {
  const view = list({ disabled: disabled ? b : undefined });
  if (disabled) view.change({ disabled: undefined });
  click('b');
  if (disabled) view.change({ disabled: b });
  at('a').focus();
  view.change({ rows: [b, c] });
  expect(focus()).toBe(disabled ? 'c' : 'b');
  view.change({ rows: [c] });
  expect(focus()).toBe('c');
});

it('27 cancel after failure, then a refresh removes the focused row', () => {
  const view = list({ asking: b });
  click('yes');
  click('no');
  view.change({ asking: undefined });
  at('b').focus();
  view.change({ rows: [a, c] });
  expect(focus()).toBe('c');
});

it('28 an outside press then confirm claims the row again', () => {
  const view = list({ asking: b });
  click('b');
  fireEvent.pointerDown(at('outside'));
  click('yes');
  view.change({ rows: [a, c], asking: undefined });
  expect(focus()).toBe('c');
});

it('30 Enter is guarded from the trigger through the confirmation', () => {
  const view = list();
  at('b').focus();
  pressKey('Enter');
  view.change({ asking: b });
  at('yes').focus();
  expect(key('Enter', true)).toBe(false);
  release('Enter');
  expect(key('Enter')).toBe(true);
});

it('31 losing the sole removal control still sends focus to fallback', () => {
  const view = list({ rows: [b] });
  click('b');
  view.change({ withoutControl: b });
  expect(focus()).toBe('add');
});

it('an arrival alone never leaves an owner behind after blur', () => {
  const view = list();
  at('b').focus();
  blur();
  view.change({ rows: [a, c] });
  expect(focus()).toBe(null);
});

it('works for a list inside a Radix focus trap, including late-mounted portal controls and consecutive removals', () => {
  function Page() {
    const [rows, setRows] = useState(all);
    const registered = useRowRemoval();
    return <Dialog defaultOpen><DialogContent><DialogTitle>Rows</DialogTitle><DialogDescription>Remove rows</DialogDescription>
      {rows.map(row => <button key={row.name} type="button" aria-label={row.name} ref={registered.control(row.name)}
        onClick={() => { setRows(current => current.filter(item => item !== row)); }} />)}
    </DialogContent></Dialog>;
  }
  render(<Page />);
  click('a');
  expect(focus()).toBe('b');
  click('b');
  expect(focus()).toBe('c');
});

it.each(['settle', 'elsewhere', 'hide', 'unmount'])('document listeners balance after %s in Strict Mode', end => {
  const names = new Set(['click', 'focusin', 'keydown', 'keyup', 'mousedown', 'pointerdown']);
  const docAdd = vi.spyOn(document, 'addEventListener');
  const docRemove = vi.spyOn(document, 'removeEventListener');
  const active = () => {
    const [add, remove] = [docAdd, docRemove];
    const calls = [
      ...add!.mock.calls.map((args, index) => ({ args, adding: true, at: add!.mock.invocationCallOrder[index]! })),
      ...remove!.mock.calls.map((args, index) => ({ args, adding: false, at: remove!.mock.invocationCallOrder[index]! })),
    ].sort((a, b) => a.at - b.at);
    let listeners: (typeof calls)[number]['args'][] = [];
    for (const { args: [name, listener, capture], adding } of calls) {
      if (!names.has(name)) continue;
      listeners = listeners.filter(([n, fn, cap]) => name !== n || listener !== fn || capture !== cap);
      if (adding) listeners.push([name, listener, capture]);
    }
    return listeners;
  };
  const draw = (mode: 'visible' | 'hidden', rows: typeof all) => <StrictMode><Activity mode={mode}><List rows={rows} /></Activity></StrictMode>;
  try {
    const view = render(draw('visible', all));
    expect(active()).toEqual([]);
    at('b').focus();
    pressKey('Enter');
    expect(active().length).toBeGreaterThan(0);
    if (end === 'settle') {
      view.rerender(draw('visible', [a, c]));
      release('Enter');
    }
    if (end === 'elsewhere') fireEvent.pointerDown(at('outside'));
    if (end === 'hide') view.rerender(draw('hidden', all));
    if (end === 'unmount') view.unmount();
    expect(active()).toEqual([]);
  } finally {
    cleanup();
    docAdd.mockRestore();
    docRemove.mockRestore();
  }
});

it('19 acts inside the confirmation after its control leaves', async () => {
  const view = list({ asking: b });
  view.change({ rows: [a, c] });
  click('yes');
  view.change({ asking: undefined });
  await ticks();
  expect(focus()).toBe('c');
});

it('19 focused confirmation can hand on after an outside act and a refresh remove its control', async () => {
  const view = list({ asking: b });
  click('yes');
  fireEvent.pointerDown(at('outside'));
  at('reason').focus();
  view.change({ rows: [a, c] });
  expect(focus()).toBe('reason');
  view.change({ asking: undefined });
  await ticks();
  expect(focus()).toBe('c');
});

it('22 a ref cleanup on a reused DOM node does not count as focused departure', () => {
  const view = list({ positional: true });
  const reused = at('b');
  reused.focus();
  view.change({ rows: [x, c, a] });
  expect(at('c')).toBe(reused);
  expect(focus()).toBe('c');
});

it('focus that moves without a focusin event stays outside the list', () => {
  const view = list();
  click('b');
  const silence = (event: Event) => { event.stopImmediatePropagation(); };
  window.addEventListener('focusin', silence, true);
  try {
    at('outside').focus();
    view.change({ rows: [a, c] });
    expect(focus()).toBe('outside');
  } finally {
    window.removeEventListener('focusin', silence, true);
  }
});

it.each([false, true])('delayed removal keeps ownership (disabled while waiting: %s)', disabled => {
  const view = list();
  at('b').focus();
  click('b');
  if (disabled) {
    view.change({ disabled: b });
    blur();
  }
  view.change({ rows: [a, c] });
  expect(focus()).toBe('c');
});

it('a row that never had focus and a row left via an outside arrival do not take vacant focus', () => {
  const view = list();
  view.change({ rows: [a, b] });
  expect(focus()).toBe(null);
  at('b').focus();
  at('outside').focus();
  blur();
  view.change({ rows: [a] });
  expect(focus()).toBe(null);
});

it('unmount does not return focus into or from a whole list', () => {
  const view = list();
  at('b').focus();
  click('b');
  view.unmount();
  expect(focus()).toBe(null);
});

it('held Enter cannot run a handler on fallback, but the next fresh Enter does', () => {
  const pressed = vi.fn();
  function Page() {
    const [rows, setRows] = useState([a]);
    return <div onKeyDown={event => { if (event.repeat) pressed(); }}
      onClick={event => { if ((event.target as HTMLElement).getAttribute('aria-label') === 'add') pressed(); }}>
      <List rows={rows} onRemove={() => { setRows([]); }} />
    </div>;
  }
  render(<Page />);
  at('a').focus();
  pressKey('Enter');
  expect(focus()).toBe('add');
  pressKey('Enter', true);
  expect(pressed).not.toHaveBeenCalled();
  release('Enter');
  pressKey('Enter');
  expect(pressed).toHaveBeenCalledTimes(1);
});

it.each([false, true])('held Enter removes one row per press (positional: %s)', positional => {
  function Page() {
    const [rows, setRows] = useState([a, b, c, d]);
    return <List positional={positional} rows={rows} onRemove={row => { setRows(current => current.filter(item => item !== row)); }} />;
  }
  render(<Page />);
  at('b').focus();
  pressKey('Enter');
  pressKey('Enter', true);
  expect(focus()).toBe('c');
  expect(document.querySelectorAll('[aria-label^="box-"]')).toHaveLength(3);
  expect(key('Tab', true)).toBe(true);
  // A fresh Enter can act again even when the release was missed.
  pressKey('Enter');
  pressKey('Enter', true);
  expect(focus()).toBe('d');
  expect(document.querySelectorAll('[aria-label^="box-"]')).toHaveLength(2);
});

it('14 a keyboard click can arm the guard after a microtask in its keydown task', async () => {
  const view = list();
  at('b').focus();
  key('Enter');
  await Promise.resolve();
  click('b');
  view.change({ rows: [a, c] });
  expect(focus()).toBe('c');
  expect(key('Enter', true)).toBe(false);
  release('Enter');
});

it('stable registration API accepts numeric IDs and hands on in the removal commit under Strict Mode', () => {
  const commits = vi.fn();
  function Page() {
    const [removed, setRemoved] = useState(false);
    const registered = useRowRemoval();
    useLayoutEffect(() => { commits(registered); });
    return <>
      {!removed && <button type="button" aria-label="b" ref={registered.control(0)}
        onClick={() => { setRemoved(true); }} />}
      <button type="button" aria-label="c" ref={registered.control(1)} />
    </>;
  }
  render(<StrictMode><Page /></StrictMode>);
  at('b').focus();
  click('b');
  expect(focus()).toBe('c');
  expect(commits.mock.calls.length).toBeGreaterThan(1);
  expect(new Set(commits.mock.calls.map(([api]) => api)).size).toBe(1);
});

it('a real Radix confirmation can close before its row is removed', async () => {
  function Page({ removed }: { removed: boolean }) {
    const registered = useRowRemoval();
    return <>
      {!removed && <Dialog>
        <DialogTrigger ref={registered.control('b')} aria-label="b" />
        <DialogContent ref={registered.confirmation('b')}>
          <DialogTitle>Confirm</DialogTitle><DialogDescription>Remove row</DialogDescription>
          <button type="button" aria-label="yes" />
        </DialogContent>
      </Dialog>}
      <button type="button" ref={registered.control('c')} aria-label="c" />
    </>;
  }
  const view = render(<Page removed={false} />);
  click('b');
  click('yes');
  key('Escape');
  await timer();
  expect(focus()).toBe('b');
  blur();
  view.rerender(<Page removed />);
  expect(focus()).toBe('c');
});

it('focus on a container for only one row is distinct from focus on an ancestor of the list', () => {
  const view = list();
  click('b');
  at('box-a').focus();
  view.change({ rows: [a, c] });
  expect(focus()).toBe('box-a');
});

it.each(['Enter', ' '])('guards a fresh %s held on vacant focus through the handover', async activation => {
  const remove = vi.fn();
  const view = list({ onRemove: remove });
  at('b').focus();
  pressKey('Enter');
  release('Enter');
  blur();
  expect(document.body).toHaveFocus();
  pressKey(activation);
  pressKey(activation, true);
  view.change({ rows: [a, c] });
  expect(at('c')).toHaveFocus();
  pressKey(activation, true);
  pressKey(activation, true);
  expect(remove.mock.calls).toEqual([[b]]);
  release(activation);
  pressKey(activation);
  expect(remove.mock.calls).toEqual([[b], [c]]);
  await ticks();
});

it.each(['remove focused', 'close', 'hidden', 'inert'] as const)('settles after a child-only commit: %s', async change => {
  let removeRow!: () => void;
  let setClosed!: (closed: boolean) => void;
  function Rows({ registered }: { registered: ReturnType<typeof useRowRemoval> }) {
    const [removed, remove] = useState(false);
    const [closed, close] = useState(false);
    useLayoutEffect(() => {
      removeRow = () => remove(true);
      setClosed = close;
    }, []);
    if (closed && change === 'close') return null;
    return <div hidden={closed && change === 'hidden'} inert={closed && change === 'inert'}>
      {!removed && <button type="button" aria-label="b" ref={registered.control(b)} />}
      <button type="button" aria-label="c" ref={registered.control(c)} />
    </div>;
  }
  function Page() {
    return <Rows registered={useRowRemoval()} />;
  }
  const add = vi.spyOn(document, 'addEventListener');
  const remove = vi.spyOn(document, 'removeEventListener');
  try {
    render(<Page />);
    await ticks();
    at('b').focus();
    if (change !== 'remove focused') {
      pressKey('Enter');
      blur();
    }
    const ownerListener = add.mock.calls.find(([name, , capture]) => name === 'pointerdown' && capture === true);
    act(() => { if (change === 'remove focused') removeRow(); else setClosed(true); });
    await ticks();
    if (change === 'remove focused') {
      expect(at('c')).toHaveFocus();
      return;
    }
    // Model the server answer with no outside gesture.
    if (change !== 'close') {
      act(removeRow);
      await ticks();
    }
    expect(ownerListener).toBeDefined();
    expect(remove.mock.calls).toContainEqual(ownerListener);
    release('Enter');
    if (change === 'close') act(removeRow);
    act(() => setClosed(false));
    await ticks();
    expect(document.body).toHaveFocus();
  } finally {
    add.mockRestore();
    remove.mockRestore();
  }
});

it('blocks repeats on registered buttons without a prior removal', () => {
  list({ asking: b });
  for (const name of ['b', 'yes', 'add']) {
    at(name).focus();
    for (const activation of ['Enter', ' ']) {
      expect(key(activation, true)).toBe(false);
      expect(key(activation)).toBe(true);
    }
  }
});

it('lets confirmation and fallback fields type while suppressing implicit submission', () => {
  function Fields() {
    const fallback = useRef<HTMLInputElement>(null);
    const removal = useRowRemoval(fallback);
    return <>
      <form ref={removal.confirmation('row')}>
        <textarea aria-label="multiline" />
        <input aria-label="single line" />
      </form>
      <input ref={fallback} aria-label="fallback field" />
    </>;
  }
  render(<Fields />);
  at('multiline').focus();
  expect(key(' ', true)).toBe(true);
  expect(key('Enter', true)).toBe(true);
  at('single line').focus();
  expect(key(' ', true)).toBe(true);
  expect(key('Enter', true)).toBe(false);
  at('fallback field').focus();
  expect(key(' ', true)).toBe(true);
});

it('releasing a held Space leaves repeats of a held Enter blocked after handover', () => {
  const remove = vi.fn();
  const view = list({ onRemove: remove });
  at('b').focus();
  pressKey('Enter');
  release('Enter');
  blur();
  key(' ');
  key('Enter');
  view.change({ rows: [a, c] });
  expect(at('c')).toHaveFocus();
  release(' ');
  pressKey('Enter', true);
  expect(remove.mock.calls).toEqual([[b]]);
});

it('a surface pause ends ownership even when it resumes before the answer', async () => {
  const draw = (paused: boolean, rows = all) =>
    <SurfacePauseScope paused={paused}><List rows={rows} /></SurfacePauseScope>;
  const view = render(draw(false));
  click('b');
  view.rerender(draw(true));
  view.rerender(draw(false));
  view.rerender(draw(false, [a, c]));
  await ticks();
  expect(document.body).toHaveFocus();
});

it('target(id) hands focus to a neighbour row separate from its delete control, blocks repeat Enter/Space, and does not claim removal on click', () => {
  function TargetList() {
    const [rows, setRows] = useState(all);
    const searchRef = useRef<HTMLInputElement>(null);
    const registered = useRowRemoval(searchRef);
    return <>
      <input ref={searchRef} aria-label="search" />
      <ul>
        {rows.map(row => (
          <li key={row.name} tabIndex={0} aria-label={`row-${row.name}`} ref={registered.target(row.name)}>
            <button type="button" aria-label={`del-${row.name}`} ref={registered.control(row.name)}
              onClick={() => setRows(prev => prev.filter(r => r !== row))} />
            <button type="button" aria-label={`step-${row.name}`} />
          </li>
        ))}
      </ul>
      <button type="button" aria-label="drop-b" onClick={() => setRows(prev => prev.filter(r => r !== b))} />
    </>;
  }
  render(<TargetList />);

  // Clicking the row target itself does NOT claim ownership for a later external removal
  click('row-b');
  at('drop-b').focus();
  click('drop-b');
  expect(focus()).toBe('drop-b');

  // Removing row 'a' via its control focuses the next row's target ('row-c'), not 'del-c'
  at('del-a').focus();
  click('del-a');
  expect(focus()).toBe('row-c');
  expect(key('Enter', true)).toBe(false);
  expect(key(' ', true)).toBe(false);

  // The other controls of the row keep their own repeat
  at('step-c').focus();
  expect(key('Enter', true)).toBe(true);

  // Removing the last row focuses fallback ('search'), blocks repeat Enter, keeps typing Space native
  at('del-c').focus();
  click('del-c');
  expect(focus()).toBe('search');
  expect(key('Enter', true)).toBe(false);
  expect(key(' ', true)).toBe(true);
});

it('26 target(id) on another surviving row does not count as removal focus when a pending row leaves', () => {
  function DelayedTargetList({ rows }: { rows: typeof all }) {
    const searchRef = useRef<HTMLInputElement>(null);
    const registered = useRowRemoval(searchRef);
    return <>
      <input ref={searchRef} aria-label="search" />
      <ul>
        {rows.map(row => (
          <li key={row.name} tabIndex={0} aria-label={`row-${row.name}`} ref={registered.target(row.name)}>
            <button type="button" aria-label={`del-${row.name}`} ref={registered.control(row.name)} />
          </li>
        ))}
      </ul>
    </>;
  }
  const view = render(<DelayedTargetList rows={all} />);
  click('del-b');
  // Focus moves programmatically to another row's plain target (not its removal control)
  at('row-a').focus();
  view.rerender(<DelayedTargetList rows={[a, c]} />);
  expect(focus()).toBe('row-a');
});
