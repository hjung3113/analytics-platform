// Object ACL of a saved view (ADR-0099 section 1). Pure: it reads a stored record, the actor and the actor's
// group memberships, and answers who may see/copy/edit/share/approve/revoke it. Menu and Scope are never judged
// here; the data boundary does that when a view is opened.

import { menuViewPanelsSchema } from '@ap/contract-schemas';
import {
  type ViewVisibility,
  projectSavedViewVisibility,
  summarizeOfficialViewRequest,
} from '@ap/contract-schemas/saved-view-policy';
import type { SavedViewJson, ViewVisibilityIn } from './types.js';

export type ApprovalState = SavedViewJson['approval'];
export type ApprovalAction = 'request' | 'approve' | 'reject' | 'revoke' | 'withdraw';

/** Same transitions as `APPROVAL_TRANSITIONS` in @ap/contracts (the backend does not import it). */
const TRANSITIONS: Readonly<Record<ApprovalAction, readonly ApprovalState[]>> = {
  request: ['none', 'rejected'],
  approve: ['pending'],
  reject: ['pending'],
  revoke: ['approved'],
  withdraw: ['pending'],
};
export const canTransition = (approval: ApprovalState, action: ApprovalAction): boolean =>
  TRANSITIONS[action].includes(approval);

export const REVOKE_NOTE = '공식 등록이 회수되어 개인 비공개로 돌아왔습니다.';

export interface ViewBody {
  context?: Record<string, unknown>;
  target?: Extract<SavedViewJson, { kind: 'custom-group' }>['target'];
  /** The Scope the content was saved in (#2175): metadata for the viewer's notice, never an authority input and never audited. Carried with the content version it describes. */
  savedScopeId?: string;
  menuSchemaVersion?: number;
  page?: unknown;
  chartOptions?: Record<string, unknown>;
  layout?: unknown;
  panels?: unknown;
  tables?: Extract<SavedViewJson, { kind: 'menu-view' }>['tables'];
}

/** An official copy's proposed change, kept apart from the approved content. */
export interface Pending {
  name: string;
  content: ViewBody;
  approval: Extract<ApprovalState, 'pending' | 'rejected'>;
  note: string | null;
}

export interface ViewRecord {
  id: string;
  ownerId: string;
  kind: SavedViewJson['kind'];
  menuId: string | null;
  myMenu?: true;
  name: string;
  content: ViewBody;
  version: number;
  updatedAt: number;
  visibilityKind: ViewVisibilityIn['kind'];
  approval: ApprovalState;
  approvalNote: string | null;
  pending: Pending | null;
  people: string[];
  groupIds: string[];
}

export interface ActorContext {
  id: string;
  workspaceId: string;
  /** `console:access` (workspace.admin mapping), judged by the server, never by the client. */
  approver: boolean;
  approvesMenu?: (menuId: string) => boolean;
}

export const hasApprovalAuthority = (actor: ActorContext, menuId: string | null): boolean =>
  actor.approver || (menuId !== null && actor.approvesMenu?.(menuId) === true);

export function mayApproveView(view: ViewRecord, actor: ActorContext, options: { revoking?: boolean } = {}): boolean {
  return hasApprovalAuthority(actor, view.menuId) && (actor.approver || options.revoking === true || view.ownerId !== actor.id);
}

export interface GroupStanding {
  member: boolean;
  manager: boolean;
}
export type Standings = ReadonlyMap<string, GroupStanding>;

export interface ViewCapabilitiesOut {
  canView: boolean;
  canCopy: boolean;
  canEdit: boolean;
  canShare: boolean;
  canApprove: boolean;
  canRevoke: boolean;
  canWithdraw: boolean;
  reason?: string;
}

export interface Shown {
  name: string;
  content: ViewBody;
  approval: ApprovalState;
  note: string | null;
}

/** The owner and an approver see the proposed change; everyone else the approved copy. */
export function shownTo(view: ViewRecord, actor: ActorContext): Shown {
  const owner = view.ownerId === actor.id;
  if (view.pending && (owner || mayApproveView(view, actor))) {
    return {
      name: view.pending.name,
      content: view.pending.content,
      approval: view.pending.approval,
      note: view.pending.note,
    };
  }
  return {
    name: view.name,
    content: view.content,
    approval: view.approval,
    note: view.approvalNote,
  };
}

const sharedStanding = (view: ViewRecord, standings: Standings) =>
  view.visibilityKind === 'groups' ? view.groupIds.flatMap((id) => standings.get(id) ?? []) : [];

/** The owner or a manager of a shared group: the object relation that does not change with approval state. */
export function isOwnerOrManager(view: ViewRecord, actor: ActorContext, standings: Standings) {
  return view.ownerId === actor.id || (view.kind !== 'custom-group' && sharedStanding(view, standings).some((s) => s.manager));
}

