import { VF_DECISION_CONFLICT_CODES } from '@ap/feature-screens/operator-screens/log-lifecycle/decision-codes';
import type { ProjectMaterials } from '@ap/feature-screens/operator-screens/log-lifecycle';
import type { TipTapDoc } from '@ap/ui';
import type { FilePreviewRequest, FilePreviewWindow, RoundLogFileList, RoundLogInspectRow, RowReferenceRead } from '@ap/contracts';
import type { ValidationIssueDetail as LegacyIssueDetail, ValidationIssueState } from '@ap/feature-screens/operator-screens/log-lifecycle';
/** logLifecycle menu-dispatch mirror. Stable IDs only; no sample locations or excerpts enter URL state. */
import { defineAction, defineEndpoint, menuPermission, ROUND_RESULT_SEND_ID, ROUND_RESULT_SEND_KEYS, ROUND_WORKSPACE_ID, ROUND_WORKSPACE_PARAMS, type RoundWorkspace, type RoundWorkspaceRequest, ROUND_LOG_ENTRY_PREVIEW_ID, ROUND_LOG_ENTRY_PREVIEW_PARAMS, type RoundLogEntryPreview, type RoundLogEntryPreviewRequest, type ActionSpec, type AnyEndpointSpec, type EndpointSpec } from '@ap/contracts';

