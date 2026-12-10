// XHR exposes multipart progress. The edge blocks followable upload redirects. XHR classifies the final response.
import { isSafeCorrelationId } from './correlation.js';
import { parseRetryAfter } from './retry-after.js';
import type { Raw, SendRequest } from './transport.js';

export function sendUpload(
  url: string,
  formData: FormData,
  headers: Readonly<Record<string, string>>,
  requestId: string,
  createUploadXhr: (() => XMLHttpRequest) | undefined,
  { signal, timeoutMs, onProgress }: Pick<SendRequest, 'signal' | 'timeoutMs' | 'onProgress'>,
): Promise<Raw> {
  if (signal?.aborted) return Promise.resolve({ kind: 'aborted' });

  return new Promise(resolve => {
    try {
      const xhr = createUploadXhr ? createUploadXhr() : new XMLHttpRequest();
      const requestedUrl = new URL(url, globalThis.document?.baseURI ?? globalThis.location?.href);
      requestedUrl.hash = '';
      const abort = () => xhr.abort();
      const finish = (result: Raw) => {
        signal?.removeEventListener('abort', abort);
        xhr.upload.onprogress = null;
        resolve(result);
      };

      if (onProgress) {
        xhr.upload.onprogress = ({ lengthComputable, loaded, total }) => {
          if (lengthComputable) onProgress(loaded, total);
        };
      }
      xhr.onload = () => {
        const { status, responseURL, responseText } = xhr;
        const ok = status >= 200 && status < 300;
        const contentType = xhr.getResponseHeader('Content-Type')?.split(';', 1)[0]?.trim().toLowerCase();
        // This runs after any browser redirect handling and only classifies what came back.
        if ((responseURL && responseURL !== requestedUrl.href) || (status >= 300 && status < 400)
          || (ok && contentType === 'text/html')) {
          finish({ kind: 'redirect', correlationId: requestId });
          return;
        }
        if (status === 0) {
          finish({ kind: 'network', correlationId: requestId });
          return;
        }
        const headerId = xhr.getResponseHeader('X-Correlation-Id');
        const retryAfterSeconds = parseRetryAfter(xhr.getResponseHeader('Retry-After'));
        finish({
          kind: 'response', status, ok, text: responseText, correlationId: isSafeCorrelationId(headerId) ? headerId : requestId,
          ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
        });
      };
      xhr.onerror = () => finish({ kind: 'network', correlationId: requestId });
      xhr.ontimeout = () => finish({ kind: 'timeout', correlationId: requestId });
      xhr.onabort = () => finish({ kind: 'aborted' });

      xhr.open('POST', requestedUrl.href);
      xhr.timeout = timeoutMs;
      for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
      signal?.addEventListener('abort', abort, { once: true });
      try {
        xhr.send(formData);
      } catch {
        finish({ kind: 'network', correlationId: requestId });
      }
    } catch {
      // Browsers may reject request setup, and some non-browser hosts have no XHR.
      resolve({ kind: 'network', correlationId: requestId });
    }
  });
}
