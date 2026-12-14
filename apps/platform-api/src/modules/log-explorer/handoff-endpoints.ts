// Dialog reads: pointers and receiver-owned projections only. No Source body, persistence or audit.
import type { SourceSampleSet } from '@ap/contract-schemas';
import type { Tx } from '../../db/tx.js';
import { isUuid } from '../../lib/input/fields.js';
import { viewerOf } from '../log-knowledge/index.js';
import type { EndpointResult } from '../menu-dispatch/index.js';
import { markTypedHandler, MenuActionInvalidError, type EndpointHandlerArgs, type MenuEndpointDeclaration, type ParamsJudgment, type UntypedEndpointResult } from '../menu-dispatch/types.js';
import { currentPlatformActor, holdsMenuPermission, type PlatformActor } from '../platform-port/permissions.js';
import type { InvestigationDeps } from './deps.js';
import { EVIDENCE_MAX, type EvidenceRef, parseEvidenceKey, sameLocation, storedEvidence } from './domain/evidence.js';
import { hashMismatchOf } from './domain/handoff.js';
import { parseDetailParams } from './domain/investigation-params.js';
import { decideHandoffDelivery } from './handoff-delivery.js';
import { resolveHandoffRefs } from './handoff-source.js';
import { EXPLORER_INVESTIGATE_PERMISSION } from './investigation-actions.js';
import { EXPLORER_HANDOFF_MENU_PERMISSION, EXPLORER_HANDOFF_PERMISSION } from './investigation-handoff.js';
import { INVESTIGATION_MENU_ID } from './menu.js';
import { getOwned } from './repositories/investigation-read.js';

type Judge = (params: Record<string, unknown>) => ParamsJudgment;
const yes = { ok: true as const };
const checkParams: Judge = params => {
  const detail = parseDetailParams(params);
  if (!detail.ok) return detail;
  if (params.ref !== undefined && !parseEvidenceKey(params.ref).ok) return { ok: false, message: 'ref must identify a file and line' };
  return yes;
};
const modelsParams: Judge = p =>
  (p.q !== null && (typeof p.q !== 'string' || p.q.length > 200)) || !Number.isInteger(p.page) || Number(p.page) < 0 || Number(p.page) > 1_000_000 || !Number.isInteger(p.pageSize) || Number(p.pageSize) < 1 || Number(p.pageSize) > 100
    ? { ok: false, message: 'q, page or pageSize invalid' } : yes;

type RoundModel = { id: string; code: string; name: string };
type RoundModelData = { roundModel: RoundModel | null };

