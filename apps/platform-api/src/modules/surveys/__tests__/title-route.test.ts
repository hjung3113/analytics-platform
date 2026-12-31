// #5131: every Survey write refuses a title of spaces before any service call. The title is not trimmed on the way: the
// parsed value is what was sent, so an exact retry keeps the request identity it had, and a stored title is read as it is.
import { expect, it, vi } from 'vitest';

import { COOKIE, stubSessionService, transportApp, WORKSPACE } from '../../../test-support/platform-route-stubs.js';
import { hashRequestBody } from '../../core/idempotency/canonicalize.js';
import type { FindingsService } from '../../findings/service.js';
import { surveysRoutes } from '../routes.js';
import type { SurveysService } from '../service.js';

const surveyId = '33333333-3333-4333-8333-333333333333';
const managedSystemId = '55555555-5555-4555-8555-555555555555';
const stamp = '2026-01-01T00:00:00.000Z';
const mutation = { ...COOKIE, 'idempotency-key': '44444444-4444-4444-8444-444444444444' };

const create = { type: 'discovery', primary_managed_system_id: managedSystemId, responses_identity_protected: false };
const draft = { description: null, questions: [] };

/** What a write's service is called with: the identity sits at the top, or inside the draft's keyed idempotency. */
type Call = { requestHash?: string; idempotency?: { requestHash: string } };

type Write = {
  label: string;
  method: 'POST' | 'PATCH' | 'PUT';
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  service: 'createSurvey' | 'updateSurveyFields' | 'saveDraft';
  /** The idempotency identity the route computes for this body carrying the given title. */
  identity: (title: string) => string;
  /** That identity, read from what the service was called with. */
  received: (call: Call) => string | undefined;
};
const writes: Write[] = [
  {
    label: 'POST /surveys', method: 'POST', url: '/surveys', headers: mutation, body: create, service: 'createSurvey',
    identity: (title) => hashRequestBody({ ...create, title, route: 'survey.create' }),
    received: (call) => call.requestHash,
  },
  {
    label: 'PATCH /surveys/:id', method: 'PATCH', url: `/surveys/${surveyId}`, headers: mutation, body: {}, service: 'updateSurveyFields',
    identity: (title) => hashRequestBody({ body: { title }, route: 'survey.update', surveyId }),
    received: (call) => call.requestHash,
  },
  {
    label: 'PUT /surveys/:id/draft', method: 'PUT', url: `/surveys/${surveyId}/draft`, headers: { ...mutation, 'if-match': stamp }, body: draft, service: 'saveDraft',
    identity: (title) => hashRequestBody({ route: 'survey.draft.save', surveyId, expectedUpdatedAt: stamp, body: { ...draft, title } }),
    received: (call) => call.idempotency?.requestHash,
  },
];

async function app() {
  const service = {
    createSurvey: vi.fn(async (_args: { requestHash: string }) => ({ status: 201, body: {} })),
    updateSurveyFields: vi.fn(async (_args: { requestHash: string }) => ({ status: 200, body: {} })),
    saveDraft: vi.fn(async (_args: { idempotency: { requestHash: string } }) => ({ })),
  };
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

const blanks = [
  { kind: 'no characters', title: '' },
  { kind: 'only spaces', title: '   ' },
];

it.each(writes.flatMap((write) => blanks.map((blank) => ({ write, ...blank }))))(
  '$write.label refuses a title of $kind with a title field error before any service call',
  async ({ write, title }) => {
    const { method, url, headers, body, service } = write;
    const { server, service: stubs } = await app();
    try {
      const response = await server.inject({ method, url, headers, payload: { ...body, title } });

      expect(response.statusCode, response.body).toBe(422);
      expect(response.json()).toMatchObject({
        code: 'validation.failed',
        detail: { fields: [{ path: ['title'], code: 'custom' }] },
      });
      expect(stubs[service]).not.toHaveBeenCalled();
    } finally {
      await server.close();
    }
  },
);

it.each(writes)('$label hands the service the title as it was sent', async ({ method, url, headers, body, service }) => {
  const { server, service: stubs } = await app();
  try {
    const response = await server.inject({ method, url, headers, payload: { ...body, title: '  현장 설문  ' } });

    expect(response.statusCode, response.body).toBeLessThan(300);
    expect(stubs[service]).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ input: expect.objectContaining({ title: '  현장 설문  ' }) }));
  } finally {
    await server.close();
  }
});

it.each(writes)('$label keeps the request identity of a padded title, computed from the title as it was sent', async ({ method, url, headers, body, service, identity, received }) => {
  const { server, service: stubs } = await app();
  try {
    const title = '  현장 설문  ';
    const response = await server.inject({ method, url, headers, payload: { ...body, title } });

    expect(response.statusCode, response.body).toBeLessThan(300);
    const call: Call | undefined = stubs[service].mock.calls[0]?.[0];
    expect(call === undefined ? undefined : received(call)).toBe(identity(title));
  } finally {
    await server.close();
  }
});
