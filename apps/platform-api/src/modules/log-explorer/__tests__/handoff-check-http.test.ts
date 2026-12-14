// HTTP-level tests for `logExplorer.handoffCheck` final delivery authorization and `logExplorer.handoffRoundModel` (#4038 C1):
// real Fastify + auth store + token gate + menuQueryDispatchRoutes + handoffEndpoints + resolveHandoffRefs,
// with deferred Source windows and a structural witness proving no port is called after decideHandoffDelivery returns.
import cookie from '@fastify/cookie';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { dbOnClient } from '../../../db/client.js';
import { currentAuthContext } from '../../../lib/auth-context.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { installAuthStore, installTokenGate } from '../../api-tokens/gate.js';
import type { ApiTokenService } from '../../api-tokens/service.js';
import type { SessionService } from '../../auth/session-service.js';
import { knowledgeLookup } from '../../log-knowledge/index.js';
import { createMenuDispatchRegistry } from '../../menu-dispatch/registry.js';
import { menuQueryDispatchRoutes } from '../../menu-dispatch/routes.js';
import type { CheckService } from '../../permissions/check-service.js';
import type { PlatformActor } from '../../platform-port/permissions.js';
import type { InvestigationDeps } from '../deps.js';
import { handoffEndpoints } from '../handoff-endpoints.js';
import { getOwned } from '../repositories/investigation-read.js';

const deliveryObserver = {
  onResolved: undefined as (() => void) | undefined,
  calls: 0,
};

vi.mock('../handoff-delivery.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../handoff-delivery.js')>();
  return {
    ...actual,
    decideHandoffDelivery: vi.fn(async (...args: Parameters<typeof actual.decideHandoffDelivery>) => {
      deliveryObserver.calls += 1;
      const verdict = await actual.decideHandoffDelivery(...args);
      deliveryObserver.onResolved?.();
      return verdict;
    }),
  };
});

vi.mock('../repositories/investigation-read.js', () => ({ getOwned: vi.fn() }));

const WORKSPACE = '40380000-0000-4000-8000-000000000010';
const ACTOR_ID = '40380000-0000-4000-8000-000000000011';
const INVESTIGATION_ID = '40380000-0000-4000-8000-000000000012';
const ROUND_ID = '40380000-0000-4000-8000-000000000013';
const MODEL_ID = '40380000-0000-4000-8000-000000000014';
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
  realLookup?: boolean;
};

let activeApp: FastifyInstance | undefined;
afterEach(async () => {
  await activeApp?.close();
  activeApp = undefined;
  deliveryObserver.onResolved = undefined;
  deliveryObserver.calls = 0;
  vi.clearAllMocks();
});

