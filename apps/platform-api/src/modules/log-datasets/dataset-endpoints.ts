// The log test dataset reads (#1477 D-a, design log-test-datasets §6): the dataset list and one dataset with its revisions. Same read
// right and workspace rule as the other direct list menus (`platform:view`, `requiresScope: false`, the workspace is the session actor's,
// never a param). Session-only: a token call is refused. A `private` dataset is visible to its owner only. The dispatch outcome set has no `not_found`, so an unknown,
// other-workspace or invisible id answers `ok` with `data: null`. The reads write nothing.

import { currentAuthContext, noteSessionOnlyDenial } from '../../lib/auth-context.js';
import type { EndpointHandlerArgs, UntypedEndpointResult, MenuEndpointDeclaration, ParamsJudgment } from '../menu-dispatch/types.js';
import { holdsPlatformPermission } from '../platform-port/permissions.js';
import type { LogDatasetsDeps } from './deps.js';
import {
  DATASETS_PARAM_KEYS,
  DATASET_DETAIL_PARAM_KEYS,
  parseDatasetDetailParams,
  parseDatasetsParams,
} from './domain/dataset-params.js';
import { LOG_DATASETS_MENU_ID } from './menu.js';
import { baselineCountsByRevision, approvedPinOf } from './repositories/baseline-read.js';
import { getDatasetHead, listDatasets, toRevisionDetail } from './repositories/dataset-read.js';
import { staleOf } from './stale-read.js';
import type { ProfilePin } from './domain/baseline-input.js';
import { checkSampleSetFilesFor } from './source-check.js';
import type { SampleSet } from './domain/sample-manifest.js';

type Judge = (params: Record<string, unknown>) => ParamsJudgment;
type Actor = { actor_id: string; workspace_id: string };

export function declareRead<const Name extends string, const Keys extends readonly string[], Result extends UntypedEndpointResult>(
  deps: LogDatasetsDeps,
  name: Name,
  paramKeys: Keys,
  judge: Judge,
  run: (actor: Actor, params: Record<string, unknown>) => Promise<Result>,
) {
  return {
    spec: {
      id: `logDataset.${name}` as const,
      menuId: LOG_DATASETS_MENU_ID,
      paramKeys,
      permission: 'platform:view',
      requiresScope: false,
      context: {},
      mergeTimeDomain: false,
    },
    authorize: async (actor, tx) => {
      // Session-only (design §9 defers token calls): a token never reads datasets, even one holding `workspace.read`. The denial is noted so the
      // token gate audits it like a session-only capability refusal.
      if (currentAuthContext().kind === 'token') {
        noteSessionOnlyDenial('dataset.manage');
        return false;
      }
      return holdsPlatformPermission(deps.checkService, actor, 'platform:view', tx ? { tx } : {});
    },
    validate: (params) => judge(params),
    async handle(args: EndpointHandlerArgs) {
      const judged = judge(args.params);
      if (!judged.ok) return { outcome: 'error' as const, data: null, message: judged.message };
      return run(args.actor, args.params);
    },
  } satisfies MenuEndpointDeclaration<Result['data'] | null>;
}

export function datasetEndpoints(deps: LogDatasetsDeps): MenuEndpointDeclaration[] {
  return [
    declareRead(deps, 'datasets', DATASETS_PARAM_KEYS, (p) => parseDatasetsParams(p), async (actor, params) => {
      const parsed = parseDatasetsParams(params);
      if (!parsed.ok) return { outcome: 'error', data: null, message: parsed.message };
      return { outcome: 'ok', data: await listDatasets(deps.db, { ...parsed.value, workspaceId: actor.workspace_id }, actor.actor_id) };
    }),
    declareRead(deps, 'datasetDetail', DATASET_DETAIL_PARAM_KEYS, (p) => parseDatasetDetailParams(p), async (actor, params) => {
      const parsed = parseDatasetDetailParams(params);
      if (!parsed.ok) return { outcome: 'error', data: null, message: parsed.message };
      const head = await getDatasetHead(deps.db, actor.workspace_id, actor.actor_id, parsed.value);
      if (!head) return { outcome: 'ok', data: null };
      // Availability is computed now, from the Source, for the latest revision only (a check is one call per file; older revisions are
      // shown as not checked). With no port every file is unchecked and the revision is `unverified`.
      const [latest, ...older] = head.revisions;
      const states = latest ? await checkSampleSetFilesFor(deps.sourceRead, deps.sourceOwnerAccess, actor, latest.sampleSet as SampleSet) : undefined;
      // Baselines (#1478): per revision the counts by status and the approved one's id and seq; only the latest revision's approved baseline gets
      // the 기준 낡음 badge, from the file states just computed (no second Source call). Older revisions are not checked: `stale` is null.
      const counts = await baselineCountsByRevision(deps.db, actor.workspace_id, head.dataset.id);
      const baselinesOf = async (revisionId: string, pin: ProfilePin | undefined) => {
        const c = counts.get(revisionId) ?? { draft: 0, superseded: 0, approved: null };
        const stale = c.approved && pin ? await staleOf(deps, actor.workspace_id, pin, states ?? null, actor.actor_id) : null;
        return { draftCount: c.draft, supersededCount: c.superseded, approved: c.approved ? { ...c.approved, stale } : null };
      };
      const latestPin = latest ? await approvedPinOf(deps.db, actor.workspace_id, latest.id) : undefined;
      const revisions = [
        ...(latest ? [{ ...toRevisionDetail(latest, states), baselines: await baselinesOf(latest.id, latestPin) }] : []),
        ...(await Promise.all(older.map(async (row) => ({ ...toRevisionDetail(row, undefined), baselines: await baselinesOf(row.id, undefined) })))),
      ];
      return { outcome: 'ok', data: { ...head.dataset, revisions } };
    }),
  ];
}
