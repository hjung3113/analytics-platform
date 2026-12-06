// @vitest-environment jsdom
import { cleanup, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { renderOverview } from '../test-support';

const chart = (id: string) => JSON.parse(screen.getByTestId(id).textContent!) as { tooltipMode?: string; hideEmptyCategories?: boolean };

afterEach(cleanup);

// #3363 and #3364 (owner decisions 2026-11-30): HW Time bars show the hovered segment only and drop rows with no segment.
describe('HW Time bar chart options', () => {
  it.each([
    ['step 1', '', ['hw-current']],
    ['step 2', '&moduleType=PM', ['hw-current', 'hw-previous']],
    ['step 3', '&moduleType=PM&drillMotion=Pump', ['hw-current', 'hw-previous']],
  ])('%s turns on the item tooltip and hides empty rows', async (_step, search, ids) => {
    await renderOverview(search);
    for (const id of ids) expect(chart(id)).toMatchObject({ tooltipMode: 'item', hideEmptyCategories: true });
  });
});
