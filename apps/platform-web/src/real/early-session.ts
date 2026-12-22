import { bootstrapRequest, type HttpAdapterOptions } from '@ap/http-adapter';

/**
 * The first session read, sent before the start file has arrived (#4550). `askEarlySession` runs in a script of its own
 * (`early-session-script.ts`, added by `scripts/early-session.ts`) and `takeEarlySession` in the app. Either can run first, so one page
 * record decides: whoever comes first asks, and once the app has taken it nothing is asked early any more.
 */
type EarlySession = { url: string; correlationId: string; response: Promise<Response>; abort: () => void };

declare global {
  interface Window { __platformEarlySession?: EarlySession | 'closed' }
}

export function askEarlySession(): void {
  if (window.__platformEarlySession !== undefined) return;
  const { url, correlationId, init } = bootstrapRequest();
  const controller = new AbortController();
  const response = fetch(url, { ...init, signal: controller.signal });
  // The app may take a failure late or never; whoever takes it still sees it.
  response.catch(() => undefined);
  window.__platformEarlySession = { url, correlationId, response, abort: () => controller.abort() };
}

/** The adapter options that use the early answer for the first request; none when nothing was asked early. */
export function takeEarlySession(): Pick<HttpAdapterOptions, 'fetch' | 'bootstrapCorrelationId'> {
  const early = window.__platformEarlySession;
  window.__platformEarlySession = 'closed';
  if (early === undefined || early === 'closed') return {};
  let untaken = true;
  return {
    bootstrapCorrelationId: early.correlationId,
    fetch: (input, init) => {
      if (!untaken) return fetch(input, init);
      untaken = false;
      if (input !== early.url || init?.method !== 'GET') {
        early.abort();
        return fetch(input, init);
      }
      // The caller's signal keeps stopping the early request while its body arrives.
      const signal = init.signal;
      if (signal?.aborted) early.abort();
      else signal?.addEventListener('abort', early.abort, { once: true });
      return early.response.catch((error: unknown) => {
        if (signal?.aborted) throw error;
        return fetch(input, init);
      });
    },
  };
}