async function buildHarness(options: HarnessOptions) {
  const state = {
    sessionActive: true,
    tokenActive: true,
    actorExists: true,
    roleLevel: 'developer' as PlatformActor['role_level'],
    holdsHandoff: true,
    holdsInvestigate: true,
    tokenScopes: ['explorer.handoff', 'explorer.investigate'] as string[],
    investigationStatus: 'open' as 'open' | 'archived',
    evidenceCount: 2,
    sourceAllowed: true,
    roundVisible: true,
    roundOwnerModelId: MODEL_ID as string | null,
    canIntake: true,
    modelVisible: true,
    modelActive: true,
    investigationExists: true,
    sourceStatus: 'ok' as 'ok' | 'source_absent',
  };

  let deferSourceOnce = Boolean(options.deferSource);
  const sourceGate = gate();
  const sourceEntered = gate();
  let decisionReturned = false;
  const portsCalledAfterDecision: string[] = [];
  const notePort = (name: string) => {
    if (decisionReturned) portsCalledAfterDecision.push(name);
  };
  deliveryObserver.calls = 0;
  deliveryObserver.onResolved = () => { decisionReturned = true; };

  vi.mocked(getOwned).mockImplementation(async () => {
    notePort('getOwned');
    if (!state.investigationExists) return null;
    const evidence = state.evidenceCount === 2
      ? STORED_REFS
      : Array.from({ length: state.evidenceCount }, (_, i) => ({ fileRef: FILE_REF, line: i + 1, fileSha256: HASH }));
    return (options.origin === 'round'
      ? { id: INVESTIGATION_ID, workspaceId: WORKSPACE, ownerActorId: ACTOR_ID, status: state.investigationStatus, origin: 'round', roundId: ROUND_ID, sampleSet: null, evidence }
      : { id: INVESTIGATION_ID, workspaceId: WORKSPACE, ownerActorId: ACTOR_ID, status: state.investigationStatus, origin: 'standalone', roundId: null, sampleSet: SAMPLE_SET, evidence }
    ) as unknown as NonNullable<Awaited<ReturnType<typeof getOwned>>>;
  });

  const modelStatements: { sql: string; params: unknown[] }[] = [];
  const catalogDb = dbOnClient({
    query: async ({ text }: { text: string }, params: unknown[]) => {
      modelStatements.push({ sql: text, params });
      if (text.includes('count(')) return { rows: [[0]] };
      return { rows: [[MODEL.id, MODEL.code, MODEL.name, true, MODEL.vendorName]] };
    },
  } as unknown as Parameters<typeof dbOnClient>[0]);
  const db = {
    select: catalogDb.select.bind(catalogDb),
    transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>, _config?: unknown) => {
      notePort('db.transaction');
      return fn(db);
    }),
  };

  const checkService = {
    checkCapability: vi.fn(async (actor: PlatformActor, capability: string) => {
      notePort('checkService.checkCapability');
      const auth = currentAuthContext();
      if (auth.kind === 'token' && !auth.scopes.includes(capability)) {
        return { allow: false, reason: 'token_scope', requestable: null };
      }
      if (actor.role_level === 'user') return { allow: false, reason: 'role_excluded', requestable: null };
      const held = capability === 'explorer.investigate' ? state.holdsInvestigate : state.holdsHandoff;
      return held
        ? { allow: true, via: 'direct_grant' }
        : { allow: false, reason: 'no_grant', requestable: null };
    }),
  } as unknown as CheckService;

  const listModels = vi.fn(async () => {
    notePort('knowledgeLookup.listModels');
    const snapshot = state.modelVisible ? [{ ...MODEL, active: state.modelActive }] : [];
    return { rows: snapshot, total: snapshot.length };
  });

  const getActiveModelChoice = vi.fn(async () => state.modelVisible && state.modelActive
    ? { id: MODEL.id, code: MODEL.code, name: MODEL.name }
    : null);

  const getModel = vi.fn(async (_tx: unknown, _ws: string, id: string) => {
    notePort('knowledgeLookup.getModel');
    if (!state.modelVisible || id !== MODEL_ID) return null;
    return { id: MODEL.id, vendorId: 'v', name: MODEL.name, active: state.modelActive };
  });

  const getRoundSampleSet = vi.fn(async () => {
    notePort('lifecycleRead.getRoundSampleSet');
    return state.roundVisible ? SAMPLE_SET : null;
  });

  const getRoundSourceBinding = vi.fn(async () => {
    notePort('lifecycleRead.getRoundSourceBinding');
    return state.roundVisible ? { sampleSet: SAMPLE_SET, ownerModelId: state.roundOwnerModelId } : null;
  });

  const sourceReadPort = {
    describe: vi.fn(),
    searchRecords: vi.fn(),
    getParsed: vi.fn(),
    getPeriods: vi.fn(),
    getTopViewLink: vi.fn(),
    getWindow: vi.fn(async () => {
      notePort('sourceReadPort.getWindow');
      sourceEntered.resolve();
      if (deferSourceOnce) {
        deferSourceOnce = false;
        await sourceGate.promise;
      }
      if (state.sourceStatus === 'source_absent') return { status: 'source_absent' as const };
      return { status: 'ok' as const, rows: [], truncated: false };
    }),
  };

  const sourceOwnerAccess = {
    allows: vi.fn(async () => {
      notePort('sourceOwnerAccess.allows');
      return state.sourceAllowed;
    }),
  };

  const tokenIsActive = vi.fn(async (id: string) => {
    notePort('tokenIsActive');
    return id === TOKEN_ID && state.tokenActive;
  });

  const currentActor = vi.fn(async (_tx: unknown, actor: PlatformActor) => {
    notePort('currentActor');
    return state.actorExists ? { ...actor, role_level: state.roleLevel } : null;
  });

  const canIntake = vi.fn(async () => {
    notePort('draftIntake.canIntake');
    return state.canIntake;
  });

  const deps = {
    db,
    checkService,
    lifecycleRead: {
      getRoundSampleSet,
      getRoundSourceBinding,
    },
    handoff: {
      roundIntake: { canAttach: async () => true, attach: vi.fn() },
      draftIntake: { canIntake, listOwnOpen: vi.fn(), intake: vi.fn() },
      knowledgeLookup: options.realLookup ? knowledgeLookup : { listModels, getActiveModelChoice, getModel },
      sourceReadPort,
      sourceOwnerAccess,
      tokenIsActive,
      currentActor,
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
    loadActive: async (value: string) => {
      notePort('sessionService.loadActive');
      return value === 'cookie-1' && state.sessionActive
        ? { session: { id: 'sess-1', actorId: ACTOR_ID, workspaceId: WORKSPACE, roleLevel: state.roleLevel }, actor: actorRecord() }
        : null;
    },
  } as unknown as SessionService;

  const tokenService = {
    authenticate: async (value: string) =>
      value === 'tok-secret' && state.tokenActive
        ? { ok: true as const, tokenId: TOKEN_ID, actorId: ACTOR_ID, workspaceId: WORKSPACE, roleLevel: state.roleLevel, scopes: state.tokenScopes, actor: actorRecord() }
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

  const sendCheck = (auth: 'cookie' | 'token', scope: 'basket' | 'ref' | 'candidate' | { fileRef: string; line: number }) =>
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
          ...(scope === 'ref'
            ? { ref: { fileRef: FILE_REF, line: 1 } }
            : scope === 'candidate'
              ? { ref: { fileRef: FILE_REF, line: 105 } }
              : typeof scope === 'object'
                ? { ref: scope }
                : {}),
        },
      },
    });

  const sendRoundModel = (auth: 'cookie' | 'token', investigationId: unknown = INVESTIGATION_ID) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/menu-query',
      headers: {
        'content-type': 'application/json',
        ...(auth === 'token' ? { authorization: 'Bearer tok-secret' } : { cookie: `${SESSION_COOKIE_NAME}=cookie-1` }),
      },
      payload: {
        endpoint: 'logExplorer.handoffRoundModel',
        context: {},
        params: { investigationId },
      },
    });

  return {
    state,
    db,
    sendCheck,
    sendRoundModel,
    modelStatements,
    listModels,
    getActiveModelChoice,
    getModel,
    canIntake,
    getRoundSourceBinding,
    sourceReadPort,
    portsCalledAfterDecision,
    waitForSource: () => sourceEntered.promise,
    releaseSource: () => { sourceGate.resolve(); },
  };
}

