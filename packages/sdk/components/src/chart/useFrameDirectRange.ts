import { useLayoutEffect, useRef, useState } from 'react';
import type { ChartDirectRangeOptions } from './ChartDirectRange';
import type { useFrameSelectionOutput } from './useFrameSelectionOutput';
import type { Selection, useChartRange } from './useChartRange';

type FrameOutput = ReturnType<typeof useFrameSelectionOutput>;

const sameRange = (a: Selection | null, b: Selection | null) => a?.from === b?.from && a?.to === b?.to;

/**
 * What a direct gesture does to the chart's one range (#4493). With a range output the output owns the range: a gesture only previews it, and
 * its result is one write on the same path as Brush. Without one, the consumer owns the range and a direct change clears the Brush range.
 */
export function useFrameDirectRange({ direct, output: { rangeOutput, selectionOutput, selection: drawn, writeRange }, outputKey, markRange, clearMark, rangeActions, settleDrag }: {
  direct: ChartDirectRangeOptions | undefined;
  output: FrameOutput;
  /** Which output the frame writes. A gesture on one output says nothing about another. */
  outputKey: string;
  /** Whether the shared chart marks hold a range of their own. */
  markRange: boolean;
  clearMark: (options: { replace: boolean }) => void;
  rangeActions: ReturnType<typeof useChartRange>['actions'];
  settleDrag: (range: Selection, commit: () => void) => void;
}) {
  // The consumer gets plain ends, not the output's own shape.
  const selection = drawn && { from: drawn.from, to: drawn.to };
  const published = selectionOutput.selection?.shape === 'range' ? selectionOutput.selection : null;
  // The whole output, not the drawn part: another range the axis cannot draw also ends the gesture.
  const base = JSON.stringify([outputKey, published?.from, published?.to]);
  // The range on screen that the output does not hold: a preview, or a written range the host has not handed back yet.
  const [unheld, setUnheld] = useState<{ range: Selection | null; base: string } | null>(null);
  if (unheld && unheld.base !== base) setUnheld(null);
  const previewing = useRef(false);
  const latest = useRef({ onChange: direct?.onChange, selection });
  useLayoutEffect(() => { latest.current = { onChange: direct?.onChange, selection }; });
  // An address change during a gesture ends it, so the consumer drops its preview too.
  useLayoutEffect(() => {
    if (!previewing.current) return;
    previewing.current = false;
    latest.current.onChange?.(latest.current.selection);
  }, [base]);

  if (!rangeOutput) return {
    value: selection ? null : direct?.value ?? null,
    onSettle: undefined,
    onChange: (next: Selection | null) => {
      if (selection || published || markRange) {
        rangeActions.clear();
        writeRange(null);
      }
      direct?.onChange(next);
    },
  };
  return {
    value: unheld ? unheld.range : selection,
    onChange: (next: Selection | null, source?: 'drag') => {
      previewing.current = source === 'drag';
      setUnheld(source === 'drag' ? { range: next, base } : null);
      // A cancelled gesture goes back to what the output holds now.
      if (source === 'drag') direct?.onChange(next, source);
      else direct?.onChange(selection);
    },
    onSettle: (next: Selection | null, by: 'pointer' | 'key') => {
      const commit = () => {
        previewing.current = false;
        if (next) rangeActions.categorySelect(next);
        else rangeActions.clear();
        const result = next || published ? writeRange(next) : undefined;
        if (markRange && result !== 'rejected') clearMark({ replace: result === 'written' });
        const held = sameRange(next, published);
        // Until a written range comes back the chart keeps showing it. A refused one is gone at once.
        setUnheld(result === 'written' && !held ? { range: next, base } : null);
        direct?.onChange(result === 'written' || held ? next : selection);
      };
      // Only a release under the pointer looks for its actions: a key press must not scroll the handle away.
      if (next && by === 'pointer') settleDrag(next, commit);
      else commit();
    },
  };
}
