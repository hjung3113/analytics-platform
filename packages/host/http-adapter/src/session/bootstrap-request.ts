import { newRequestId } from '../calls/correlation.js';
import { DEFAULT_TIMEOUT_MS, requestInit } from '../calls/request-init.js';
import { BOOTSTRAP_PATH } from './session.js';

export type BootstrapRequest = {
  url: string;
  correlationId: string;
  init: RequestInit;
  /** The adapter's default wait. Stop the request and drop its answer when nobody has taken it by then. */
  timeoutMs: number;
};

/**
 * The request `bootstrapHttpAdapter` sends first, for a page that sends it before the adapter's code has arrived. Hand its answer over
 * through `HttpAdapterOptions.fetch` and its id through `bootstrapCorrelationId`.
 */
export function bootstrapRequest(base = ''): BootstrapRequest {
  const correlationId = newRequestId();
  return { url: `${base}${BOOTSTRAP_PATH}`, correlationId, init: { method: 'GET', ...requestInit(correlationId) }, timeoutMs: DEFAULT_TIMEOUT_MS };
}
