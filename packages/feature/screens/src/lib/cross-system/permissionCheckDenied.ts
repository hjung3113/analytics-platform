import type { PermissionCheckResponse } from '../api/permission-reads';
import { withdrawsRecord } from '../query/refused-read';

/** Returns whether the check has a decided denial. */
export function isPermissionCheckDenied(
  check:
    | {
        data?: PermissionCheckResponse | undefined;
        isError?: boolean | undefined;
        error?: unknown;
      }
    | undefined,
): boolean {
  if (!check) return false;
  if (check.data !== undefined) return check.data.state !== 'approved';
  return Boolean(check.isError) && withdrawsRecord(check.error);
}
