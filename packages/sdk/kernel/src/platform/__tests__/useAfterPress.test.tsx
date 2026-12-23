import { Profiler } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useAfterPress } from '../useAfterPress';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

const pointer = (type: string, buttons: number) => { fireEvent(document.body, new MouseEvent(type, { bubbles: true, button: 0, buttons })); };
const settle = () => act(() => { vi.advanceTimersByTime(1); });
function LaidOut({ value, arriving }: { value: boolean | number; arriving: boolean }) {
  return <>{String(useAfterPress(value, arriving))} </>;
}
/** Two callers in separate components, like the page and its query bar. */
const Two = ({ row, height, arriving }: { row: boolean; height: number; arriving: boolean }) => <p><LaidOut value={row} arriving={arriving} /><LaidOut value={height} arriving={arriving} /></p>;

it('holds every caller through the click and changes them in one commit, also once the value has arrived', () => {
  const committed = vi.fn();
  const tree = (row: boolean, height: number, arriving: boolean) => <Profiler id="two" onRender={committed}><Two row={row} height={height} arriving={arriving} /></Profiler>;
  const view = render(tree(false, 40, true));
  pointer('pointerdown', 1);
  view.rerender(tree(true, 0, false));
  expect(view.container).toHaveTextContent('false 40');
  pointer('pointerup', 0);
  expect(view.container).toHaveTextContent('false 40');
  committed.mockClear();
  settle();
  expect(view.container).toHaveTextContent('true 0');
  expect(committed).toHaveBeenCalledOnce();
});

it('waits for a second press that starts before the first has settled', () => {
  const view = render(<Two row={false} height={0} arriving />);
  pointer('pointerdown', 1);
  view.rerender(<Two row height={0} arriving={false} />);
  pointer('pointerup', 0);
  pointer('pointerdown', 1);
  settle();
  expect(view.container).toHaveTextContent('false 0');
  pointer('pointerup', 0);
  settle();
  expect(view.container).toHaveTextContent('true 0');
});

it('takes a change over at once without a press, and watches nothing when no change can come', () => {
  const add = vi.spyOn(document, 'addEventListener');
  const view = render(<Two row={false} height={0} arriving={false} />);
  pointer('pointerdown', 1);
  view.rerender(<Two row height={8} arriving={false} />);
  expect(view.container).toHaveTextContent('true 8');
  expect(add.mock.calls.filter(([type]) => /^(pointer|key|click)/.test(type))).toEqual([]);
});
