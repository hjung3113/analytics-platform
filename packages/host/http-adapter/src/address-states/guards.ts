import { ADDRESS_STATE_ID_PATTERN, isAddressStateHref, isRecord, type AddressStateOpenResult, type Result } from '@ap/contracts';

export function isPutResult(value: unknown): value is Result<{ id: string }> {
  if (!isRecord(value) || Object.keys(value).length !== 2) return false;
  if (value.ok === false) return value.reason === 'invalid' || value.reason === 'conflict' || value.reason === 'unavailable';
  return value.ok === true && isRecord(value.value) && Object.keys(value.value).length === 1
    && typeof value.value.id === 'string' && ADDRESS_STATE_ID_PATTERN.test(value.value.id);
}

export function isOpenResult(value: unknown): value is AddressStateOpenResult {
  if (!isRecord(value) || Object.keys(value).length !== 2) return false;
  if (value.ok === false) return value.reason === 'unavailable';
  if (value.ok !== true || !isRecord(value.value) || Object.keys(value.value).length !== 1) return false;
  return isAddressStateHref(value.value.href);
}
