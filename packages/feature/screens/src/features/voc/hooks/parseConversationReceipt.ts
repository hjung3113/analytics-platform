// Validates a VOC conversation command 2xx receipt before any success callback
// retires the idempotency key or clears the draft.
export function parseConversationReceipt<T>(
  entryKey: 'public_update' | 'reporter_reply' | 'internal_comment',
  vocId: string,
): (data: unknown) => T {
  return (data: unknown): T => {
    if (typeof data !== 'object' || data === null) {
      throw Object.assign(new Error('invalid conversation receipt'), {
        issues: [{ path: [], code: 'invalid_type' }],
      });
    }
    const record = data as Record<string, unknown>;
    const entry = record[entryKey];
    if (
      typeof entry !== 'object' ||
      entry === null ||
      typeof (entry as Record<string, unknown>).id !== 'string' ||
      (entry as Record<string, unknown>).id === ''
    ) {
      throw Object.assign(new Error('missing conversation entry id'), {
        issues: [{ path: [entryKey, 'id'], code: 'invalid_type' }],
      });
    }
    const voc = record.voc;
    if (
      typeof voc !== 'object' ||
      voc === null ||
      typeof (voc as Record<string, unknown>).id !== 'string' ||
      ((voc as Record<string, unknown>).id as string).toLowerCase() !== vocId.toLowerCase()
    ) {
      throw Object.assign(new Error('response voc.id differs from requested vocId'), {
        issues: [{ path: ['voc', 'id'], code: 'custom' }],
      });
    }
    return data as T;
  };
}
