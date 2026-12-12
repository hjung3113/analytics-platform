import cookie from '@fastify/cookie';
import Fastify from 'fastify';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import type { SessionService } from '../../auth/session-service.js';
import { tasksRoutes } from '../routes.js';
import type { TasksService } from '../service.js';

const actor = {
  id: 'actor',
  workspaceId: 'workspace',
  externalId: 'external-actor',
  email: 'developer@example.test',
  displayName: 'Developer',
  roleLevel: 'developer',
  actorType: 'internal_member',
} as const;
const loadAndTouch: SessionService['loadAndTouch'] = async () => ({
  actor,
  session: {
    id: 'session',
    actorId: actor.id,
    workspaceId: actor.workspaceId,
    roleLevel: actor.roleLevel,
  },
});
const listTasks = vi.fn<TasksService['listTasks']>().mockResolvedValue({ items: [] });
const tasksService: Pick<TasksService, 'listTasks'> = { listTasks };
let app: ReturnType<typeof Fastify>;

beforeEach(async () => {
  listTasks.mockClear();
  app = Fastify();
  await app.register(cookie);
  await app.register(tasksRoutes, {
    sessionService: { loadAndTouch } as SessionService,
    tasksService: tasksService as TasksService,
    workspaceId: actor.workspaceId,
  });
});

afterEach(async () => app.close());

function getTasks(priority: string) {
  return app.inject({
    method: 'GET',
    url: '/tasks',
    query: { priority },
    cookies: { [SESSION_COOKIE_NAME]: 'cookie' },
  });
}

it('passes trimmed, unique priorities to the service in first-seen order', async () => {
  const response = await getTasks(' urgent, low, , urgent, medium, high ');

  expect(response.statusCode).toBe(200);
  expect(listTasks).toHaveBeenCalledWith({
    actor: { actor_id: actor.id, workspace_id: actor.workspaceId, role_level: actor.roleLevel },
    query: { priorities: ['urgent', 'low', 'medium', 'high'], limit: 50 },
  });
});

it('returns the existing 422 envelope for an unknown priority', async () => {
  const response = await getTasks('low, unknown');

  expect(response.statusCode).toBe(422);
  expect(response.json()).toEqual({
    code: 'validation.failed',
    message: 'invalid query parameters',
    detail: { fields: [{ path: ['priority'], code: 'custom' }] },
  });
  expect(listTasks).not.toHaveBeenCalled();
});
