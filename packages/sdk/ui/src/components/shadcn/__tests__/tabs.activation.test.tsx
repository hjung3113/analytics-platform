// When a tab is chosen (#4801): by a press, or by focus that moves between the tabs of one list. Focus from anywhere else chooses nothing.
import * as React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from '../alert-dialog';
import { Tabs, TabsList, TabsTrigger } from '../tabs';

afterEach(cleanup);

const tab = (name: string) => screen.getByRole('tab', { name });
const focus = (name: string) => act(() => tab(name).focus());
const selected = () => screen.getAllByRole('tab', { selected: true }).map(el => el.textContent);
// Radix moves the focus of an arrow key in a timeout.
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });

function List({ names, onChoose, ...props }: { names: string[]; onChoose?: (next: string) => void } & Omit<React.ComponentProps<typeof Tabs>, 'onValueChange'>) {
  return <Tabs defaultValue={names[0]} {...(onChoose ? { onValueChange: onChoose } : {})} {...props}>
    <TabsList>{names.map(name => <TabsTrigger key={name} value={name}>{name}</TabsTrigger>)}</TabsList>
  </Tabs>;
}

describe('what chooses a tab', () => {
  it.each([false, true])('a mouse press, once (another tab has focus: %s)', async focused => {
    const choose = vi.fn();
    render(<List names={['A', 'B', 'C']} value="A" onChoose={choose} />);
    if (focused) focus('A');
    await userEvent.click(tab('B'));
    expect(choose).toHaveBeenCalledExactlyOnceWith('B');
  });

  it.each([['{ArrowRight}', 'B'], ['{ArrowLeft}', 'C'], ['{End}', 'C']])('%s from the first tab', async (key, name) => {
    render(<List names={['A', 'B', 'C']} />);
    focus('A');
    await userEvent.keyboard(key);
    await waitFor(() => expect(selected()).toEqual([name]));
    expect(tab(name)).toHaveFocus();
  });

  it('Home from the last tab', async () => {
    render(<List names={['A', 'B', 'C']} defaultValue="C" />);
    focus('C');
    await userEvent.keyboard('{Home}');
    await waitFor(() => expect(selected()).toEqual(['A']));
  });

  it.each(['{Enter}', ' '])('the key "%s" on a focused tab', async key => {
    render(<List names={['A', 'B']} activationMode="manual" />);
    focus('B');
    expect(selected()).toEqual(['A']);
    await userEvent.keyboard(key);
    expect(selected()).toEqual(['B']);
  });
});

describe('focus from outside the list', () => {
  it('chooses nothing when code moves it, and the arrow keys go on from there', async () => {
    const choose = vi.fn();
    render(<><button type="button">밖</button><List names={['A', 'B', 'C']} onChoose={choose} /></>);
    focus('B');
    act(() => screen.getByRole('button', { name: '밖' }).focus());
    focus('B');
    expect(choose).not.toHaveBeenCalled();
    await userEvent.keyboard('{ArrowRight}');
    await waitFor(() => expect(selected()).toEqual(['C']));
  });

  it('chooses nothing when the Tab key returns to a tab whose change was held', async () => {
    const ask = vi.fn();
    render(<><List names={['A', 'B']} value="A" onChoose={ask} /><button type="button">밖</button></>);
    focus('A');
    await userEvent.keyboard('{ArrowRight}');
    await waitFor(() => expect(tab('B')).toHaveFocus());
    expect(ask).toHaveBeenCalledOnce();
    await userEvent.tab();
    expect(screen.getByRole('button', { name: '밖' })).toHaveFocus();
    await userEvent.tab({ shift: true });
    expect(tab('B')).toHaveFocus();
    expect(ask).toHaveBeenCalledOnce();
  });

  it('chooses nothing when it comes from a neighbouring list', () => {
    render(<><List names={['A', 'B']} /><List names={['X', 'Y']} /></>);
    focus('A');
    focus('Y');
    expect(selected()).toEqual(['A', 'X']);
  });

  it('chooses nothing between a list and one nested in it, either way', () => {
    const outer = vi.fn(), inner = vi.fn();
    render(<Tabs value="A" onValueChange={outer}><TabsList>
      <TabsTrigger value="A">A</TabsTrigger><TabsTrigger value="B">B</TabsTrigger>
      <List names={['X', 'Y']} value="X" onChoose={inner} />
    </TabsList></Tabs>);
    focus('A');
    focus('Y');
    focus('B');
    expect(inner).not.toHaveBeenCalled();
    expect(outer).not.toHaveBeenCalled();
  });
});

