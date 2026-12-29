import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PaneSplitter } from '../PaneSplitter';

type Fire = (name: string, x: number, init?: { id?: number; button?: number; buttons?: number }) => void;

afterEach(cleanup);
it('uses effective bounds for arrows/Home/End and pointer capture drag, cancelling lost capture', () => {
  const change = vi.fn();
  render(<PaneSplitter label="columns" controls="pane" value={50} kept={[50, 50]} bounds={{ min: 34, max: 66 }} extent={1000} placement={{ left: 0, top: 0, width: 12, height: 600 }} onChange={change} />);
  const split = screen.getByRole('separator');
  fireEvent.keyDown(split, { key: 'ArrowRight' }); expect(change).toHaveBeenLastCalledWith([55, 45], true);
  fireEvent.keyDown(split, { key: 'Home' }); expect(change).toHaveBeenLastCalledWith([34, 66], true);
  fireEvent.keyDown(split, { key: 'End' }); expect(change).toHaveBeenLastCalledWith([66, 34], true);
  split.setPointerCapture = vi.fn(); split.hasPointerCapture = () => true; split.releasePointerCapture = vi.fn();
  const pointer = (name: string, x: number) => {
    const event = new MouseEvent(name, { bubbles: true, button: 0, buttons: name === 'pointerup' ? 0 : 1, clientX: x });
    Object.defineProperty(event, 'pointerId', { value: 7 }); fireEvent(split, event);
  };
  pointer('pointerdown', 100); expect(split.setPointerCapture).toHaveBeenCalledWith(7);
  pointer('pointermove', 200); expect(change).toHaveBeenLastCalledWith([60, 40], false);
  change.mockClear();
  pointer('pointerup', 200); expect(split.releasePointerCapture).toHaveBeenCalledWith(7);
  // The drag is saved once, at the end (#823): the moves only resize.
  expect(change.mock.calls).toEqual([[[60, 40], true]]);
  change.mockClear(); pointer('pointermove', 300); expect(change).not.toHaveBeenCalled();
  pointer('pointerdown', 100); pointer('lostpointercapture', 100); change.mockClear();
  pointer('pointermove', 300); expect(change).not.toHaveBeenCalled();
});

it('a drag that loses its capture still saves where it stopped, and a press without a move saves nothing (#823)', () => {
  const change = vi.fn();
  render(<PaneSplitter label="columns" controls="pane" value={50} kept={[50, 50]} bounds={{ min: 34, max: 66 }} extent={1000} placement={{ left: 0, top: 0, width: 12, height: 600 }} onChange={change} />);
  const split = screen.getByRole('separator');
  split.setPointerCapture = vi.fn(); split.hasPointerCapture = () => true; split.releasePointerCapture = vi.fn();
  const pointer = (name: string, x: number) => {
    const event = new MouseEvent(name, { bubbles: true, button: 0, buttons: name === 'pointerup' ? 0 : 1, clientX: x });
    Object.defineProperty(event, 'pointerId', { value: 7 }); fireEvent(split, event);
  };
  pointer('pointerdown', 100); pointer('pointerup', 100);
  expect(change).not.toHaveBeenCalled();
  pointer('pointerdown', 100); pointer('pointermove', 150); change.mockClear();
  pointer('lostpointercapture', 150);
  expect(change.mock.calls).toEqual([[[55, 45], true]]);
});

it('Escape puts a drag back where it started, and nothing of it is saved after', () => {
  const change = vi.fn(), outside = vi.fn();
  render(<div onKeyDown={outside}><PaneSplitter label="columns" controls="pane" value={50} kept={[50, 50]} bounds={{ min: 34, max: 66 }} extent={1000} placement={{ left: 0, top: 0, width: 12, height: 600 }} onChange={change} /></div>);
  const split = screen.getByRole('separator');
  split.setPointerCapture = vi.fn(); split.hasPointerCapture = () => true;
  split.releasePointerCapture = vi.fn(() => { pointer('lostpointercapture', 150); });
  const pointer = (name: string, x: number) => {
    const event = new MouseEvent(name, { bubbles: true, button: 0, buttons: name === 'pointerup' ? 0 : 1, clientX: x });
    Object.defineProperty(event, 'pointerId', { value: 7 }); fireEvent(split, event);
  };
  pointer('pointerdown', 100); pointer('pointermove', 150); change.mockClear();
  fireEvent.keyDown(split, { key: 'Escape' });
  expect([change.mock.calls, split.releasePointerCapture, outside]).toEqual([[[[50, 50], false]], expect.toSatisfy((release: ReturnType<typeof vi.fn>) => release.mock.calls.length === 1), expect.toSatisfy((key: ReturnType<typeof vi.fn>) => key.mock.calls.length === 0)]);
  change.mockClear(); pointer('pointermove', 200); pointer('pointerup', 200);
  expect(change).not.toHaveBeenCalled();
  expect(split).toHaveFocus();
  // Without a drag the key is not the splitter's.
  fireEvent.keyDown(split, { key: 'Escape' });
  expect([change.mock.calls.length, outside.mock.calls.length]).toEqual([0, 1]);
});