describe('handoffCheck final delivery decision over HTTP (#4038 C1)', () => {
  describe('revocation during deferred Source wait (standalone and Round, selected ref and full basket)', () => {
    it.each([
      ['standalone', 'basket'],
      ['standalone', 'ref'],
      ['round', 'basket'],
      ['round', 'ref'],
    ] as const)('%s (%s): revoking explorer.handoff during Source refuses delivery', async (origin, scope) => {
      const h = await buildHarness({ origin, deferSource: true });
      const pending = h.sendCheck('cookie', scope);
      await h.waitForSource();
      h.state.holdsHandoff = false;
      h.releaseSource();
      const res = await pending;
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ outcome: 'forbidden', data: null });
      expect(JSON.stringify(res.json())).not.toContain(FILE_REF);
      expect(h.portsCalledAfterDecision).toEqual([]);
    });

    it.each([
      ['standalone', 'basket'],
      ['standalone', 'ref'],
      ['round', 'basket'],
      ['round', 'ref'],
    ] as const)('%s (%s): revoking live API token during Source answers 401 auth.token_invalid', async (origin, scope) => {
      const h = await buildHarness({ origin, deferSource: true });
      const pending = h.sendCheck('token', scope);
      await h.waitForSource();
      h.state.tokenActive = false;
      h.releaseSource();
      const res = await pending;
      expect(res.statusCode).toBe(401);
      expect(res.json()).toMatchObject({ code: 'auth.token_invalid' });
      expect(h.portsCalledAfterDecision).toEqual([]);
    });

    it.each([
      ['standalone', 'basket'],
      ['standalone', 'ref'],
      ['round', 'basket'],
      ['round', 'ref'],
    ] as const)('%s (%s): revoking cookie session during Source answers 401 auth.session_invalid', async (origin, scope) => {
      const h = await buildHarness({ origin, deferSource: true });
      const pending = h.sendCheck('cookie', scope);
      await h.waitForSource();
      h.state.sessionActive = false;
      h.releaseSource();
      const res = await pending;
      expect(res.statusCode).toBe(401);
      expect(res.json()).toMatchObject({ code: 'auth.session_invalid' });
      expect(h.portsCalledAfterDecision).toEqual([]);
    });

    it.each([
      ['standalone', 'basket'],
      ['standalone', 'ref'],
      ['round', 'basket'],
      ['round', 'ref'],
    ] as const)('%s (%s): revoking Source-owner grant during Source answers source_forbidden without refs', async (origin, scope) => {
      const h = await buildHarness({ origin, deferSource: true });
      const pending = h.sendCheck('cookie', scope);
      await h.waitForSource();
      h.state.sourceAllowed = false;
      h.releaseSource();
      const res = await pending;
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ outcome: 'ok', data: { state: 'source_forbidden', refs: [] } });
      expect(res.json().data).not.toHaveProperty('roundModel');
      expect(h.portsCalledAfterDecision).toEqual([]);
    });

    it.each([
      ['standalone', 'basket'],
      ['round', 'ref'],
    ] as const)('%s (%s): demoting actor during Source refuses delivery', async (origin, scope) => {
      const h = await buildHarness({ origin, deferSource: true });
      const pending = h.sendCheck('cookie', scope);
      await h.waitForSource();
      h.state.roleLevel = 'user';
      h.releaseSource();
      const res = await pending;
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ outcome: 'forbidden', data: null });
      expect(h.portsCalledAfterDecision).toEqual([]);
    });

    it.each(['basket', 'ref'] as const)('round (%s): losing Round visibility during Source answers source_unavailable without refs', async (scope) => {
      const h = await buildHarness({ origin: 'round', deferSource: true });
      const pending = h.sendCheck('cookie', scope);
      await h.waitForSource();
      h.state.roundVisible = false;
      h.releaseSource();
      const res = await pending;
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ outcome: 'ok', data: { state: 'source_unavailable', refs: [] } });
      expect(res.json().data).not.toHaveProperty('roundModel');
      expect(h.portsCalledAfterDecision).toEqual([]);
    });
  });

  describe('structural delivery-decision witness (no port called after decision returns)', () => {
    it.each([
      ['standalone', 'basket', 'cookie'],
      ['standalone', 'ref', 'token'],
      ['round', 'basket', 'token'],
      ['round', 'ref', 'cookie'],
    ] as const)('%s (%s, %s): delivers ref statuses only, reads DB authority in one read-only snapshot, and calls no port after decision', async (origin, scope, auth) => {
      const h = await buildHarness({ origin });
      const res = await h.sendCheck(auth, scope);
      expect(res.statusCode).toBe(200);
      const expectedRefs = scope === 'ref'
        ? [{ fileRef: FILE_REF, line: 1, status: 'ok' }]
        : [{ fileRef: FILE_REF, line: 1, status: 'ok' }, { fileRef: FILE_REF, line: 2, status: 'ok' }];
      expect(res.json()).toMatchObject({
        outcome: 'ok',
        data: { state: 'ok', refs: expectedRefs },
      });
      expect(res.json().data).not.toHaveProperty('roundModel');
      expect(deliveryObserver.calls).toBe(1);
      expect(h.portsCalledAfterDecision).toEqual([]);
      expect(h.db.transaction).toHaveBeenCalledTimes(1);
      expect(h.db.transaction).toHaveBeenCalledWith(expect.any(Function), {
        isolationLevel: 'repeatable read',
        accessMode: 'read only',
      });
      expect(h.listModels).not.toHaveBeenCalled();
      expect(h.getModel).not.toHaveBeenCalled();
      expect(h.canIntake).not.toHaveBeenCalled();
      expect(h.getRoundSourceBinding).not.toHaveBeenCalled();
    });
  });

  describe('candidate ref check and explorer.investigate final delivery verdict (#4038 b)', () => {
    it.each([
      ['standalone', 'cookie', 'ok'],
      ['standalone', 'token', 'source_absent'],
      ['round', 'cookie', 'ok'],
      ['round', 'token', 'source_absent'],
    ] as const)('%s (%s, source=%s): accepts an unstored sample-set line as a candidate (ok or unresolved only)', async (origin, auth, sourceStatus) => {
      const h = await buildHarness({ origin });
      h.state.sourceStatus = sourceStatus;
      const res = await h.sendCheck(auth, 'candidate');
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        outcome: 'ok',
        data: { state: 'ok', refs: [{ fileRef: FILE_REF, line: 105, status: sourceStatus === 'ok' ? 'ok' : 'unresolved' }] },
      });
      expect(h.portsCalledAfterDecision).toEqual([]);
      expect(h.db.transaction).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['missing explorer.investigate grant', 'cookie' as const, 'candidate' as const, (s: Awaited<ReturnType<typeof buildHarness>>['state']) => { s.holdsInvestigate = false; }],
      ['token without explorer.investigate scope', 'token' as const, 'candidate' as const, (s: Awaited<ReturnType<typeof buildHarness>>['state']) => { s.tokenScopes = ['explorer.handoff']; }],
      ['archived investigation', 'cookie' as const, 'candidate' as const, (s: Awaited<ReturnType<typeof buildHarness>>['state']) => { s.investigationStatus = 'archived'; }],
      ['basket at cap', 'cookie' as const, 'candidate' as const, (s: Awaited<ReturnType<typeof buildHarness>>['state']) => { s.evidenceCount = 100; }],
      ['file outside sample set', 'cookie' as const, { fileRef: 'outside.log', line: 9 }, () => undefined],
    ])('returns no ref result without calling Source when %s', async (_label, auth, scope, mutate) => {
      const h = await buildHarness({ origin: 'standalone' });
      mutate(h.state);
      const res = await h.sendCheck(auth, scope);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ outcome: 'ok', data: { state: 'ok', refs: [] } });
      expect(h.sourceReadPort.getWindow).not.toHaveBeenCalled();
      expect(h.portsCalledAfterDecision).toEqual([]);
    });

    it.each([
      ['standalone', 'cookie'],
      ['standalone', 'token'],
      ['round', 'cookie'],
      ['round', 'token'],
    ] as const)('%s (%s): revoking explorer.investigate during Source refuses candidate delivery without leaking ref', async (origin, auth) => {
      const h = await buildHarness({ origin, deferSource: true });
      const pending = h.sendCheck(auth, 'candidate');
      await h.waitForSource();
      h.state.holdsInvestigate = false;
      h.releaseSource();
      const res = await pending;
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ outcome: 'forbidden', data: null });
      expect(JSON.stringify(res.json())).not.toContain(FILE_REF);
      expect(h.portsCalledAfterDecision).toEqual([]);
    });

    it('still checks a stored ref when explorer.investigate is not held', async () => {
      const h = await buildHarness({ origin: 'standalone' });
      h.state.holdsInvestigate = false;
      h.state.tokenScopes = ['explorer.handoff'];
      const res = await h.sendCheck('token', 'ref');
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ outcome: 'ok', data: { state: 'ok', refs: [{ fileRef: FILE_REF, line: 1, status: 'ok' }] } });
    });
  });
});

