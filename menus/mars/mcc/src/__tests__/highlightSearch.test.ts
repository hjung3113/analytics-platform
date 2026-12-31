import { expect, it } from 'vitest';
import { buildHighlightCandidates } from '../highlightSearch';
import type { MccWaferVisitRow } from '../endpoints';

it('offers wafers in the order they entered, those without a known time last', () => {
  const visit = (waferName: string, enteredAt: number | null) => ({ visitId: waferName, waferName, lotId: 'L1', enteredAt }) as MccWaferVisitRow;
  const visits = { visits: [visit('W9', null), visit('W2', 20), visit('W1', 10)] } as unknown as Parameters<typeof buildHighlightCandidates>[1];
  const summary = { modules: [], kinds: [] } as unknown as Parameters<typeof buildHighlightCandidates>[0];
  const names = buildHighlightCandidates(summary, visits, false, () => '').filter(each => each.target.field === 'wafer').map(each => each.target.name);
  expect(names).toEqual(['W1', 'W2', 'W9']);
});
