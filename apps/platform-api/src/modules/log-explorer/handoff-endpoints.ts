// Dialog reads: pointers and receiver-owned projections only. No Source body, persistence or audit.
import type { SourceSampleSet } from '@ap/contract-schemas';
import { isUuid } from '../../lib/input/fields.js';
import { viewerOf } from '../log-knowledge/index.js';
import { MenuActionInvalidError, type MenuEndpointDeclaration, type ParamsJudgment } from '../menu-dispatch/types.js';
import { holdsMenuPermission, type PlatformActor } from '../platform-port/permissions.js';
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

export function handoffEndpoints(deps: InvestigationDeps): MenuEndpointDeclaration[] {
  const handoff = deps.handoff;
  if (!handoff) return [];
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
  return [
    declare('handoffCheck', ['investigationId', 'ref'], checkParams, async (actor, params, signal) => {
      const row = await getOwned(deps.db, actor.workspace_id, actor.actor_id, String(params.investigationId).toLowerCase());
      if (!row) return null;
      const roundId = row.origin === 'round' ? row.roundId : null;
      const readRound = () => roundId ? deps.lifecycleRead.getRoundSourceBinding(deps.db, actor.workspace_id, roundId, viewerOf(actor)) : null;
      const roundOrigin = row.origin === 'round';
      const sample = roundOrigin ? (await readRound())?.sampleSet : row.sampleSet as SourceSampleSet | null;
      const noRoundModel = roundOrigin ? { roundModel: null } : {};
      const unavailable = { state: 'source_unavailable', refs: [], ...noRoundModel };
      if (!sample || handoff.sourceReadPort === null) return unavailable;
      const stored = storedEvidence(row.evidence);
      if (stored.length > EVIDENCE_MAX) return unavailable;
      const match = params.ref === undefined ? null : parseEvidenceKey(params.ref);
      if (match && !match.ok) return unavailable;
      const refs = match ? stored.filter(ref => sameLocation(ref, match.value)) : stored;
      let resolved: boolean[];
      try {
        // All database reads finish before Source work; no transaction is held while awaiting it.
        resolved = await resolveHandoffRefs(handoff, actor, sample.sourceOwner, refs, undefined, signal, roundOrigin ? sample : undefined);
      } catch (error) {
        if (error instanceof MenuActionInvalidError && error.fieldErrors.some(e => e.code === 'source_forbidden')) return { state: 'source_forbidden', refs: [], ...noRoundModel };
        return unavailable;
      }
      const checkedRefs = refs.map((ref, i) => {
        const location = { fileRef: ref.fileRef, line: ref.line };
        if (!resolved[i]) return { ...location, status: 'unresolved' };
        return { ...location, status: hashMismatchOf(ref, sample.files) ? 'hash_mismatch' : 'ok' };
      });
      const checked = { state: 'ok', refs: checkedRefs };
      if (!roundOrigin) return checked;
      // Re-read the Round after the asynchronous Source check so a changed Round grant cannot supply a default.
      if (!(await canHandoff(actor))) return null;
      const currentRound = await readRound();
      if (!currentRound) return unavailable;
      if (!currentRound.ownerModelId || !(await canIntake(actor))) return { ...checked, roundModel: null };
      const { rows } = await handoff.knowledgeLookup.listModels(deps.db, actor.workspace_id, { modelId: currentRound.ownerModelId, q: null, page: 0, pageSize: 1 }, actor.actor_id);
      const [model] = rows;
      const roundModel = model?.active ? { id: model.id, code: model.code, name: model.name } : null;
      return { ...checked, roundModel };
    }),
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
