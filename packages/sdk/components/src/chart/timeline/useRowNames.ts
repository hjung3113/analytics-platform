import { useMemo } from 'react';
import { itemAt } from '../../itemAt';
import { rowAxisFont } from '../chartMarks';
import { fitAxisNames, othersIn, type OtherNames } from '../chartTextFit';
import { measureChartText, useChartFontGeneration } from '../chartTextMeasure';
import { useShownInputs } from '../usePanelShown';
import type { GroupHeading, ShownRow } from './timelineFold';

/** What stands beside the name in a heading: the fold button and the gaps on both sides of the name. */
export const HEADING_ROOM = 28;
const HEADING_WEIGHT = 500;

/** The name of a row in a gutter of this size; a heading leaves room for its button and `countOf`. Each is measured when it is first drawn: there can be tens of thousands of rows. */
export function useRowNames(rows: readonly ShownRow[], width: number, height: number, countOf: (heading: GroupHeading) => string): (row: number) => string {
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
        others ??= othersIn(rows.flatMap(({ label, heading }) => heading ? [label, ...heading.rows.map(row => row.label)] : label));
        // Read once: a scroll adds rows while it changes the page, and each reading would work out the styles again.
        font ??= rowAxisFont();
        const heading = rows[row]?.heading, room = heading ? width - HEADING_ROOM - measureChartText(countOf(heading), font) : width;
        fitted.set(row, name = itemAt(fitAxisNames([whole(row)], { axis: 'row', width: room, height }, heading ? { ...font, fontWeight: HEADING_WEIGHT } : font, { all: true, others }), 0));
      }
      return name;
    };
  }, [rows, shown, width, height, countOf]);
}
