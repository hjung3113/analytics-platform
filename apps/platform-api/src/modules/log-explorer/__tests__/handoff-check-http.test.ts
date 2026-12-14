// HTTP-level tests for `logExplorer.handoffCheck` final delivery authorization (#4038 C1):
// real Fastify + auth store + token gate + menuQueryDispatchRoutes + handoffEndpoints + resolveHandoffRefs,
// with deferred Source windows and deferred Round model lookup.
import cookie from '@fastify/cookie';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { installAuthStore, installTokenGate } from '../../api-tokens/gate.js';
import type { ApiTokenService } from '../../api-tokens/service.js';
import type { SessionService } from '../../auth/session-service.js';
import { createMenuDispatchRegistry } from '../../menu-dispatch/registry.js';
import { menuQueryDispatchRoutes } from '../../menu-dispatch/routes.js';
import type { CheckService } from '../../permissions/check-service.js';
import type { PlatformActor } from '../../platform-port/permissions.js';
import type { InvestigationDeps } from '../deps.js';
import { handoffEndpoints } from '../handoff-endpoints.js';
import { getOwned } from '../repositories/investigation-read.js';

vi.mock('../repositories/investigation-read.js', () => ({ getOwned: vi.fn() }));

const WORKSPACE = '40380000-0000-4000-8000-000000000010';
const ACTOR_ID = '40380000-0000-4000-8000-000000000011';
const INVESTIGATION_ID = '40380000-0000-4000-8000-000000000012';
const ROUND_ID = '40380000-0000-4000-8000-000000000013';
const MODEL_ID = '40380000-0000-4000-8000-000000000014';
const OTHER_MODEL_ID = '40380000-0000-4000-8000-000000000015';
const TOKEN_ID = '40380000-0000-4000-8000-000000000016';
const FILE_REF = 'synthetic-a.log';
const HASH = 'a'.repeat(64);
const SAMPLE_SET = { sourceOwner: 'synthetic-owner', files: [{ fileRef: FILE_REF, order: 1, sha256: HASH }] };
const STORED_REFS = [
  { fileRef: FILE_REF, line: 1, fileSha256: HASH },
  { fileRef: FILE_REF, line: 2, fileSha256: HASH },
];
const MODEL = { id: MODEL_ID, code: 'SYN-A', name: 'Synthetic model A', vendorName: 'Synthetic', active: true };

type Gate = { promise: Promise<undefined>; resolve: () => void };
function gate(): Gate {
  let resolve: () => void = () => undefined;
  const promise = new Promise<undefined>((r) => { resolve = () => r(undefined); });
  return { promise, resolve };
}

type HarnessOptions = {
  origin: 'standalone' | 'round';
  deferSource?: boolean;
  deferModelLookup?: boolean;
};

let activeApp: FastifyInstance | undefined;
afterEach(async () => {
  await activeApp?.close();
  activeApp = undefined;
  vi.clearAllMocks();
});

