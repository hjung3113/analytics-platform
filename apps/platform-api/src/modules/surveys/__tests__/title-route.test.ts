// #5131: every Survey write takes the VOC title rule: trimmed, then at least one character. A title of spaces is refused
// before any service call; a padded title reaches the service trimmed. Reading a stored title is not a write.
import { expect, it, vi } from 'vitest';

import { COOKIE, stubSessionService, transportApp, WORKSPACE } from '../../../test-support/platform-route-stubs.js';
import type { FindingsService } from '../../findings/service.js';
import { surveysRoutes } from '../routes.js';
import type { SurveysService } from '../service.js';

const surveyId = '33333333-3333-4333-8333-333333333333';
const managedSystemId = '55555555-5555-4555-8555-555555555555';
const stamp = '2026-01-01T00:00:00.000Z';
const mutation = { ...COOKIE, 'idempotency-key': '44444444-4444-4444-8444-444444444444' };

const create = { type: 'discovery', primary_managed_system_id: managedSystemId, responses_identity_protected: false };
const draft = { description: null, questions: [] };

type Write = { label: string; method: 'POST' | 'PATCH' | 'PUT'; url: string; headers: Record<string, string>; body: Record<string, unknown>; service: 'createSurvey' | 'updateSurveyFields' | 'saveDraft' };
const writes: Write[] = [
  { label: 'POST /surveys', method: 'POST', url: '/surveys', headers: mutation, body: create, service: 'createSurvey' },
  { label: 'PATCH /surveys/:id', method: 'PATCH', url: `/surveys/${surveyId}`, headers: mutation, body: {}, service: 'updateSurveyFields' },
  { label: 'PUT /surveys/:id/draft', method: 'PUT', url: `/surveys/${surveyId}/draft`, headers: { ...COOKIE, 'if-match': stamp }, body: draft, service: 'saveDraft' },
];

async function app() {
  const service = { createSurvey: vi.fn(async () => ({ status: 201, body: {} })), updateSurveyFields: vi.fn(async () => ({ status: 200, body: {} })), saveDraft: vi.fn(async () => ({ })) };
  const server = await transportApp(async (scoped) => {
    await scoped.register(surveysRoutes, {
      workspaceId: WORKSPACE,
      sessionService: stubSessionService(),
      surveysService: service as unknown as SurveysService,
      findingsService: {} as FindingsService,
    });
  }, null);
  return { server, service };
}

it.each(writes)('$label refuses a title of spaces with a title field error before any service call', async ({ method, url, headers, body, service }) => {
  const { server, service: stubs } = await app();
  try {
    const response = await server.inject({ method, url, headers, payload: { ...body, title: '   ' } });

    expect(response.statusCode, response.body).toBe(422);
    expect(response.json()).toMatchObject({
      code: 'validation.failed',
      detail: { fields: [{ path: ['title'], code: 'too_small' }] },
    });
    expect(stubs[service]).not.toHaveBeenCalled();
  } finally {
    await server.close();
  }
});

it.each(writes)('$label hands the service the trimmed title', async ({ method, url, headers, body, service }) => {
  const { server, service: stubs } = await app();
  try {
    const response = await server.inject({ method, url, headers, payload: { ...body, title: '  현장 설문  ' } });

    expect(response.statusCode, response.body).toBeLessThan(300);
    expect(stubs[service]).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ input: expect.objectContaining({ title: '현장 설문' }) }));
  } finally {
    await server.close();
  }
});
