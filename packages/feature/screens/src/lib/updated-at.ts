export function isOlderUpdatedAt(incoming: string | undefined, existing: string | undefined): boolean {
  if (!incoming || !existing) return false;
  const inMs = Date.parse(incoming);
  const exMs = Date.parse(existing);
  return Number.isFinite(inMs) && Number.isFinite(exMs) && inMs < exMs;
}
