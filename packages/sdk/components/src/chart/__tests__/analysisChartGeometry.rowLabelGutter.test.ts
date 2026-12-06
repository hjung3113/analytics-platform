// @vitest-environment node
import { afterEach, expect, it } from 'vitest';
import { ROW_LABEL_GUTTER, rowLabelGutter } from '../analysisChartGeometry';
import { setChartTextMeasurer } from '../chartTextMeasure';

/** The axis label is cut at gutter − 12 (`buildChartOption`'s y-axis label width). */
const LABEL_CUT = 12;
/** A face whose Latin capitals and digits draw 8px wide at the axis size: wider than the 7px estimate. */
const wideFace = (text: string) => [...text].length * 8;

afterEach(() => setChartTextMeasurer(undefined));

it("sizes an 'auto' plain-row gutter from the measured equipment ID, so «PHOTO0103» is not cut to «PHOTO01…» (#3638)", () => {
  setChartTextMeasurer(wideFace);
  const labels = ['PHOTO0103', 'PHOTO0105', 'PHOTO0111'];
  expect(rowLabelGutter('auto', labels) - LABEL_CUT).toBeGreaterThanOrEqual(wideFace('PHOTO0103'));
});

it("keeps the estimate where nothing measures and the 'auto' cap of the default gutter", () => {
  expect(rowLabelGutter('auto', ['PHOTO0103'])).toBe(9 * 7 + 20);
  setChartTextMeasurer(wideFace);
  expect(rowLabelGutter('auto', ['X'.repeat(40)])).toBe(ROW_LABEL_GUTTER);
});
