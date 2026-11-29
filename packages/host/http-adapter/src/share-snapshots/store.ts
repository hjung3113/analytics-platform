import { SHARE_SNAPSHOT_ID_PATTERN, type ShareSnapshotStore } from '@ap/contracts';
import { plainCall, TransportError, type CallContext } from '../calls/calls.js';
import { newRequestId } from '../calls/correlation.js';
import { responseGuards } from './guards.js';

const path = '/api/v1/platform/share-snapshots/commands';
const unavailable = { ok: false, reason: 'unavailable' } as const;

export function createHttpShareSnapshots(context: CallContext): ShareSnapshotStore {
  async function post<T>(
    command: { op: 'issue' | 'open' | 'revoke' } & Record<string, unknown>,
    guard: (value: unknown) => value is T,
    signal?: AbortSignal,
  ): Promise<T | typeof unavailable> {
    try {
      const generation = context.store.generation();
      if (generation === null) throw new TransportError('session_expired', newRequestId());
      const reply = await plainCall(context, {
        method: 'POST', path, body: { version: 1, ...command },
      }, { csrf: true, signal });
      if (context.store.generation() !== generation) {
        throw new TransportError('session_expired', reply.correlationId);
      }
      if (!guard(reply.value)) throw new TransportError('invalid_response', reply.correlationId);
      return reply.value;
    } catch (error) {
      if (command.op === 'open') throw error;
      // Transport and response failures leave the write outcome unknown. Do not retry a mutation.
      return unavailable;
    }
  }

  return {
    issue: ({ menuId, href }) => post({ op: 'issue', input: { menuId, href } }, responseGuards.issue),
    open: (id, signal) => SHARE_SNAPSHOT_ID_PATTERN.test(id)
      ? post({ op: 'open', id }, responseGuards.open, signal)
      : Promise.resolve(unavailable),
    revoke: (id) => SHARE_SNAPSHOT_ID_PATTERN.test(id)
      ? post({ op: 'revoke', id }, responseGuards.revoke)
      : Promise.resolve(unavailable),
  };
}
