import { vi } from 'vitest';
import type { Call, Handler } from './test-support.js';

/** Simulates browser events and the native timeout without sending a request. */
export function fakeUploadXhr(handler: Handler) {
  const calls: Call[] = [];
  const requests: FakeUploadXhr[] = [];
  class FakeUploadXhr {
    upload = { onprogress: null as ((event: Pick<ProgressEvent, 'loaded' | 'total' | 'lengthComputable'>) => void) | null };
    timeout = 0;
    status = 0;
    responseURL = '';
    responseText = '';
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    ontimeout: (() => void) | null = null;
    onabort: (() => void) | null = null;
    timedOut = false;
    private timer?: ReturnType<typeof setTimeout>;
    private headers = new Headers();
    private method = '';
    private url = '';
    private requestHeaders: Record<string, string> = {};
    private finished = false;

    open(method: string, url: string) {
      this.method = method;
      this.url = url;
    }

    setRequestHeader(key: string, value: string) {
      this.requestHeaders[key] = value;
    }

    getResponseHeader(key: string) {
      return this.headers.get(key);
    }

    send(body: FormData) {
      const url = new URL(this.url, globalThis.location.href);
      const call: Call = {
        method: this.method, url: this.url, path: url.pathname, search: url.search,
        body: undefined, headers: this.requestHeaders, init: { body },
      };
      calls.push(call);
      requests.push(this);
      this.timer = setTimeout(() => {
        this.timedOut = true;
        this.finish(this.ontimeout);
      }, this.timeout);
      void (async () => {
        try {
          const response = await handler(call);
          if (response.status === 0) {
            this.finish(this.onerror);
            return;
          }
          this.status = response.status;
          this.responseURL = response.url || url.href;
          this.headers = response.headers;
          this.responseText = await response.text();
          this.finish(this.onload);
        } catch {
          this.finish(this.onerror);
        }
      })();
    }

    progress(loaded: number, total: number, lengthComputable = true) {
      this.upload.onprogress?.({ loaded, total, lengthComputable });
    }

    abort = vi.fn(() => this.finish(this.onabort));

    private finish(handler: (() => void) | null) {
      if (this.finished) return;
      this.finished = true;
      clearTimeout(this.timer);
      handler?.();
    }
  }
  vi.stubGlobal('location', new URL('http://localhost'));
  vi.stubGlobal('XMLHttpRequest', FakeUploadXhr);
  return { calls, requests };
}
