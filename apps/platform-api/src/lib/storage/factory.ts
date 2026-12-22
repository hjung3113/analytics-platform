// Singleton factory for the S3-compatible storage backend.
//
// `getStorage()` returns a lazy proxy that defers `STORAGE_S3_*` env parsing
// and `new S3Client({...})` construction until the first `put/get/delete/exists`
// call. This keeps `buildServer()` boot cheap for tests and dev runs that
// never touch attachments — env validation still throws loudly, just on
// first real use instead of at module import time (Slice 3 #22 hotfix).
// `__resetStorageForTests()` clears the cache so unit tests can re-exercise
// env parsing without leaking instances across files.
//
// Logging (FO ADR-0013, amended 2026-09-22): when the singleton is first
// materialized (first method call) we emit ONE structured line through the
// optional `JobLog` passed by the caller — `storage: materialized` with the
// bucket, endpoint ORIGIN, region, and force_path_style. The raw endpoint is
// never logged (it may carry userinfo) and keys are never logged. Without a
// logger, nothing is logged — no console fallback on a product path.

import type { JobLog } from '../job-log.js';
import type { StorageBackend } from './index.js';
import {
  DEFAULT_S3_CONNECT_TIMEOUT_MS,
  DEFAULT_S3_REQUEST_TIMEOUT_MS,
  type S3CompatConfig,
  S3CompatStorageBackend,
} from './s3-compat.js';

const REDACTED = '***REDACTED***';

export interface StorageEnv {
  STORAGE_S3_ENDPOINT?: string | undefined;
  STORAGE_S3_REGION?: string | undefined;
  STORAGE_S3_BUCKET?: string | undefined;
  STORAGE_S3_ACCESS_KEY_ID?: string | undefined;
  STORAGE_S3_SECRET_ACCESS_KEY?: string | undefined;
  STORAGE_S3_FORCE_PATH_STYLE?: string | undefined;
  STORAGE_S3_REQUEST_TIMEOUT_MS?: string | undefined;
  STORAGE_S3_CONNECT_TIMEOUT_MS?: string | undefined;
  // An environment bag carries arbitrary other keys. Without this, every
  // property is optional and TypeScript's weak-type check rejects
  // `process.env` outright (TS2559) for sharing no declared property with
  // this interface — which is exactly what `cli/storage-bootstrap.ts` passes.
  [key: string]: string | undefined;
}

function parseTimeoutMs(name: string, raw: string | undefined, fallback: number): number {
  const trimmed = raw?.trim();
  if (trimmed === undefined || trimmed === '') return fallback;
  const value = Number(trimmed);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`storage: ${name} must be a positive integer (milliseconds)`);
  }
  return value;
}

/** Pure env → config parser. Throws on missing required fields. Exported for tests. */
export function parseStorageEnv(env: StorageEnv): S3CompatConfig {
  const endpoint = env.STORAGE_S3_ENDPOINT?.trim();
  const region = env.STORAGE_S3_REGION?.trim();
  const bucket = env.STORAGE_S3_BUCKET?.trim();
  const accessKeyId = env.STORAGE_S3_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.STORAGE_S3_SECRET_ACCESS_KEY?.trim();
  const forcePathStyleRaw = env.STORAGE_S3_FORCE_PATH_STYLE?.trim().toLowerCase();

  const missing: string[] = [];
  if (!endpoint) missing.push('STORAGE_S3_ENDPOINT');
  if (!region) missing.push('STORAGE_S3_REGION');
  if (!bucket) missing.push('STORAGE_S3_BUCKET');
  if (!accessKeyId) missing.push('STORAGE_S3_ACCESS_KEY_ID');
  if (!secretAccessKey) missing.push('STORAGE_S3_SECRET_ACCESS_KEY');
  if (missing.length > 0) {
    throw new Error(`storage: missing required env: ${missing.join(', ')}`);
  }

  // `STORAGE_S3_FORCE_PATH_STYLE=true` is required for MinIO. Default true to
  // match the dev/prod target (#22 D-02). Accept '1'/'true'/'yes' as truthy.
  const forcePathStyle =
    forcePathStyleRaw === undefined ||
    forcePathStyleRaw === '' ||
    forcePathStyleRaw === '1' ||
    forcePathStyleRaw === 'true' ||
    forcePathStyleRaw === 'yes';

  return {
    // Non-null assertions are safe: we returned above on `missing.length > 0`.
    endpoint: endpoint as string,
    region: region as string,
    bucket: bucket as string,
    accessKeyId: accessKeyId as string,
    secretAccessKey: secretAccessKey as string,
    forcePathStyle,
    requestTimeoutMs: parseTimeoutMs(
      'STORAGE_S3_REQUEST_TIMEOUT_MS',
      env.STORAGE_S3_REQUEST_TIMEOUT_MS,
      DEFAULT_S3_REQUEST_TIMEOUT_MS,
    ),
    connectTimeoutMs: parseTimeoutMs(
      'STORAGE_S3_CONNECT_TIMEOUT_MS',
      env.STORAGE_S3_CONNECT_TIMEOUT_MS,
      DEFAULT_S3_CONNECT_TIMEOUT_MS,
    ),
  };
}