export const PROJECT_MANAGE = menuPermission('lifecycle:project-manage');
export const ROUND_MANAGE = menuPermission('lifecycle:round-manage');
export const GATE_DECIDE = menuPermission('lifecycle:gate-decide');
/** Human validation records (#1808): explicit session-only grants; neither widens Round management or Source rights. */
export const ISSUE_CONTRIBUTE = menuPermission('lifecycle:issue-contribute');
export const ISSUE_LINK = menuPermission('lifecycle:issue-link');
/** State and assignee changes (#1808 H3): session-only explicit grant; `waived` also needs `GATE_DECIDE` (the server's `transitionPolicy`). */
export const ISSUE_TRIAGE = menuPermission('lifecycle:issue-triage');
export const ITEM_DECIDE = menuPermission('lifecycle:item-decide');
export const FOLLOWUP_REQUEST = menuPermission('lifecycle:followup-request');
export const isVfItemId = (value: string) => /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}(?![\s\S])/u.test(value);
export { isUuid } from '@ap/contracts';
/** API producer/item grammars; the item key itself may contain colons. */
export const isDiagnosticProducer = (value: string) => /^[a-z0-9][a-z0-9._-]{0,63}$/.test(value);
export const isDiagnosticItemKey = (value: string) => /^[A-Za-z0-9._:-]{1,200}$/.test(value);
export function isDiagnosticSelection(value: string) {
  const separator = value.indexOf(':');
  return separator > 0 && isDiagnosticProducer(value.slice(0, separator)) && isDiagnosticItemKey(value.slice(separator + 1));
}
type Params = Record<string, unknown>;
const keys = (names: string[]) => Object.fromEntries(names.map(n => [n, true as const]));
const reads = {
  validationIssues: ['projectId', 'roundId', 'states', 'cursor', 'limit'], validationIssueDetail: ['issueId', 'cursor', 'limit'], validationIssueActivity: ['issueId', 'categories', 'cursor', 'limit'], roundDiscussion: ['roundId', 'cursor', 'limit'],
  hierarchy: ['op', 'parentId', 'nodeId', 'query', 'cursor', 'limit'],
  models: ['q', 'page', 'pageSize', 'sorting', 'filters', 'includeClosedProjects'], projectDetail: ['projectId'], projectEvents: ['projectId', 'page', 'pageSize'], rounds: ['projectId'], roundDetail: ['roundId'], roundEvidence: ['roundId'],
  diagnostics: ['attemptId', 'ruleResultId', 'page', 'pageSize'], diagnosticItem: ['attemptId', 'producer', 'itemKey', 'tableKey', 'rowOffset'],
  requests: ['page', 'pageSize', 'states', 'priority', 'immediate', 'roundId', 'modelId', 'from', 'to'], requestDetail: ['requestId'], ruleResults: ['attemptId', 'page', 'pageSize', 'results', 'required', 'sorting', 'opinionGrade'], excerpt: ['ruleResultId', 'evidenceIndex'], evidenceStates: ['ruleResultId'], queueStatus: [], opinionScale: [], opinions: ['attemptId', 'ruleResultId', 'itemKey', 'unlinked', 'page', 'pageSize'],
};
const queue = new Set(['diagnostics', 'diagnosticItem', 'requests', 'requestDetail', 'ruleResults', 'excerpt', 'evidenceStates', 'queueStatus', 'opinionScale', 'opinions']);
export const endpoints: Record<string, EndpointSpec<Params, unknown>> = Object.fromEntries(Object.entries(reads).map(([name, params]) => [name, defineEndpoint<Params, unknown>({ id: `logLifecycle.${name}`, menuId: queue.has(name) ? 'log-validation-requests' : 'log-models', permission: 'platform:view', requiresScope: false, context: {}, kinds: [], mergeTimeDomain: false, paramKeys: keys(params) })]));
export const roundLogInspectEndpoint = defineEndpoint<Params, { rows: RoundLogInspectRow[] }>({
  id: 'logLifecycle.roundLogInspect', menuId: 'log-models', permission: ROUND_MANAGE,
  requiresScope: false, context: {}, kinds: [], mergeTimeDomain: false, paramKeys: { attachmentIds: true },
});
const roundLogFiles = defineEndpoint<Params, RoundLogFileList | null>({
  id: 'logLifecycle.roundLogFiles', menuId: 'log-models', permission: 'platform:view',
  requiresScope: false, context: {}, kinds: [], mergeTimeDomain: false, paramKeys: { roundId: true },
});
endpoints.roundLogFiles = roundLogFiles;
const vfReviewItems = defineEndpoint<Params, unknown>({
  id: 'logLifecycle.vfReviewItems', menuId: 'log-model-round', permission: 'platform:view', requiresScope: false,
  context: {}, kinds: [], mergeTimeDomain: false,
  paramKeys: keys(['roundId', 'requestId', 'attemptId', 'itemId', 'filter', 'exceptions', 'limit', 'cursor']),
});
endpoints.vfReviewItems = vfReviewItems;
export const issueAttachmentPreviewEndpoint = defineEndpoint<FilePreviewRequest & { issueId: string }, FilePreviewWindow | null>({
  id: 'logLifecycle.issueAttachmentPreview', menuId: 'log-models', permission: 'platform:view', requiresScope: false,
  context: {}, kinds: [], mergeTimeDomain: false,
  paramKeys: { issueId: true, attachmentId: true, from: true, limit: true, sheet: true, encoding: true, delimiter: true, resume: true },
});
export const roundLogEntryPreviewEndpoint = defineEndpoint<RoundLogEntryPreviewRequest, RoundLogEntryPreview | null>({
  id: ROUND_LOG_ENTRY_PREVIEW_ID, menuId: 'log-models', permission: 'platform:view', requiresScope: false,
  context: {}, kinds: [], mergeTimeDomain: false, paramKeys: ROUND_LOG_ENTRY_PREVIEW_PARAMS,
});
export const roundWorkspaceEndpoint = defineEndpoint<RoundWorkspaceRequest, RoundWorkspace | null>({
  id: ROUND_WORKSPACE_ID, menuId: 'log-models', permission: 'platform:view',
  requiresScope: false, context: {}, kinds: [], mergeTimeDomain: false, paramKeys: ROUND_WORKSPACE_PARAMS,
});
const actionInputs: Record<string, string[]> = {
  projectCreate: ['modelId', 'softwareId', 'kind', 'ownerActorId', 'targetDate', 'kickoff'], projectSetStage: ['id', 'toStage', 'reason'], projectReopen: ['id', 'reason'], projectUpdate: ['id', 'ownerActorId', 'targetDate', 'softwareId'], roundOpen: ['projectId', 'sampleSet', 'logUploads', 'note', 'expectedStage', 'expectedRoundSeq'], roundClose: ['id'], requestCreate: ['roundId', 'priority', 'immediate', 'engineProfileRef', 'maxAttempts'], requestCancel: ['id', 'reason'], requestRestore: ['id'], gateDecide: ['roundId', 'targetStage', 'decision', 'reason', 'exception'],
};
export const actions: Record<string, ActionSpec<Params, Record<string, unknown>>> = Object.fromEntries(
  Object.entries(actionInputs).map(([name, input]) => {
    const menuId = name.startsWith('request') ? 'log-validation-requests' : 'log-models';
    const invalidates: AnyEndpointSpec[] = Object.values(endpoints).filter(e => e.menuId === menuId && e.id !== 'logLifecycle.excerpt');
    if (name === 'roundOpen') invalidates.push(roundLogInspectEndpoint, roundWorkspaceEndpoint);
    if (name === 'gateDecide' || name.startsWith('project')) invalidates.push(roundWorkspaceEndpoint);
    return [name, defineAction<Params, Record<string, unknown>>({
      id: `logLifecycle.${name}`, menuId,
      permission: name === 'gateDecide' ? GATE_DECIDE : name.startsWith('project') ? PROJECT_MANAGE : ROUND_MANAGE,
      requiresScope: false, inputKeys: keys(input),
      concurrency: ['projectCreate', 'roundOpen', 'requestCreate'].includes(name) ? 'none' : 'version',
      invalidates,
    })];
  }),
);
/** Human validation record writes (#1808 N2): concurrency `none`, invalidating only the four discussion reads. */
const issueInputs: Record<string, string[]> = {
  validationIssueRegister: ['projectId', 'firstRoundId', 'title', 'body', 'expected', 'actual', 'repro'], validationIssueComment: ['issueId', 'body', 'bodyRichContent', 'correctsCommentId', 'references'], validationIssueCorrect: ['issueId', 'field', 'body', 'correctsEventId'],
  validationIssueLinkOccurrence: ['issueId', 'roundId', 'attemptId', 'ruleResultId'], validationIssueLinkEvidence: ['occurrenceId', 'refs'], roundDiscussionComment: ['roundId', 'body', 'correctsCommentId'],
};
/** The read endpoint `name`; a name outside `reads` is a programming error, so it fails at module load instead of later. */
export function endpointNamed(name: string): EndpointSpec<Params, unknown> {
  const spec = endpoints[name];
  if (spec === undefined) throw new Error(`log-models has no read endpoint ${name}`);
  return spec;
}
export function actionNamed(name: string): ActionSpec<Params, Record<string, unknown>> {
  const spec = actions[name];
  if (spec === undefined) throw new Error(`log-models has no action ${name}`);
  return spec;
}
actions.roundResultSend = defineAction<Params, Record<string, unknown>>({
  id: ROUND_RESULT_SEND_ID, menuId: 'log-models', permission: ROUND_MANAGE,
  requiresScope: false, concurrency: 'none', inputKeys: ROUND_RESULT_SEND_KEYS,
  invalidates: [roundWorkspaceEndpoint, endpointNamed('projectEvents'), endpointNamed('models')],
});
actions.roundLogFileDelete = defineAction<Params, Record<string, unknown>>({
  id: 'logLifecycle.roundLogFileDelete', menuId: 'log-models', permission: 'console:access',
  requiresScope: false, concurrency: 'none', inputKeys: keys(['attachmentId', 'reason']),
  invalidates: [roundLogFiles, endpointNamed('projectEvents'), roundLogEntryPreviewEndpoint, roundWorkspaceEndpoint, endpointNamed('models')],
});
const issueReads = ['validationIssues', 'validationIssueDetail', 'validationIssueActivity', 'roundDiscussion', 'models'].map(endpointNamed);
for (const [name, input] of Object.entries(issueInputs)) actions[name] = defineAction<Params, Record<string, unknown>>({ id: `logLifecycle.${name}`, menuId: 'log-models', permission: name.startsWith('validationIssueLink') ? ISSUE_LINK : ISSUE_CONTRIBUTE, requiresScope: false, inputKeys: keys(input), concurrency: 'none', invalidates: issueReads });
export const validationIssueAttachFiles = defineAction<Params, Record<string, unknown>>({
  id: 'logLifecycle.validationIssueAttachFiles', menuId: 'log-models', permission: ISSUE_CONTRIBUTE, requiresScope: false,
  concurrency: 'none', inputKeys: keys(['issueId', 'attachmentIds']), invalidates: issueReads,
  invalidatesOnRefusal: { outcomes: ['not_found'] },
});
export const validationIssueDeleteFile = defineAction<Params, Record<string, unknown>>({
  id: 'logLifecycle.validationIssueDeleteFile', menuId: 'log-models', permission: 'console:access', requiresScope: false,
  concurrency: 'none', inputKeys: keys(['issueId', 'attachmentId', 'reason']), invalidates: issueReads,
});
actions.validationIssueAttachFiles = validationIssueAttachFiles;
actions.validationIssueDeleteFile = validationIssueDeleteFile;
const projectMaterials = defineEndpoint<{ projectId: string }, ProjectMaterials | null>({
  id: 'logLifecycle.projectMaterials', menuId: 'log-models', permission: 'platform:view',
  requiresScope: false, context: {}, kinds: [], mergeTimeDomain: false, paramKeys: { projectId: true },
});
endpoints.projectMaterials = projectMaterials;
export { PROJECT_MATERIALS_PER_ATTACH, PROJECT_MATERIAL_UPLOAD_PROFILE, parseResultRecipient, projectMaterialDeleteReason, reasonNamesFile, type ProjectMaterial, type ProjectMaterials } from '@ap/feature-screens/operator-screens/log-lifecycle';
actions.projectMaterialAttach = defineAction<Params, Record<string, unknown>>({
  id: 'logLifecycle.projectMaterialAttach', menuId: 'log-models', permission: ROUND_MANAGE,
  requiresScope: false, concurrency: 'none', inputKeys: keys(['projectId', 'attachmentIds']), invalidates: [projectMaterials, roundWorkspaceEndpoint, endpointNamed('models')],
});
actions.projectMaterialDelete = defineAction<Params, Record<string, unknown>>({
  id: 'logLifecycle.projectMaterialDelete', menuId: 'log-models', permission: 'console:access',
  requiresScope: false, concurrency: 'none', inputKeys: keys(['projectId', 'attachmentId', 'reason']), invalidates: [projectMaterials, roundWorkspaceEndpoint, endpointNamed('models')],
});
/** The state change: `version` concurrency on the issue's `stateVersion` (last transition seq, "0" before the first). */
actions.validationIssueChangeState = defineAction<Params, Record<string, unknown>>({
  id: 'logLifecycle.validationIssueChangeState', menuId: 'log-models', permission: ISSUE_TRIAGE, requiresScope: false,
  inputKeys: keys(['issueId', 'toState', 'reason', 'assigneeActorId', 'basisCommentId', 'occurrenceId', 'duplicateOfIssueId']), concurrency: 'version', invalidates: issueReads,
});
export const VF_BINDING_KEYS = ['verdictRevision', 'snapshotDigest', 'claimDigest', 'membershipDigest', 'evidenceDigest', 'ruleDigest'] as const;
const vfInputs = {
  itemDecide: ['requestId', 'itemId', ...VF_BINDING_KEYS, 'expectedVersion', 'choice', 'classification', 'reason'],
  vfFollowupCreate: ['requestId', 'verdictRevision', 'kind', 'decisionSetDigest'],
  vfFollowupCancel: ['followupId', 'reason'],
};
for (const [name, input] of Object.entries(vfInputs)) actions[name] = defineAction<Params, Record<string, unknown>>({
  id: `logLifecycle.${name}`, menuId: 'log-model-round', permission: name === 'itemDecide' ? ITEM_DECIDE : FOLLOWUP_REQUEST,
  requiresScope: false, inputKeys: keys(input), concurrency: 'none', invalidates: [vfReviewItems],
  ...(name === 'itemDecide' ? {
    invalidatesOnRefusal: {
      outcomes: ['forbidden', 'not_found'],
      codes: [...VF_DECISION_CONFLICT_CODES, 'round_closed'],
    },
  } : {}),
});
/**
 * #3809 d: open a 사람 등록 항목 as the discussion of one VF item, by creating one in the request's Round or linking a
 * visible one of the same project. The version is the item's link state: send `expectedVersion: VF_ITEM_UNLINKED`; an item
 * that already has a link answers `conflict` (re-read `vfReviewItems` for its `issueLink`). A re-send with that version is
 * `invalid` (`expectedVersion / already_linked`). Offer both only for an item whose `issueLink` is `none`.
 */