it('a splitter removed mid-drag saves where the drag stopped (#823)', () => {
  const change = vi.fn();
  const { unmount } = render(<PaneSplitter label="columns" controls="pane" value={50} kept={[50, 50]} bounds={{ min: 34, max: 66 }} extent={1000} placement={{ left: 0, top: 0, width: 12, height: 600 }} onChange={change} />);
  const split = screen.getByRole('separator');
  split.setPointerCapture = vi.fn(); split.hasPointerCapture = () => true; split.releasePointerCapture = vi.fn();
  const pointer = (name: string, x: number) => {
    const event = new MouseEvent(name, { bubbles: true, button: 0, buttons: name === 'pointerup' ? 0 : 1, clientX: x });
    Object.defineProperty(event, 'pointerId', { value: 7 }); fireEvent(split, event);
  };
  pointer('pointerdown', 100); pointer('pointermove', 140); change.mockClear();
  unmount();
  expect(change.mock.calls).toEqual([[[54, 46], true]]);
});

/** One drag, one end: what each other input does to a drag that is at 60. */
it.each([
  ['the first button coming up while the second is held ends it', (fire: Fire) => { fire('pointermove', 180, { buttons: 2 }); }, true],
  ['focus that leaves the handle ends it', () => { screen.getByRole('button', { name: 'next' }).focus(); }, true],
  ['another finger leaves it alone', (fire: Fire) => { fire('pointerdown', 300, { id: 8 }); fire('pointermove', 320, { id: 8 }); fire('pointerup', 320, { id: 8, buttons: 0 }); fire('lostpointercapture', 320, { id: 8, buttons: 0 }); }, false],
  ['another finger that is cancelled leaves it alone', (fire: Fire) => { fire('pointerdown', 300, { id: 8 }); fire('pointercancel', 300, { id: 8, buttons: 0 }); fire('lostpointercapture', 300, { id: 8, buttons: 0 }); }, false],
  ['the second button of another pointer leaves it alone', (fire: Fire) => { fire('pointerdown', 300, { id: 9, button: 2, buttons: 2 }); }, false],
])('%s', (_, act, ends) => {
  const change = vi.fn();
  render(<><PaneSplitter label="columns" controls="pane" value={50} kept={[50, 50]} bounds={{ min: 34, max: 66 }} extent={1000} placement={{ left: 0, top: 0, width: 12, height: 600 }} onChange={change} /><button type="button">next</button></>);
  const split = screen.getByRole('separator');
  const held = new Set<number>();
  split.setPointerCapture = id => { held.add(id); }; split.hasPointerCapture = id => held.has(id); split.releasePointerCapture = id => { held.delete(id); };
  const fire: Fire = (name, x, { id = 7, button = 0, buttons = 1 } = {}) => {
    const event = new MouseEvent(name, { bubbles: true, button, buttons, clientX: x });
    Object.defineProperty(event, 'pointerId', { value: id }); fireEvent(split, event);
  };
  fire('pointerdown', 100); fire('pointermove', 200); change.mockClear();
  act(fire);
  expect(change.mock.calls).toEqual(ends ? [[[60, 40], true]] : []);
  expect(held.has(7)).toBe(!ends);
  change.mockClear();
  fire('pointermove', 150); fire('pointerup', 150, { buttons: 0 });
  expect(change.mock.calls).toEqual(ends ? [] : [[[55, 45], false], [[55, 45], true]]);
});

it('shows its focus in forced colours too, where a ring is not drawn', () => {
  render(<PaneSplitter label="columns" controls="pane" value={50} kept={[50, 50]} bounds={{ min: 34, max: 66 }} extent={1000} placement={{ left: 0, top: 0, width: 12, height: 600 }} onChange={vi.fn()} />);
  const { classList } = screen.getByRole('separator');
  expect(['forced-focus-outline', 'focus-visible:ring-2', 'outline-none', 'outline-hidden'].map(name => classList.contains(name))).toEqual([true, true, false, false]);
});
