import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useListMotion } from '../useListMotion';
import { installListMotionEnvironment } from './list-motion-environment';

// jsdom has no layout. A row defaults to 100 px and a leaving row is out of the flow.
const ROW = 100;
const VIEW = 300;
/** How far the list stands below its offset parent. Without a position of its own, its rows are measured from there too. */
let above = 0;
const heights = new WeakMap<Element, number>();
const height = (element: Element) => heights.get(element) ?? ROW;
let environment: ReturnType<typeof installListMotionEnvironment>;
const inFlow = (list: Element) => ([...list.children] as HTMLElement[]).filter((row) => row.style.position !== 'absolute');
const fake = {
  clientHeight: { get: () => VIEW },
  offsetHeight: { get(this: HTMLElement) { return height(this); } },
  offsetTop: {
    get(this: HTMLElement) {
      if (!this.parentElement) return 0;
      if (this.dataset.testid === 'list') return above;
      const siblings = inFlow(this.parentElement);
      return siblings.slice(0, siblings.indexOf(this)).reduce((sum, row) => sum + height(row), above);
    },
  },
  scrollHeight: {
    get(this: HTMLElement) {
      return inFlow(this).reduce((sum, row) => sum + height(row), 0);
    },
  },
} satisfies Record<string, { get(this: HTMLElement): number }>;
const real = Object.keys(fake).map((key) => [key, Object.getOwnPropertyDescriptor(HTMLElement.prototype, key)] as const);

beforeEach(() => {
  environment = installListMotionEnvironment(false, true);
  for (const [key, value] of Object.entries(fake)) Object.defineProperty(HTMLElement.prototype, key, { configurable: true, ...value });
});
afterEach(() => {
  cleanup();
  above = 0;
  for (const [key, was] of real) {
    if (was) Object.defineProperty(HTMLElement.prototype, key, was);
    else Reflect.deleteProperty(HTMLElement.prototype, key);
  }
  environment.restore();
});

function List({ ids, scrolls = true }: { ids: string; scrolls?: boolean }) {
  const ref = useListMotion();
  return (
    <div ref={ref} data-testid="list" style={scrolls ? { overflowY: 'auto' } : {}}>
      {[...ids].map((id) => (
        <div key={id}>{id}</div>
      ))}
    </div>
  );
}

async function after(scrolledTo: number, ids: string, during?: (list: HTMLElement) => void, scrolls = true) {
  const view = render(<List ids="abcdefghij" scrolls={scrolls} />);
  await act(async () => {});
  const list = view.getByTestId('list');
  list.scrollTop = scrolledTo;
  fireEvent.scroll(list);
  view.rerender(<List ids={ids} scrolls={scrolls} />);
  during?.(list);
  await act(async () => {});
  return list.scrollTop;
}

// At 450 the reader sees e (cut), f, g and h (cut).
it.each([
  ['rows come above', 'xyabcdefghij', 650],
  ['rows leave above', 'adefghij', 250],
  ['the top row in view leaves and rows come above', 'xyabcdfghij', 550],
  ['a row in view goes to the top of the list', 'gabcdefhij', 450],
  ['the top row in view goes to the top of the list', 'eabcdfghij', 450],
  ['a row in view leaves', 'abcdefhij', 450],
  ['rows come below', 'abcdefghijxy', 450],
  ['nothing the reader saw is left', 'abcdij', 450],
])('keeps what the reader sees in place when %s', async (_, ids, expected) => {
  expect(await after(450, ids)).toBe(expected);
});

it('measures the rows from the list, not from the page above it', async () => {
  above = 250;
  expect(await after(450, 'abcefghij')).toBe(350);
});

it('stays at the top, where a new first row is what the reader came for', async () => {
  expect(await after(0, 'xyabcdefghij')).toBe(0);
});

it('leaves a scroll that the screen made in the same update', async () => {
  expect(await after(450, 'xyabcdefghij', (list) => { list.scrollTop = 120; })).toBe(120);
});

it('does not touch a list that another element scrolls', async () => {
  expect(await after(450, 'xyabcdefghij', undefined, false)).toBe(450);
});

it('releases the inline overflow anchor when the scroller detaches', () => {
  const view = render(<List ids="ab" />);
  const list = view.getByTestId('list');
  expect(list.style.overflowAnchor).toBe('none');
  view.unmount();
  expect(list.style.overflowAnchor).toBe('');
});

it.each(['row', 'pane'])('holds the visible row when the %s resizes without a DOM mutation', async (target) => {
  const observed = new Map<Element, Set<() => void>>();
  vi.stubGlobal('ResizeObserver', class {
    private readonly notify: () => void;
    constructor(callback: ResizeObserverCallback) {
      this.notify = () => callback([], this);
    }
    observe(element: Element) {
      const callbacks = observed.get(element) ?? new Set();
      callbacks.add(this.notify);
      observed.set(element, callbacks);
    }
    unobserve(element: Element) {
      observed.get(element)?.delete(this.notify);
    }
    disconnect() {
      for (const callbacks of observed.values()) callbacks.delete(this.notify);
    }
  });
  const view = render(<List ids="abcdefghij" />);
  const list = view.getByTestId('list');
  const row = list.firstElementChild;
  if (row === null) throw new Error('missing first row');
  list.scrollTop = 450;
  fireEvent.scroll(list);
  heights.set(row, 160);
  await act(async () => {
    for (const notify of observed.get(target === 'row' ? row : list) ?? []) notify();
  });
  expect(list.scrollTop).toBe(510);
});

// Rows inside a box of the scroller, as in a table: a heading stands above them in the scroll content.
const HEADING = 40;
function Nested({ ids, ancestor }: { ids: string; ancestor: boolean }) {
  const ref = useListMotion(ancestor ? { scroller: 'ancestor' } : undefined);
  return (
    <div data-testid="scroller" style={{ overflowY: 'auto' }}>
      <div data-testid="heading" />
      <div ref={ref} data-testid="list">
        {[...ids].map((id) => <div key={id}>{id}</div>)}
      </div>
    </div>
  );
}

it.each([
  ['holds the place in the box that scrolls around the list', true, 'adefghij', 250],
  ['holds nothing in that box unless asked', false, 'adefghij', 450],
  ['keeps what the reader sees when rows come above', true, 'xyabcdefghij', 650],
])('%s', async (_, ancestor, ids, expected) => {
  above = HEADING;
  const view = render(<Nested ids="abcdefghij" ancestor={ancestor} />);
  await act(async () => {});
  const scroller = view.getByTestId('scroller');
  heights.set(view.getByTestId('heading'), HEADING);
  heights.set(view.getByTestId('list'), 1000);
  scroller.scrollTop = 450;
  fireEvent.scroll(scroller);
  view.rerender(<Nested ids={ids} ancestor={ancestor} />);
  await act(async () => {});
  expect(scroller.scrollTop).toBe(expected);
});

it('gives the scroller around the list its own anchoring back when the list detaches', () => {
  const view = render(<Nested ids="ab" ancestor />);
  const scroller = view.getByTestId('scroller');
  expect(scroller.style.overflowAnchor).toBe('none');
  view.rerender(<div />);
  expect(scroller.style.overflowAnchor).toBe('');
});
