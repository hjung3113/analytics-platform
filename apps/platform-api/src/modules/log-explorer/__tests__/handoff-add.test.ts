// #4038 (b) — atomic `add` on `logExplorer.evidenceHandoff` through the real menu-action engine:
// one transaction adds the line and creates the knowledge draft; any refusal or lost authority rolls back everything.
import { randomUUID } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';

import { currentAuthContext, runAsToken } from '../../../lib/auth-context.js';
import type { Tx } from '../../../db/tx.js';
import type { CheckService } from '../../permissions/check-service.js';
import type { PlatformActor } from '../../platform-port/permissions.js';
import { createMenuActionEngine } from '../../menu-dispatch/action.js';
import { createMenuDispatchRegistry } from '../../menu-dispatch/registry.js';
import { MenuActionInvalidError } from '../../menu-dispatch/types.js';
import type { InvestigationDeps } from '../deps.js';
import type { EvidenceRef } from '../domain/evidence.js';
import { handoffEndpoints } from '../handoff-endpoints.js';
import { investigationActions } from '../investigation-actions.js';
import { investigationEndpoints } from '../investigation-endpoints.js';
import type { InvestigationRow } from '../repositories/investigation-write.js';

interface AuditRow {
  eventType: string;
  subjectType: string;
  subjectId: string;
  detail: Record<string, unknown>;
}

interface DraftRow {
  id: string;
  title: string;
  observation: string;
  refs: readonly { fileRef: string; line: number; fileSha256: string; sourceResolved: boolean }[];
}

interface IdempotencyEntry {
  requestHash: string;
  body: unknown;
}

interface StoreSnapshot {
  row: InvestigationRow;
  drafts: DraftRow[];
  audits: AuditRow[];
  idempotency: Map<string, IdempotencyEntry>;
}

let activeStore: StoreSnapshot;

vi.mock('../repositories/investigation-write.js', () => ({
  lockOwned: vi.fn(async (_tx: unknown, workspaceId: string, ownerActorId: string, id: string) => {
    const row = activeStore.row;
    if (row.workspaceId !== workspaceId || row.ownerActorId !== ownerActorId || row.id !== id) return null;
    return structuredClone(row);
  }),
  patchInvestigation: vi.fn(async (_tx: unknown, _workspaceId: string, _id: string, patch: { evidence?: EvidenceRef[] }) => {
    if (patch.evidence !== undefined) activeStore.row.evidence = structuredClone(patch.evidence);
    activeStore.row.rowVersion += 1;
    return activeStore.row.rowVersion;
  }),
  insertInvestigation: vi.fn(),
}));

vi.mock('../../core/idempotency/idempotency-service.js', () => ({
  createIdempotencyService: () => ({
    lookup: async (_tx: unknown, actorId: string, key: string, requestHash: string) => {
      const hit = activeStore.idempotency.get(`${actorId}:${key}`);
      if (!hit) return { kind: 'miss' as const };
      if (hit.requestHash !== requestHash) return { kind: 'mismatch' as const };
      return { kind: 'match' as const, body: structuredClone(hit.body) };
    },
    record: async (_tx: unknown, actorId: string, key: string, requestHash: string, _status: number, body: unknown) => {
      activeStore.idempotency.set(`${actorId}:${key}`, { requestHash, body: structuredClone(body) });
    },
  }),
}));

const WORKSPACE = '40380000-0000-4000-8000-000000000100';
const ACTOR_ID = '40380000-0000-4000-8000-000000000101';
const INV_ID = '40380000-0000-4000-8000-000000000102';
const MODEL_ID = '40380000-0000-4000-8000-000000000103';
const FILE_REF = 'synthetic/a.log';
const SHA = 'a'.repeat(64);
const SAMPLE_SET = { sourceOwner: 'synthetic-owner', files: [{ fileRef: FILE_REF, order: 1, sha256: SHA }] };
const ACTOR: PlatformActor = { actor_id: ACTOR_ID, workspace_id: WORKSPACE, role_level: 'developer' };

const refOf = (line: number): EvidenceRef => ({ fileRef: FILE_REF, line, fileSha256: SHA });
const createTarget = {
  kind: 'knowledgeDraft' as const,
  mode: 'create' as const,
  owner: { modelId: MODEL_ID },
  title: 'Observed delay',
  observation: 'Delay starts at this line',
};

function cloneSnapshot(s: StoreSnapshot): StoreSnapshot {
  return {
    row: structuredClone(s.row),
    drafts: structuredClone(s.drafts),
    audits: structuredClone(s.audits),
    idempotency: new Map([...s.idempotency.entries()].map(([k, v]) => [k, structuredClone(v)])),
  };
}

