import { ADDRESS_STATE_ID_PATTERN, isAddressStateHref, type AddressStateOpenResult, type Result } from '@ap/contracts';
import { result, shape } from '../answers.js';

export const putResult = result<Result<{ id: string }>>(
  shape({ id: (v) => typeof v === 'string' && ADDRESS_STATE_ID_PATTERN.test(v) }),
  ['invalid', 'conflict', 'unavailable'], {},
);

export const openResult = result<AddressStateOpenResult>(shape({ href: isAddressStateHref }), ['unavailable'], {});
