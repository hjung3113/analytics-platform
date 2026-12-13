import type { FileAttachBatchDecision } from '@ap/components';
import { isUuid, type ApiResponse, type RoundLogInspectRow } from '@ap/contracts';
import { fileRefusalText } from './workspace-files.messages';

type FetchInspection = (params: { attachmentIds: string[] }, signal: AbortSignal) => Promise<ApiResponse<{ rows: RoundLogInspectRow[] }>>;

export async function inspectRoundUploads(fetch: FetchInspection, attachmentIds: string[], signal: AbortSignal) {
  if (!attachmentIds.every(isUuid) || new Set(attachmentIds).size !== attachmentIds.length) return;
  try {
    const response = await fetch({ attachmentIds }, signal);
    const rows = response.data?.rows;
    if (!signal.aborted && response.outcome === 'ok' && Array.isArray(rows) && rows.length === attachmentIds.length &&
      rows.every((row, index) => row?.attachmentId === attachmentIds[index] && typeof row.ok === 'boolean')) return rows;
  } catch {
    // Inspection returned no usable judgment. The caller keeps the uploaded receipts for retry.
  }
}

export function roundLogRefusals(rows: readonly RoundLogInspectRow[]): Extract<FileAttachBatchDecision, { status: 'refused' }> | undefined {
  const items = rows.flatMap(row => row.ok ? [] : [{ attachmentId: row.attachmentId, reason: fileRefusalText('logs', row.error?.code) }]);
  if (items.length) return { status: 'refused', items };
}