async function buildHarness(options: HarnessOptions) {
  const state = {
    sessionActive: true,
    tokenActive: true,
    actorExists: true,
    roleLevel: 'developer' as PlatformActor['role_level'],
    holdsHandoff: true,
    sourceAllowed: true,
    roundVisible: true,
    roundOwnerModelId: MODEL_ID as string | null,
    canIntake: true,
    modelVisible: true,
    modelActive: true,
  };

  let deferSourceOnce = Boolean(options.deferSource);
  const sourceGate = gate();
  let sourceEntered = gate();
  let deferModelOnce = Boolean(options.deferModelLookup);
  const modelGate = gate();
  let modelEntered = gate();

  vi.mocked(getOwned).mockResolvedValue(
    (options.origin === 'round'
      ? { id: INVESTIGATION_ID, workspaceId: WORKSPACE, ownerActorId: ACTOR_ID, origin: 'round', roundId: ROUND_ID, sampleSet: null, evidence: STORED_REFS }
      : { id: INVESTIGATION_ID, workspaceId: WORKSPACE, ownerActorId: ACTOR_ID, origin: 'standalone', roundId: null, sampleSet: SAMPLE_SET, evidence: STORED_REFS }
    ) as unknown as NonNullable<Awaited<ReturnType<typeof getOwned>>>,
  );

  const checkService = {
    checkCapability: vi.fn(async (actor: PlatformActor) => {
      if (actor.role_level === 'user') return { allow: false, reason: 'role_excluded', requestable: null };
      return state.holdsHandoff
        ? { allow: true, via: 'direct_grant' }
        : { allow: false, reason: 'no_grant', requestable: null };
    }),
  } as unknown as CheckService;

  const listModels = vi.fn(async () => {
    const snapshot = state.modelVisible ? [{ ...MODEL, active: state.modelActive }] : [];
    modelEntered.resolve();
    if (deferModelOnce) {
      deferModelOnce = false;
      await modelGate.promise;
    }
    return { rows: snapshot, total: snapshot.length };
  });

  const getModel = vi.fn(async (_tx: unknown, _ws: string, id: string) => {
    if (!state.modelVisible || id !== MODEL_ID) return null;
    return { id: MODEL.id, vendorId: 'v', name: MODEL.name, active: state.modelActive };
  });

  const getRoundSourceBinding = vi.fn(async () =>
    state.roundVisible ? { sampleSet: SAMPLE_SET, ownerModelId: state.roundOwnerModelId } : null,
  );

  const sourceReadPort = {
    describe: vi.fn(),
    searchRecords: vi.fn(),
    getParsed: vi.fn(),
    getPeriods: vi.fn(),
    getTopViewLink: vi.fn(),
    getWindow: vi.fn(async () => {
      sourceEntered.resolve();
      if (deferSourceOnce) {
        deferSourceOnce = false;
        await sourceGate.promise;
      }
      return { status: 'ok' as const, rows: [], truncated: false };
    }),
  };

  const deps = {
    db: {} as InvestigationDeps['db'],
    checkService,
    lifecycleRead: {
      getRoundSampleSet: async () => (state.roundVisible ? SAMPLE_SET : null),
      getRoundSourceBinding,
    },
    handoff: {
      roundIntake: { canAttach: async () => true, attach: vi.fn() },
      draftIntake: { canIntake: async () => state.canIntake, listOwnOpen: vi.fn(), intake: vi.fn() },
      knowledgeLookup: { listModels, getModel, getVendor: vi.fn(), getSoftware: vi.fn(), getEffectiveSpecPin: vi.fn(), listSoftware: vi.fn(), listEffectiveRequirements: vi.fn() },
      sourceReadPort,
      sourceOwnerAccess: { allows: async () => state.sourceAllowed },
      tokenIsActive: vi.fn(async (id: string) => id === TOKEN_ID && state.tokenActive),
      currentActor: vi.fn(async (_tx: unknown, actor: PlatformActor) => (state.actorExists ? { ...actor, role_level: state.roleLevel } : null)),
    },
  } as unknown as InvestigationDeps;

  const actorRecord = () => ({
    id: ACTOR_ID,
    workspaceId: WORKSPACE,
    externalId: 'ext-1',
    email: 'dev@synthetic.test',
    displayName: 'Dev',
    roleLevel: state.roleLevel,
    actorType: 'human' as const,
  });

  const sessionService = {
    loadAndTouch: async (value: string) =>
      value === 'cookie-1' && state.sessionActive
        ? { session: { id: 'sess-1', actorId: ACTOR_ID, workspaceId: WORKSPACE, roleLevel: state.roleLevel }, actor: actorRecord() }
        : null,
    loadActive: async (value: string) =>
      value === 'cookie-1' && state.sessionActive
        ? { session: { id: 'sess-1', actorId: ACTOR_ID, workspaceId: WORKSPACE, roleLevel: state.roleLevel }, actor: actorRecord() }
        : null,
  } as unknown as SessionService;

  const tokenService = {
    authenticate: async (value: string) =>
      value === 'tok-secret' && state.tokenActive
        ? { ok: true as const, tokenId: TOKEN_ID, actorId: ACTOR_ID, workspaceId: WORKSPACE, roleLevel: state.roleLevel, scopes: ['explorer.handoff'], actor: actorRecord() }
        : { ok: false as const, reason: 'revoked' as const, prefix: 'tok' },
    isActive: async (id: string) => id === TOKEN_ID && state.tokenActive,
    recordAuthFailure: async () => undefined,
    recordSessionRequiredDenied: async () => undefined,
  } as unknown as ApiTokenService;

  const registry = createMenuDispatchRegistry([{ endpoints: handoffEndpoints(deps) }]);
  const app = Fastify();
  await app.register(cookie);
  installAuthStore(app);
  installTokenGate(app, { tokens: tokenService });
  await app.register(menuQueryDispatchRoutes, {
    prefix: '/api/v1/menu-query',
    sessionService,
    workspaceId: WORKSPACE,
    registry,
    sessionVersionOf: async () => 'sv-1',
  });
  await app.ready();
  activeApp = app;

  const send = (auth: 'cookie' | 'token', scope: 'basket' | 'ref') =>
    app.inject({
      method: 'POST',
      url: '/api/v1/menu-query',
      headers: {
        'content-type': 'application/json',
        ...(auth === 'token' ? { authorization: 'Bearer tok-secret' } : { cookie: `${SESSION_COOKIE_NAME}=cookie-1` }),
      },
      payload: {
        endpoint: 'logExplorer.handoffCheck',
        context: {},
        params: {
          investigationId: INVESTIGATION_ID,
          ...(scope === 'ref' ? { ref: { fileRef: FILE_REF, line: 1 } } : {}),
        },
      },
    });

  return {
    state,
    send,
    listModels,
    waitForSource: () => sourceEntered.promise,
    releaseSource: () => { sourceGate.resolve(); },
    waitForModel: () => modelEntered.promise,
    releaseModel: () => { modelGate.resolve(); },
    resetGates: () => {
      sourceEntered = gate();
      modelEntered = gate();
    },
  };
}

