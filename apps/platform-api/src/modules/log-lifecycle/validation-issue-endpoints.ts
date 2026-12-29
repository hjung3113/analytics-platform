import { currentAuthContext } from '../../lib/auth-context.js';
import { HttpError } from '../../lib/errors.js';
import { markTypedHandler, type EndpointHandlerArgs, type MenuEndpointDeclaration } from '../menu-dispatch/types.js';
import { holdsMenuPermission, holdsPlatformPermission, type PlatformActor } from '../platform-port/permissions.js';
import type { LogLifecycleDeps } from './deps.js';
import { VALIDATION_ISSUE_PARAM_KEYS, parseValidationIssueParams, type ValidationIssueParams, type ValidationIssueRead } from './domain/validation-issue-params.js';
import {
  LEGAL_ISSUE_PAIRS,
  allowedTransitionsFor,
  currentIssueState,
  transitionPolicy,
  type IssueState,
  type TransitionCapability,
  type ViewerTransitionRights,
} from './domain/validation-issue-states.js';
import { LOG_MODELS_MENU_ID } from './menu.js';
import { actorIsHuman } from './repositories/gate.js';
import { createValidationIssueReader } from './validation-issue-read.js';

/** Evaluates transition rights at most once per request (<= 2 capability checks and at most 1 actor lookup). */
async function viewerTransitionRights(
  deps: LogLifecycleDeps,
  actor: PlatformActor,
  current: IssueState,
): Promise<ViewerTransitionRights> {
  const policies = LEGAL_ISSUE_PAIRS[current].map(transitionPolicy);
  const capabilities: Record<TransitionCapability, boolean> = {
    'lifecycle.issue.triage': false,
    'lifecycle.gate.decide': false,
  };
  if (policies.some((p) => p.capabilities.includes('lifecycle.issue.triage'))) {
    capabilities['lifecycle.issue.triage'] = await holdsMenuPermission(deps.checkService, actor, 'lifecycle.issue.triage');
  }
  if (
    policies.some(
      (p) =>
        p.capabilities.includes('lifecycle.gate.decide') &&
        p.capabilities.every((c) => c === 'lifecycle.gate.decide' || capabilities[c]),
    )
  ) {
    capabilities['lifecycle.gate.decide'] = await holdsMenuPermission(deps.checkService, actor, 'lifecycle.gate.decide');
  }
  const needsHuman = policies.some((p) => p.humanOnly && p.capabilities.every((c) => capabilities[c]));
  const isHuman = needsHuman ? await actorIsHuman(deps.db, actor.workspace_id, actor.actor_id) : false;
  return { capabilities, isHuman };
}

function declare<Name extends ValidationIssueRead, Data>(
  deps: LogLifecycleDeps,
  name: Name,
  read: (actor: PlatformActor, query: ValidationIssueParams<Name>) => Promise<Data>,
) {
  return {
    spec: { id: `logLifecycle.${name}` as const, menuId: LOG_MODELS_MENU_ID, paramKeys: VALIDATION_ISSUE_PARAM_KEYS[name], permission: 'platform:view', requiresScope: false, context: {}, mergeTimeDomain: false },
    authorize: async (actor, tx) => currentAuthContext().kind === 'session' && holdsPlatformPermission(deps.checkService, actor, 'platform:view', tx ? { tx } : {}),
    validate: params => parseValidationIssueParams(name, params).success ? { ok: true } : { ok: false, message: 'invalid validation issue params' },
    async handle({ actor, params }: EndpointHandlerArgs) {
      if (currentAuthContext().kind !== 'session') return { outcome: 'forbidden' as const, data: null };
      const parsed = parseValidationIssueParams(name, params);
      if (!parsed.success) return { outcome: 'error' as const, data: null, message: 'invalid validation issue params' as const };
      try {
        return { outcome: 'ok' as const, data: await read(actor, parsed.data) };
      } catch (e) {
        if (e instanceof HttpError && e.code === 'validation.failed') return { outcome: 'error' as const, data: null, message: 'cursor_invalid' as const };
        throw e;
      }
    },
  } satisfies MenuEndpointDeclaration<Data | null>;
}

function pageOptions({ limit, cursor }: { limit: number; cursor?: string | undefined }) {
  return { limit, ...(cursor ? { cursor } : {}) };
}

export function validationIssueEndpoints(deps: LogLifecycleDeps) {
  const reader = createValidationIssueReader(deps);
  return [
    markTypedHandler(declare(deps, 'validationIssues', (actor, q) =>
      reader.list(actor, { projectId: q.projectId, roundId: q.roundId, states: q.states }, pageOptions(q)))),
    markTypedHandler(declare(deps, 'validationIssueDetail', async (actor, q) => {
      const detail = await reader.detail(actor, q.issueId);
      if (!detail) return null;
      const occurrences = await reader.occurrences(actor, q.issueId, pageOptions(q));
      // Both projections rejudge visibility; a revocation between them returns no cached original.
      if (!occurrences) return null;
      const current = currentIssueState(detail.state);
      const rights = await viewerTransitionRights(deps, actor, current);
      // The last statement rejudges the issue, each occurrence's Round and the last transition's citations, so a revocation
      // during the reads or the rights wait returns no cached original and no data of a Round hidden meanwhile. A Round hidden
      // here leaves its rows out of this page; the cursor still continues after the last row read.
      const rejudged = await reader.rejudgeDetail(actor, q.issueId, { occurrenceIds: occurrences.rows.map(row => row.id), lastTransitionId: detail.lastTransition?.id ?? null });
      if (!rejudged) return null;
      const stillVisible = new Set(rejudged.occurrenceIds);
      const lastTransition = detail.lastTransition && { ...detail.lastTransition, occurrenceId: rejudged.occurrenceId, duplicateOfIssueId: rejudged.duplicateOfIssueId };
      const allowedTransitions = allowedTransitionsFor(current, detail.lastTransition?.seq ?? 0, rights);
      return { ...detail, lastTransition, occurrences: { ...occurrences, rows: occurrences.rows.filter(row => stillVisible.has(row.id)) }, allowedTransitions };
    })),
    markTypedHandler(declare(deps, 'validationIssueActivity', (actor, q) =>
      reader.activity(actor, q.issueId, pageOptions(q), q.categories))),
    markTypedHandler(declare(deps, 'roundDiscussion', (actor, q) =>
      reader.roundComments(actor, q.roundId, pageOptions(q)))),
  ];
}
