import { isRecord, isUuid, ROUND_LOG_MAX_FILES, roundLogFileRef, roundLogFileResult, roundLogFiles, roundLogSampleSet, type FieldError, type RoundLogFileList } from '@ap/contracts';
import { inspectStagedRoundLogs, MockActionInvalid, MockActionNotFound, personRef, type RoleId } from '@ap/mock-server';

import { projectMaterialDeleteReason, reasonNamesFile } from '../endpoints';
import { ATTEMPT_ID, events, findMaterialProject, LIFECYCLE_PEOPLE, OPINION_ATTEMPT_ID, requests, rounds, rules } from './fixtures';
import { opinionRules } from './opinions';

type ReceivedLogs = { names: Map<string, string>; deleted: Set<string> };
const received = new Map<string, ReceivedLogs>();
export const resetReceivedLogs = () => received.clear();

export function roundLogIdErrors(ids: unknown): FieldError[] {
  const path = ['attachmentIds'];
  if (!Array.isArray(ids) || ids.length === 0) return [{ path, code: 'required' }];
  const errors = Array.from(ids, (id: unknown, index): FieldError[] => {
    if (typeof id !== 'string') return [{ path: [...path, String(index)], code: 'required' }];
    return isUuid(id) ? [] : [{ path: [...path, String(index)], code: 'malformed' }];
  }).flat();
  if (ids.length > ROUND_LOG_MAX_FILES) errors.push({ path, code: 'too_many' });
  else if (errors.length === 0 && new Set(ids.map((id: string) => id.toLowerCase())).size < ids.length) {
    errors.push({ path, code: 'duplicate' });
  }
  return errors;
}

export function roundLogOpenErrors(input: Record<string, unknown>): FieldError[] {
  const path = ['logUploads'];
  if (input.sampleSet !== undefined || !isRecord(input.logUploads)) return [{ path, code: 'malformed' }];
  const unknownKeys = Object.keys(input.logUploads).some(key => key !== 'attachmentIds');
  if (unknownKeys) return [{ path, code: 'unexpected_field' }];
  return roundLogIdErrors(input.logUploads.attachmentIds).map(error => ({ ...error, path: [...path, ...error.path] }));
}

export function mockRoundLogContents(actor: RoleId, ids: string[]) {
  const { rows } = inspectStagedRoundLogs(actor, ids);
  const accepted = rows.map(row => {
    if (!row.ok) {
      const path = row.error.code === 'log_total_too_large' ? ['projectId'] : ['logUploads', ...row.error.path];
      throw new MockActionInvalid([{ path, code: row.error.code }]);
    }
    return row;
  });
  const files = roundLogFiles(accepted);
  return { files, sampleSet: roundLogSampleSet(files), names: new Map(accepted.map(row => [row.attachmentId, row.fileName])) };
}

export function storeMockRoundLogs(roundId: string, names: Map<string, string>) {
  received.set(roundId, { names, deleted: new Set<string>() });
}

export function visibleMockLogRound(roundId: unknown, actor: RoleId) {
  const round = rounds.find(r => r.id === String(roundId).toLowerCase());
  return round && findMaterialProject(round.projectId, actor) ? round : undefined;
}

export function mockRoundLogDeleted(roundId: string, attachmentId: string): boolean {
  return received.get(roundId)?.deleted.has(attachmentId) ?? false;
}

export function readMockRoundLogs(roundId: unknown, actor: RoleId): RoundLogFileList | null {
  const round = visibleMockLogRound(roundId, actor);
  if (!round) return null;
  const completed = requests.filter(request => request.roundId === round.id).flatMap(request => request.attempts)
    .filter(attempt => attempt.outcome !== 'running')
    .sort((a, b) => Number(b.outcome === 'succeeded') - Number(a.outcome === 'succeeded')
      || (b.endedAt ?? '').localeCompare(a.endedAt ?? '') || b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id))[0];
  const rulesByAttempt = { [ATTEMPT_ID]: rules, [OPINION_ATTEMPT_ID]: opinionRules };
  const attemptRules = completed ? rulesByAttempt[completed.id] ?? [] : [];
  const evidence = attemptRules.filter(rule => rule.result === 'FAIL').flatMap(rule => rule.evidence);
  const rows = (round.receivedEntries ?? []).filter(entry => !mockRoundLogDeleted(round.id, entry.attachmentId)).map(entry => {
    const fileRef = roundLogFileRef(entry.attachmentId, entry.entryName);
    const cited = evidence.some(ref => ref.fileRef === fileRef && ref.fileSha256 === entry.contentSha256);
    return { ...entry, fileRef, result: roundLogFileResult(completed, cited) };
  });
  return { roundId: round.id, seq: round.seq, rows };
}

export function validateMockRoundLogDelete(input: Record<string, unknown>): FieldError[] {
  const errors: FieldError[] = [];
  const id = input.attachmentId;
  if (typeof id !== 'string') errors.push({ path: ['attachmentId'], code: 'required' });
  else if (!isUuid(id)) errors.push({ path: ['attachmentId'], code: 'malformed' });
  const reason = projectMaterialDeleteReason.safeParse(input.reason);
  if (!reason.success) errors.push(...reason.error.issues.map(issue => ({ path: ['reason'], code: issue.message })));
  return errors;
}

function archiveOwner(input: Record<string, unknown>) {
  const attachmentId = String(input.attachmentId).toLowerCase();
  return [...received].find(([, batch]) => batch.names.has(attachmentId));
}

export function mockRoundLogDeleteTargetVisible(input: Record<string, unknown>, actor: RoleId): boolean {
  const owner = archiveOwner(input);
  return !!owner && !!visibleMockLogRound(owner[0], actor);
}

export function deleteMockRoundLog(input: Record<string, unknown>, actor: RoleId) {
  const attachmentId = String(input.attachmentId).toLowerCase();
  const owner = archiveOwner(input);
  const round = owner && visibleMockLogRound(owner[0], actor);
  if (!owner || !round) throw new MockActionNotFound();
  const batch = owner[1];
  const name = batch.names.get(attachmentId);
  if (name === undefined || batch.deleted.has(attachmentId)) throw new MockActionNotFound();
  const reason = projectMaterialDeleteReason.parse(input.reason);
  if (reasonNamesFile(reason, name)) throw new MockActionInvalid([{ path: ['reason'], code: 'contains_file_name' }]);
  const eventId = crypto.randomUUID();
  batch.deleted.add(attachmentId);
  events.push({ id: crypto.randomUUID(), projectId: round.projectId, kind: 'round_log_file_deleted',
    actor: personRef(LIFECYCLE_PEOPLE, actor), at: new Date().toISOString(), before: {},
    after: { roundId: round.id, attachmentId, eventId }, reason: null });
  return { data: { eventId, attachmentId }, version: null };
}