describe('handoffRoundModel short authorized read over HTTP (#4038 C1)', () => {
  it('returns the exact visible active choice with one catalog statement', async () => {
    const h = await buildHarness({ origin: 'round', realLookup: true });
    const res = await h.sendRoundModel('cookie');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ outcome: 'ok', data: { roundModel: { id: MODEL.id, code: MODEL.code, name: MODEL.name } } });
    expect(h.modelStatements).toHaveLength(1);
    expect(h.modelStatements[0]?.sql).toMatch(/object_access_rule/);
    expect(h.modelStatements[0]?.sql).toMatch(/"active" = /);
    expect(h.modelStatements[0]?.params).toContain(MODEL_ID);
  });

  it.each(['cookie', 'token'] as const)('(%s): returns the verified Round model without reading Source or the model list', async (auth) => {
    const h = await buildHarness({ origin: 'round' });
    const res = await h.sendRoundModel(auth);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      outcome: 'ok',
      data: { roundModel: { id: MODEL.id, code: MODEL.code, name: MODEL.name } },
    });
    expect(h.getActiveModelChoice).toHaveBeenCalledTimes(1);
    expect(h.listModels).not.toHaveBeenCalled();
    expect(h.getModel).not.toHaveBeenCalled();
    expect(h.sourceReadPort.getWindow).not.toHaveBeenCalled();
  });

  it.each(['cookie', 'token'] as const)('(%s): refuses entry without explorer.handoff', async (auth) => {
    const h = await buildHarness({ origin: 'round' });
    h.state.holdsHandoff = false;
    const res = await h.sendRoundModel(auth);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ outcome: 'forbidden', data: null });
    expect(h.listModels).not.toHaveBeenCalled();
  });

  it('refuses a revoked token with 401 auth.token_invalid and a revoked cookie with 401 auth.session_invalid', async () => {
    const h = await buildHarness({ origin: 'round' });
    h.state.tokenActive = false;
    const tokRes = await h.sendRoundModel('token');
    expect(tokRes.statusCode).toBe(401);
    expect(tokRes.json()).toMatchObject({ code: 'auth.token_invalid' });

    h.state.sessionActive = false;
    const cookieRes = await h.sendRoundModel('cookie');
    expect(cookieRes.statusCode).toBe(401);
    expect(cookieRes.json()).toMatchObject({ code: 'auth.session_invalid' });
  });

  it('rejects a malformed investigationId with dispatch error', async () => {
    const h = await buildHarness({ origin: 'round' });
    const res = await h.sendRoundModel('cookie', 'not-a-uuid');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ outcome: 'error', data: null });
  });

  it.each([
    ['standalone investigation', 'standalone' as const, () => undefined],
    ['unknown investigation', 'round' as const, (s: Awaited<ReturnType<typeof buildHarness>>['state']) => { s.investigationExists = false; }],
    ['unreadable Round', 'round' as const, (s: Awaited<ReturnType<typeof buildHarness>>['state']) => { s.roundVisible = false; }],
    ['missing intake permission', 'round' as const, (s: Awaited<ReturnType<typeof buildHarness>>['state']) => { s.canIntake = false; }],
    ['hidden model', 'round' as const, (s: Awaited<ReturnType<typeof buildHarness>>['state']) => { s.modelVisible = false; }],
    ['inactive model', 'round' as const, (s: Awaited<ReturnType<typeof buildHarness>>['state']) => { s.modelActive = false; }],
    ['Round without owner model', 'round' as const, (s: Awaited<ReturnType<typeof buildHarness>>['state']) => { s.roundOwnerModelId = null; }],
  ])('returns { roundModel: null } for %s without leaking model id', async (_label, origin, mutate) => {
    const h = await buildHarness({ origin });
    mutate(h.state);
    const res = await h.sendRoundModel('cookie');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ outcome: 'ok', data: { roundModel: null } });
    expect(JSON.stringify(res.json())).not.toContain(MODEL_ID);
  });
});