export const VF_ITEM_UNLINKED = 'unlinked';
const vfIssueInputs = {
  vfItemCreateIssue: { input: ['requestId', 'itemId', 'title', 'body'], permission: ISSUE_CONTRIBUTE },
  vfItemLinkIssue: { input: ['requestId', 'itemId', 'issueId'], permission: ISSUE_LINK },
};
for (const [name, { input, permission }] of Object.entries(vfIssueInputs)) actions[name] = defineAction<Params, Record<string, unknown>>({
  id: `logLifecycle.${name}`, menuId: 'log-model-round', permission, requiresScope: false, inputKeys: keys(input),
  concurrency: 'version', invalidates: [vfReviewItems],
});
/**
 * Endpoints whose invalidation signals a write that can move `logLifecycle.models` `projectActivity` order (#4133):
 * `log-models` writes invalidate `logLifecycle.models` directly, while cross-menu writes bump their own menu's read.
 */
export const PROJECT_ACTIVITY_INVALIDATED_BY = [
  'logLifecycle.models',
  'logLifecycle.requests',
  'logLifecycle.vfReviewItems',
  'logExplorer.handoffCheck',
] as const;
export const endpointSpecs = [...Object.values(endpoints), issueAttachmentPreviewEndpoint, roundLogEntryPreviewEndpoint, roundLogInspectEndpoint, roundWorkspaceEndpoint];