/** Owner, named person, or shared group member/manager. */
export function isPersonallyReachable(view: ViewRecord, actor: ActorContext, standings: Standings): boolean {
  return view.ownerId === actor.id
    || (view.visibilityKind === 'people' && view.people.includes(actor.id))
    || sharedStanding(view, standings).some((s) => s.member || s.manager);
}

/** Reachable by any path, including publication or a pending application. */
export function isReachable(view: ViewRecord, actor: ActorContext, standings: Standings): boolean {
  return isPersonallyReachable(view, actor, standings) || view.visibilityKind === 'official'
    || (mayApproveView(view, actor) && (view.approval === 'pending' || view.pending?.approval === 'pending'));
}

export function capabilitiesOf(
  view: ViewRecord,
  actor: ActorContext,
  standings: Standings,
): ViewCapabilitiesOut {
  const owner = view.ownerId === actor.id;
  const manager = view.kind !== 'custom-group' && sharedStanding(view, standings).some((s) => s.manager);
  const shown = shownTo(view, actor);
  const official = view.visibilityKind === 'official';
  const published = official && shown.approval === 'approved';
  const canEdit = (owner || manager) && !published;
  return {
    canView: true,
    canCopy: true,
    canEdit,
    canShare: (owner || manager) && !official,
    canApprove: view.kind !== 'custom-group' && mayApproveView(view, actor) && canTransition(shown.approval, 'approve'),
    canWithdraw: view.kind !== 'custom-group' && owner && canTransition(shown.approval, 'withdraw'),
    canRevoke: view.kind !== 'custom-group' && mayApproveView(view, actor, { revoking: true }) && official && canTransition(view.approval, 'revoke'),
    ...(canEdit
      ? {}
      : {
          reason: published
            ? '공식 등록본은 직접 편집할 수 없습니다. 변경하면 재승인을 요청합니다.'
            : '다른 사람의 뷰입니다. 복제해서 편집하세요.',
        }),
  };
}

/** What the viewer may learn of the audience, through the contract projection: the owner, workspace administrators and shared-group managers see it all; others only their own part. */
export function visibilityOut(
  view: ViewRecord,
  actor: ActorContext,
  standings: Standings,
): SavedViewJson['visibility'] {
  let stored: ViewVisibility;
  switch (view.visibilityKind) {
    case 'people': stored = { kind: 'people', userIds: view.people }; break;
    case 'groups': stored = { kind: 'groups', groupIds: view.groupIds }; break;
    case 'official':
    case 'private':
    default: stored = { kind: view.visibilityKind };
  }
  return projectSavedViewVisibility(stored, {
    ownerId: view.ownerId,
    viewerId: actor.id,
    workspaceAdmin: actor.approver,
    groupStandings: standings,
  }) as SavedViewJson['visibility'];
}

export function savedViewOf(
  view: ViewRecord,
  actor: ActorContext,
  standings: Standings,
): SavedViewJson {
  const shown = shownTo(view, actor);
  const base = {
    id: view.id,
    schemaVersion: 1 as const,
    name: shown.name,
    ownerId: view.ownerId,
    version: view.version,
    updatedAt: view.updatedAt,
    visibility: visibilityOut(view, actor, standings),
    approval: shown.approval,
    ...(shown.note === null ? {} : { approvalNote: shown.note }),
    ...(shown.content.savedScopeId === undefined ? {} : { savedScopeId: shown.content.savedScopeId }),
  };
  if (view.kind === 'custom-group') return { ...base, kind: 'custom-group', target: shown.content.target } as SavedViewJson;
  if (view.kind === 'condition-set') return { ...base, context: shown.content.context, kind: 'condition-set' } as SavedViewJson;
  const panels = menuViewPanelsSchema.safeParse(shown.content.panels);
  return {
    ...base,
    context: shown.content.context,
    kind: 'menu-view',
    menuId: view.menuId,
    ...(view.myMenu ? { myMenu: true } : {}),
    menuSchemaVersion: shown.content.menuSchemaVersion,
    page: shown.content.page,
    chartOptions: shown.content.chartOptions,
    layout: shown.content.layout,
    ...(panels.success ? { panels: panels.data } : { panels: null, panelsUnreadable: true }),
    ...(shown.content.tables === undefined ? {} : { tables: shown.content.tables }),
  } as SavedViewJson;
}

/** The change summary of `view`'s application, through the contract: the proposed edit against the approved copy, or the first-request line. */
export function requestChanges(view: ViewRecord): string[] {
  const pending = view.pending;
  return summarizeOfficialViewRequest(
    pending ? { kind: view.kind, name: view.name, ...view.content } : null,
    { kind: view.kind, name: pending?.name ?? view.name, ...pending?.content },
  );
}
