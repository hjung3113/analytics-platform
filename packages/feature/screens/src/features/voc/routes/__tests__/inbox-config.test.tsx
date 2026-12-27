import { cleanup, render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ReporterStatusBadge, type ReporterFacingStatusEnum } from '../../../../ui/badges/ReporterStatusBadge';
import { FILTER_CATEGORIES } from '../inbox-config';

const STATUSES: ReporterFacingStatusEnum[] = ['received', 'reviewing', 'assigned', 'progress', 'prep', 'resolved', 'reopened', 'closed'];

describe('Inbox «상태» filter (#4784)', () => {
  const options = FILTER_CATEGORIES.find((category) => category.key === 'filter.reporterStatus')?.options ?? [];

  it('keeps the address values and their order', () => {
    expect(options.map((option) => option.value)).toEqual(STATUSES);
  });

  it.each(STATUSES)('names %s as the row badge does', (status) => {
    const { container } = render(<ReporterStatusBadge status={status} />);
    const badge = container.textContent;
    cleanup();
    expect(badge).toBeTruthy();
    expect(options.find((option) => option.value === status)?.label).toBe(badge);
  });
});