function createHarness(initialEvidence: EvidenceRef[] = [], initialVersion = 1) {
  const committed: StoreSnapshot = {
    row: {
      id: INV_ID,
      workspaceId: WORKSPACE,
      ownerActorId: ACTOR_ID,
      title: 'Test inv',
      origin: 'standalone',
      roundId: null,
      sampleSet: SAMPLE_SET,
      filters: {},
      evidence: structuredClone(initialEvidence),
      status: 'open',
      rowVersion: initialVersion,
      createdAt: new Date('2026-12-01T00:00:00Z'),
      updatedAt: new Date('2026-12-01T00:00:00Z'),
    },
    drafts: [],
    audits: [],
    idempotency: new Map(),
  };
  activeStore = committed;

  const state = {
    holdsHandoff: true,
    holdsInvestigate: true,
    holdsDraftIntake: true,
    sourceAllowed: true,
    sourceStatus: 'ok' as 'ok' | 'source_absent' | 'unsupported',
    receiverCreateError: null as MenuActionInvalidError | null,
    onSourceCall: undefined as (() => void) | undefined,
  };

  let savepoint: StoreSnapshot | null = null;
  const txHandle = {
    execute: vi.fn(async (query: { queryChunks?: { value?: string[] }[] }) => {
      const text = query.queryChunks?.flatMap((chunk) => chunk.value ?? []).join('') ?? '';
      if (text.includes('SAVEPOINT ') && !text.includes('ROLLBACK')) {
        savepoint = cloneSnapshot(activeStore);
      } else if (text.includes('ROLLBACK TO SAVEPOINT') && savepoint) {
        activeStore = cloneSnapshot(savepoint);
      }
      return [];
    }),
    insert: vi.fn(() => ({
      values: async (row: { eventType: string; subjectType: string; subjectId: string; detail: Record<string, unknown> }) => {
        activeStore.audits.push({
          eventType: row.eventType,
          subjectType: row.subjectType,
          subjectId: row.subjectId,
          detail: structuredClone(row.detail),
        });
      },
    })),
  };

  const db = {
    ...txHandle,
    transaction: vi.fn(async <T>(fn: (tx: Tx) => Promise<T>): Promise<T> => {
      const staged = cloneSnapshot(committed);
      activeStore = staged;
      savepoint = null;
      try {
        const result = await fn(txHandle as unknown as Tx);
        committed.row = activeStore.row;
        committed.drafts = activeStore.drafts;
        committed.audits = activeStore.audits;
        committed.idempotency = activeStore.idempotency;
        activeStore = committed;
        return result;
      } catch (error) {
        activeStore = committed;
        throw error;
      }
    }),
  };

  const checkService = {
    checkCapability: vi.fn(async (_actor: PlatformActor, capability: string) => {
      const auth = currentAuthContext();
      if (auth.kind === 'token' && !auth.scopes.includes(capability)) {
        return { allow: false, reason: 'token_scope', requestable: null };
      }
      const allowed =
        capability === 'explorer.handoff'
          ? state.holdsHandoff
          : capability === 'explorer.investigate'
            ? state.holdsInvestigate
            : false;
      return allowed ? { allow: true, via: 'direct_grant' } : { allow: false, reason: 'no_grant', requestable: null };
    }),
  } as unknown as CheckService;

  const draftIntake = {
    canRead: vi.fn(async () => true),
    canIntake: vi.fn(async () => {
      const auth = currentAuthContext();
      if (auth.kind === 'token' && !auth.scopes.includes('knowledge.draft.create')) return false;
      return state.holdsDraftIntake;
    }),
    listOwnOpen: vi.fn(async () => []),
    create: vi.fn(async (_tx: Tx, _actor: PlatformActor, input: { title: string; observation: string; refs: { fileRef: string; line: number; fileSha256: string; sourceResolved: boolean }[] }) => {
      if (state.receiverCreateError) throw state.receiverCreateError;
      const unresolvedIndex = input.refs.findIndex((r) => !r.sourceResolved);
      if (unresolvedIndex >= 0) {
        throw new MenuActionInvalidError([{ path: ['refs', String(unresolvedIndex)], code: 'unresolved' }]);
      }
      const draftId = randomUUID();
      activeStore.drafts.push({ id: draftId, title: input.title, observation: input.observation, refs: input.refs });
      return { draftId, version: '1', payloadDigest: 'd'.repeat(64) };
    }),
    append: vi.fn(),
  };

  const sourceReadPort = {
    describe: vi.fn(),
    searchRecords: vi.fn(),
    getParsed: vi.fn(),
    getPeriods: vi.fn(),
    getTopViewLink: vi.fn(),
    getWindow: vi.fn(async () => {
      state.onSourceCall?.();
      if (state.sourceStatus === 'source_absent') return { status: 'source_absent' as const };
      if (state.sourceStatus === 'unsupported') return { status: 'unsupported' as const, capability: 'window' as const };
      return { status: 'ok' as const, rows: [], truncated: false };
    }),
  };

  const deps = {
    db,
    checkService,
    lifecycleRead: { getRoundSampleSet: vi.fn(async () => SAMPLE_SET), getRoundSourceBinding: vi.fn() },
    handoff: {
      roundIntake: { canAttach: vi.fn(async () => true), attach: vi.fn() },
      draftIntake,
      knowledgeLookup: { listModels: vi.fn(), listSoftware: vi.fn() },
      sourceReadPort,
      sourceOwnerAccess: { allows: vi.fn(async () => state.sourceAllowed) },
    },
  } as unknown as InvestigationDeps;

  const registry = createMenuDispatchRegistry([
    {
      endpoints: [...investigationEndpoints(deps), ...handoffEndpoints(deps)],
      actions: investigationActions(deps),
      replayJudges: {
        'explorer.investigation': async () => 'visible',
        'explorer.round': async () => 'visible',
        'knowledge.model': async () => 'visible',
        'knowledge.software': async () => 'visible',
        'explorer.draft': async () => 'visible',
      },
    },
  ]);

  const engine = createMenuActionEngine({
    db: db as never,
    registry,
    currentActor: async (_tx, actor) => actor,
    tokenIsActive: async () => true,
  });

  const run = (
    input: Record<string, unknown>,
    opts: { expectedVersion?: string; key?: string } = {},
  ) =>
    engine.run(
      ACTOR,
      {
        action: 'logExplorer.evidenceHandoff',
        context: {},
        input,
        idempotencyKey: opts.key ?? randomUUID(),
        expectedVersion: opts.expectedVersion ?? String(committed.row.rowVersion),
      },
      'corr-1',
    );

  return { state, committed, run, draftIntake };
}

