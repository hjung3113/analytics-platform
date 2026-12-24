import { Writable } from 'node:stream';

import { type Logger, symbols } from 'pino';
import { describe, expect, it, vi } from 'vitest';

import { createCoreFastifyApp } from '../../composition/core-transport.js';
import type { AppConfig } from '../../config.js';
import { defined } from '../../test-support/defined.js';
import { createRootLogger, reqLogSerializer } from '../logger.js';

describe('request log redaction of the Bearer API token', () => {
  it('removes req.headers.authorization from the log line', () => {
    const chunks: string[] = [];
    const sink = new Writable({ write(chunk, _enc, cb) { chunks.push(String(chunk)); cb(); } });
    const log = createRootLogger({ NODE_ENV: 'development' }, sink);
    const secret = `ap_deadbeef_${'S'.repeat(43)}`;
    log.info({ req: { method: 'POST', url: '/api/v1/menu-query', headers: { authorization: `Bearer ${secret}`, cookie: 'platform_session=x' } } }, 'incoming request');
    const line = chunks.join('');
    expect(line).toContain('incoming request');
    expect(line).not.toContain(secret);
    expect(line).not.toContain('Bearer');
    expect(line).not.toContain('platform_session');
  });
});

// The default `req` serializer drops every header, so the case above passes without `redact.paths`. A child logger whose
// serializer keeps the headers is the path that only `redact.paths` guards (#4701).
describe('request log redaction when a serializer keeps the headers', () => {
  interface Sink {
    logger: Logger;
    lines: string[];
    close: () => Promise<void>;
  }

  const loggers: Array<{ name: string; open: () => Promise<Sink> }> = [
    {
      name: 'createRootLogger',
      open: async () => {
        const lines: string[] = [];
        const logger = createRootLogger({ NODE_ENV: 'production' }, { write: (line) => void lines.push(line) });
        return { logger, lines, close: async () => {} };
      },
    },
    {
      name: 'the fallback logger of createCoreFastifyApp',
      open: async () => {
        const app = await createCoreFastifyApp({
          config: {
            NODE_ENV: 'production',
            PUBLIC_ATTACHMENT_ORIGIN: "'self'",
            TRUSTED_PROXY_HOPS: 0,
            HTTP_REQUEST_TIMEOUT_MS: 30_000,
          } as AppConfig,
          db: {} as never,
        });
        // This logger takes no destination: catch what it hands to its stdout stream.
        const lines: string[] = [];
        const { [symbols.streamSym]: stream } = app.log as unknown as Record<symbol, { write(line: string): boolean }>;
        const write = vi.spyOn(defined(stream), 'write').mockImplementation((line) => lines.push(line) > 0);
        return {
          logger: app.log,
          lines,
          close: async () => {
            await app.close();
            write.mockRestore();
          },
        };
      },
    },
  ];

  it.each(loggers)('$name removes the secret headers, keeps an ordinary one and leaves the request as it was', async ({ open }) => {
    const { logger, lines, close } = await open();
    try {
      const req = {
        method: 'POST',
        url: '/api/v1/menu-query',
        headers: {
          cookie: 'platform_session=synthetic',
          'set-cookie': ['platform_session=synthetic'],
          authorization: 'Bearer synthetic',
          'idempotency-key': 'idem-synthetic',
          'x-ordinary': 'kept',
        },
      };
      const before = structuredClone(req);
      const child = logger.child({}, { serializers: { req: (r: typeof req) => ({ ...reqLogSerializer(r), headers: r.headers }) } });

      child.info({ req }, 'with headers');

      expect(lines).toHaveLength(1);
      const line = JSON.parse(defined(lines[0]));
      expect(line).toMatchObject({ msg: 'with headers', req: { method: 'POST' } });
      expect(line.req.headers).toEqual({ 'x-ordinary': 'kept' });
      expect(req).toEqual(before);
    } finally {
      await close();
    }
  });
});