describe('handoffCheck final delivery decision over HTTP (#4038 C1)', () => {
  describe('deferred Source wait (standalone and Round, selected ref and full basket)', () => {
    it.each([
      ['standalone', 'basket'],
      ['standalone', 'ref'],
      ['round', 'basket'],
      ['round', 'ref'],
    ] as const)('%s (%s): revoking explorer.handoff during Source refuses delivery', async (origin, scope) => {
      const h = await buildHarness({ origin, deferSource: true });
      const pending = h.send('cookie', scope);
      await h.waitForSource();
      h.state.holdsHandoff = false;
      h.releaseSource();
      const res = await pending;
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ outcome: 'forbidden', data: null });
      expect(JSON.stringify(res.json())).not.toContain(FILE_REF);
      expect(JSON.stringify(res.json())).not.toContain(MODEL_ID);
      expect(h.listModels).not.toHaveBeenCalled();
    });

    it.each([
      ['standalone', 'basket'],
      ['standalone', 'ref'],
      ['round', 'basket'],
      ['round', 'ref'],
    ] as const)('%s (%s): revoking live API token during Source answers 401 auth.token_invalid', async (origin, scope) => {
      const h = await buildHarness({ origin, deferSource: true });
      const pending = h.send('token', scope);
      await h.waitForSource();
      h.state.tokenActive = false;
      h.releaseSource();
      const res = await pending;
      expect(res.statusCode).toBe(401);
      expect(res.json()).toMatchObject({ code: 'auth.token_invalid' });
      expect(h.listModels).not.toHaveBeenCalled();
    });

    it.each([
      ['standalone', 'basket'],
      ['standalone', 'ref'],
      ['round', 'basket'],
      ['round', 'ref'],
    ] as const)('%s (%s): revoking cookie session during Source answers 401 auth.session_invalid', async (origin, scope) => {
      const h = await buildHarness({ origin, deferSource: true });
      const pending = h.send('cookie', scope);
      await h.waitForSource();
      h.state.sessionActive = false;
      h.releaseSource();
      const res = await pending;
      expect(res.statusCode).toBe(401);
      expect(res.json()).toMatchObject({ code: 'auth.session_invalid' });
      expect(h.listModels).not.toHaveBeenCalled();
    });

    it.each([
      ['standalone', 'basket'],
      ['round', 'ref'],
    ] as const)('%s (%s): demoting or removing actor during Source refuses delivery', async (origin, scope) => {
      const h = await buildHarness({ origin, deferSource: true });
      const pending = h.send('cookie', scope);
      await h.waitForSource();
      h.state.roleLevel = 'user';
      h.releaseSource();
      const res = await pending;
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ outcome: 'forbidden', data: null });
    });
  });

  describe('deferred Round model lookup (selected ref and full basket)', () => {
    it.each(['basket', 'ref'] as const)('(%s): revoking API token during model lookup answers 401 auth.token_invalid', async (scope) => {
      const h = await buildHarness({ origin: 'round', deferModelLookup: true });
      const pending = h.send('token', scope);
      await h.waitForModel();
      h.state.tokenActive = false;
      h.releaseModel();
      const res = await pending;
      expect(res.statusCode).toBe(401);
      expect(res.json()).toMatchObject({ code: 'auth.token_invalid' });
    });

    it.each(['basket', 'ref'] as const)('(%s): revoking cookie session during model lookup answers 401 auth.session_invalid', async (scope) => {
      const h = await buildHarness({ origin: 'round', deferModelLookup: true });
      const pending = h.send('cookie', scope);
      await h.waitForModel();
      h.state.sessionActive = false;
      h.releaseModel();
      const res = await pending;
      expect(res.statusCode).toBe(401);
      expect(res.json()).toMatchObject({ code: 'auth.session_invalid' });
    });

    it.each(['basket', 'ref'] as const)('(%s): revoking explorer.handoff during model lookup answers forbidden', async (scope) => {
      const h = await buildHarness({ origin: 'round', deferModelLookup: true });
      const pending = h.send('cookie', scope);
      await h.waitForModel();
      h.state.holdsHandoff = false;
      h.releaseModel();
      const res = await pending;
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ outcome: 'forbidden', data: null });
    });

    it.each(['basket', 'ref'] as const)('(%s): revoking Source authority during model lookup answers source_forbidden without refs or model', async (scope) => {
      const h = await buildHarness({ origin: 'round', deferModelLookup: true });
      const pending = h.send('cookie', scope);
      await h.waitForModel();
      h.state.sourceAllowed = false;
      h.releaseModel();
      const res = await pending;
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ outcome: 'ok', data: { state: 'source_forbidden', refs: [], roundModel: null } });
    });

    it.each(['basket', 'ref'] as const)('(%s): losing Round visibility during model lookup answers source_unavailable without refs or model', async (scope) => {
      const h = await buildHarness({ origin: 'round', deferModelLookup: true });
      const pending = h.send('cookie', scope);
      await h.waitForModel();
      h.state.roundVisible = false;
      h.releaseModel();
      const res = await pending;
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ outcome: 'ok', data: { state: 'source_unavailable', refs: [], roundModel: null } });
    });

    it.each([
      ['intake revoked', (s: Awaited<ReturnType<typeof buildHarness>>['state']) => { s.canIntake = false; }],
      ['model hidden', (s: Awaited<ReturnType<typeof buildHarness>>['state']) => { s.modelVisible = false; }],
      ['model deactivated', (s: Awaited<ReturnType<typeof buildHarness>>['state']) => { s.modelActive = false; }],
      ['Round owner model changed', (s: Awaited<ReturnType<typeof buildHarness>>['state']) => { s.roundOwnerModelId = OTHER_MODEL_ID; }],
    ] as const)('(%s) during model lookup drops roundModel while preserving verified ref statuses', async (_label, mutate) => {
      const h = await buildHarness({ origin: 'round', deferModelLookup: true });
      const pending = h.send('cookie', 'ref');
      await h.waitForModel();
      mutate(h.state);
      h.releaseModel();
      const res = await pending;
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        outcome: 'ok',
        data: { state: 'ok', refs: [{ fileRef: FILE_REF, line: 1, status: 'ok' }], roundModel: null },
      });
      expect(JSON.stringify(res.json())).not.toContain(MODEL_ID);
    });

    it.each([
      ['standalone', 'basket', 'cookie'],
      ['standalone', 'ref', 'token'],
      ['round', 'basket', 'token'],
      ['round', 'ref', 'cookie'],
    ] as const)('%s (%s, %s): delivers verified refs and Round model when all authorities stay active', async (origin, scope, auth) => {
      const h = await buildHarness({ origin });
      const res = await h.send(auth, scope);
      expect(res.statusCode).toBe(200);
      const expectedRefs = scope === 'ref'
        ? [{ fileRef: FILE_REF, line: 1, status: 'ok' }]
        : [{ fileRef: FILE_REF, line: 1, status: 'ok' }, { fileRef: FILE_REF, line: 2, status: 'ok' }];
      expect(res.json()).toMatchObject({
        outcome: 'ok',
        data: {
          state: 'ok',
          refs: expectedRefs,
          ...(origin === 'round' ? { roundModel: { id: MODEL.id, code: MODEL.code, name: MODEL.name } } : {}),
        },
      });
    });
  });
});
