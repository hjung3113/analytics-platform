import { isRecord, isUuid, ROUND_LOG_MAX_FILES, roundLogFiles, roundLogSampleSet, type FieldError } from '@ap/contracts';
import { inspectStagedRoundLogs, MockActionInvalid, type RoleId } from '@ap/mock-server';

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
  const files = roundLogFiles(rows.map(row => {
    if (!row.ok) {
      const path = row.error.code === 'log_total_too_large' ? ['projectId'] : ['logUploads', ...row.error.path];
      throw new MockActionInvalid([{ path, code: row.error.code }]);
    }
    return row;
  }));
  return { files, sampleSet: roundLogSampleSet(files) };
}
