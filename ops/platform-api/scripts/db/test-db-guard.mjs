// The one authorization policy for truncating a database from the platform-api test bootstrap (#4382). Pure: no
// network, no database. Every entry point shares it: the vitest global setup and the reset helper (through
// `check`, spawned by apps/platform-api/src/test-support/test-db-guard.ts), the per-file watch gate, the
// `test:integration` wrapper, CI (`ci/gate.sh integration`) and the issue DB provisioning (`verify-db.sh create`,
// through `grant`).
//
// A reset needs an explicit, run-scoped grant naming the intended disposable target:
//   TEST_DB_ALLOW_RESET=1  and  TEST_DB_RESET_TARGET=<host>:<port>/<database>
// Both connection URLs are reduced to their effective target first (scripts/db/pg-target.mjs: query overrides,
// PGPORT and zero-padded ports included) and must resolve to exactly that host, port and database. A reused or
// overridden URL therefore fails closed even when it carries a valid-looking grant. The roles may differ
// (platform_app, platform_migrate). `TEST_DB_NO_RESET=1` only skips the reset of an authorized target; it never
// authorizes anything, because DB-enabled suites still write.
//
// Refusals never change with the grant: NODE_ENV=production; a partial environment (suites gated on one variable
// would still write); port 5434, the development database, unless PLATFORM_API_ALLOW_DEV_DB=1. That override keeps
// its one meaning — the standard local development target (localhost or 127.0.0.1, port 5434, database
// `platform`) — so on port 5434 it is required and nothing else about that target may differ; off port 5434 it is
// ignored, as the wrapper always did.
//
// Diagnostics name variables and target parts only: never a URL, a password, a raw malformed value or a parser
// message.
//
// CLI (exit 0 authorized or silent, exit 2 refused, exit 1 usage):
//   node test-db-guard.mjs check [--json]       judges process.env
//   node test-db-guard.mjs grant <host> <port> <database>   prints the two grant lines for a disposable target

import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { parsePgTarget } from './pg-target.mjs';

