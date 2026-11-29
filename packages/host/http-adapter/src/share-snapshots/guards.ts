import {
  isRecord, isShareSnapshotHref, isWellFormedText, SHARE_SNAPSHOT_ID_PATTERN,
  type Result, type ShareSnapshotIssued, type ShareSnapshotOpened, type ShareSnapshotOpenResult,
} from '@ap/contracts';

const epochMs = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

function isIssued(value: unknown): value is ShareSnapshotIssued {
  return isRecord(value) && Object.keys(value).length === 2
    && typeof value.id === 'string' && SHARE_SNAPSHOT_ID_PATTERN.test(value.id) && epochMs(value.expiresAt);
}

function isOpened(value: unknown): value is ShareSnapshotOpened {
  return isRecord(value) && Object.keys(value).length === 4
    && typeof value.menuId === 'string' && value.menuId.trim().length > 0 && isWellFormedText(value.menuId)
    && isShareSnapshotHref(value.href) && isWellFormedText(value.href)
    && epochMs(value.issuedAt) && epochMs(value.expiresAt) && value.expiresAt > value.issuedAt;
}

function isSuccess<T>(value: unknown, isValue: (value: unknown) => value is T): value is { ok: true; value: T } {
  return isRecord(value) && Object.keys(value).length === 2 && value.ok === true && isValue(value.value);
}

type Failure = Extract<Result<never>, { ok: false }>;
const resultReasons: ReadonlySet<unknown> = new Set<Failure['reason']>(
  ['conflict', 'forbidden', 'invalid', 'unavailable'],
);
function isFailure(value: unknown): value is Failure {
  return isRecord(value) && value.ok === false && resultReasons.has(value.reason)
    && (Object.keys(value).length === 2 || (Object.keys(value).length === 3 && typeof value.detail === 'string'));
}

export const responseGuards = {
  issue: (value: unknown): value is Result<ShareSnapshotIssued> => isSuccess(value, isIssued) || isFailure(value),
  open: (value: unknown): value is ShareSnapshotOpenResult =>
    isSuccess(value, isOpened)
    || (isRecord(value) && Object.keys(value).length === 2 && value.ok === false && value.reason === 'unavailable'),
  revoke: (value: unknown): value is Result<null> =>
    isSuccess(value, (entry): entry is null => entry === null) || isFailure(value),
};
