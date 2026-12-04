import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { useChartRange } from '../useChartRange';

it('renders the new Context with a fresh range, keeping Brush mode on', () => {
  const renders: ReturnType<typeof useChartRange>['state'][] = [];
  const { result, rerender } = renderHook((key: string) => {
    const range = useChartRange(key);
    renders.push(range.state);
    return range;
  }, { initialProps: 'before' });
  const selection = { from: 'a', to: 'b' };
  act(() => {
    const { actions } = result.current;
    actions.snapSelect({ range: selection, notice: 'partial' });
    actions.setPreview(selection);
    actions.setDraft(selection);
    actions.setZoom([20, 80]);
    actions.toggleBrush();
  });
  expect(result.current.state).toEqual({
    selection, preview: selection, rangeDraft: selection, clipNotice: 'partial', zoom: [20, 80], brushMode: true,
  });
  renders.length = 0;
  rerender('after');
  expect(renders[0]).toEqual({
    selection: null, preview: null, rangeDraft: null, clipNotice: null, zoom: [0, 100], brushMode: true,
  });
  rerender('before');
  expect(result.current.state).toEqual(renders[0]);
});

// #2742 C8: a ranked category axis keeps a still-valid draft across a refit; every other refit still clears it.
it('keeps the draft on a refit with keepDraft and clears it otherwise', () => {
  const { result } = renderHook(() => useChartRange());
  act(() => result.current.actions.setDraft({ from: 'b', to: 'c' }));
  act(() => result.current.actions.refit({ from: 'a', to: 'b' }, null, null, true));
  expect(result.current.state.rangeDraft).toEqual({ from: 'b', to: 'c' });
  act(() => result.current.actions.refit(null, null, null));
  expect(result.current.state.rangeDraft).toBeNull();
});
