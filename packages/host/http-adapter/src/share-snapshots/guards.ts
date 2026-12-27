import {
  isShareSnapshotInput, SHARE_SNAPSHOT_ID_PATTERN,
  type Result, type ShareSnapshotIssued, type ShareSnapshotOpened, type ShareSnapshotOpenResult,
} from '@ap/contracts';
import { result, shape, type Guard } from '../answers.js';

const str: Guard = (v) => typeof v === 'string';
const epochMs: Guard = (v) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

const issued = shape<ShareSnapshotIssued>({ id: (v) => typeof v === 'string' && SHARE_SNAPSHOT_ID_PATTERN.test(v), expiresAt: epochMs });
const opened = shape<ShareSnapshotOpened>({ menuId: str, href: str, issuedAt: epochMs, expiresAt: epochMs }, {}, (v) => {
  const { issuedAt, expiresAt } = v as ShareSnapshotOpened;
  return expiresAt > issuedAt && isShareSnapshotInput(v);
});

export const responseGuards = {
  issue: result<Result<ShareSnapshotIssued>>(issued),
  open: result<ShareSnapshotOpenResult>(opened, ['unavailable'], {}),
  revoke: result<Result<null>>((v) => v === null),
};
