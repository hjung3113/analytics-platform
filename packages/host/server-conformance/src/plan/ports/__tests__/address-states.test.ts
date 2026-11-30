import { expect, it } from 'vitest';
import { SHARE_SNAPSHOT_HREF_MAX_BYTES, type AddressStateStore } from '@ap/contracts';
import { planAddressStateChecks } from '../address-states';

it('detects a put implementation that accepts every claimed id and ignores the byte cap', async () => {
  const store: AddressStateStore = {
    put: async (_href, options) => ({ ok: true, value: { id: options?.id ?? '0000000000000000' } }),
    open: async () => ({ ok: false, reason: 'unavailable' }),
  };
  const checks = planAddressStateChecks({ href: '/mars/report?v=1', menuId: 'report', writer: store, other: store });
  const failures = [];
  for (const check of checks.filter(check => check.mode !== 'skipped')) {
    failures.push(await check.run());
  }
  expect(failures).toContain('put returned an id that differs from SHA-256');
  expect(failures).toContain('put accepted a mismatched id');
  expect(failures).toContain(`put accepted more than ${SHARE_SNAPSHOT_HREF_MAX_BYTES} bytes`);
});
