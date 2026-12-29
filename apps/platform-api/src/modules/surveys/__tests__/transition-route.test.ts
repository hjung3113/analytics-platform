import { expect, it, vi } from 'vitest';

import { COOKIE, stubSessionService, transportApp, WORKSPACE } from '../../../test-support/platform-route-stubs.js';
import { hashRequestBody } from '../../core/idempotency/canonicalize.js';
import type { FindingsService } from '../../findings/service.js';
import { surveysRoutes } from '../routes.js';
import type { SurveysService } from '../service.js';

const surveyId = '33333333-3333-4333-8333-333333333333';
const idempotencyKey = '44444444-4444-4444-8444-444444444444';
const stamp = '2026-01-01T00:00:00.000Z';

it.each([
  { action: 'open', version: stamp, expectedUpdatedAt: stamp },
  { action: 'open', version: undefined, expectedUpdatedAt: undefined },
  { action: 'close', version: stamp, expectedUpdatedAt: undefined },
])('$action keeps its stored receipt hash with If-Match $version', async ({ action, version, expectedUpdatedAt }) => {
  const transition = vi.fn(async () => ({ status: 200, body: { id: surveyId } }));
  const app = await transportApp(async (scoped) => {
    await scoped.register(surveysRoutes, {
      workspaceId: WORKSPACE,
      sessionService: stubSessionService(),
      surveysService: { openSurvey: transition, closeSurvey: transition } as unknown as SurveysService,
      findingsService: {} as FindingsService,
    });
  }, null);

  try {
    const response = await app.inject({
      method: 'POST',
      url: `/surveys/${surveyId}/${action}`,
      headers: {
        ...COOKIE,
        'idempotency-key': idempotencyKey,
        ...(version === undefined ? {} : { 'if-match': version }),
      },
    });

    expect(response.statusCode, response.body).toBe(200);
    expect(transition).toHaveBeenCalledExactlyOnceWith({
      actor: expect.any(Object),
      surveyId,
      idempotencyKey,
      requestHash: hashRequestBody({ route: `survey.${action}`, surveyId }),
      ...(expectedUpdatedAt === undefined ? {} : { expectedUpdatedAt }),
    });
  } finally {
    await app.close();
  }
});
