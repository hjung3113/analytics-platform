import { SHARE_SNAPSHOT_ID_PATTERN, type ShareSnapshotStore } from '@ap/contracts';
import { plainCall, TransportError, type CallContext } from '../calls/calls.js';
import { responseGuards } from './guards.js';

const path = '/api/v1/platform/share-snapshots/commands';
const unavailable = { ok: false, reason: 'unavailable' } as const;

export function createHttpShareSnapshots(context: CallContext): ShareSnapshotStore {
  async function post<T>(
    command: { op: string } & Record<string, unknown>,
    guard: (value: unknown) => value is T,
    signal?: AbortSignal,
  ): Promise<T> {
    const session = context.store.session();
    const csrf = context.store.csrfToken();
    const reply = await plainCall(context, {
      method: 'POST', path, body: { version: 1, ...command },
    }, { csrf: true, signal });
    if (context.store.session() !== session || context.store.csrfToken() !== csrf) {
      throw new TransportError('session_expired', reply.correlationId);
    }
    if (!guard(reply.value)) throw new TransportError('invalid_response', reply.correlationId);
    return reply.value;
  }

  async function write<T>(request: () => Promise<T>): Promise<T | typeof unavailable> {
    try {
      return await request();
    } catch {
      // Transport and response failures leave the write outcome unknown. Do not retry a mutation.
      return unavailable;
    }
  }

  return {
    issue: ({ menuId, href }) => write(() => post({ op: 'issue', input: { menuId, href } }, responseGuards.issue)),
    open: async (id, signal) => SHARE_SNAPSHOT_ID_PATTERN.test(id)
      ? post({ op: 'open', id }, responseGuards.open, signal)
      : unavailable,
    revoke: async (id) => SHARE_SNAPSHOT_ID_PATTERN.test(id)
      ? write(() => post({ op: 'revoke', id }, responseGuards.revoke))
      : unavailable,
  };
}
