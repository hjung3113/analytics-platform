import cookie from '@fastify/cookie';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Db } from '../../../db/client.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import type { SessionService } from '../../auth/session-service.js';
import { createCheckService } from '../../permissions/check-service.js';
import { PLATFORM_PORT_PREFIX } from '../../platform-port/index.js';
import { platformShareSnapshotRoutes } from '../index.js';

const path = '/api/v1/platform/share-snapshots/commands';
const workspaceId = '11111111-1111-4111-8111-111111111111';
const valid = { version: 1, op: 'open', id: '0123456789abcdef' };
const unavailable = { ok: false, reason: 'unavailable' };

describe('platform share snapshot commands', () => {
  let app: ReturnType<typeof Fastify>;
  const transaction = vi.fn();

  beforeEach(async () => {
    transaction.mockReset();
    const tx = {
      delete: () => ({ where: async () => [] }),
      select: () => ({
        from: () => ({
          where: async () => [],
        }),
      }),
      update: () => ({ set: () => ({ where: () => ({ returning: async () => [] }) }) }),
    };
    transaction.mockImplementation(async (use: (value: typeof tx) => unknown) => use(tx));
    const db = { transaction } as unknown as Db;
    const checkService = createCheckService({ db });
    vi.spyOn(checkService, 'checkCapability').mockResolvedValue({ allow: false, reason: 'no_grant', requestable: null });
    const sessionService = {
      getCsrfToken: async () => 'token',
      loadAndTouch: async () => ({
        session: { workspaceId },
        actor: { id: '22222222-2222-4222-8222-222222222222', roleLevel: 'user' },
      }),
    } as unknown as SessionService;
    app = Fastify();
    await app.register(cookie);
    await app.register(platformShareSnapshotRoutes, {
      prefix: PLATFORM_PORT_PREFIX,
      workspaceId,
      sessionService,
      checkService,
      db,
    });
  });

  afterEach(async () => app.close());

  const post = (payload: object | string, headers: Record<string, string> = {}) =>
    app.inject({
      method: 'POST',
      url: path,
      payload,
      headers: { 'content-type': 'application/json', ...headers },
    });
  const session = { cookie: `${SESSION_COOKIE_NAME}=session` };
  const authenticated = { ...session, 'x-csrf-token': 'token' };

  it.each([
    ['missing session', {}, 401, 'auth.session_invalid'],
    ['missing CSRF', session, 403, 'csrf.invalid'],
    ['wrong CSRF', { ...session, 'x-csrf-token': 'wrong' }, 403, 'csrf.invalid'],
  ] as const)('refuses %s before snapshot SQL, with no-store', async (_reason, headers, status, code) => {
    const response = await post(valid, headers);
    expect(response.statusCode).toBe(status);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toMatchObject({ code });
    expect(transaction).not.toHaveBeenCalled();
  });

  it.each([
    ['invalid JSON', '{'],
    ['unknown operation', { ...valid, op: 'remove' }],
    ['extra identity field', { ...valid, workspaceId }],
    ['missing id', { version: 1, op: 'open' }],
    ['numeric id', { ...valid, id: 42 }],
    ['invalid id with extra field', { ...valid, id: 'short', workspaceId }],
  ])('rejects a malformed command (%s)', async (_reason, payload) => {
    const response = await post(payload, authenticated);
    expect(response.statusCode).toBe(422);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toMatchObject({ code: 'validation.malformed_request' });
    expect(transaction).not.toHaveBeenCalled();
  });

  it.each([
    { menuId: '', href: '/menu?v=1' },
    { menuId: 'menu\u0000', href: '/menu?v=1' },
    { menuId: 'menu', href: '/menu?v=1&tag=\ud800' },
    { menuId: 'menu', href: 'https://elsewhere.test/menu?v=1' },
  ])('answers invalid issue inputs before snapshot SQL (%j)', async (input) => {
    const response = await post({ version: 1, op: 'issue', input }, authenticated);
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toEqual({ ok: false, reason: 'invalid' });
    expect(transaction).not.toHaveBeenCalled();
  });

  it.each(['open', 'revoke'] as const)('answers malformed and unknown ids identically for %s', async (op) => {
    const malformed = await post({ ...valid, op, id: 'short' }, authenticated);
    expect(transaction).not.toHaveBeenCalled();
    const missing = await post({ ...valid, op }, authenticated);
    for (const response of [malformed, missing]) {
      expect(response.statusCode).toBe(200);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.json()).toEqual(unavailable);
    }
    expect(malformed.body).toBe(missing.body);
  });
});