describe('logExplorer.evidenceHandoff atomic add (#4038 b)', () => {
  it('adds the line and creates the draft in one transaction, bumping version and writing both audit events', async () => {
    const h = createHarness();
    const line = refOf(7);
    const res = await h.run({ id: INV_ID, refs: [line], add: line, target: createTarget });
    expect(res.outcome).toBe('ok');
    expect(res.version).toBe('2');
    expect(res.data).toMatchObject({ targetKind: 'knowledgeDraft', handedOff: 1, draftVersion: '1' });
    expect(h.committed.row.rowVersion).toBe(2);
    expect(h.committed.row.evidence).toEqual([line]);
    expect(h.committed.drafts).toHaveLength(1);
    expect(h.committed.audits.map((a) => a.eventType)).toEqual(['explorer.evidence.added', 'explorer.evidence_handed_off']);
    expect(h.committed.audits[0]?.detail).toEqual({ evidenceCount: 1, noteLength: 0 });
  });

  it('replays the same idempotency key with one line, one draft and the same receipt (including bumped version)', async () => {
    const h = createHarness();
    const line = refOf(8);
    const key = randomUUID();
    const input = { id: INV_ID, refs: [line], add: line, target: createTarget };
    const first = await h.run(input, { expectedVersion: '1', key });
    const second = await h.run(input, { expectedVersion: '1', key });
    expect(first.outcome).toBe('ok');
    expect(second).toMatchObject({ outcome: 'ok', replayed: true, version: '2', data: first.data });
    expect(h.committed.row.evidence).toEqual([line]);
    expect(h.committed.drafts).toHaveLength(1);
    expect(h.committed.audits).toHaveLength(2);
  });

  it('forbids replaying an add request once explorer.investigate is revoked or absent from a token', async () => {
    const h = createHarness();
    const line = refOf(9);
    const key = randomUUID();
    const input = { id: INV_ID, refs: [line], add: line, target: createTarget };
    const first = await h.run(input, { expectedVersion: '1', key });
    expect(first.outcome).toBe('ok');

    const tokenReplay = await runAsToken('tok-1', ['explorer.handoff', 'knowledge.draft.create'], () =>
      h.run(input, { expectedVersion: '1', key }),
    );
    expect(tokenReplay).toMatchObject({ outcome: 'forbidden', replayed: false, data: null });

    h.state.holdsInvestigate = false;
    const sessionReplay = await h.run(input, { expectedVersion: '1', key });
    expect(sessionReplay).toMatchObject({ outcome: 'forbidden', replayed: false, data: null });
  });

  it('refuses a token without explorer.investigate scope when add is present, and allows one holding all three scopes', async () => {
    const h = createHarness();
    const line = refOf(10);
    const input = { id: INV_ID, refs: [line], add: line, target: createTarget };

    const denied = await runAsToken('tok-narrow', ['explorer.handoff', 'knowledge.draft.create'], () => h.run(input));
    expect(denied.outcome).toBe('forbidden');
    expect(h.committed.row.evidence).toEqual([]);
    expect(h.committed.row.rowVersion).toBe(1);
    expect(h.committed.audits).toEqual([]);

    const allowed = await runAsToken('tok-full', ['explorer.handoff', 'explorer.investigate', 'knowledge.draft.create'], () => h.run(input));
    expect(allowed.outcome).toBe('ok');
    expect(allowed.version).toBe('2');
    expect(h.committed.row.evidence).toEqual([line]);
  });

  it.each([
    ['receiver right missing', (h: ReturnType<typeof createHarness>) => { h.state.holdsDraftIntake = false; }, 'forbidden', []],
    ['receiver create refusal', (h: ReturnType<typeof createHarness>) => { h.state.receiverCreateError = new MenuActionInvalidError([{ path: ['title'], code: 'too_long' }]); }, 'invalid', ['title:too_long']],
    ['Source owner refusal', (h: ReturnType<typeof createHarness>) => { h.state.sourceAllowed = false; }, 'invalid', ['refs:source_forbidden']],
    ['Source unavailable', (h: ReturnType<typeof createHarness>) => { h.state.sourceStatus = 'unsupported'; }, 'invalid', ['refs:source_unavailable']],
    ['unresolved line', (h: ReturnType<typeof createHarness>) => { h.state.sourceStatus = 'source_absent'; }, 'invalid', ['refs.0:unresolved']],
    ['explorer.investigate lost at commit', (h: ReturnType<typeof createHarness>) => { h.state.onSourceCall = () => { h.state.holdsInvestigate = false; }; }, 'forbidden', []],
  ])('%s leaves no line, no version bump, no draft and no audit row', async (_label, setup, outcome, errors) => {
    const h = createHarness();
    setup(h);
    const line = refOf(11);
    const res = await h.run({ id: INV_ID, refs: [line], add: line, target: createTarget });
    expect(res.outcome).toBe(outcome);
    expect(res.fieldErrors.map((e) => `${e.path.join('.')}:${e.code}`)).toEqual(errors);
    expect(h.committed.row.evidence).toEqual([]);
    expect(h.committed.row.rowVersion).toBe(1);
    expect(h.committed.drafts).toEqual([]);
    expect(h.committed.audits).toEqual([]);
  });

  it('refuses cap reached (add:too_many), duplicate (add:duplicate), and stale expectedVersion (conflict) with nothing written', async () => {
    const full = createHarness(Array.from({ length: 100 }, (_, i) => refOf(i + 1)));
    const capRes = await full.run({ id: INV_ID, refs: [refOf(200)], add: refOf(200), target: createTarget });
    expect(capRes.outcome).toBe('invalid');
    expect(capRes.fieldErrors).toEqual([{ path: ['add'], code: 'too_many' }]);
    expect(full.committed.row.evidence).toHaveLength(100);
    expect(full.committed.row.rowVersion).toBe(1);
    expect(full.committed.drafts).toEqual([]);
    expect(full.committed.audits).toEqual([]);

    const dup = createHarness([refOf(5)]);
    const dupRes = await dup.run({ id: INV_ID, refs: [refOf(5)], add: refOf(5), target: createTarget });
    expect(dupRes.outcome).toBe('invalid');
    expect(dupRes.fieldErrors).toEqual([{ path: ['add'], code: 'duplicate' }]);
    expect(dup.committed.row.evidence).toEqual([refOf(5)]);
    expect(dup.committed.row.rowVersion).toBe(1);
    expect(dup.committed.drafts).toEqual([]);
    expect(dup.committed.audits).toEqual([]);

    const stale = createHarness([], 2);
    const conflictRes = await stale.run({ id: INV_ID, refs: [refOf(5)], add: refOf(5), target: createTarget }, { expectedVersion: '1' });
    expect(conflictRes.outcome).toBe('conflict');
    expect(conflictRes.version).toBe('2');
    expect(stale.committed.row.evidence).toEqual([]);
    expect(stale.committed.row.rowVersion).toBe(2);
    expect(stale.committed.drafts).toEqual([]);
    expect(stale.committed.audits).toEqual([]);
  });

  it('held line without add leaves basket and version unchanged and does not require explorer.investigate', async () => {
    const held = refOf(12);
    const h = createHarness([held], 3);
    h.state.holdsInvestigate = false;
    const res = await h.run({ id: INV_ID, refs: [held], target: createTarget }, { expectedVersion: '3' });
    expect(res.outcome).toBe('ok');
    expect(res.version).toBe('3');
    expect(h.committed.row.rowVersion).toBe(3);
    expect(h.committed.row.evidence).toEqual([held]);
    expect(h.committed.drafts).toHaveLength(1);
    expect(h.committed.audits.map((a) => a.eventType)).toEqual(['explorer.evidence_handed_off']);
  });
});
