export function isOlderUpdatedAt(incoming: string | undefined, existing: string | undefined): boolean {
  if (!incoming || !existing) return false;
  const inMs = Date.parse(incoming);
  const exMs = Date.parse(existing);
  return Number.isFinite(inMs) && Number.isFinite(exMs) && inMs < exMs;
}

export function isAtOrAfterUpdatedAt(
  candidate: string | undefined,
  target: string | undefined,
): boolean {
  if (!candidate || !target) return false;
  const candMs = Date.parse(candidate);
  const targetMs = Date.parse(target);
  return Number.isFinite(candMs) && Number.isFinite(targetMs) && !isOlderUpdatedAt(candidate, target);
}
