import { useMemo } from 'react';
import { itemAt } from '../../itemAt';
import { rowAxisFont } from '../chartMarks';
import { fitAxisNames, othersIn, type OtherNames } from '../chartTextFit';
import { useChartFontGeneration } from '../chartTextMeasure';
import { useShownInputs } from '../usePanelShown';
import type { TimelineRows } from '../timelineTypes';

/** The name of a row in a gutter of this size. Each is measured when it is first drawn: there can be tens of thousands of rows. */
export function useRowNames(rows: TimelineRows['rows'], width: number, height: number): (row: number) => string {
  const generation = useChartFontGeneration({ enabled: true });
  const shown = useShownInputs({ rows, generation });
  return useMemo(() => {
    const whole = (row: number) => rows[row]?.label ?? '';
    // Without a document nothing measures, so a server writes the names whole; so does a panel that was never shown.
    if (typeof document === 'undefined' || shown?.rows !== rows) return whole;
    const fitted = new Map<number, string>(); let others: OtherNames | undefined, font: ReturnType<typeof rowAxisFont> | undefined;
    return (row: number) => {
      let name = fitted.get(row);
      if (name === undefined) {
        others ??= othersIn(rows.map(({ label }) => label));
        // Read once: a scroll adds rows while it changes the page, and each reading would work out the styles again.
        font ??= rowAxisFont();
        fitted.set(row, name = itemAt(fitAxisNames([whole(row)], { axis: 'row', width, height }, font, { all: true, others }), 0));
      }
      return name;
    };
  }, [rows, shown, width, height]);
}