describe('a caller', () => {
  it('still gets its own onFocus and onKeyDown, and can stop the choice itself', async () => {
    const onFocus = vi.fn(), onKeyDown = vi.fn((event: React.KeyboardEvent) => { event.preventDefault(); }), choose = vi.fn();
    render(<Tabs value="A" onValueChange={choose}><TabsList>
      <TabsTrigger value="A">A</TabsTrigger><TabsTrigger value="B" onFocus={onFocus} onKeyDown={onKeyDown}>B</TabsTrigger>
    </TabsList></Tabs>);
    focus('B');
    expect(onFocus).toHaveBeenCalledOnce();
    await userEvent.keyboard('{Enter}');
    expect(onKeyDown).toHaveBeenCalledOnce();
    expect(choose).not.toHaveBeenCalled();
  });

  it('with activationMode="manual" chooses only on a press', async () => {
    const choose = vi.fn();
    render(<List names={['A', 'B']} value="A" activationMode="manual" onChoose={choose} />);
    focus('A');
    await userEvent.keyboard('{ArrowRight}');
    await waitFor(() => expect(tab('B')).toHaveFocus());
    expect(choose).not.toHaveBeenCalled();
    await userEvent.keyboard('{Enter}');
    expect(choose).toHaveBeenCalledExactlyOnceWith('B');
  });

  it('keeps a key pressed on something inside the tab to itself', () => {
    render(<Tabs defaultValue="A"><TabsList><TabsTrigger value="A" asChild><div>A<input aria-label="이름" /></div></TabsTrigger></TabsList></Tabs>);
    expect(fireEvent.keyDown(screen.getByRole('textbox'), { key: ' ' })).toBe(true);
  });
});

describe('an owner that asks before it changes the tab', () => {
  const ask = vi.fn();
  function Asking() {
    const [value, setValue] = React.useState('A');
    const [next, setNext] = React.useState<string | null>(null);
    return <>
      <List names={['A', 'B', 'C']} value={value} onChoose={to => { ask(to); setNext(to); }} />
      <AlertDialog open={next !== null} onOpenChange={open => { if (!open) setNext(null); }}><AlertDialogContent>
        <AlertDialogTitle>버릴까요?</AlertDialogTitle><AlertDialogDescription>글</AlertDialogDescription>
        <AlertDialogCancel>계속 작성</AlertDialogCancel><AlertDialogAction onClick={() => { if (next) setValue(next); }}>버리기</AlertDialogAction>
      </AlertDialogContent></AlertDialog>
    </>;
  }
  const question = () => screen.queryByRole('alertdialog');
  const keep = async () => {
    await userEvent.click(screen.getByRole('button', { name: '계속 작성' }));
    await settle();
  };
  afterEach(() => ask.mockClear());

  it.each<[string, () => Promise<unknown>, () => Promise<unknown>]>([
    ['an arrow key', async () => { focus('A'); await userEvent.keyboard('{ArrowRight}'); }, async () => { expect(tab('B')).toHaveFocus(); await userEvent.keyboard('{Enter}'); }],
    ['a mouse press', () => userEvent.click(tab('B')), () => userEvent.click(tab('B'))],
  ])('asks once for %s, and again only on a new press', async (_name, move, again) => {
    render(<Asking />);
    await move();
    await waitFor(() => expect(question()).toBeVisible());
    await settle();
    await keep();
    expect(question()).toBeNull();
    expect(ask).toHaveBeenCalledExactlyOnceWith('B');
    await again();
    expect(question()).toBeVisible();
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it.each(['{Enter}', ' '])('the press of "%s" that opens the question does not answer it', async key => {
    render(<Asking />);
    focus('B');
    ask.mockClear();
    await userEvent.keyboard(key);
    await settle();
    expect(ask).toHaveBeenCalledExactlyOnceWith('B');
    expect(question()).toBeVisible();
  });
});
