import { ADDRESS_STATE_ID_PATTERN, isAddressStateHref, type AddressStateStore } from '@ap/contracts';
import { plainCall, TransportError, type CallContext } from '../calls/calls.js';
import { newRequestId } from '../calls/correlation.js';
import { isOpenResult, isPutResult } from './guards.js';

const path = '/api/v1/platform/address-states/commands';
type Command = { op: 'open'; id: string } | { op: 'put'; href: string; menuId: string; id?: string | undefined };

export function createHttpAddressStates(context: CallContext, menuIdFor?: (pathname: string) => string | undefined): AddressStateStore {
  function sessionGeneration() {
    const generation = context.store.generation();
    if (generation === null) throw new TransportError('session_expired', newRequestId());
    return generation;
  }

  async function post<T>(command: Command, guard: (value: unknown) => value is T, generation: number, signal?: AbortSignal): Promise<T> {
    const reply = await plainCall(context, {
      method: 'POST', path, body: { version: 1, ...command },
    }, { csrf: true, signal });
    signal?.throwIfAborted();
    if (context.store.generation() !== generation) {
      throw new TransportError('session_expired', reply.correlationId);
    }
    if (!guard(reply.value)) throw new TransportError('invalid_response', reply.correlationId);
    return reply.value;
  }

  return {
    async put(href, options) {
      options?.signal?.throwIfAborted();
      const generation = sessionGeneration();
      if (!isAddressStateHref(href)) return { ok: false, reason: 'invalid' };
      const menuId = menuIdFor?.(href.slice(0, href.indexOf('?')));
      if (menuId === undefined) return { ok: false, reason: 'invalid' };
      const { id, signal } = options ?? {};
      return post({ op: 'put', href, menuId, id }, isPutResult, generation, signal);
    },
    async open(id, signal) {
      signal?.throwIfAborted();
      const generation = sessionGeneration();
      if (!ADDRESS_STATE_ID_PATTERN.test(id)) return { ok: false, reason: 'unavailable' };
      return post({ op: 'open', id }, isOpenResult, generation, signal);
    },
  };
}
