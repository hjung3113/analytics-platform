/**
 * The exit request of an open Task request draft, for the ways out its owner has besides the draft's own close: it asks before written
 * text is lost, else proceeds at once. Null while no draft is open. An address change that replaces is not held, so the owner asks here first.
 */
export type LeaveDraft = { current: ((proceed: () => void) => void) | null };

export function leaveDraft(leave: LeaveDraft | undefined, proceed: () => void): void {
  if (leave?.current) leave.current(proceed);
  else proceed();
}
