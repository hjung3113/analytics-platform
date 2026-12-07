import { currentAuthContext } from '../../lib/auth-context.js';
import { HttpError } from '../../lib/errors.js';
import type { MenuEndpointDeclaration } from '../menu-dispatch/types.js';
import { holdsMenuPermission, holdsPlatformPermission, type PlatformActor } from '../platform-port/permissions.js';
import type { LogLifecycleDeps } from './deps.js';
import { VALIDATION_ISSUE_PARAM_KEYS, parseValidationIssueParams, type ValidationIssueRead } from './domain/validation-issue-params.js';
import {
  LEGAL_ISSUE_PAIRS,
  allowedTransitionsFor,
  currentIssueState,
  transitionPolicy,
  type IssueState,
  type TransitionCapability,
  type ViewerTransitionRights,
} from './domain/validation-issue-states.js';
import { viewerOf } from '../log-knowledge/index.js';
import { LOG_MODELS_MENU_ID } from './menu.js';
import { actorIsHuman } from './repositories/gate.js';
import { discussionVisible } from './repositories/validation-issue-read.js';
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

export function validationIssueEndpoints(deps: LogLifecycleDeps): MenuEndpointDeclaration[] {
  const reader = createValidationIssueReader(deps);
  return (Object.keys(VALIDATION_ISSUE_PARAM_KEYS) as ValidationIssueRead[]).map(name => ({
    spec: { id: `logLifecycle.${name}`, menuId: LOG_MODELS_MENU_ID, paramKeys: VALIDATION_ISSUE_PARAM_KEYS[name], permission: 'platform:view', requiresScope: false, context: {}, mergeTimeDomain: false },
    authorize: async (actor, tx) => currentAuthContext().kind === 'session' && holdsPlatformPermission(deps.checkService, actor, 'platform:view', tx ? { tx } : {}),
    validate: params => parseValidationIssueParams(name, params).success ? { ok: true } : { ok: false, message: 'invalid validation issue params' },
    async handle({ actor, params }) {
      if (currentAuthContext().kind !== 'session') return { outcome: 'forbidden', data: null };
      const parsed = parseValidationIssueParams(name, params);
      if (!parsed.success) return { outcome: 'error', data: null, message: 'invalid validation issue params' };
      const q = parsed.data;
      const options = { limit: q.limit, ...(q.cursor ? { cursor: q.cursor } : {}) };
      try {
        if (name === 'validationIssues') {
          const f = parseValidationIssueParams('validationIssues', params);
          if (!f.success) throw new Error('validated issue filters');
          return { outcome: 'ok', data: await reader.list(actor, { projectId: f.data.projectId, roundId: f.data.roundId, states: f.data.states }, options) };
        }
        if ('roundId' in q && name === 'roundDiscussion') return { outcome: 'ok', data: await reader.comments(actor, { kind: 'round', id: q.roundId as string }, options) };
        if (!('issueId' in q)) throw new Error('validated issue target');
        if (name === 'validationIssueThread') return { outcome: 'ok', data: await reader.comments(actor, { kind: 'issue', id: q.issueId }, options) };
        if (name === 'validationIssueActivity') {
          return { outcome: 'ok', data: await reader.activity(actor, q.issueId, options, 'categories' in q ? q.categories : undefined) };
        }
        if (name === 'validationIssueHistory') return { outcome: 'ok', data: await reader.history(actor, q.issueId, options, 'of' in q ? q.of : undefined) };
        const detail = await reader.detail(actor, q.issueId);
        if (!detail) return { outcome: 'ok', data: null };
        const occurrences = await reader.occurrences(actor, q.issueId, options);
        // Both projections rejudge visibility; a revocation between them returns no cached original.
        if (!occurrences) return { outcome: 'ok', data: null };
        const current = currentIssueState(detail.state);
        const rights = await viewerTransitionRights(deps, actor, current);
        // Rejudge object visibility after rights lookups so a revocation during the wait returns no cached detail/occurrences.
        if (!(await discussionVisible(deps.db, viewerOf(actor), { kind: 'issue', id: q.issueId }))) {
          return { outcome: 'ok', data: null };
        }
        const allowedTransitions = allowedTransitionsFor(current, detail.lastTransition?.seq ?? 0, rights);
        return { outcome: 'ok', data: { ...detail, occurrences, allowedTransitions } };
      } catch (e) {
        if (e instanceof HttpError && e.code === 'validation.failed') return { outcome: 'error', data: null, message: 'cursor_invalid' };
        throw e;
      }
    },
  }));
}
