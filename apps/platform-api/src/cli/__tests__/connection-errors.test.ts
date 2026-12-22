// What a database command prints when its connection fails, against a stand-in that speaks the PostgreSQL protocol.
import { spawn } from 'node:child_process';
import { type AddressInfo, type Server, type Socket, createServer } from 'node:net';

import { afterEach, describe, expect, it } from 'vitest';

const RAW = 'synthetic server text';
type Failure = 'rejected' | 'lost';

const message = (type: string, body: string | Buffer = '') => {
  const data = Buffer.from(body);
  const size = Buffer.alloc(4);
  size.writeInt32BE(data.length + 4);
  return Buffer.concat([Buffer.from(type), size, data]);
};
const ready = message('Z', 'I');
const done = message('C', 'OK\0');
const error = (severity: string, code: string) =>
  message('E', `S${severity}\0V${severity}\0C${code}\0M${RAW}\0\0`);

let server: Server | undefined;

/** Accepts sessions and transaction statements; the first other statement ends in `failure`. */
async function standIn(failure: Failure): Promise<string> {
  const listening = createServer((socket: Socket) => {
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
        if (/^\0?(begin|commit|rollback)/i.test(statement)) {
          socket.write(Buffer.concat([done, ready]));
        } else if (failure === 'rejected') {
          socket.write(Buffer.concat([error('ERROR', '42501'), ready]));
        } else {
          socket.destroy();
        }
      }
    });
  });
  server = listening;
  await new Promise<void>((resolve) => listening.listen(0, '127.0.0.1', resolve));
  return `postgres://u:p@127.0.0.1:${(listening.address() as AddressInfo).port}/none`;
}

function run(cli: string, env: NodeJS.ProcessEnv) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', `src/cli/${cli}.ts`], {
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
    server?.close();
  });

  it.each([
    ['rejected', 'error'],
    ['lost', 'Error'],
  ] as const)('finding-task-links prints only the error name when a query is %s', async (failure, name) => {
    const url = await standIn(failure);
    const result = await run('finding-task-links', {
      DATABASE_URL: url,
      WORKSPACE_ID: '00000000-0000-4000-8000-000000000000',
    });
    expect(result).toEqual({ code: 1, stdout: '', stderr: `finding-task-links failed: ${name}\n` });
  }, 20_000);
});