export type { Model, Project, ProjectEvent, Round, RoundDetail, RequestRow, RequestDetail, RuleResult, Opinion, OpinionListRow, QueueStatus, GateDecision, CursorPage, ValidationIssueRow, IssueOccurrence, DiscussionComment, IssueHistoryEvent } from '@ap/feature-screens/operator-screens/log-lifecycle';
export {
  VF_CHOICE_BY_CLASS, VF_CHOICES, VF_DECISION_CLASSES, VF_EXCEPTIONS, VF_LEGACY_CLASS_BY_CHOICE,
  VF_RECOMMENDATION_AGREEMENT_REASON, type VfDecisionClass, type VfBinding, type VfChoice, type VfDecision, type VfException,
  type VfFollowup, type VfFrozenDecision,
} from '@ap/feature-screens/operator-screens/log-lifecycle';
import type { VfDetail as ScreenVfDetail, VfReview as ScreenVfReview, VfRow as ScreenVfRow } from '@ap/feature-screens/operator-screens/log-lifecycle';
/**
 * #3809 e: the item's discussion-issue link state on the `vfReviewItems` wire. `visible` carries `validationIssueId`;
 * `hidden` is a link to an issue the viewer cannot see (null id); `none` is no link, the only state that offers create and link.
 */
export type VfIssueLink = 'none' | 'visible' | 'hidden';
export type VfRow = ScreenVfRow & { issueLink: VfIssueLink };
export type VfDetail = ScreenVfDetail & { issueLink: VfIssueLink };
export type VfReview = Omit<ScreenVfReview, 'rows' | 'selected'> & { rows: VfRow[]; selected: VfDetail | null };

