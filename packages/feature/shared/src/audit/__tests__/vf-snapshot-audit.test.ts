import { expect, it } from 'vitest';

import { LOG_LIFECYCLE_AUDIT_EVENT_DETAIL_SCHEMAS } from '../log-lifecycle.js';

it('validates the body-free first VF snapshot audit receipt', () => {
  const schema = LOG_LIFECYCLE_AUDIT_EVENT_DETAIL_SCHEMAS['lifecycle.vf_snapshot.recorded'];
  const detail = { attemptNo: 1, verdictRevision: 'rev-1', itemCount: 0, followupId: null };
  expect(schema.safeParse(detail).success).toBe(true);
  expect(schema.safeParse({ ...detail, items: [] }).success).toBe(false);
  expect(schema.safeParse({ ...detail, attemptNo: 0 }).success).toBe(false);
  expect(schema.safeParse({ ...detail, itemCount: -1 }).success).toBe(false);
});
