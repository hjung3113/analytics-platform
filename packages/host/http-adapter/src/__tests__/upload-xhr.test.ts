import { LOG_ARCHIVE_ENTRY_MAX_BYTES, UPLOAD_FILE_MAX_BYTES_BY_PROFILE } from '@ap/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeUploadXhr } from './fake-upload-xhr.js';
import { ACTION_OK, bootstrapBody, json, opaqueRedirect, ready } from './test-support.js';

const input = { file: new Blob(['a,b']), name: 'capture.csv', idempotencyKey: 'upload-key' };
const file = { id: 'f-1', name: input.name, size: 3, mimeType: 'text/csv' };
const success = { ...ACTION_OK, data: file };
const noResponse = () => new Promise<Response>(() => {});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('uploadFile XHR', () => {
  it('forwards computable progress and sends only XHR with the action headers', async () => {
    const fetchHandler = vi.fn(() => json(success));
    const upload = fakeUploadXhr(() => json(success));
    const { adapter } = await ready(fetchHandler, { base: 'https://platform.example' });
    const onProgress = vi.fn();
    const pending = adapter.uploadFile!({ ...input, onProgress });
    const request = upload.requests[0];
    expect(request).toBeDefined();
    request!.progress(1, 0, false);
    request!.progress(2, 12);
    request!.progress(8, 12);
    expect(onProgress.mock.calls).toEqual([[2, 12], [8, 12]]);
    expect(fetchHandler).not.toHaveBeenCalled();
    expect(upload.calls).toMatchObject([{
      method: 'POST', url: 'https://platform.example/api/v1/platform/files',
      headers: { Accept: 'application/json', 'X-CSRF-Token': 't1', 'Idempotency-Key': input.idempotencyKey, 'X-Correlation-Id': expect.stringMatching(/^req-/) },
    }]);
    expect(await pending).toEqual(success);
  });

  it('aborts XHR and rejects with AbortError when the signal is cancelled', async () => {
    const upload = fakeUploadXhr(noResponse);
    const { adapter } = await ready(() => json(success));
    const controller = new AbortController();
    const pending = adapter.uploadFile!(input, controller.signal);
    expect(upload.requests[0]).toBeDefined();
    controller.abort();
    expect(upload.requests[0]!.abort).toHaveBeenCalledOnce();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('aborts the upload wait after status zero while the shared bootstrap keeps running', async () => {
    vi.useFakeTimers();
    fakeUploadXhr(() => Response.error());
    let finishRecheck = () => {};
    const recheck = new Promise<Response>(resolve => { finishRecheck = () => resolve(opaqueRedirect()); });
    const boot = vi.fn().mockReturnValueOnce(json(bootstrapBody())).mockReturnValue(recheck);
    const onSessionLost = vi.fn();
    const { adapter, calls } = await ready(() => json(success), { onSessionLost }, boot);
    const controller = new AbortController();
    const settled = vi.fn();
    const pending = adapter.uploadFile!(input, controller.signal).then(() => settled('fulfilled'), settled);
    try {
      await vi.advanceTimersByTimeAsync(0);
      const bootstrapSignal = calls[1]?.init.signal;
      expect(bootstrapSignal?.aborted).toBe(false);
      controller.abort();
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: 'AbortError' }));
      expect(bootstrapSignal?.aborted).toBe(false);
    } finally {
      finishRecheck();
      await pending;
    }
    await vi.waitFor(() => expect(onSessionLost).toHaveBeenCalledOnce());
  });

  it.each([[30_000, 120_000], [125_000, 125_000]])('uses the existing default-profile deadline with host timeout %d', async (timeoutMs, deadline) => {
    vi.useFakeTimers();
    const upload = fakeUploadXhr(noResponse);
    const { adapter } = await ready(() => json(success), { timeoutMs });
    const pending = adapter.uploadFile!(input);
    expect(upload.requests[0]?.timeout).toBe(deadline);
    await vi.advanceTimersByTimeAsync(deadline - 1);
    expect(upload.requests[0]?.timedOut).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toMatchObject({ outcome: 'unknown', message: 'client_timeout' });
  });

  it.each([
    ['HTTP 401 from the API', () => json({ code: 'auth.session_invalid' }, { status: 401 })],
    ['a followed redirect', () => {
      const redirected = json(success);
      Object.defineProperty(redirected, 'url', { value: 'https://platform.example/auth/login' });
      return redirected;
    }],
    ['an HTML login page on the requested URL', () => new Response('<!doctype html><form></form>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } })],
    ['an opaque cross-origin failure', () => Response.error()],
  ] as const)('reports re-login and uses the shared session re-check for %s', async (_label, response) => {
    fakeUploadXhr(response);
    const onSessionLost = vi.fn();
    const boot = vi.fn().mockReturnValueOnce(json(bootstrapBody())).mockImplementation(opaqueRedirect);
    const { adapter, calls } = await ready(() => json(success), { onSessionLost }, boot);
    expect(await adapter.uploadFile!(input)).toMatchObject({ outcome: 'unknown', message: 'upload_relogin_required' });
    await vi.waitFor(() => expect(onSessionLost).toHaveBeenCalledOnce());
    expect(onSessionLost).toHaveBeenCalledWith({ reason: 'upload-interrupted' });
    expect(calls[1]?.init.redirect).toBe('manual');
  });

  it('keeps a status-zero failure with a live session as network_error', async () => {
    fakeUploadXhr(() => Response.error());
    const { adapter } = await ready(() => json(success));
    expect(await adapter.uploadFile!(input)).toMatchObject({ outcome: 'unknown', message: 'network_error' });
  });

  it.each([
    { status: 200, reason: 'busy', header: '5', delay: 5, outcome: 'error' },
    { status: 429, reason: 'rate_limit', header: '13', delay: 13, outcome: 'unknown' },
    { status: 429, reason: 'rate_limit', header: 'invalid', delay: undefined, outcome: 'unknown' },
  ])('carries upload capacity and delay for HTTP $status (Retry-After: $header)', async ({ status, reason, header, delay, outcome }) => {
    const refused = { ...ACTION_OK, outcome: 'error', data: null };
    fakeUploadXhr(() => json(refused, { status, headers: { 'Retry-After': header } }));
    const { adapter } = await ready(() => json(success));
    const result = await adapter.uploadFile!(input);
    expect(result.outcome).toBe(outcome);
    expect(result.capacity).toEqual(delay === undefined ? { reason } : { reason, retryAfterSeconds: delay });
  });

  it.each([200, 503])('leaves HTTP %d without a valid retry delay as an ordinary upload failure', async status => {
    fakeUploadXhr(() => json({ ...ACTION_OK, outcome: 'error', data: null }, { status }));
    const { adapter } = await ready(() => json(success));
    expect(await adapter.uploadFile!(input)).not.toHaveProperty('capacity');
  });

  it('preserves a judged conflict response using an injected XHR factory', async () => {
    const conflict = { ...ACTION_OK, outcome: 'conflict', data: null };
    fakeUploadXhr(() => json(conflict));
    const Xhr = globalThis.XMLHttpRequest;
    vi.stubGlobal('XMLHttpRequest', undefined);
    const { adapter } = await ready(() => json(success), { createUploadXhr: () => new Xhr() });
    expect(await adapter.uploadFile!(input)).toEqual(conflict);
  });
});

describe('log-archive uploads', () => {
  const archive = { ...input, name: 'hour.gz', profile: 'log-archive' as const };
  const entry = { name: 'hour.gz', order: 1, lineCount: 1, inflatedBytes: 3, sha256: 'a'.repeat(64) };
  const data = { ...file, name: archive.name, mimeType: 'application/gzip', sha256: 'b'.repeat(64), archiveEntries: [entry] };

  it('uses the archive endpoint and accepts compressed digest and entry metadata', async () => {
    const upload = fakeUploadXhr(() => json({ ...success, data }));
    const { adapter } = await ready(() => json(success));
    expect(await adapter.uploadFile!(archive)).toMatchObject({ outcome: 'ok', data });
    expect(upload.calls).toMatchObject([{ url: 'http://localhost/api/v1/platform/files/log-archive' }]);
  });

  it.each([
    ['unsafe path', { archiveEntries: [{ ...entry, name: '../log.txt' }] }],
    ['aggregate inflated cap', { archiveEntries: Array.from({ length: 17 }, (_, index) => ({
      ...entry, name: `${index}.txt`, order: index + 1, inflatedBytes: LOG_ARCHIVE_ENTRY_MAX_BYTES,
    })) }],
    ['compressed archive cap', { size: UPLOAD_FILE_MAX_BYTES_BY_PROFILE['log-archive'] + 1 }],
  ] as const)('rejects an archive receipt that violates the shared policy (%s)', async (_label, invalid) => {
    fakeUploadXhr(() => json({ ...success, data: { ...data, ...invalid } }));
    const { adapter } = await ready(() => json(success));
    expect(await adapter.uploadFile!(archive)).toMatchObject({ outcome: 'unknown', message: 'invalid_response' });
  });

  it.each([
    { ...data, archiveEntries: undefined },
    { ...data, archiveEntries: [{ ...entry, order: 2 }] },
    { ...data, sha256: undefined },
  ])('rejects a success response with missing or invalid archive metadata', async invalid => {
    fakeUploadXhr(() => json({ ...success, data: invalid }));
    const { adapter } = await ready(() => json(success));
    expect(await adapter.uploadFile!(archive)).toMatchObject({ outcome: 'unknown', message: 'invalid_response' });
  });
});
