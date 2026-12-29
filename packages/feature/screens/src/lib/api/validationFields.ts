/**
 * True when `error` carries a `validation.failed` envelope whose `detail.fields`
 * includes an entry with `path[0] === path` and `code === code`.
 * Safe for non-ApiError values (network TypeError, non-JSON SyntaxError, #561).
 */
export function hasValidationField(error: unknown, path: string, code: string): boolean {
  if (typeof error !== 'object' || error === null || !('envelope' in error)) return false;
  const envelope = (error as { envelope?: { code?: unknown; detail?: { fields?: unknown } } })
    .envelope;
  if (envelope?.code !== 'validation.failed') return false;
  const fields = envelope.detail?.fields;
  if (!Array.isArray(fields)) return false;
  return fields.some(
    (field) =>
      typeof field === 'object' &&
      field !== null &&
      'code' in field &&
      'path' in field &&
      (field as { code?: unknown }).code === code &&
      Array.isArray((field as { path?: unknown }).path) &&
      (field as { path: unknown[] }).path[0] === path,
  );
}
