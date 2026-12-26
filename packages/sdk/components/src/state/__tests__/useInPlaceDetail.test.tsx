import { act, cleanup, render, screen } from '@testing-library/react';
import { useEffect, useLayoutEffect, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useInPlaceDetail, type InPlaceDetail, type InPlaceDetailOptions, type InPlaceDetailRows } from '../useInPlaceDetail';

afterEach(cleanup);

const probe: { detail: InPlaceDetail<string> | null } = { detail: null };
const detail = () => {
  if (!probe.detail) throw new Error('not mounted');
  return probe.detail;
};

/** A virtual table stand-in: its rows mount in a commit of their own, after the list answer. */
function LateRows({ children }: { children: React.ReactNode }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);
  return mounted ? <>{children}</> : null;
}

function Page({ rows, enabled = true, refresh, late = false, shown = rows, sideTitle, leave }: {
  rows: InPlaceDetailRows | null; enabled?: boolean; refresh?: () => void; late?: boolean;
  /** The lists the page draws; `{}` stands for a branch that replaced them (a denial). */
  shown?: InPlaceDetailRows | null;
  /** The title as `PlatformPage` draws it on a side screen: a marked `h2`. */
  sideTitle?: string;
  leave?: InPlaceDetailOptions<string>['leave'];
}) {
  const state = useInPlaceDetail<string>({ rows, enabled, ...(refresh ? { refresh } : {}), ...(leave ? { leave } : {}) });
  useLayoutEffect(() => { probe.detail = state; });
  const lists = shown ? Object.entries(shown).map(([list, keys]) => (
    <ul key={list} aria-label={list}>
      {keys.map(key => (
        <li key={key}><a href={`/rows/${key}`} aria-label={`${list} ${key}`} {...state.control(list, key, `${list}:${key}`)}>{key}</a></li>
      ))}
    </ul>
  )) : <p>loading</p>;
  return (
    <div data-platform-page>
      {sideTitle ? <><h1>Lead</h1><h2 data-platform-page-title tabIndex={0}>{sideTitle}</h2></> : <h1 tabIndex={0}>Queue</h1>}
      <button type="button">Elsewhere</button>
      {late ? <LateRows key={JSON.stringify(shown)}>{lists}</LateRows> : lists}
      {state.selected ? <div role="dialog"><button type="button" onClick={state.close}>Close</button></div> : null}
    </div>
  );
}

const link = (list: string, key: string) => screen.queryByRole('link', { name: `${list} ${key}` });
const click = (element: HTMLElement, init: MouseEventInit = {}) => {
  let prevented = false;
  const observe = (event: Event) => { prevented = event.defaultPrevented; event.preventDefault(); };
  document.addEventListener('click', observe, { once: true });
  act(() => { element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init })); });
  return prevented;
};
function closeDetail() {
  const close = screen.getByRole('button', { name: 'Close' });
  close.focus();
  click(close);
}

