import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';

import type { Db } from '../../../db/client.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import type { SessionService } from '../../auth/session-service.js';
import { platformAddressStateRoutes } from '../index.js';

// The ordinary bucket allows one request, so a second charge answers 429. Only route errors decide what is charged.
async function buildApp(sessionService: Partial<SessionService>): Promise<FastifyInstance> {
  const app = Fastify();
  await app.register(cookie);
  await app.register(rateLimit, {
    global: true,
    max: 1,
    timeWindow: '1 minute',
    keyGenerator: () => 'actor',
    errorResponseBuilder: () => ({ code: 'rate_limited.actor', message: 'rate limit exceeded' }),
  });
  await app.register(platformAddressStateRoutes, {
    sessionService: sessionService as SessionService,
    workspaceId: 'workspace',
    db: {} as Db,
    putTier: { max: 600, timeWindow: '1 hour', routeGroup: 'address_state_put' },
  });
  return app;
}

const statementTimeout = () => Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });

describe('address state route errors and the ordinary tier', () => {
  let app: FastifyInstance | undefined;
  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  const put = (target: FastifyInstance, init: { contentType: string; body: string }) => target.inject({
    method: 'POST',
    url: '/address-states/commands',
    headers: { cookie: `${SESSION_COOKIE_NAME}=session`, 'x-csrf-token': 'token', 'content-type': init.contentType },
    body: init.body,
  });

  it('answers a DB timeout before either tier with 503 and leaves the ordinary bucket alone', async () => {
    app = await buildApp({ getCsrfToken: () => Promise.reject(statementTimeout()) });
    const command = { contentType: 'application/json', body: JSON.stringify({ version: 1, op: 'put', href: '/mars/r?v=1' }) };
    const responses = [await put(app, command), await put(app, command)];
    expect(responses.map(response => response.statusCode)).toEqual([503, 503]);
    expect(responses.map(response => response.headers['x-ratelimit-remaining'])).toEqual([undefined, undefined]);
  });

  it('charges a parser refusal and answers the limiter 429 once the bucket is spent', async () => {
    app = await buildApp({});
    const refusal = { contentType: 'application/xml', body: '<put/>' };
    const first = await put(app, refusal);
    const second = await put(app, refusal);
    expect([first.statusCode, second.statusCode]).toEqual([422, 429]);
    expect(first.headers['x-ratelimit-remaining']).toBe('0');
    expect(second.json()).toEqual({ code: 'rate_limited.actor', message: 'rate limit exceeded' });
  });
});
