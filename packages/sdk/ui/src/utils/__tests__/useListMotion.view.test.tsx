import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { useListMotion } from '../useListMotion';
import { installListMotionEnvironment } from './list-motion-environment';

// jsdom has no layout. Every row is 100 px high and its place follows from the DOM, as in a browser; a leaving row is out of the flow.
const ROW = 100;
const VIEW = 300;
let environment: ReturnType<typeof installListMotionEnvironment>;
const inFlow = (list: Element) => ([...list.children] as HTMLElement[]).filter((row) => row.style.position !== 'absolute');
const fake = {
  clientHeight: { get: () => VIEW },
  offsetHeight: { get: () => ROW },
  offsetTop: {
    get(this: HTMLElement) {
      return this.parentElement ? inFlow(this.parentElement).indexOf(this) * ROW : 0;
    },
  },
  scrollHeight: {
    get(this: HTMLElement) {
      return inFlow(this).length * ROW;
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

it('stays at the top, where a new first row is what the reader came for', async () => {
  expect(await after(0, 'xyabcdefghij')).toBe(0);
});

it('leaves a scroll that the screen made in the same update', async () => {
  expect(await after(450, 'xyabcdefghij', (list) => { list.scrollTop = 120; })).toBe(120);
});

it('does not touch a list that another element scrolls', async () => {
  expect(await after(450, 'xyabcdefghij', undefined, false)).toBe(450);
});
