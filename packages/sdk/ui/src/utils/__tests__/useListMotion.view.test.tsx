import { act, cleanup, fireEvent, render } from '@testing-library/react';
import type * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useListMotion } from '../useListMotion';
import { installListMotionEnvironment } from './list-motion-environment';

// jsdom has no layout, so blocks are stacked here as a browser does: a box is its rows and its own border, a row is 100 px unless a test
// says otherwise, and a leaving row is out of the flow. Every offset follows from that, measured from the nearest positioned box.
const ROW = 100;
const VIEW = 300;
const heights = new WeakMap<Element, number>();
const inFlow = (box: Element) => ([...box.children] as HTMLElement[]).filter((row) => row.style.position !== 'absolute');
const border = (box: HTMLElement) => Number.parseFloat(box.style.borderTopWidth) || 0;
const contentHeight = (box: Element): number => inFlow(box).reduce((sum, row) => sum + height(row), 0);
const height = (box: HTMLElement): number =>
  heights.get(box) ?? (box.style.overflowY === 'auto' ? VIEW : box.children.length > 0 ? contentHeight(box) + 2 * border(box) : ROW);
/** The top of a box on the page, before any scroll. */
const pageTop = (box: HTMLElement): number => {
  const parent = box.parentElement;
  if (parent === null || box === document.body) return 0;
  const before = inFlow(parent);
  return pageTop(parent) + border(parent) + before.slice(0, before.indexOf(box)).reduce((sum, row) => sum + height(row), 0);
};
const offsetParent = (box: HTMLElement): HTMLElement | null => {
  let parent = box.parentElement;
  while (parent !== null && parent !== document.body && !['relative', 'absolute'].includes(parent.style.position)) parent = parent.parentElement;
  return parent;
};
let environment: ReturnType<typeof installListMotionEnvironment>;
const fake = {
  clientHeight: { get: () => VIEW },
  clientTop: { get(this: HTMLElement) { return border(this); } },
  offsetHeight: { get(this: HTMLElement) { return height(this); } },
  offsetParent: { get(this: HTMLElement) { return offsetParent(this); } },
  offsetTop: {
    get(this: HTMLElement) {
      const origin = offsetParent(this);
      return origin === null ? 0 : pageTop(this) - pageTop(origin) - border(origin);
    },
  },
  scrollHeight: { get(this: HTMLElement) { return contentHeight(this); } },
} satisfies Record<string, { get(this: HTMLElement): unknown }>;
const real = Object.keys(fake).map((key) => [key, Object.getOwnPropertyDescriptor(HTMLElement.prototype, key)] as const);

beforeEach(() => {
  environment = installListMotionEnvironment(false, true);
  for (const [key, value] of Object.entries(fake)) Object.defineProperty(HTMLElement.prototype, key, { configurable: true, ...value });
});
afterEach(() => {
  cleanup();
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
  // The page has two rows of its own above the list.
  const page = (rows: string) => <><div /><div /><List ids={rows} scrolls={scrolls} /></>;
  const view = render(page('abcdefghij'));
  await act(async () => {});
  const list = view.getByTestId('list');
  list.scrollTop = scrolledTo;
  fireEvent.scroll(list);
  view.rerender(page(ids));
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
  // Without motion the list has no position of its own, so its rows are measured from the page.
  environment.restore();
  environment = installListMotionEnvironment(true, true);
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
function Rows({ ids, ancestor = true }: { ids: string; ancestor?: boolean }) {
  const ref = useListMotion(ancestor ? { scroller: 'ancestor' } : undefined);
  return <div ref={ref}>{[...ids].map((id) => <div key={id}>{id}</div>)}</div>;
}
const setHeading = (element: HTMLElement | null) => { if (element) heights.set(element, HEADING); };
function Nested({ ids, ancestor, box }: { ids: string; ancestor?: boolean; box?: React.CSSProperties }) {
  return (
    <div data-testid="scroller" style={{ overflowY: 'auto' }}>
      <div ref={setHeading} />
      <div style={box}><div ref={setHeading} /><Rows ids={ids} {...(ancestor === undefined ? {} : { ancestor })} /></div>
    </div>
  );
}

const BORDERED = { position: 'relative', borderTopWidth: 7 } as const;
it.each([
  ['holds the place in the box that scrolls around the list', true, 'adefghij', undefined, 250],
  ['holds nothing in that box unless asked', false, 'adefghij', undefined, 450],
  ['keeps what the reader sees when rows come above', true, 'xyabcdefghij', undefined, 650],
  ['holds the place through a positioned box with a border', true, 'adefghij', BORDERED, 250],
])('%s', async (_, ancestor, ids, box, expected) => {
  const nested = (rows: string) => <Nested ids={rows} ancestor={ancestor} {...(box ? { box } : {})} />;
  const view = render(nested('abcdefghij'));
  await act(async () => {});
  const scroller = view.getByTestId('scroller');
  scroller.scrollTop = 450;
  fireEvent.scroll(scroller);
  view.rerender(nested(ids));
  await act(async () => {});
  expect(scroller.scrollTop).toBe(expected);
});

it('counts the offset and the border of a positioned box when it tells which rows are in view', async () => {
  // Rows start at 40 + 7 + 40 = 87. At 380 the reader sees c (287 to 387) to f. Without the box, d would seem to be the first:
  // c then grows by 50 and d moves, while c itself stays where it was.
  const view = render(<Nested ids="abcdef" box={BORDERED} />);
  await act(async () => {});
  const scroller = view.getByTestId('scroller');
  scroller.scrollTop = 380;
  fireEvent.scroll(scroller);
  heights.set(view.getByText('c'), 150);
  view.rerender(<Nested ids="abcdefg" box={BORDERED} />);
  await act(async () => {});
  expect(scroller.scrollTop).toBe(380);
});

it.each([
  ['first', ''], ['second', ''], ['first', 'auto'], ['second', 'auto'],
] as const)('keeps the anchoring of a shared scroller off until both lists left, the %s one first (own value: «%s»)', (leaves, own) => {
  const pane = document.body.appendChild(document.createElement('div'));
  pane.style.overflowY = 'auto';
  pane.style.overflowAnchor = own;
  const two = (first: boolean, second: boolean) => <>{first && <Rows key="1" ids="ab" />}{second && <Rows key="2" ids="cd" />}</>;
  const view = render(two(true, true), { container: pane });
  expect(pane.style.overflowAnchor).toBe('none');
  view.rerender(two(leaves !== 'first', leaves !== 'second'));
  expect(pane.style.overflowAnchor).toBe('none');
  view.rerender(two(false, false));
  expect(pane.style.overflowAnchor).toBe(own);
  // A list that comes later starts over.
  view.rerender(two(true, false));
  expect(pane.style.overflowAnchor).toBe('none');
  view.rerender(two(false, false));
  expect(pane.style.overflowAnchor).toBe(own);
  view.unmount();
  pane.remove();
});

it('gives the scroller around the list its own anchoring back when the list detaches', () => {
  const view = render(<Nested ids="ab" />);
  const scroller = view.getByTestId('scroller');
  expect(scroller.style.overflowAnchor).toBe('none');
  view.rerender(<div />);
  expect(scroller.style.overflowAnchor).toBe('');
});
