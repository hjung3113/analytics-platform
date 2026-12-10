import type { ActionOutcome, ActionResponse, Result, SavedViewDeletionReceipt } from '@ap/contracts';

function failureOutcome(result: Extract<Result<never>, { ok: false }>): ActionOutcome {
  switch (result.reason) {
    case 'unavailable': return 'unknown';
    case 'invalid': return result.detail === 'not-found' ? 'not_found' : 'invalid';
    case 'conflict':
    case 'forbidden':
      return result.reason;
  }
}

/** The legacy saved-view port carries no transport metadata. */
export function savedViewDeleteResponse(result: Result<SavedViewDeletionReceipt | null>): ActionResponse<SavedViewDeletionReceipt> {
  const data = result.ok ? result.value : null;
  return {
    outcome: result.ok ? 'ok' : failureOutcome(result),
    data,
    version: data === null ? null : String(data.version),
    fieldErrors: [],
    replayed: false,
    correlationId: '',
  };
}
