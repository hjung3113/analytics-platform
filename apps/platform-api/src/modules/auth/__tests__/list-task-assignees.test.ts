import cookie from '@fastify/cookie';
import Fastify from 'fastify';
import { validatorCompiler } from 'fastify-type-provider-zod';
import type { QueryConfig } from 'pg';
import { expect, it, vi } from 'vitest';

import { createDb } from '../../../db/client.js';
import { registerHttpErrorHandler } from '../../../lib/http-error-handler.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { createCheckService } from '../../permissions/check-service.js';
import { createTaskAssigneeCandidatesReader } from '../../tasks/assignee-candidates.js';
import { resolveTaskResponsibility } from '../../tasks/responsibility.js';
import { listActorsRoutes } from '../list-actors-routes.js';
import { createSessionService } from '../session-service.js';

const workspaceId = 'e0000000-0000-4000-8000-000000000001';
const targetId = 'e0000000-0000-4000-8000-000000000002';
const otherSystemId = 'e0000000-0000-4000-8000-000000000003';
const missingSystemId = 'e0000000-0000-4000-8000-000000000004';
const actorId = (index: number) => `a0000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const url = '/actors?workspace=current';
const targetUrl = (id: string) => `${url}&taskAssigneeManagedSystemId=${id}`;

function actor(index: number, role: string, type = 'internal_member') {
  return [actorId(index), `Synthetic actor ${index}`, `actor-${index}@example.test`, role, type];
}

async function fixture() {
  const handle = createDb('postgres://fixture@localhost/unused');
  const candidates = [
    actor(1, 'admin'), actor(2, 'developer'), actor(3, 'developer'),
    actor(4, 'developer'), actor(5, 'user'), actor(6, 'admin', 'system'),
    actor(7, 'developer'), actor(8, 'developer'),
  ];
  const grants = [
    [actorId(2), targetId, null, null],
    [actorId(3), otherSystemId, null, null],
    [actorId(4), null, null, null],
    [actorId(5), targetId, null, null],
    [actorId(7), targetId, null, new Date('2020-01-01')],
    [actorId(8), targetId, new Date('2020-01-01'), null],
  ];
  let requester = 1;
  const query = vi.spyOn(handle.pool, 'query').mockImplementation(
    async (input: string | QueryConfig, values?: unknown[]) => {
      const sql = typeof input === 'string' ? input : input.text;
      const params = values ?? [];
      if (sql.includes('FROM touched t')) {
        const [id, name, email, role, type] = candidates[requester - 1] ?? [];
        return { rows: [{
          session_id: 'synthetic-session', actor_id: id, session_workspace_id: workspaceId,
          actor_workspace_id: workspaceId, display_name: name, email, role_level: role, actor_type: type,
        }] };
      }
      if (sql.includes('"core"."managed_systems"')) {
        return { rows: params.includes(targetId) ? [{ id: targetId, archived_at: null }] : [] };
      }
      // Batch checks bind actor IDs as one UUID array. Point checks bind a scalar ID.
      const permissionParams = params.flat();
      if (sql.includes('"permission"."permission_grants"')) {
        return { rows: grants.flatMap(([id, system, revoked, expires]) =>
          permissionParams.includes(id) ? [[id, system, revoked, expires, null, id, workspaceId, 'finding.manage']] : []) };
      }
      if (sql.includes('"permission"."permission_denies"')) {
        const id = actorId(4);
        return { rows: permissionParams.includes(id) ? [[id, targetId, id, workspaceId, 'finding.manage']] : [] };
      }
      if (sql.includes('for no key update')) {
        return { rows: candidates.flatMap(([id, , , role, type]) =>
          params.includes(id) ? [[id, role, type]] : []) };
      }
      if (sql.includes('"core"."actors"')) return { rows: candidates };
      throw new Error(`Unexpected SQL: ${sql}`);
    },
  );
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  registerHttpErrorHandler(app);
  await app.register(cookie);
  const checkService = createCheckService({ db: handle.db });
  await app.register(listActorsRoutes, {
    db: handle.db,
    workspaceId,
    readTaskAssignees: createTaskAssigneeCandidatesReader(handle.db, checkService),
    sessionService: createSessionService({ db: handle.db, workspaceId }),
  });
  return {
    candidates,
    revokeGrant(id: string) {
      const grant = grants.find(([actor]) => actor === id);
      if (grant) grant[2] = new Date();
    },
    assign(id: string) {
      return resolveTaskResponsibility({
        tx: handle.db,
        checkService,
        workspaceId,
        managedSystemId: targetId,
        workflow: 'task',
        actorId: id,
      });
    },
    async read(path: string, asActor = 1) {
      requester = asActor;
      query.mockClear();
      const response = await app.inject({ method: 'GET', url: path, cookies: { [SESSION_COOKIE_NAME]: 'synthetic' } });
      return { response, statementCount: query.mock.calls.length };
    },
    async close() {
      await app.close();
      await handle.close();
    },
  };
}

it('preserves the workspace list and applies the target system’s assignment rule in a fixed number of statements', async () => {
  const test = await fixture();
  try {
    const list = await test.read(url);
    expect(list.response.json().actors.map(({ id }: { id: string }) => id)).toEqual(test.candidates.map(([id]) => id));
    const scoped = await test.read(targetUrl(targetId));
    expect(scoped.response.statusCode, scoped.response.body).toBe(200);
    expect(scoped.response.json().actors.map(({ id }: { id: string }) => id)).toEqual([actorId(1), actorId(2)]);
    expect(scoped.response.headers['cache-control']).toBe('no-store');
    expect(scoped.statementCount).toBe(list.statementCount + 3);

    for (let index = 9; index <= 40; index++) test.candidates.push(actor(index, 'developer'));
    const larger = await test.read(targetUrl(targetId));
    expect(larger.response.json()).toEqual(scoped.response.json());
    expect(larger.statementCount).toBe(scoped.statementCount);
  } finally {
    await test.close();
  }
});

it('gives a Developer without target conversion permission the same response as for a missing system', async () => {
  const test = await fixture();
  try {
    const allowed = await test.read(targetUrl(targetId), 2);
    const denied = await test.read(targetUrl(targetId), 3);
    const missing = await test.read(targetUrl(missingSystemId), 3);
    expect(allowed.response.statusCode, allowed.response.body).toBe(200);
    expect(denied.response.statusCode, denied.response.body).toBe(404);
    expect(missing.response.statusCode).toBe(denied.response.statusCode);
    expect(missing.response.json()).toEqual(denied.response.json());
  } finally {
    await test.close();
  }
});

it('rechecks a previously listed assignee when resolving an explicit Task assignment', async () => {
  const test = await fixture();
  try {
    const id = actorId(2);
    const listed = await test.read(targetUrl(targetId));
    expect(listed.response.statusCode, listed.response.body).toBe(200);
    expect(listed.response.json().actors).toContainEqual(expect.objectContaining({ id }));
    await expect(test.assign(id)).resolves.toMatchObject({ actorId: id });

    test.revokeGrant(id);
    await expect(test.assign(id)).rejects.toMatchObject({
      code: 'validation.failed',
      detail: { fields: [{ path: ['assignee_actor_id'], code: 'ineligible_actor' }] },
    });
  } finally {
    await test.close();
  }
});
