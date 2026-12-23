import { SHARE_SNAPSHOT_ID_PATTERN, type ShareSnapshotStore } from '@ap/contracts';
import type { Answer } from '../answers.js';
import { commandGeneration, finishCommand, sendCommand, type CallContext } from '../calls/calls.js';
import { responseGuards } from './guards.js';

const path = '/api/v1/platform/share-snapshots/commands';
const unavailable = { ok: false, reason: 'unavailable' } as const;

export function createHttpShareSnapshots(context: CallContext): ShareSnapshotStore {
  async function post<T>(
    command: { op: 'issue' | 'open' | 'revoke' } & Record<string, unknown>,
    answer: Answer<T>,
    signal?: AbortSignal,
  ): Promise<T | typeof unavailable> {
    try {
      const generation = commandGeneration(context);
      const reply = await sendCommand(context, path, command, signal);
      return answer.pick(finishCommand(context, reply, answer, { generation, signal }));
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