export type { TipTapDoc };

/** Wire contract mirrored from the server-owned validation-issue activity declaration. */
export const ACTIVITY_CATEGORIES = ['comment', 'history', 'attachment'] as const;
export type ActivityCategory = (typeof ACTIVITY_CATEGORIES)[number];
export type IssueState = ValidationIssueState;

type TransitionFields = {
  reason: string | null;
  assigneeActorId: string | null;
  basisCommentId: string | null;
  occurrenceId: string | null;
  duplicateOfIssueId: string | null;
};

export type ValidationIssueDetail = LegacyIssueDetail & {
  displayNo: number;
  state: IssueState;
  assigneeActorId: string | null;
  stateVersion: string;
  lastTransition: (TransitionFields & {
    id: string;
    seq: number;
    fromState: IssueState;
    toState: IssueState;
    actorId: string;
    createdAt: string;
  }) | null;
  allowedTransitions: {
    toState: IssueState;
    requirements: Record<keyof TransitionFields, 'required' | 'optional' | 'forbidden'>;
  }[];
};


export type IssueActivityEntry = { id: string; at: string; actorId: string } & (
  | { kind: 'comment'; body: string; bodyRichContent: TipTapDoc | null; correctsCommentId: string | null; references: RowReferenceRead[] }
  | ({ kind: 'transition'; from: IssueState; to: IssueState } & TransitionFields)
  | { kind: 'correction'; field: string; body: string; correctsEventId: string | null }
  | { kind: 'occurrence'; roundId: string; attemptId: string | null; ruleResultId: string | null; evidenceCount: number }
  /** `fileName` is null on every entry for an archived file. The `deleted` history entry records the actor, time and reason. */
  | { kind: 'attachment'; attachmentId: string; fileName: string | null; sizeBytes: number; action: 'attached' | 'deleted'; reason: string | null }
);

export type IssueActivityPage = { rows: IssueActivityEntry[]; olderCursor?: string };
export type ValidationIssueActivityResponse = IssueActivityPage | null;