describe('useInPlaceDetail', () => {
  it('exposes the open row key only for its own list', () => {
    render(<Page rows={{ queue: ['a'], other: ['a'] }} />);
    click(link('queue', 'a')!);

    expect(detail().activeRowId('queue')).toBe('a');
    expect(detail().activeRowId('other')).toBeNull();
  });

  it('clears the active row key when the detail closes', () => {
    render(<Page rows={{ queue: ['a'] }} />);
    click(link('queue', 'a')!);
    closeDetail();

    expect(detail().activeRowId('queue')).toBeNull();
    expect(detail().selected).toBeNull();
    expect(document.activeElement).toBe(link('queue', 'a'));
  });

  it('clears the active row key when the row leaves while keeping the detail open', () => {
    const view = render(<Page rows={{ queue: ['a', 'b'] }} />);
    click(link('queue', 'a')!);
    view.rerender(<Page rows={{ queue: ['b'], other: ['a'] }} />);

    expect(detail().activeRowId('queue')).toBeNull();
    expect(detail().activeRowId('other')).toBeNull();
    expect(screen.getByRole('dialog')).toBeVisible();
    expect(detail().returnFocusRef.current).toBe(link('queue', 'b'));
  });

  it('opens the clicked row in place: the value is selected, the link does not navigate, the return target is the link', () => {
    render(<Page rows={{ queue: ['a', 'b'] }} />);

    const prevented = click(link('queue', 'b')!);

    expect(prevented).toBe(true);
    expect(detail().selected).toBe('queue:b');
    expect(detail().returnFocusRef.current).toBe(link('queue', 'b'));
  });

  it.each([
    ['ctrl', { ctrlKey: true }],
    ['meta', { metaKey: true }],
    ['shift', { shiftKey: true }],
    ['alt', { altKey: true }],
    ['middle button', { button: 1 }],
  ])('leaves a %s click to the browser', (_case, init) => {
    render(<Page rows={{ queue: ['a'] }} />);

    expect(click(link('queue', 'a')!, init)).toBe(false);
    expect(detail().selected).toBeNull();
  });

  it('adds nothing while disabled: the link keeps its navigation', () => {
    render(<Page rows={{ queue: ['a'] }} enabled={false} />);

    expect(detail().control('queue', 'a', 'x')).toEqual({});
    expect(click(link('queue', 'a')!)).toBe(false);
    expect(detail().selected).toBeNull();
  });

  it('returns focus to the opening control on close', () => {
    render(<Page rows={{ queue: ['a', 'b'] }} />);
    click(link('queue', 'b')!);

    closeDetail();

    expect(detail().selected).toBeNull();
    expect(document.activeElement).toBe(link('queue', 'b'));
  });

  it.each([
    ['the same row', ['a', 'b', 'c'], 'b', ['a', 'b', 'c'], 'b'],
    ['the next row when it left', ['a', 'b', 'c'], 'b', ['a', 'c'], 'c'],
    ['the previous row when the last row left', ['a', 'b'], 'b', ['a'], 'a'],
    ['the previous row, not the row now at its place', ['a', 'b', 'c'], 'c', ['b', 'x'], 'b'],
    ['the row now at its place when its neighbours left too', ['a'], 'a', ['z'], 'z'],
    ['the page heading when the list emptied', ['a'], 'a', [], null],
  ] as const)('after a re-read, close focuses %s', (_case, first, opened, after, focused) => {
    const view = render(<Page rows={{ queue: first }} />);
    click(link('queue', opened)!);

    view.rerender(<Page rows={null} />);
    view.rerender(<Page rows={{ queue: after }} />);
    expect(detail().selected).toBe(`queue:${opened}`);
    closeDetail();

    expect(document.activeElement).toBe(focused === null ? screen.getByRole('heading', { name: 'Queue' }) : link('queue', focused));
  });

  it('keeps the return target on the fallback while the detail stays open, for the drawer\'s own restore', () => {
    const view = render(<Page rows={{ queue: ['a', 'b', 'c'] }} />);
    click(link('queue', 'b')!);

    view.rerender(<Page rows={{ queue: ['a', 'c'] }} />);

    expect(detail().returnFocusRef.current).toBe(link('queue', 'c'));
  });

  it('keeps lists apart: the same key in another list is not the return target', () => {
    render(<Page rows={{ summary: ['a'], table: ['a'] }} />);
    click(link('summary', 'a')!);

    closeDetail();

    expect(document.activeElement).toBe(link('summary', 'a'));
  });

  it('moves focus once the rows are back when the detail closed while the list was reading', () => {
    const view = render(<Page rows={{ queue: ['a', 'b'] }} />);
    click(link('queue', 'a')!);
    view.rerender(<Page rows={null} />);

    closeDetail();
    expect(document.activeElement).not.toBe(link('queue', 'b'));
    view.rerender(<Page rows={{ queue: ['b'] }} />);

    expect(document.activeElement).toBe(link('queue', 'b'));
  });

  it('waits for a row that mounts after the answer (a virtual table)', () => {
    const view = render(<Page rows={{ queue: ['a', 'b'] }} />);
    click(link('queue', 'a')!);
    view.rerender(<Page rows={null} />);
    closeDetail();

    view.rerender(<Page rows={{ queue: ['b'] }} late />);

    expect(document.activeElement).toBe(link('queue', 'b'));
  });

  it('does not take focus the user moved elsewhere while the list was reading', () => {
    const view = render(<Page rows={{ queue: ['a', 'b'] }} />);
    click(link('queue', 'a')!);
    view.rerender(<Page rows={null} />);
    closeDetail();
    screen.getByRole('button', { name: 'Elsewhere' }).focus();

    view.rerender(<Page rows={{ queue: ['b'] }} />);

    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Elsewhere' }));
  });

  it.each(['main', 'section'] as const)('takes the focus back from the %s a screen stands in, where a detail that went away left it', Place => {
    const place = (rows: InPlaceDetailRows) => <Place data-testid="place" tabIndex={-1} {...(Place === 'section' ? { 'data-side-screen': true } : {})}><Page rows={rows} /></Place>;
    render(place({ queue: ['a'] }));
    click(link('queue', 'a')!);
    const close = screen.getByRole('button', { name: 'Close' });
    screen.getByTestId('place').focus();
    click(close);
    expect(document.activeElement).toBe(link('queue', 'a'));
  });

  it('falls back to the page heading when a denial replaced the list body', () => {
    const view = render(<Page rows={{ queue: ['a'] }} />);
    click(link('queue', 'a')!);

    view.rerender(<Page rows={{}} shown={{}} />);
    closeDetail();

    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Queue' }));
  });

  it('takes the title PlatformPage marks before any h1 of the page', () => {
    const view = render(<Page rows={{ queue: ['a'] }} sideTitle="Side queue" />);
    click(link('queue', 'a')!);
    view.rerender(<Page rows={{ queue: [] }} sideTitle="Side queue" />);
    closeDetail();

    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Side queue' }));
  });

  it('refresh is stable, calls the latest function and keeps the selection', () => {
    const first = vi.fn();
    const second = vi.fn();
    const view = render(<Page rows={{ queue: ['a'] }} refresh={first} />);
    click(link('queue', 'a')!);
    const stable = detail().refresh;

    view.rerender(<Page rows={{ queue: ['a'] }} refresh={second} />);
    act(() => detail().refresh());

    expect(detail().refresh).toBe(stable);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    expect(detail().selected).toBe('queue:a');
  });

  describe('leave', () => {
    const holding = () => {
      const held: { value: string; proceed: () => void }[] = [];
      const leave: NonNullable<InPlaceDetailOptions<string>['leave']> = { current: null };
      return { held, leave, hold: () => { leave.current = (value, proceed) => { held.push({ value, proceed }); }; } };
    };

    it('holds a plain click with its value until `proceed`, and keeps the open row meanwhile', () => {
      const { held, leave, hold } = holding();
      render(<Page rows={{ queue: ['a', 'b'] }} leave={leave} />);
      click(link('queue', 'a')!);
      hold();

      expect(click(link('queue', 'b')!)).toBe(true);
      expect(held.map(entry => entry.value)).toEqual(['queue:b']);
      expect(detail().selected).toBe('queue:a');
      expect(detail().returnFocusRef.current).toBe(link('queue', 'a'));

      act(() => held[0]!.proceed());
      expect(detail().selected).toBe('queue:b');
      expect(detail().returnFocusRef.current).toBe(link('queue', 'b'));
      closeDetail();
      expect(document.activeElement).toBe(link('queue', 'b'));
    });

    it('opens the held row by its value after a re-read replaced its control', () => {
      const { held, leave, hold } = holding();
      const view = render(<Page rows={{ queue: ['a', 'b'] }} leave={leave} />);
      click(link('queue', 'a')!);
      hold();
      const clicked = link('queue', 'b')!;
      click(clicked);
      view.rerender(<Page rows={null} leave={leave} />);
      act(() => held[0]!.proceed());
      expect(detail().selected).toBe('queue:b');

      view.rerender(<Page rows={{ queue: ['a', 'b'] }} leave={leave} />);
      expect(link('queue', 'b')).not.toBe(clicked);
      expect(detail().returnFocusRef.current).toBe(link('queue', 'b'));
    });

    it('leaves a modified click to the browser', () => {
      const { held, leave, hold } = holding();
      render(<Page rows={{ queue: ['a'] }} leave={leave} />);
      hold();
      expect(click(link('queue', 'a')!, { ctrlKey: true })).toBe(false);
      expect(held).toEqual([]);
    });
  });
});
