/** A published layout revision is addressed by its layout and revision together. */
export function replayRevisionKey(layoutId: unknown, revision: unknown): string | undefined {
  return typeof layoutId === 'string' && typeof revision === 'string' ? JSON.stringify([layoutId, revision]) : undefined;
}
