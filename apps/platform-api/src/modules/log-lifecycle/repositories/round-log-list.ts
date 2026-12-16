import { roundLogFileRef, roundLogFileResult, type RoundLogFile, type RoundLogFileList } from '@ap/contract-schemas/log-archive-inspector';
import { and, eq, inArray, sql } from 'drizzle-orm';

import { roundLogFiles, validationRounds } from '../../../db/schema/log-lifecycle.js';
import type { Tx } from '../../../db/tx.js';
import { listAttachmentsByParent } from '../../attachments/index.js';
import { ref, type Viewer } from '../../log-knowledge/index.js';
import type { ClosedWire } from '../../menu-dispatch/types.js';
import { roundVisibleSql } from './access-visibility.js';

/** The caller supplies one snapshot for the permission, active attachments and attempt results. */
export async function listRoundLogFiles(tx: Tx, viewer: Viewer, roundId: string): Promise<RoundLogFileList | null> {
  const workspaceId = viewer.workspaceId;
  const r = validationRounds;
  const [round] = await tx.select({ seq: r.seq }).from(r)
    .where(and(eq(r.workspaceId, workspaceId), eq(r.id, roundId), roundVisibleSql(viewer, ref(r.id))));
  if (!round) return null;

  const active = await listAttachmentsByParent(tx, { workspaceId, parentKind: 'validation_round_log', parentId: roundId });
  if (!active.length) return { roundId, seq: round.seq, rows: [] };
  const f = roundLogFiles;
  // Prefer the latest success. If none succeeded, a terminal failed or expired attempt still makes the result unconfirmed.
  const { rows: attempts } = await tx.execute<{ id: string; verdict: string | null }>(sql`
    select a.id, a.verdict from log_lifecycle.execution_request q
      join log_lifecycle.execution_attempt a on a.workspace_id = q.workspace_id and a.request_id = q.id
    where q.workspace_id = ${workspaceId}::uuid and q.round_id = ${roundId}::uuid and a.outcome <> 'running'
    order by (a.outcome = 'succeeded') desc, a.ended_at desc nulls last, a.started_at desc, a.id desc
    limit 1`);
  const attempt = attempts[0];
  const citedByFailure = attempt?.verdict != null ? sql<boolean>`exists (
    select 1 from log_lifecycle.rule_result rr
      join log_lifecycle.rule_result_evidence ev on ev.workspace_id = rr.workspace_id and ev.rule_result_id = rr.id
    where rr.workspace_id = ${ref(f.workspaceId)} and rr.attempt_id = ${attempt.id}::uuid and rr.result = 'FAIL'
      and ev.file_ref = ${ref(f.attachmentId)}::text || '#' || ${ref(f.entryName)}
      and ev.file_sha256 = ${ref(f.contentSha256)}
  )` : sql<boolean>`false`;
  const entries = await tx.select({
    attachmentId: f.attachmentId, entryName: f.entryName, order: f.order, contentSha256: f.contentSha256,
    lineCount: f.lineCount, byteCount: f.byteCount, citedByFailure,
  }).from(f).where(and(eq(f.workspaceId, workspaceId), eq(f.roundId, roundId), inArray(f.attachmentId, active.map(a => a.id))))
    .orderBy(f.order);
  const checkedEntries = entries satisfies ClosedWire<
    (Omit<RoundLogFile, 'fileRef' | 'result'> & { citedByFailure: boolean })[],
    typeof entries
  >;
  const rows = checkedEntries.map(({ attachmentId, entryName, order, contentSha256, lineCount, byteCount, citedByFailure }) => ({
    attachmentId, entryName, order, contentSha256, lineCount, byteCount,
    fileRef: roundLogFileRef(attachmentId, entryName),
    result: roundLogFileResult(attempt, citedByFailure),
  }));
  const reply = { roundId, seq: round.seq, rows };
  return reply satisfies ClosedWire<RoundLogFileList, typeof reply>;
}
