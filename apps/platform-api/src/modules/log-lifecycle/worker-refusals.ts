// The worker routes' own refusal types. Their own file so `worker-token.ts` (the worker transaction boundary, #3431) can tell
// them apart from database errors without importing the services that use it. Re-exported by `queue-service.ts` and
// `opinion-service.ts`, where callers have always found them.

export class LeaseLostError extends Error {
  constructor(message = 'the lease of this attempt is gone') {
    super(message);
    this.name = 'LeaseLostError';
  }
}

/** The attempt did not end `succeeded`: answered by the route as `409 conflict.attempt_not_succeeded` (a queue-local code). */
export class AttemptNotSucceededError extends Error {
  constructor(message = 'opinions attach to a succeeded attempt only') {
    super(message);
    this.name = 'AttemptNotSucceededError';
  }
}
