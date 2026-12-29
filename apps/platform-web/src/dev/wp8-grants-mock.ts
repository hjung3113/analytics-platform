import type { Connect, Plugin } from 'vite';
import { WP8_GRANTS_MOCK_PATH } from './wp8-grants-mock-path';

export { WP8_GRANTS_MOCK_PATH };

const names = ['김지민', '이서윤', '박현우', '최유진'];
const capabilities = ['voc.read', 'voc.triage', 'finding.manage', 'workspace.read'];
const createdAt = '2026-11-27T00:00:00Z';
const actorId = (index: number) => `22222222-2222-4222-8222-22222222222${index}`;
const grantId = (index: number) => `11111111-1111-4111-8111-11111111111${index}`;
const actors = names.map((display_name, index) => ({
  id: actorId(index), display_name,
  email: `demo-${index}@example.test`, external_id: `demo-${index}`,
  role_level: index === 0 ? 'admin' : 'user', actor_type: 'internal_member',
}));
const grants = actors.map((actor, index) => ({
  id: grantId(index), actor_id: actor.id,
  capability: capabilities[index], managed_system_id: null, granted_by_actor_id: actorId(0),
  granted_at: createdAt, expires_at: null,
}));
const firstRefusal = grantId(1);

export function createWp8GrantsMock() {
  const revoked = new Set<string>();
  let refusedOnce = false;
  return function reply(method: string | undefined, path: string): { status: number; body: unknown } {
    if (method === 'GET') {
      switch (path) {
        case '/permissions/grants': return { status: 200, body: { items: grants.filter(row => !revoked.has(row.id)) } };
        case '/me/permissions/check': return { status: 200, body: { state: 'approved', decision: { allow: true } } };
        case '/me': return { status: 200, body: { actor: actors[0], workspace_id: 'mock' } };
        case '/actors': return { status: 200, body: { actors } };
        case '/notifications': return { status: 200, body: { items: [], page: { has_more: false }, unread_count: 0 } };
        default: return { status: 200, body: { items: [] } };
      }
    }
    const id = method === 'POST' ? path.match(/^\/permissions\/grants\/([^/]+)\/revoke$/)?.[1] : undefined;
    if (!id || !grants.some(row => row.id === id) || revoked.has(id)) {
      return { status: 404, body: { code: 'not_found.record', message: 'Grant not found.' } };
    }
    if (id === firstRefusal && !refusedOnce) {
      refusedOnce = true;
      return { status: 503, body: { code: 'internal.unexpected', message: 'Temporary mock refusal.' } };
    }
    revoked.add(id);
    return { status: 200, body: { id, revoked_at: createdAt } };
  };
}

export function wp8GrantsMockPlugin(): Plugin {
  const reply = createWp8GrantsMock();
  const attach = (server: { middlewares: Connect.Server }) => {
    server.middlewares.use(WP8_GRANTS_MOCK_PATH, (req, res) => {
      const path = new URL(req.url ?? '/', 'http://localhost').pathname;
      const { status, body } = reply(req.method, path);
      res.statusCode = status;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(body));
    });
  };
  return { name: 'wp8-grants-mock', configureServer: attach, configurePreviewServer: attach };
}
