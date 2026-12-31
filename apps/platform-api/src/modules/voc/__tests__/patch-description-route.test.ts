// #5131: the title rule of PATCH /vocs/:id/description is the create rule, through the one shared request schema: trimmed,
// then at least one character. A title of spaces is refused before any command runs; a padded title reaches the command trimmed.
import { expect, it, vi } from 'vitest';

import { COOKIE, stubSessionService, transportApp, WORKSPACE } from '../../../test-support/platform-route-stubs.js';
import type { VocReadService } from '../read-service.js';
import { vocCrudRoutes } from '../routes/crud.js';
import type { VocRoutesOptions } from '../routes/index.js';
import type { VocService } from '../service.js';

const vocId = '33333333-3333-4333-8333-333333333333';
const headers = {
  ...COOKIE,
  'idempotency-key': '44444444-4444-4444-8444-444444444444',
  'if-match': '2026-01-01T00:00:00.000Z',
};

async function app() {
  const edit = vi.fn(async () => ({ status: 200, body: {} }));
  const server = await transportApp(async (scoped) => {
    await scoped.register(vocCrudRoutes, {
      workspaceId: WORKSPACE,
      sessionService: stubSessionService(),
      vocService: { editVocDescriptionCommand: edit } as unknown as VocService,
      vocReadService: {} as VocReadService,
    } as unknown as VocRoutesOptions);
  }, null);
  return { server, edit };
}

it.each(['', '   '])('refuses a title of %j with a title field error before any command', async (title) => {
  const { server, edit } = await app();
  try {
    const response = await server.inject({
      method: 'PATCH',
      url: `/vocs/${vocId}/description`,
      headers,
      payload: { title },
    });

    expect(response.statusCode, response.body).toBe(422);
    expect(response.json()).toMatchObject({
      code: 'validation.failed',
      detail: { fields: [{ path: ['title'], code: 'too_small' }] },
    });
    expect(edit).not.toHaveBeenCalled();
  } finally {
    await server.close();
  }
});

it('hands the command the trimmed title', async () => {
  const { server, edit } = await app();
  try {
    const response = await server.inject({
      method: 'PATCH',
      url: `/vocs/${vocId}/description`,
      headers,
      payload: { title: '  실제 제목  ' },
    });

    expect(response.statusCode, response.body).toBe(200);
    expect(edit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ vocId, input: { title: '실제 제목' } }));
  } finally {
    await server.close();
  }
});
