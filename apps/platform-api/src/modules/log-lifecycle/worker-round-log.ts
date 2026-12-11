import { parseRoundLogFileRef } from '@ap/contract-schemas/log-archive-inspector';
import { and, eq, sql } from 'drizzle-orm';

import type { Tx } from '../../db/tx.js';
import { roundLogFiles } from '../../db/schema/log-lifecycle.js';
import { HttpError } from '../../lib/errors.js';
import type { AttachmentsService } from '../attachments/index.js';
import type { QueueServiceDeps } from './queue-service.js';
import { getAttempt, lockRequest, subjectOf } from './repositories/queue-write.js';
import { LeaseLostError } from './worker-refusals.js';
import { createWorkerWrite, type TokenWorkerCaller } from './worker-token.js';

const missing = () => new HttpError('not_found.record', 'Round log file not found');

async function requireLiveLease(tx: Tx, leaseExpiresAt: Date | null) {
  const result = await tx.execute<{ live: boolean }>(
    sql`select clock_timestamp() < ${leaseExpiresAt?.toISOString() ?? null}::timestamptz as live`,
  );
  if (!result.rows[0]?.live) throw new LeaseLostError('the attempt lease has ended');
}

export function createWorkerRoundLogReader(deps: QueueServiceDeps & Pick<AttachmentsService, 'streamWorkerRoundLog'>) {
  const workerWrite = createWorkerWrite(deps);
  return async (caller: TokenWorkerCaller, requestId: string, attemptNo: number, order: number, signal: AbortSignal) => {
    async function locate(tx: Tx) {
      const request = await lockRequest(tx, caller.workspaceId, requestId, caller, true);
      if (!request?.roundId) throw missing();
      if (request.state !== 'claimed' || request.attemptCount !== attemptNo || request.claimedByActorId !== caller.actorId) {
        throw new LeaseLostError('this request is not leased to this worker attempt');
      }
      const attempt = await getAttempt(tx, requestId, attemptNo);
      if (attempt?.workerActorId !== caller.actorId || attempt.outcome !== 'running') {
        throw new LeaseLostError('this request is not leased to this worker attempt');
      }
      await requireLiveLease(tx, request.leaseExpiresAt);
      return { roundId: request.roundId, request };
    }

    const { roundId, attachmentId, entry } = await workerWrite(caller, async tx => {
      const { roundId, request } = await locate(tx);
      const subject = await subjectOf(tx, caller.workspaceId, request, caller);
      const sample = subject?.sampleSet.files.find(file => file.order === order);
      if (subject?.sampleSet.sourceOwner !== 'platform-attachment' || !sample) throw missing();
      const ref = parseRoundLogFileRef(sample.fileRef);
      if (!ref) throw missing();
      const [entry] = await tx.select({
        entryName: roundLogFiles.entryName, byteCount: roundLogFiles.byteCount,
        lineCount: roundLogFiles.lineCount, contentSha256: roundLogFiles.contentSha256,
      }).from(roundLogFiles).where(and(
        eq(roundLogFiles.workspaceId, caller.workspaceId), eq(roundLogFiles.roundId, roundId),
        eq(roundLogFiles.attachmentId, ref.attachmentId), eq(roundLogFiles.entryName, ref.entryName),
        eq(roundLogFiles.contentSha256, sample.sha256),
      )).limit(1);
      if (!entry) throw missing();
      return { roundId, attachmentId: ref.attachmentId, entry };
    });
    const result = await deps.streamWorkerRoundLog({
      roundId, attachmentId, entry, signal,
      admission: {
        via: 'worker',
        actor: { workspace_id: caller.workspaceId, actor_id: caller.actorId },
        withLease: (run, admit) => workerWrite(caller, async tx => {
          const { request } = await locate(tx);
          const result = await admit(tx);
          await requireLiveLease(tx, request.leaseExpiresAt);
          return result;
        }, run),
      },
      recheckLease: run => workerWrite(caller, async tx => { await locate(tx); }, run),
    });
    if (!result.ok) {
      if (result.code === 'preview.not_found') throw missing();
      throw new HttpError('storage.unavailable', 'Round log entry could not be verified or read');
    }
    return { stream: result.stream, sha256: entry.contentSha256, byteCount: entry.byteCount };
  };
}
