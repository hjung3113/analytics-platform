import { Writable } from 'node:stream';

import Fastify from 'fastify';
import { validatorCompiler } from 'fastify-type-provider-zod';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { HttpError } from '../errors.js';
import { registerHttpErrorHandler } from '../http-error-handler.js';

const malformedRequestEnvelope = {
  code: 'validation.malformed_request',
  message: 'malformed request',
};

const framework4xxCases = [
  { name: 'malformed JSON', payload: '{bad' },
  { name: 'empty JSON body', payload: '' },
  { name: 'unsupported media type', contentType: 'application/xml', payload: '<body />' },
  { name: 'body over the limit', bodyLimit: 8, payload: '{"value":"long"}' },
  {
    name: 'content length smaller than the body',
    contentLength: '1',
    payload: '{"value":true}',
  },
];

function buildApp(options: { bodyLimit?: number; route?: () => Promise<unknown> } = {}) {
  const chunks: Buffer[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(Buffer.from(chunk));
      callback();
    },
  });
  const app = Fastify({
    ...(options.bodyLimit === undefined ? {} : { bodyLimit: options.bodyLimit }),
    logger: { level: 'trace', stream },
  });
  registerHttpErrorHandler(app);
  app.post('/requests', options.route ?? (async () => ({ accepted: true })));
  const logText = () => chunks.join('');
  const errorLogLines = () =>
    logText()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { level?: unknown })
      .filter((line) => typeof line.level === 'number' && line.level >= 50);
  return { app, logText, errorLogLines };
}

describe('registerHttpErrorHandler', () => {
  it.each(framework4xxCases)(
    'maps $name to validation.malformed_request without error logging',
    async ({ contentLength, contentType, bodyLimit, payload }) => {
      const { app, errorLogLines } = buildApp(bodyLimit === undefined ? {} : { bodyLimit });
      const headers: Record<string, string> = {
        'content-type': contentType ?? 'application/json',
      };
      if (contentLength !== undefined) headers['content-length'] = contentLength;

      try {
        const response = await app.inject({ method: 'POST', url: '/requests', headers, payload });

        expect(response.statusCode).toBe(422);
        expect(response.json()).toEqual(malformedRequestEnvelope);
        expect(errorLogLines()).toEqual([]);
      } finally {
        await app.close();
      }
    },
  );

  it('returns the sensitive rejection envelope and Retry-After on the wire', async () => {
    const { app } = buildApp({
      route: async () => {
        throw new HttpError('rate_limited.actor', 'rate limit exceeded', {
          retry_after_seconds: 42,
        });
      },
    });
    try {
      const response = await app.inject({ method: 'POST', url: '/requests' });
      expect(response.statusCode).toBe(429);
      expect(response.headers['retry-after']).toBe('42');
      expect(response.json()).toEqual({
        code: 'rate_limited.actor',
        message: 'rate limit exceeded',
        detail: { retry_after_seconds: 42 },
      });
    } finally {
      await app.close();
    }
  });

  it('never echoes the request body into the log or the response', async () => {
    // V8 copies this payload into the SyntaxError message ("secret-marker" is
    // not valid JSON), so logging or returning `err.message` would leak it.
    const { app, logText } = buildApp();

    try {
      const response = await app.inject({
        method: 'POST',
        url: '/requests',
        headers: { 'content-type': 'application/json' },
        payload: 'secret-marker',
      });

      expect(response.statusCode).toBe(422);
      expect(response.body).not.toContain('secret-marker');
      expect(logText()).not.toContain('secret-marker');
    } finally {
      await app.close();
    }
  });

  it.each([
    { name: 'no statusCode', error: () => new Error('unexpected failure') },
    {
      name: 'a 5xx statusCode',
      error: () => Object.assign(new Error('serialization failed'), { statusCode: 500 }),
    },
  ])('keeps an error with $name on the internal 500 path', async ({ error }) => {
    const { app, errorLogLines } = buildApp({
      route: async () => {
        throw error();
      },
    });

    try {
      const response = await app.inject({ method: 'POST', url: '/requests' });

      expect(response.statusCode).toBe(500);
      expect(response.json()).toEqual({
        code: 'internal.unexpected',
        message: 'internal server error',
      });
      expect(errorLogLines()).toHaveLength(1);
    } finally {
      await app.close();
    }
  });

  it('maps each Zod body issue from the type provider to its field path and code', async () => {
    // #3330: the provider wraps every Zod issue as `{ instancePath, params: { issue } }`,
    // so mapping the wrapper itself collapsed every failure into one `{ path: [], code: 'invalid' }`.
    const app = Fastify();
    app.setValidatorCompiler(validatorCompiler);
    registerHttpErrorHandler(app);
    app.post(
      '/items',
      {
        schema: {
          body: z.object({
            name: z.string(),
            limits: z.object({ count: z.number().int().min(1) }),
          }),
        },
      },
      async () => ({ accepted: true }),
    );

    try {
      const response = await app.inject({
        method: 'POST',
        url: '/items',
        payload: { name: 7, limits: { count: 0 } },
      });

      expect(response.statusCode).toBe(422);
      expect(response.json()).toMatchObject({
        code: 'validation.failed',
        detail: {
          fields: [
            { path: ['name'], code: 'invalid_type' },
            { path: ['limits', 'count'], code: 'too_small' },
          ],
        },
      });
    } finally {
      await app.close();
    }
  });
});
