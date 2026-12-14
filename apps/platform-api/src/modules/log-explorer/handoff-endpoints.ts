// Dialog reads: pointers and receiver-owned projections only. No Source body, persistence or audit.
import type { SourceSampleSet } from '@ap/contract-schemas';
import { currentAuthContext } from '../../lib/auth-context.js';
import { HttpError } from '../../lib/errors.js';
import { isUuid } from '../../lib/input/fields.js';
import { viewerOf } from '../log-knowledge/index.js';
import { MenuActionInvalidError, type EndpointHandlerArgs, type MenuEndpointDeclaration, type ParamsJudgment, type UntypedEndpointResult } from '../menu-dispatch/types.js';
import { currentPlatformActor, holdsMenuPermission, type PlatformActor } from '../platform-port/permissions.js';
import type { InvestigationDeps } from './deps.js';
import { EVIDENCE_MAX, parseEvidenceKey, sameLocation, storedEvidence } from './domain/evidence.js';
import { hashMismatchOf } from './domain/handoff.js';
import { parseDetailParams } from './domain/investigation-params.js';
import { resolveHandoffRefs } from './handoff-source.js';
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
type LiveCallerVerdict =
  | { kind: 'ok'; actor: PlatformActor }
  | { kind: 'aborted' | 'forbidden' | 'source_forbidden' };

export function handoffEndpoints(deps: InvestigationDeps): MenuEndpointDeclaration[] {
  const handoff = deps.handoff;
  if (!handoff) return [];
  const currentActor = handoff.currentActor ?? currentPlatformActor;
  const canHandoff: MenuEndpointDeclaration['authorize'] = (actor, tx) =>
    holdsMenuPermission(deps.checkService, actor, EXPLORER_HANDOFF_PERMISSION, tx ? { tx } : {});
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
      const readRound = (who: PlatformActor) =>
        roundId ? deps.lifecycleRead.getRoundSourceBinding(deps.db, who.workspace_id, roundId, viewerOf(who)) : Promise.resolve(null);
      const sample = roundOrigin ? (await readRound(actor))?.sampleSet : row.sampleSet as SourceSampleSet | null;
      const noRoundModel = roundOrigin ? { roundModel: null } : {};
      const unavailable = { state: 'source_unavailable', refs: [], ...noRoundModel };
      const sourceForbidden = { state: 'source_forbidden', refs: [], ...noRoundModel };
      const forbidden: UntypedEndpointResult = { outcome: 'forbidden', data: null, message: `No permission ${EXPLORER_HANDOFF_MENU_PERMISSION}` };
      if (!sample || handoff.sourceReadPort === null) return { outcome: 'ok', data: unavailable };
      const stored = storedEvidence(row.evidence);
      if (stored.length > EVIDENCE_MAX) return { outcome: 'ok', data: unavailable };
      const match = params.ref === undefined ? null : parseEvidenceKey(params.ref);
      if (match && !match.ok) return { outcome: 'ok', data: unavailable };
      const refs = match ? stored.filter(ref => sameLocation(ref, match.value)) : stored;
      let resolved: boolean[];
      try {
        // All database reads finish before Source work; no transaction is held while awaiting it.
        resolved = await resolveHandoffRefs(handoff, actor, sample.sourceOwner, refs, undefined, signal, roundOrigin ? sample : undefined);
      } catch (error) {
        if (error instanceof MenuActionInvalidError && error.fieldErrors.some(e => e.code === 'source_forbidden')) return { outcome: 'ok', data: sourceForbidden };
        return { outcome: 'ok', data: unavailable };
      }
      const checkedRefs = refs.map((ref, i) => {
        const location = { fileRef: ref.fileRef, line: ref.line };
        if (!resolved[i]) return { ...location, status: 'unresolved' };
        return { ...location, status: hashMismatchOf(ref, sample.files) ? 'hash_mismatch' : 'ok' };
      });
      const checked = { state: 'ok', refs: checkedRefs };

      const verifyLiveCaller = async (sourceOwner: string): Promise<LiveCallerVerdict> => {
        if (signal?.aborted) return { kind: 'aborted' };
        const auth = currentAuthContext();
        if (auth.kind === 'token') {
          if (!handoff.tokenIsActive || !(await handoff.tokenIsActive(auth.tokenId, deps.db))) {
            throw new HttpError('auth.token_invalid', 'API token is not valid');
          }
        } else if (sessionActive && !(await sessionActive())) {
          throw new HttpError('auth.session_invalid', 'session not active');
        }
        const freshActor = await currentActor(deps.db, actor);
        if (!freshActor || !(await canHandoff(freshActor))) return { kind: 'forbidden' };
        if (!(await handoff.sourceOwnerAccess.allows(freshActor, sourceOwner))) return { kind: 'source_forbidden' };
        if (signal?.aborted) return { kind: 'aborted' };
        return { kind: 'ok', actor: freshActor };
      };
      const refuseCaller = (kind: Exclude<LiveCallerVerdict['kind'], 'ok'>): UntypedEndpointResult => {
        switch (kind) {
          case 'forbidden': return forbidden;
          case 'source_forbidden': return { outcome: 'ok', data: sourceForbidden };
          case 'aborted': return { outcome: 'ok', data: unavailable };
        }
      };

      // Lookup the Round's pinned model only when the caller still holds access after Source.
      let candidateModel: RoundModel | null = null;
      if (roundOrigin) {
        const afterSource = await verifyLiveCaller(sample.sourceOwner);
        if (afterSource.kind !== 'ok') return refuseCaller(afterSource.kind);
        const currentRound = await readRound(afterSource.actor);
        if (!currentRound) return { outcome: 'ok', data: unavailable };
        if (currentRound.ownerModelId && (await canIntake(afterSource.actor))) {
          const { rows } = await handoff.knowledgeLookup.listModels(
            deps.db,
            afterSource.actor.workspace_id,
            { modelId: currentRound.ownerModelId, q: null, page: 0, pageSize: 1 },
            afterSource.actor.actor_id,
          );
          const [model] = rows;
          if (model?.active) candidateModel = { id: model.id, code: model.code, name: model.name };
        }
      }

      // Single final delivery decision after the last await (Source or model lookup) for both standalone and Round.
      const delivery = await verifyLiveCaller(sample.sourceOwner);
      if (delivery.kind !== 'ok') return refuseCaller(delivery.kind);
      if (!roundOrigin) return { outcome: 'ok', data: checked };

      const finalRound = await readRound(delivery.actor);
      if (!finalRound) return { outcome: 'ok', data: unavailable };
      if (finalRound.sampleSet.sourceOwner !== sample.sourceOwner && !(await handoff.sourceOwnerAccess.allows(delivery.actor, finalRound.sampleSet.sourceOwner))) {
        return { outcome: 'ok', data: sourceForbidden };
      }
      let roundModel: RoundModel | null = null;
      if (candidateModel && finalRound.ownerModelId === candidateModel.id && (await canIntake(delivery.actor))) {
        const verified = await handoff.knowledgeLookup.getModel(deps.db, delivery.actor.workspace_id, candidateModel.id, delivery.actor.actor_id);
        if (verified?.active) roundModel = candidateModel;
      }
      if (signal?.aborted) return { outcome: 'ok', data: unavailable };
      return { outcome: 'ok', data: { ...checked, roundModel } };
    },
  };
  return [
    handoffCheck,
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
