import { Profiler } from 'react';
import { act, cleanup, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeEach, expect, it } from 'vitest';
import { drawDock } from '../layoutGeometry';
import { column, fitFixture, group, installResizeObserver, mountDock, row } from './harness';

const observer = installResizeObserver();
beforeEach(() => { observer.resize(900, 600); });
afterEach(cleanup);
afterAll(observer.restore);

function pointer(type: string, target: EventTarget, clientX: number) {
  act(() => {
    target.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, clientX }), { pointerId: 1 }));
  });
}
const frame = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });

it('saves one resize and retains both bodies at a fractional width', async () => {
  observer.resize(900.375, 600);
  let commits = 0;
  const { calls } = mountDock({
    layout: row([50, 50], group(['a']), group(['b'])), ids: ['a', 'b'],
    inner: () => <Profiler id="body" onRender={() => { commits++; }}><input /></Profiler>,
  });
  const sash = await screen.findByRole('separator');
  const bodies = screen.getAllByRole('textbox');
  const before = commits;
  pointer('pointerdown', sash, 450);
  pointer('pointermove', document, 510);
  await frame();
  expect(commits).toBe(before);
  pointer('pointerup', document, 510);
  await frame();
  expect(calls.layout).toHaveLength(1);
  expect(calls.layout[0]).toMatchObject({ sizes: [expect.closeTo(56.6667, 4), expect.closeTo(43.3333, 4)] });
  screen.getAllByRole('textbox').forEach((body, index) => expect(body).toBe(bodies[index]));
});

it('keeps moving the sash after the adjacent track reaches its minimum', async () => {
  const { calls } = mountDock({ layout: row([33.3333, 33.3333, 33.3334], group(['a']), group(['b']), group(['c'])) });
  const [sash] = await screen.findAllByRole('separator');
  pointer('pointerdown', sash!, 299);
  pointer('pointermove', document, 649);
  pointer('pointerup', document, 649);
  await frame();
  expect(calls.layout).toHaveLength(1);
  expect(calls.layout[0]).toMatchObject({ sizes: [expect.closeTo(650 / 9, 5), expect.closeTo(20 / 9, 5), expect.closeTo(230 / 9, 5)] });
});

it('keeps the amount of emitted CSS bounded for an alternating split', () => {
  let tree = group(['origin']);
  for (let index = 0; index < 20; index++) {
    tree = (index % 2 ? column : row)([80, 20], tree, group([String(index)]));
  }
  const drawing = drawDock(fitFixture(tree), new Map(), { width: 20, height: 20 }, null, []);
  expect(drawing.groups).toHaveLength(21);
  expect(JSON.stringify(drawing).length).toBeLessThan(50_000);
});
