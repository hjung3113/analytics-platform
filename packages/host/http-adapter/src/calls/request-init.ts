/** How long a call waits for its whole answer unless the host sets `HttpAdapterOptions.timeoutMs`. */
export const DEFAULT_TIMEOUT_MS = 30_000;

/** What every JSON request carries, whoever sends it: `transport.ts`, or a page that asks for the session early (`bootstrapRequest`). */
export const requestInit = (correlationId: string) => ({
  headers: { Accept: 'application/json', 'X-Correlation-Id': correlationId },
  credentials: 'same-origin',
  redirect: 'manual',
}) as const satisfies RequestInit;
