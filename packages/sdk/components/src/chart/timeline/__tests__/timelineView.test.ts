import { expect, it, vi } from 'vitest';
import { TimelineViewStore } from '../timelineView';

it('keeps one marked time across attachments and cancels a label hold on leave', () => {
  const view = new TimelineViewStore();
  const target = {
    apply: () => {}, revealBar: () => false, read: () => view.get(),
    effective: () => view.get(), limits: () => ({ domain: [0, 10_000] as const }),
  };
  const first = view.attach(target, 'one');
  const notice = vi.fn(), moves = vi.fn(), released = vi.fn();
  view.subscribeMark(notice);
  view.onMove(moves);
  first.setMark(3_000);
  const second = view.attach(target, 'one');
  expect(view.mark).toBe(3_000);
  first.setMark(2_000);
  const hold = second.takeMark(released);
  expect(hold?.start()).toBe(true);
  second.setMark(4_000);
  expect(view.begin('wheel')).toBe(false);
  expect(view.begin('key:ArrowLeft')).toBe(false);
  expect(view.back()).toBeUndefined();
  second.detach();
  expect(released).toHaveBeenCalledTimes(1);
  expect(moves).not.toHaveBeenCalled();
  expect(view.mark).toBe(3_000);
  const returned = view.attach(target, 'one');
  returned.revise('two');
  expect(notice.mock.calls).toEqual([[3_000], [4_000], [3_000], [null]]);
});
