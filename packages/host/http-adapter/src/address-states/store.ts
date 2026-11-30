import { ADDRESS_STATE_ID_PATTERN, isAddressStateHref, type AddressStateStore } from '@ap/contracts';
import { commandGeneration, finishCommand, sendCommand, type CallContext } from '../calls/calls.js';
import { isOpenResult, isPutResult } from './guards.js';

const path = '/api/v1/platform/address-states/commands';
type Command = { op: 'open'; id: string } | { op: 'put'; href: string; id?: string | undefined };

export function createHttpAddressStates(context: CallContext): AddressStateStore {
  return {
    async put(href, options) {
      options?.signal?.throwIfAborted();
      const generation = commandGeneration(context);
      if (!isAddressStateHref(href)) return { ok: false, reason: 'invalid' };
      const { id, signal } = options ?? {};
      const reply = await sendCommand(context, path, { op: 'put', href, id } satisfies Command, signal);
      return finishCommand(context, reply, isPutResult, { generation, signal });
    },
    async open(id, signal) {
      signal?.throwIfAborted();
      const generation = commandGeneration(context);
      if (!ADDRESS_STATE_ID_PATTERN.test(id)) return { ok: false, reason: 'unavailable' };
      const reply = await sendCommand(context, path, { op: 'open', id } satisfies Command, signal);
      return finishCommand(context, reply, isOpenResult, { generation, signal });
    },
  };
}