export function handoffEndpoints(deps: InvestigationDeps): MenuEndpointDeclaration[] {
  const handoff = deps.handoff;
  if (!handoff) return [];
  const currentActor = handoff.currentActor ?? currentPlatformActor;
  const canHandoff: MenuEndpointDeclaration['authorize'] = (actor, tx) =>
    holdsMenuPermission(deps.checkService, actor, EXPLORER_HANDOFF_PERMISSION, tx ? { tx } : {});
  const canInvestigate = (actor: PlatformActor, tx?: Tx) =>
    holdsMenuPermission(deps.checkService, actor, EXPLORER_INVESTIGATE_PERMISSION, tx ? { tx } : {});
  const declare = (name: string, paramKeys: string[], judge: Judge, run: (actor: PlatformActor, params: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>): MenuEndpointDeclaration => ({
    spec: { id: `logExplorer.${name}`, menuId: INVESTIGATION_MENU_ID, paramKeys, permission: EXPLORER_HANDOFF_MENU_PERMISSION, requiresScope: false, context: {}, mergeTimeDomain: false },
    authorize: canHandoff,
    validate: judge,
    async handle({ actor, params, signal }) {
      const valid = judge(params);
      if (!valid.ok) return { outcome: 'error', data: null, message: valid.message };
      return { outcome: 'ok', data: await run(actor, params, signal) };
    },
  });
  const canIntake = (actor: PlatformActor) => handoff.draftIntake.canIntake(deps.db, actor);
  const handoffCheck: MenuEndpointDeclaration = {
    spec: { id: 'logExplorer.handoffCheck', menuId: INVESTIGATION_MENU_ID, paramKeys: ['investigationId', 'ref'], permission: EXPLORER_HANDOFF_MENU_PERMISSION, requiresScope: false, context: {}, mergeTimeDomain: false },
    authorize: canHandoff,
    validate: checkParams,
    async handle({ actor, params, signal, sessionActive }: EndpointHandlerArgs): Promise<UntypedEndpointResult> {
      const valid = checkParams(params);
      if (!valid.ok) return { outcome: 'error', data: null, message: valid.message };
      const row = await getOwned(deps.db, actor.workspace_id, actor.actor_id, String(params.investigationId).toLowerCase());
      if (!row) return { outcome: 'ok', data: null };
      const roundOrigin = row.origin === 'round';
      const roundId = roundOrigin ? row.roundId : null;
      const sample = roundOrigin
        ? (roundId ? await deps.lifecycleRead.getRoundSampleSet(deps.db, actor.workspace_id, roundId, viewerOf(actor)) : null)
        : row.sampleSet as SourceSampleSet | null;
      const unavailable = { state: 'source_unavailable', refs: [] };
      const sourceForbidden = { state: 'source_forbidden', refs: [] };
      const forbidden: UntypedEndpointResult = { outcome: 'forbidden', data: null, message: `No permission ${EXPLORER_HANDOFF_MENU_PERMISSION}` };
      if (!sample || handoff.sourceReadPort === null) return { outcome: 'ok', data: unavailable };
      const stored = storedEvidence(row.evidence);
      if (stored.length > EVIDENCE_MAX) return { outcome: 'ok', data: unavailable };
      const match = params.ref === undefined ? null : parseEvidenceKey(params.ref);
      if (match && !match.ok) return { outcome: 'ok', data: unavailable };
      let refs: EvidenceRef[];
      let isCandidate = false;
      if (match) {
        const held = stored.filter(ref => sameLocation(ref, match.value));
        if (held.length > 0) {
          refs = held;
        } else {
          const sampleFile = row.status === 'open' && stored.length < EVIDENCE_MAX
            ? sample.files.find(file => file.fileRef === match.value.fileRef)
            : undefined;
          if (sampleFile && (await canInvestigate(actor))) {
            refs = [{ fileRef: match.value.fileRef, line: match.value.line, fileSha256: sampleFile.sha256 }];
            isCandidate = true;
          } else {
            refs = [];
          }
        }
      } else {
        refs = stored;
      }
      let resolved: boolean[];
      try {
        // All database reads finish before Source work; no transaction is held while awaiting it.
        resolved = await resolveHandoffRefs(handoff, actor, sample.sourceOwner, refs, undefined, signal, roundOrigin ? sample : undefined);
      } catch (error) {
        if (error instanceof MenuActionInvalidError && error.fieldErrors.some(e => e.code === 'source_forbidden')) return { outcome: 'ok', data: sourceForbidden };
        return { outcome: 'ok', data: unavailable };
      }
      const checked = {
        state: 'ok',
        refs: refs.map((ref, i) => {
          const location = { fileRef: ref.fileRef, line: ref.line };
          if (!resolved[i]) return { ...location, status: 'unresolved' };
          return { ...location, status: hashMismatchOf(ref, sample.files) ? 'hash_mismatch' : 'ok' };
        }),
      };

      // Final delivery decision after the Source wait: reads authority facts only, with no await after it.
      const verdict = await decideHandoffDelivery({
        db: deps.db,
        actor,
        sourceOwner: sample.sourceOwner,
        roundId,
        requireInvestigate: isCandidate,
        signal,
        sessionActive,
        currentActor,
        canHandoff: (who, tx) => canHandoff(who, tx),
        canInvestigate: (who, tx) => canInvestigate(who, tx),
        tokenIsActive: handoff.tokenIsActive,
        sourceOwnerAccess: handoff.sourceOwnerAccess,
        lifecycleRead: deps.lifecycleRead,
      });
      switch (verdict) {
        case 'allow':
          return { outcome: 'ok', data: checked };
        case 'forbidden':
          return forbidden;
        case 'source_forbidden':
          return { outcome: 'ok', data: sourceForbidden };
        case 'aborted':
        case 'source_unavailable':
          return { outcome: 'ok', data: unavailable };
      }
    },
  };
  const roundModelRead: MenuEndpointDeclaration<RoundModelData | null> = {
    spec: { id: 'logExplorer.handoffRoundModel', menuId: INVESTIGATION_MENU_ID, paramKeys: ['investigationId'], permission: EXPLORER_HANDOFF_MENU_PERMISSION, requiresScope: false, context: {}, mergeTimeDomain: false },
    authorize: canHandoff,
    validate: parseDetailParams,
    async handle({ actor, params }: EndpointHandlerArgs): Promise<EndpointResult<RoundModelData | null>> {
      const valid = parseDetailParams(params);
      if (!valid.ok) return { outcome: 'error', data: null, message: valid.message };
      const roundModel = await deps.db.transaction(async (tx) => {
        const row = await getOwned(tx, actor.workspace_id, actor.actor_id, String(params.investigationId).toLowerCase());
        if (!row || row.origin !== 'round' || !row.roundId) return null;
        if (!(await handoff.draftIntake.canIntake(tx, actor))) return null;
        const binding = await deps.lifecycleRead.getRoundSourceBinding(tx, actor.workspace_id, row.roundId, viewerOf(actor));
        if (!binding?.ownerModelId) return null;
        return handoff.knowledgeLookup.getActiveModelChoice(tx, actor.workspace_id, binding.ownerModelId, actor.actor_id);
      }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
      return { outcome: 'ok', data: { roundModel } };
    },
  };
  // Passed as an already typed value: inferring the literal inside the call fails under the build's tsc.
  const handoffRoundModel = markTypedHandler(roundModelRead);
  return [
    handoffCheck,
    handoffRoundModel,
    declare('handoffDrafts', [], () => yes, async actor => ({ rows: await handoff.draftIntake.listOwnOpen(deps.db, actor, { limit: 50 }) })),
    declare('handoffModels', ['q', 'page', 'pageSize'], modelsParams, async (actor, params) => {
      if (!(await canIntake(actor))) return { rows: [], total: 0 };
      return handoff.knowledgeLookup.listModels(deps.db, actor.workspace_id, { q: params.q as string | null, page: Number(params.page), pageSize: Number(params.pageSize) }, actor.actor_id);
    }),
    declare('handoffSoftware', ['modelId'], p => typeof p.modelId === 'string' && isUuid(p.modelId) ? yes : { ok: false, message: 'modelId must be a uuid string' }, async (actor, params) => {
      if (!(await canIntake(actor))) return [];
      return handoff.knowledgeLookup.listSoftware(deps.db, actor.workspace_id, String(params.modelId).toLowerCase(), actor.actor_id);
    }),
  ];
}
