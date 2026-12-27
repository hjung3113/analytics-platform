// What a database command prints when its connection fails, against a stand-in that speaks the PostgreSQL protocol.
import { spawn } from 'node:child_process';
import { createServer as createHttpServer } from 'node:http';
import { type AddressInfo, type Server, type Socket, createServer } from 'node:net';

import { getConstructionPlans } from 'pg-boss';
import { afterEach, describe, expect, it } from 'vitest';

const RAW = 'synthetic server text';
/** `ended`: the query is answered with no rows and the server ends the session at once, on a connection now idle. */
type Failure = 'rejected' | 'lost' | 'ended';

const message = (type: string, body: string | Buffer = '') => {
  const data = Buffer.from(body);
  const size = Buffer.alloc(4);
  size.writeInt32BE(data.length + 4);
  return Buffer.concat([Buffer.from(type), size, data]);
};
const ready = message('Z', 'I');
const done = message('C', 'OK\0');
const error = (severity: string, code: string) =>
  message('E', `S${severity}\0V${severity}\0C${code}\0M${RAW}\0D${RAW}\0nsynthetic_uq\0\0`);

/** A result of one row with one short text column. */
const row = (column: string, value: string) =>
  Buffer.concat([
    message('T', `\0\x01${column}\0${'\0'.repeat(18)}`),
    message('D', `\0\x01\0\0\0${String.fromCharCode(value.length)}${value}`),
  ]);
const bossVersion = /version\(version\) VALUES \('(\d+)'\)/.exec(getConstructionPlans('pgboss'))?.[1] ?? '';
/** What pg-boss checks when it starts: its schema is installed, in the version it expects, and the database name. */
const bossStartup: [RegExp, Buffer][] = [
  [/to_regclass\('pgboss\.version'\)/, row('name', 'pgboss.version')],
  [/select version from pgboss\.version/i, row('version', bossVersion)],
  [/select current_database\(\)/i, row('name', 'none')],
];

const servers: Server[] = [];
async function listen(server: Server): Promise<number> {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

/** Accepts sessions, transaction statements and pg-boss's startup checks; each session's next statement ends in `failure`. */
async function standIn(failure: Failure): Promise<string> {
  const port = await listen(createServer((socket: Socket) => {
    let buffered = Buffer.alloc(0);
    let started = false;
    let statement = '';
    socket.on('error', () => {});
    socket.on('data', (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk]);
      for (;;) {
        const header = started ? 1 : 0;
        if (buffered.length < header + 4) return;
        const end = header + buffered.readInt32BE(header);
        if (buffered.length < end) return;
        const type = started ? String.fromCharCode(buffered.readUInt8(0)) : 'startup';
        const body = buffered.subarray(header + 4, end).toString();
        buffered = buffered.subarray(end);
        if (type === 'startup') {
          started = true;
          socket.write(Buffer.concat([message('R', Buffer.alloc(4)), ready]));
          continue;
        }
        if (type === 'P' || type === 'Q') statement = body;
        if (type !== 'S' && type !== 'Q') continue;
        const startup = bossStartup.find(([query]) => query.test(statement))?.[1];
        if (startup) {
          socket.write(Buffer.concat([startup, done, ready]));
        } else if (/^\0?(begin|commit|rollback)/i.test(statement)) {
          socket.write(Buffer.concat([done, ready]));
        } else if (failure === 'rejected') {
          socket.write(Buffer.concat([error('ERROR', '42501'), ready]));
        } else if (failure === 'ended') {
          socket.end(Buffer.concat([done, ready, error('FATAL', '57P01')]));
        } else {
          socket.destroy();
        }
      }
    });
  }));
  return `postgres://u:p@127.0.0.1:${port}/none`;
}

/** Storage settings of a stand-in bucket with one old object. */
async function bucket(): Promise<NodeJS.ProcessEnv> {
  const port = await listen(
    createHttpServer((_request, response) => {
      response.setHeader('content-type', 'application/xml');
      response.end(
        '<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>synthetic</Key><LastModified>2020-01-01T00:00:00.000Z</LastModified></Contents></ListBucketResult>',
      );
    }),
  );
  return {
    STORAGE_S3_ENDPOINT: `http://127.0.0.1:${port}`,
    STORAGE_S3_REGION: 'us-east-1',
    STORAGE_S3_BUCKET: 'synthetic',
    STORAGE_S3_ACCESS_KEY_ID: 'synthetic',
    STORAGE_S3_SECRET_ACCESS_KEY: 'synthetic',
  };
}

function run(cli: string, env: NodeJS.ProcessEnv, args: string[] = []) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', `src/cli/${cli}.ts`, ...args], {
      env: { ...process.env, ...env },
      timeout: 15_000,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (data) => (stdout += data));
    child.stderr.on('data', (data) => (stderr += data));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

