import { and, gt, isNull, or, type SQL } from 'drizzle-orm';

import { permissionGrants } from '../../db/schema/permission.js';

export function activeGrantPredicate(cutoff: Date | SQL) {
  return and(
    isNull(permissionGrants.revokedAt),
    isNull(permissionGrants.supersededAt),
    or(isNull(permissionGrants.expiresAt), gt(permissionGrants.expiresAt, cutoff)),
  );
}