/**
 * Returns a representation of the config with the secret redacted. Used for
 * the boot log line and as the `toString`/inspect hook so accidental
 * `console.log(config)` calls cannot leak the secret.
 */
export function redactConfig(cfg: S3CompatConfig): Record<string, unknown> {
  return {
    endpoint: cfg.endpoint,
    region: cfg.region,
    bucket: cfg.bucket,
    accessKeyId: cfg.accessKeyId,
    secretAccessKey: REDACTED,
    forcePathStyle: cfg.forcePathStyle,
    requestTimeoutMs: cfg.requestTimeoutMs,
    connectTimeoutMs: cfg.connectTimeoutMs,
  };
}

let cachedBackend: StorageBackend | null = null;

export interface GetStorageOptions {
  /**
   * Structured job log (FO ADR-0013). Honored only on the call that CREATES the
   * cached singleton — later `getStorage()` calls return the same proxy and
   * ignore their opts. The runner (entrypoints/run-core-server.ts) supplies the
   * resolver and the attachment-purge registrar (composition/core-jobs.ts) makes
   * the first call, with `{ log: jobLog }`, so the `storage: materialized` line
   * lands on the root logger. With `JOBS_DISABLED` that registrar is skipped and
   * the server builder's bare `getStorage()` may create the singleton: no line.
   */
  log?: JobLog;
}

/**
 * Returns a lazy proxy over the real storage backend. The proxy defers env
 * parsing + `S3Client` construction until the first method call so that boot
 * paths (and integration tests that inject their own storage via
 * `buildServer({ storage })`) do not crash on missing `STORAGE_S3_*` env.
 *
 * Env validation still throws — just at first use, not at import time. The
 * thrown error preserves the existing `storage: missing required env: ...`
 * message so callers / tests can match on it.
 */
export function getStorage(
  env: StorageEnv = process.env as StorageEnv,
  opts?: GetStorageOptions,
): StorageBackend {
  if (cachedBackend) return cachedBackend;

  // Materialize on demand. Memoized inside the proxy so we only parse env +
  // build the S3 client once per process even across many method calls.
  let real: StorageBackend | null = null;
  const materialize = (): StorageBackend => {
    if (real) return real;
    const cfg = parseStorageEnv(env);
    // Log the endpoint ORIGIN only: the raw endpoint may carry userinfo
    // (`http://user:pw@host`). An endpoint that does not parse logs the
    // literal 'invalid'.
    let endpointOrigin = cfg.endpoint;
    try {
      endpointOrigin = new URL(cfg.endpoint).origin;
    } catch {
      endpointOrigin = 'invalid';
    }
    // One structured line per process. Bucket + origin only — no creds, no
    // raw endpoint. `opts.log` is undefined on non-product paths (core-server.ts
    // reuse, tests): log nothing, never console.
    opts?.log?.info('storage: materialized', {
      bucket: cfg.bucket,
      endpoint_origin: endpointOrigin,
      region: cfg.region,
      force_path_style: cfg.forcePathStyle,
    });
    real = new S3CompatStorageBackend(cfg);
    return real;
  };

  // Wrap each call so a synchronous throw from `materialize()` (env missing,
  // S3 client construction failure) surfaces as a rejected promise rather
  // than a thrown error at the call site. Callers `await` these methods and
  // expect Promise-shaped failure.
  const proxy: StorageBackend = {
    put: async (input) => materialize().put(input),
    get: async (key, range, signal) => materialize().get(key, range, signal),
    delete: async (key) => materialize().delete(key),
    exists: async (key) => materialize().exists(key),
    ping: async () => materialize().ping?.(),
  };

  cachedBackend = proxy;
  return proxy;
}

/** Test-only: clear the cached singleton. */
export function __resetStorageForTests(): void {
  cachedBackend = null;
}