describe('database commands on a failing connection', () => {
  afterEach(() => {
    for (const server of servers.splice(0)) server.close();
  });

  it.each([
    ['finding-task-links', 'rejected', 'error'],
    ['finding-task-links', 'lost', 'Error'],
    ['saved-views-compare', 'rejected', 'error'],
    ['saved-views-compare', 'lost', 'Error'],
  ] as const)('%s prints only the error name when a query is %s', async (cli, failure, name) => {
    const url = await standIn(failure);
    const result = await run(cli, {
      DATABASE_URL: url,
      WORKSPACE_ID: '00000000-0000-4000-8000-000000000000',
    });
    expect(result).toEqual({ code: 1, stdout: '', stderr: `${cli} failed: ${name}\n` });
  }, 20_000);

  const replay = ['--queue', 'notifications.dispatch', '--state', 'failed'];
  const replayed = {
    queue: 'notifications.dispatch',
    state: 'failed',
    since: null,
    limit: 100,
    selected: 0,
    retried: 0,
    job_ids: [],
  };
  const orphans = {
    mode: 'dry-run',
    min_age_hours: 24,
    limit: 500,
    scanned: 1,
    orphans: 1,
    truncated: false,
    deleted: 0,
    delete_failures: 0,
    skipped_referenced: 0,
    ids: ['sha256:b3cc0475bb78a502'],
  };
  it.each([
    // An answer without any queue is unhealthy, so this complete run exits 1.
    { cli: 'jobs-health', args: [], code: 1, answer: [] },
    { cli: 'jobs-inventory', args: [], code: 0, answer: { filter: {}, groups: [] } },
    { cli: 'jobs-replay', args: replay, code: 0, answer: { ...replayed, mode: 'dry-run' } },
    { cli: 'jobs-replay', args: [...replay, '--apply'], code: 0, answer: { ...replayed, mode: 'apply' } },
    { cli: 'attachments-orphans', args: [], code: 0, answer: orphans },
  ])('$cli $args prints only its answer when the server ends an idle session', async ({ cli, args, code, answer }) => {
    const env = { ...(await bucket()), DATABASE_URL: await standIn('ended') };
    const { stdout, ...result } = await run(cli, env, args);
    expect(result).toEqual({ code, stderr: '' });
    expect(JSON.parse(stdout)).toEqual(answer);
  }, 20_000);

  it('jobs-replay --apply prints only the error name when its selection loses the connection', async () => {
    const env = { DATABASE_URL: await standIn('lost') };
    expect(await run('jobs-replay', env, [...replay, '--apply'])).toEqual({
      code: 1,
      stdout: '',
      stderr: 'jobs-replay failed: Error\n',
    });
  }, 20_000);

  // The first statement of each command is refused by the server with a message and a detail that must not be printed.
  it.each([
    { cli: '../seed/index', name: 'seed', args: [] },
    { cli: 'set-actor-role', name: 'set-actor-role', args: ['--external-id', 'synthetic-value', '--role', 'user'] },
    { cli: '../modules/log-knowledge/__tests__/search-eval/run-load', name: 'search:load', args: [], code: 2 },
    { cli: '../modules/log-knowledge/__tests__/search-eval/run-eval', name: 'search:eval', args: [], code: 2 },
  ])('$name prints the SQLSTATE and the constraint of a refused query, never its texts', async ({ cli, name, args, code = 1 }) => {
    const url = await standIn('rejected');
    const result = await run(cli, {
      NODE_ENV: 'test',
      DATABASE_URL: url,
      DATABASE_URL_MIGRATE: url,
      WORKSPACE_ID: '00000000-0000-4000-8000-000000000000',
      WORKSPACE_NAME: 'synthetic-value',
      SEED_MODE: 'core',
    }, args);
    expect(result).toEqual({
      code,
      stdout: '',
      stderr: expect.stringMatching(new RegExp(`^${name} failed: [^\\n]*code=42501 constraint=synthetic_uq[^\\n]*\\n$`)),
    });
    expect(result.stderr).not.toMatch(/insert into|select |synthetic-value|synthetic server text/);
  }, 20_000);

  it('seed names a connection lost during its first query', async () => {
    const url = await standIn('lost');
    const result = await run('../seed/index', {
      NODE_ENV: 'test', DATABASE_URL: url, WORKSPACE_ID: '00000000-0000-4000-8000-000000000000', WORKSPACE_NAME: 'synthetic-value', SEED_MODE: 'core',
    });
    expect(result).toEqual({ code: 1, stdout: '', stderr: expect.stringMatching(/^seed failed: \w+ kind=connection_lost \([^\n]+\)\n$/) });
  }, 20_000);

  it('seed keeps an error that is not from the database readable', async () => {
    const result = await run('../seed/index', { NODE_ENV: 'test', DATABASE_URL: 'postgres://u:p@127.0.0.1:1/none', WORKSPACE_ID: '' });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('WORKSPACE_ID');
  }, 20_000);

  it('set-actor-role prints one line when the connection is lost in its transaction', async () => {
    const env = {
      DATABASE_URL_MIGRATE: await standIn('lost'),
      WORKSPACE_ID: '00000000-0000-4000-8000-000000000000',
    };
    expect(await run('set-actor-role', env, ['--external-id', 'synthetic', '--role', 'user'])).toEqual({
      code: 1,
      stdout: '',
      stderr: expect.stringMatching(/^set-actor-role failed: [^\n]+\n$/),
    });
  }, 20_000);
});