export const GRANT_FLAG = 'TEST_DB_ALLOW_RESET';
export const GRANT_TARGET = 'TEST_DB_RESET_TARGET';
const URL_VARIABLES = ['DATABASE_URL', 'DATABASE_URL_MIGRATE'];
const DB_ENV = [...URL_VARIABLES, 'WORKSPACE_ID'];
const DEV_PORT = 5434;
const DEV_HOSTS = ['localhost', '127.0.0.1'];
const DEV_DATABASE = 'platform';
// The port is written plainly: `05439` is refused rather than read as 5439.
const TARGET_SHAPE = /^([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?):((?!0)[0-9]{1,5})\/([A-Za-z0-9_-]+)$/;

// The plain subset both readers agree on. The policy reads the URL with the WHATWG parser and decodeURIComponent;
// the pinned pg client (pg-connection-string 2.14.1) re-encodes a URL that has a raw space or a malformed escape,
// decodes the host itself and reads the database with decodeURI, so the two can name different databases. A URL is
// therefore judged only in this shape, where pg receives it unchanged and has nothing left to decode differently:
//   <scheme>://<user>[:<password>]@<host>[:(<digits>)]/<database>[?<query>]
// - no whitespace or control character anywhere, and every `%` the start of a complete escape;
// - user and password: anything but a raw '/', '?', '#', '@', space or control character (so `@`, `/`, `?` and
//   `#` in a credential are percent-encoded, e.g. `%40`), and the password is never compared, returned or logged;
// - host: letters, digits, '.' and '-'; port: plain digits or absent (then PGPORT, else 5432);
// - database: letters, digits, '_' and '-', written plainly — the grant names it the same way;
// - query: no '#', and parsePgTarget then allows only sslmode, sslrootcert, sslcert and sslkey, once each.
const PLAIN_URL =
  /^[a-z][a-z0-9+.-]*:\/\/[^\s/?#@]*@[A-Za-z0-9.-]+(?::[0-9]{0,5})?\/[A-Za-z0-9_-]+(?:\?[^\s#]*)?$/;
const hasControl = /[\s\p{Cc}]/u;
const hasLoosePercent = /%(?![0-9A-Fa-f]{2})/;

export class TestDbRefusedError extends Error {
  constructor(code, hint) {
    super(hint);
    this.name = 'TestDbRefusedError';
    this.code = code;
  }
}

const HINTS = {
  'partial-env':
    'Database environment is partial: set DATABASE_URL, DATABASE_URL_MIGRATE and WORKSPACE_ID together, or none of them. With only part of it the reset is skipped but DB-enabled suites would still write.',
  production:
    'Refusing to reset the database with NODE_ENV=production. The test bootstrap truncates every product table.',
  'not-authorized': `Refusing to reset or write a database: ${GRANT_FLAG}=1 is not set. It is a run-scoped decision for one disposable target, never a default.`,
  'grant-malformed': `${GRANT_TARGET} must be <host>:<port>/<database> and name the one disposable database the run may reset.`,
  'url-unusable':
    'is not a plain, explicit PostgreSQL URL. Expected postgres://<user>:<password>@<host>[:<port>]/<database> with a plain host and database, no whitespace, and at most sslmode, sslrootcert, sslcert and sslkey as query parameters. A missing port is PGPORT, else 5432; host, port, user and database overrides in the URL and other PG* defaults are not accepted.',
  'target-mismatch':
    'does not resolve to the authorized target: the effective host, port and database must all equal TEST_DB_RESET_TARGET.',
  'dev-port': `Refusing port ${DEV_PORT} (the development database). Point the run at a throwaway database; a person who means to truncate the local development data sets PLATFORM_API_ALLOW_DEV_DB=1 as well.`,
  'dev-target-unexpected': `PLATFORM_API_ALLOW_DEV_DB=1 describes the standard local development target (${DEV_HOSTS.join(' or ')}:${DEV_PORT}/${DEV_DATABASE}); the authorized target on port ${DEV_PORT} is not it.`,
};

function refuse(code, detail) {
  throw new TestDbRefusedError(code, `${detail ? `${detail} ` : ''}${HINTS[code]}`);
}

/**
 * The effective target of one connection URL: explicit, unambiguous, and where pg would really connect. The URL
 * user must be there but is neither returned nor logged: a URL username is treated like a credential.
 */
function effectiveTarget(name, env) {
  const raw = env[name];
  if (hasControl.test(raw) || hasLoosePercent.test(raw) || !PLAIN_URL.test(raw)) {
    refuse('url-unusable', `${name}`);
  }
  let parsed;
  try {
    parsed = parsePgTarget(raw, env);
  } catch {
    // The parser's own text may quote the malformed input.
    refuse('url-unusable', `${name}`);
  }
  return { host: parsed.host, port: parsed.port, database: parsed.db };
}

/**
 * Judges one environment. Returns `{ mode: 'unit' }` when no database variable is set (nothing to protect),
 * else `{ mode: 'authorized', target }`; throws `TestDbRefusedError` otherwise.
 */
export function authorizeTestDbReset(env = process.env) {
  if (!DB_ENV.some((name) => (env[name] ?? '') !== '')) return { mode: 'unit' };
  if (!DB_ENV.every((name) => (env[name] ?? '') !== '')) refuse('partial-env');
  if (env.NODE_ENV === 'production') refuse('production');
  if (env[GRANT_FLAG] !== '1') refuse('not-authorized');

  const match = TARGET_SHAPE.exec(env[GRANT_TARGET] ?? '');
  if (!match) refuse('grant-malformed');
  const target = { host: match[1], port: Number(match[2]), database: match[3] };
  if (target.port < 1 || target.port > 65535) refuse('grant-malformed');

  for (const name of URL_VARIABLES) {
    const actual = effectiveTarget(name, env);
    const differs = ['host', 'port', 'database'].filter((part) => actual[part] !== target[part]);
    if (differs.length > 0) {
      refuse(
        'target-mismatch',
        `${name} resolves to a different ${differs.join(' and ')} than ${GRANT_TARGET}.`,
      );
    }
  }

  if (target.port === DEV_PORT) {
    const isStandardDevTarget = DEV_HOSTS.includes(target.host) && target.database === DEV_DATABASE;
    if (env.PLATFORM_API_ALLOW_DEV_DB !== '1') refuse('dev-port');
    if (!isStandardDevTarget) refuse('dev-target-unexpected');
  }

  return { mode: 'authorized', target: `${target.host}:${target.port}/${target.database}` };
}

function parseGrantTarget([host, port, database]) {
  const match = TARGET_SHAPE.exec(`${host}:${port}/${database}`);
  const portNumber = Number(match?.[2]);
  if (!match || portNumber < 1 || portNumber > 65535) {
    throw new Error(
      'grant needs <host> <port> <database>: a plain host, a port in 1..65535, a name of letters, digits, underscore or hyphen',
    );
  }
  if (portNumber === DEV_PORT)
    throw new Error(`grant refuses port ${DEV_PORT} (the development database)`);
  return `${host}:${portNumber}/${database}`;
}

function cli(argv) {
  const [command, ...rest] = argv;
  const fail = (message, code) => {
    process.stderr.write(`test-db-guard: ${message}\n`);
    process.exit(code);
  };
  if (command === 'check') {
    if (rest.some((flag) => flag !== '--json')) fail('usage: test-db-guard.mjs check [--json]', 1);
    let verdict;
    try {
      verdict = authorizeTestDbReset(process.env);
    } catch (error) {
      if (!(error instanceof TestDbRefusedError)) {
        fail('could not judge the environment; no database was reached', 2);
      }
      if (rest.includes('--json'))
        process.stdout.write(`${JSON.stringify({ code: error.code, message: error.message })}\n`);
      else process.stderr.write(`test-db-guard: ${error.message}\n`);
      process.exit(2);
    }
    process.stdout.write(rest.includes('--json') ? `${JSON.stringify(verdict)}\n` : '');
    return;
  }
  if (command === 'grant') {
    if (rest.length !== 3) fail('usage: test-db-guard.mjs grant <host> <port> <database>', 1);
    let line;
    try {
      line = parseGrantTarget(rest);
    } catch (error) {
      fail(error.message, 2);
    }
    process.stdout.write(`${GRANT_FLAG}=1\n${GRANT_TARGET}=${line}\n`);
    return;
  }
  fail('usage: test-db-guard.mjs check [--json] | grant <host> <port> <database>', 1);
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  cli(process.argv.slice(2));
}
