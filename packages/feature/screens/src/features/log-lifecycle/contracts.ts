import type { NextStepDecision, ProtectedRead, SubjectHandle, requireRight } from './readAdmission';
import type { ComponentType, ReactNode, RefObject } from 'react';
import type { VALIDATION_ISSUE_STATES } from '@ap/feature-shared';
import type { VfBlock, VfReference, VfReview, VfTarget } from './VfReview.types';
import type { VfWriteController } from './VfWriteController';
import type { HostText } from '../../lib/host/host-text';

const koOf = (map: Record<string, HostText>): Record<string, string> => Object.fromEntries(Object.entries(map).map(([k, v]) => [k, v.ko]));
export const STAGES = ['registered', 'kickoff', 'alpha', 'beta', 'completed'] as const;
export { isClosedProjectStage } from '@ap/feature-shared';
export const STAGE_TEXT: Record<string, HostText> = { registered: { ko: '등록', en: 'Registered' }, kickoff: { ko: '착수', en: 'Kickoff' }, alpha: { ko: '알파', en: 'Alpha' }, beta: { ko: '베타', en: 'Beta' }, completed: { ko: '완료', en: 'Completed' }, cancelled: { ko: '취소', en: 'Cancelled' } };
export const STAGE_LABEL: Record<string, string> = koOf(STAGE_TEXT);
const stateText = {
  queued: { ko: '요청 대기', en: 'Queued' }, claimed: { ko: '실행 중', en: 'Running' }, succeeded: { ko: '결과 저장 완료', en: 'Results saved' }, failed: { ko: '실행 실패', en: 'Failed' },
  cancelled: { ko: '취소됨', en: 'Cancelled' }, expired: { ko: '만료', en: 'Expired' }, running: { ko: '실행 중', en: 'Running' }, lease_expired: { ko: 'lease 만료', en: 'Lease expired' },
  pending: { ko: '대기', en: 'Pending' }, unconfirmed: { ko: '미확인', en: 'Unconfirmed' },
  pass: { ko: '통과', en: 'Pass' }, fail: { ko: '실패', en: 'Fail' }, incomplete: { ko: '불완전', en: 'Incomplete' }, none: { ko: '검증 전', en: 'Not validated' },
  PASS: { ko: '통과', en: 'Pass' }, FAIL: { ko: '실패', en: 'Fail' }, WARN: { ko: '경고', en: 'Warn' }, ERROR: { ko: '오류', en: 'Error' }, NOT_CHECKED: { ko: '미검증', en: 'Not checked' }, SKIPPED: { ko: '건너뜀', en: 'Skipped' }, NOT_APPLICABLE: { ko: '해당 없음', en: 'Not applicable' },
} satisfies Record<string, HostText>;
export const STATE_TEXT: typeof stateText & Record<string, HostText> = stateText;
export const STATE_LABEL: Record<string, string> = koOf(STATE_TEXT);
export const GATE_TEXT: Record<string, HostText> = { approved: { ko: '승인', en: 'Approved' }, rejected: { ko: '거절', en: 'Rejected' }, exception: { ko: '예외', en: 'Exception' }, none: { ko: '미결정', en: 'Undecided' } };
export const GATE_LABEL: Record<string, string> = koOf(GATE_TEXT);
export const RESULT_ORDER = ['FAIL', 'ERROR', 'WARN', 'NOT_CHECKED', 'SKIPPED', 'PASS', 'NOT_APPLICABLE'] as const;
export const REASON_TEXT: Record<string, HostText> = {
  session_required: { ko: 'Gate 결정은 로그인한 사람만 기록할 수 있습니다.', en: 'Only a signed-in user can record a Gate decision.' },
  permission_denied: { ko: 'Gate 결정 권한이 없습니다. 관리자에게 요청해 주세요.', en: 'You do not have permission to decide Gates. Ask an administrator for access.' },
  project_not_open: { ko: '개발 건이 완료되거나 취소되어 결정할 수 없습니다.', en: 'Cannot decide because the development project is completed or cancelled.' },
  round_not_current: { ko: '최신 차수가 아니므로 결정할 수 없습니다.', en: 'Cannot decide because this is not the latest Round.' },
  round_stage_mismatch: { ko: '차수를 연 단계와 현재 단계가 다릅니다. 현재 단계에서 새 차수를 열어 주세요.', en: 'The Round stage differs from the current stage. Open a new Round in the current stage.' },
  verdict_not_pass: { ko: '필수 규칙 미검증 또는 실패로 승인할 수 없습니다. 결과를 확인하거나 예외를 기록해 주세요.', en: 'Cannot approve with unchecked or failing required rules. Check the results or record an exception.' },
  software_required: { ko: '완료 승인을 위해 개발 건에 SW를 지정해 주세요.', en: 'Assign an SW to the development project before approving completion.' },
  exception_not_needed: { ko: '통과 판정이 있어 예외 대신 승인을 기록합니다.', en: 'Approval applies when the verdict is pass, so an exception is not needed.' },
};
export const REASON_COPY: Record<string, string> = koOf(REASON_TEXT);
export type Page<T> = { rows: T[]; total: number };
export type Model = { active?: boolean; id: string; code: string; name: string; vendorName: string; vendorId: string; processes: { id: string; name: string }[]; updatedAt: string; validation: string; pendingRequests: number; gateDecision: string | null; project: { projectId: string; stage: string; latestRound: { id: string; seq: number; status: string } | null } | null };
export type GateDecision = { id: string; decision: string; targetStage: string; reason: string; selfApproved: boolean; decidedBy: { id: string; displayName: string }; at: string; exception: { riskAcceptedBy: string; scope: string; until?: string } | null; basis: unknown; basisSummary: { attemptCount: number; decisiveVerdict: string | null; evidenceLinkCount: number } };
export type Project = { id: string; modelId: string; model: { code: string; name: string; vendorName: string } | null; softwareId: string | null; softwareLabel?: string | null; stage: string; kind: string; owner: { id: string; displayName: string }; targetDate: string | null; nextStages: string[]; reopenTo: string | null; openRound: { id: string; seq: number } | null; gateTarget: string | null; gate: { latest: GateDecision | null }; version: string };
/** The workspace read model, including data passed through to the host's file slots. */
export type RoundWorkspace = {
  project: Pick<Project, 'id' | 'modelId' | 'model' | 'softwareId' | 'stage' | 'kind' | 'owner' | 'targetDate' | 'version' | 'openRound'> & {
    softwareLabel: string | null;
    nextRoundSeq?: number | null;
    gateAvailability?: { allowed: boolean; reasons: string[] } | null;
  };
  materials: {
    rows: { id: string; name: string; sizeBytes: number; mimeType: string; uploadedByActorId: string; linkedAt: string }[];
  };
  rounds: (Pick<Round, 'id' | 'seq' | 'status' | 'stage'> & {
    sampleCount: number;
    validation: string | null;
    gateDecision: string | null;
    roundLogFiles: {
      roundId: string;
      seq: number;
      rows: {
        seq: number;
        fileRef: string;
        entryName: string;
        attachmentId: string;
        contentSha256: string;
        lineCount: number;
        byteCount: number;
        result: 'pending' | 'pass' | 'fail' | 'unconfirmed';
        deleted: boolean;
        change: { failDelta: number } | null;
        firstFailure: { line: number; ruleId: string } | null;
      }[];
    };
    resultSent?: { at: string; recipient: string; actorId: string } | null;
    latestRequestCreatedAt: string | null;
    latestCompletedVerdict?: string | null;
    latestCompletedRequiredUnchecked?: number | null;
    latestCompletedRequiredUncheckedSubject?: { requestId: string; attemptId: string } | null;
    latestAttempt: (Pick<Attempt, 'id' | 'outcome' | 'verdict' | 'startedAt' | 'endedAt'> & {
      workerKind: string | null;
      workerName: string | null;
      executorVersion: string | null;
    }) | null;
    latestOpinions: OpinionListRow[];
    vfSnapshot: { requestId: string; attemptId: string; verdictRevision: string; itemCount: number; pendingCount: number; recordedAt: string } | null;
    failureCount: number;
    ruleChanges: { ruleId: string; failDelta: number }[] | null;
  })[];
};
export type ProjectEvent = { id: string; kind: string; actor: { id: string; displayName: string }; at: string; before: unknown; after: unknown; reason: string | null };
export type Round = { validation?: string; gateDecision?: string | null; id: string; projectId: string; seq: number; stage: string; status: string; sampleCount?: number; sampleManifestDigest: string; specPin: { revisionId: string; changeSetDigest: string } | null; note: string | null; version: string; createdAt: string };
export type RoundDetail = Round & { sampleSet: { sourceOwner: string; files: { fileRef: string; order: number; sha256: string }[] }; gateDecisions: GateDecision[]; gateAvailability: { targetStage: string | null; projectVersion: string; reasons: string[]; decisions: Record<'approved' | 'rejected' | 'exception', { allowed: boolean; reasons: string[] }>; basis: unknown } };
export type RequestRow = { id: string; engineProfileRef?: string | null; roundId: string; roundSeq: number; projectId: string; modelId: string; modelCode: string; softwareLabel: string | null; priority: number; immediate: boolean; state: string; attemptCount: number; maxAttempts: number; leaseExpiresAt: string | null; lastHeartbeatAt: string | null; requestedBy: { id: string; displayName: string }; createdAt: string; endedAt: string | null; latestVerdict: string | null; version: string };
/** The attempt's revision string resolved against the rule catalog by the server (#1496): null = the attempt carries none; only `matched` names a RuleSet. */
export type AttemptRuleSet = null | { state: 'matched'; ruleSetKey: string; revision: string; isCurrent: boolean; status: 'active' | 'retired' } | { state: 'ambiguous' | 'unknown' | 'no_catalog' | 'unavailable' };
export type WorkerSummaryV1 = { fixture?: 'synthetic'; mode?: 'pass' | 'fail' | 'incomplete'; durationMs?: number; producer?: string; producerVersion?: string };
export type Attempt = { workerSummaryProjection?: 1; workerSummaryState?: 'not_submitted' | 'no_allowed_fields' | 'available'; workerSummary?: WorkerSummaryV1 | null; opinionCount?: number; id: string; attemptNo: number; outcome: string; workerActorId: string; verdict: string | null; manifestMatches: boolean; counts: Record<string, number>; requiredUnchecked: number; ruleCount: number; startedAt: string; endedAt: string | null; ruleSetRevision: string | null; inputManifestDigest: string; ruleSet?: AttemptRuleSet };
export type RequestDetail = RequestRow & { attempts: Attempt[]; cancelReason: string | null };
export type RuleResult = { opinion?: OpinionSummary | null; id: string; ruleId: string; result: string; required: boolean; expected: string | null; observed: string | null; evidence: { fileRef: string; line: number; fileSha256: string; hasExcerpt: boolean }[]; hasExcerpt: boolean };
/** `logLifecycle.evidenceStates`: the excerpt axis and the Source axis of one evidence row; never one merged status, never body text. */
export type ExcerptState = 'not_submitted' | 'not_loaded' | 'no_permission' | 'unknown';
export type SourceState = 'no_permission' | 'hash_mismatch' | 'not_checked';
export type EvidenceStateRow = { ruleResultId: string; evidenceIndex: number; evidenceRef: { fileRef: string; line: number; fileSha256: string }; excerptState: ExcerptState; sourceState: SourceState };
/** Labels are nullable when a historical key has left the workspace declaration. */
export type OpinionValue = { key: string; label: string | null };
export type OpinionScale = { grades: { key: string; label: string }[]; marks: { key: string; label: string }[] };
export type OpinionSummary = { grade: OpinionValue; mark: OpinionValue | null; hasNote: boolean; at: string; count: number };
/** `logLifecycle.opinions` without an item filter and with `unlinked: true`: one summary row per item, never the note body. */
export type OpinionListRow = OpinionSummary & { itemKey: string };
export type OpinionEvidence = { fileRef: string; line: number; fileSha256: string };
/** `logLifecycle.opinions` with `itemKey` or `ruleResultId`: the item's history, the only read that carries the note body. */
export type Opinion = { id: string; itemKey: string; grade: OpinionValue; mark: OpinionValue | null; at: string; ruleResultId: string | null; note: string | null; evidence: OpinionEvidence[]; inputRevision: string | null; producer: string | null; author: { id: string; displayName: string } };
/** Human validation records (#1808 N2): cursor pages (default 50, max 100), no total; ids only, no display names; list rows carry the current state and assignee id (#1808 H3). */
export type CursorPage<T> = { rows: T[]; nextCursor?: string };
/** A human validation issue's state (#1808 H3): the server's state list, which the audit event schema also uses. */
export type ValidationIssueState = (typeof VALIDATION_ISSUE_STATES)[number];
/** The one label table of the nine states, shared by the Round's issue table and the menu's item detail. */
export const ISSUE_STATE_TEXT: Readonly<Record<ValidationIssueState, HostText>> = {
  reported: { ko: '등록', en: 'Reported' },
  investigating: { ko: '조사 중', en: 'Investigating' },
  fix_requested: { ko: '수정 요청', en: 'Fix requested' },
  vendor_inquiry: { ko: '공급사 문의', en: 'Vendor inquiry' },
  on_hold: { ko: '보류', en: 'On hold' },
  fix_verified: { ko: '수정 확인', en: 'Fix verified' },
  by_design: { ko: '설계대로', en: 'By design' },
  waived: { ko: '예외 승인', en: 'Waived' },
  dismissed: { ko: '기각', en: 'Dismissed' },
};
/** `displayNo` is shown as `VI-<n>`; `state` and `assigneeActorId` come from the issue's last transition (null before the first). */
export type ValidationIssueRow = { id: string; displayNo: number; projectId: string; firstRoundId: string; title: string; reporterActorId: string; createdAt: string; lastActivityAt: string; commentCount: number; occurrenceCount: number; roundCount: number; state: ValidationIssueState; assigneeActorId: string | null };
/** Reference-only evidence: locations and the supplied hash, never Source text. */
export type IssueOccurrence = { id: string; roundId: string; attemptId: string | null; ruleResultId: string | null; linkerActorId: string; createdAt: string; evidence: OpinionEvidence[] };
export type ValidationIssueDetail = { id: string; projectId: string; firstRoundId: string; title: string; body: string; expected: string | null; actual: string | null; repro: string | null; reporterActorId: string; createdAt: string; occurrences: CursorPage<IssueOccurrence> };
export type DiscussionComment = { id: string; authorActorId: string; body: string; correctsCommentId: string | null; createdAt: string };
export type IssueHistoryEvent = { id: string; kind: 'field_corrected'; field: string; body: string; correctsEventId: string | null; actorId: string; createdAt: string };
export type DiagnosticBodyState = 'live' | 'erased_retention' | 'erased_admin';
export type DiagnosticIdentity = { producer: string; itemKey: string; origin: 'rule' | 'analysis'; ruleResultId: string | null; bodyState: DiagnosticBodyState };
export type DiagnosticListRow = DiagnosticIdentity & { title: string | null; evidenceCount: number; tableCount: number; rowCounts: number[] };
export type DiagnosticList = { access: 'granted' | 'no_permission'; documents: { producer: string; producerVersion: string; schemaVersion: 1; itemCount: number; createdAt: string }[]; rows: DiagnosticListRow[]; total: number };
export type DiagnosticTable = { tableKey: string; title: string | null; columns: { key: string; label: string | null; type: 'string' | 'number' | 'boolean' }[]; totalRows: number; rowOffset: number; rows: Record<string, string | number | boolean | null>[] };
export type DiagnosticItem = DiagnosticIdentity & { title: string | null; explanation: string | null; evidenceRefs: OpinionEvidence[]; tables: DiagnosticTable[] };
export type QueueStatus = { engineProfiles?: string[]; defaultEngineProfile?: string | null; unclaimedProfiles?: string[]; runWindow: { timezone: string; weekday: { fromHour: number; toHour: number }; weekendAllDay: boolean }; immediateLimit: number; serverAt: string; withinWindow: boolean };
export type Params = Record<string, unknown>;
export type ReadState<T> = {
  protection?: ProtectedRead;
  completedAt?: number | null; status: 'loading' | 'done' | 'error'; data: T | null; denied?: boolean;
  /** An admitted project read is in flight. A closed read gate leaves this false. */
  refreshing?: boolean;
  /** The failed answer's short code (`cursor_invalid`, `client_timeout`, `http_429`, …); absent unless `status` is `error`. */
  code?: string | undefined;
  /** The host SDK notice for a refused or failed answer, or for an explicit empty answer when the read declares its own empty sentence. */
  notice?: ReactNode;
  /** Render the same host notice with a screen-owned retry action. */
  renderNotice?(onRetry: () => void): ReactNode;
  /**
   * The short name of `notice`'s outcome («권한 없음», «조회 과대», «0건», …) for a place with room for one phrase, such as a summary line.
   * An element, not text: it renders in the reader's current language even when held after the read (a withdrawn VF target).
   */
  noticeLabel?: ReactNode;
  retry(): void;
};
export type WriteResult = { outcome: string; data: Record<string, unknown> | null; version: string | null; fieldErrors: readonly { path: readonly string[]; code: string }[]; message?: string; retry?: () => Promise<WriteResult> };
export type Action = { pending: boolean; run(input: Params, options?: { expectedVersion?: string }): Promise<WriteResult> };
/** Host supplies Kernel query/action hooks, so native menu dispatch owns session, idempotency and invalidation. */
export type SharedLifecycleRead = 'vendors' | 'processes' | 'queueStatus' | 'opinionScale';
export type LifecycleApi = {
  useSharedRead?<T>(name: SharedLifecycleRead, params: Params, enabled?: boolean): ReadState<T>;
  useRead<T>(name: string, params: Params, enabled?: boolean, readKey?: string): ReadState<T>; useAction(name: string): Action;
  /**
   * People's labels by id: the host's one rule (`@ap/kernel` `useActorLabels`: name, else «나», else «이름 확인 불가»). The host
   * gives it inside one lookup scope per screen, so callers ask per row without a request per row. Absent, the screens show «이름 확인 불가».
   */
  useActorLabels?(ids: readonly string[]): (id: string) => string;
  /** Resolved names for fields whose fallback is the exact actor ID. */
  useActorNames?(ids: readonly string[]): ReadonlyMap<string, string>;
};
export type ProtectedLifecycleApi = LifecycleApi & {
  useRead<T>(name: string, params: Params, enabled?: boolean, readKey?: string, refreshIds?: readonly string[]): ReadState<T>;
  useSharedRead<T>(name: SharedLifecycleRead, params: Params, enabled?: boolean): ReadState<T>;
};
export type Column<T> = { id: string; header: string; size?: number; align?: 'right'; cell: (row: T) => ReactNode; sortable: false; exportValue?: (row: T) => string | number | boolean | null };
export type TableParts<T extends { id: string }> = { title: string; hideTitle?: boolean; compact?: boolean; compactDescription?: ReactNode; embedded?: boolean; rows: T[]; columns: Column<T>[]; rowAction?: (row: T) => ReactNode; activeRowId?: string | undefined; pageControls?: ReactNode; emptyAction?: ReactNode; pagination?: ReactNode; summary?: ReactNode; preferenceKey: string; fill?: boolean; withholdRows?: boolean; /** The read behind `rows` is in flight: the table shows its loading state instead of an empty result. */ loading?: boolean; /** Identity of the list read (filters, sort, page, subject): a change drops the previous read's rows. */ filterKey?: string };
type DrawerContent = { id?: string; title: ReactNode; subtitle?: ReactNode; body: ReactNode; dirty?: boolean; requestClose(): void; returnFocusRef?: RefObject<HTMLElement | null> };
export type ProtectedDrawerParts = DrawerContent & { subject: SubjectHandle<unknown>; fallbackTitle: ReactNode; draft?: false };
export type DrawerParts = ProtectedDrawerParts | (DrawerContent & { draft: true });
export type PageAction = { label: string; onSelect(): void; allowed?: boolean; reason?: string };
export type PageParts = {
  title: string;
  description?: ReactNode;
  /** The Round page's parent: its development project. The host names the crumb in the reader's language. */
  crumbs?: { projectId: string }[];
  primaryAction?: PageAction | undefined;
  secondaryActions?: PageAction[];
  trust?: { reasons: string[]; completedAt?: number | null | undefined };
  layout?: 'flow' | 'fill';
  /** Host records the header opener in event handlers; drawers restore this stable target. */
  actionReturnFocusRef?: RefObject<HTMLElement | null>;
  children: ReactNode;
};
type IssueDetailParts = {
  issueId: string;
  expectedProjectId?: string;
  hostRoundId?: string;
  linkedRequest?: { key: string; proof: ReturnType<typeof requireRight> };
  returnFocusRef: RefObject<HTMLElement | null>;
  onClose(): void;
  source?: { roundId: string; files: readonly { order: number; fileRef: string; sha256: string }[]; open(order: number, line: number): void };
};
/**
 * #3809: one VF review item in the item detail frame. The menu draws it and owns its protected detail read (a new read
 * instance per `writes.reads`); a refused or hidden answer calls `onWithdraw`, which withdraws every VF surface of the target.
 */
export type VfItemDetailParts = {
  projectId: string;
  target: VfTarget;
  itemId: string;
  roundSeq: number;
  attemptNo?: number | undefined;
  /** The Round's draft and write owner of this target's generation: drafts, writes and unconfirmed retries outlive the detail. */
  writes: VfWriteController;
  /** The Round's after-save receipt above the detail, judged against the detail's latest read; absent where no scan runs. */
  postSave?: ((detail: ReadState<VfReview>) => ReactNode) | undefined;
  /** `notice` is the host's SDK notice of the refused read, shown where the withdrawn target was. */
  onWithdraw(reason: VfBlock, notice?: ReactNode, label?: ReactNode): void;
  /** Closes an absent item while keeping the authorized Round list available. */
  onMissing(): void;
  /** Localized VF link text by rule result id, from the Round's loaded rule results. */
  ruleLabels: Record<string, string>;
  onOpenRule(ruleResultId: string): void;
  /** `VI-n 제목` of the 사람 등록 항목 the Round has already loaded, by issue id; a linked issue outside it keeps a generic label. */
  issueLabels: Record<string, string>;
  /** Opens the linked 사람 등록 항목 in one URL change; the host decides where focus returns when that detail closes. */
  onOpenIssue(issueId: string): void;
  /**
   * A create or link changed the item's 사람 등록 항목 (answered `ok` or `conflict`). The VF actions invalidate only
   * `vfReviewItems`, so the host re-reads the issue lists it shows itself (API doc «VF item discussion issue», Re-read).
   */
  onIssueChanged(): void;
  returnFocusRef: RefObject<HTMLElement | null>;
  onClose(): void;
};
/** A person as the owner picker returns them; structurally the platform's `GroupMember` (the host's picker and search speak that type). The feature package keeps its own shape so it depends on no contracts package. */
export type OwnerChoice = { userId: string; displayName: string; affiliation: string };
export type OwnerSearch = (query: string, signal: AbortSignal) => Promise<readonly OwnerChoice[]>;
type ClearPlacement = 'outside' | 'inside';
export type ProjectOwnerInput = {
  Picker: ComponentType<{
    id: string; label: string; value: OwnerChoice | null; onChange(value: OwnerChoice | null): void;
    required: boolean; disabled: boolean; error: string | undefined;
    search: OwnerSearch; initialOptions: readonly OwnerChoice[]; initialOptionsLabel: string;
    clearPlacement?: ClearPlacement;
  }>;
  search: OwnerSearch;
  initialOptions: readonly OwnerChoice[];
  initialOptionsLabel: string;
};
export type SoftwareChoice = { id: string; label: string; detail?: string };
export type ProjectRegistrationInput = {
  kind: string;
  owner: OwnerChoice | null;
  software: SoftwareChoice | null;
  targetDate: string;
};

export type ProjectSoftwarePickerProps = {
  modelId: string;
  id: string;
  label: string;
  /** Empty-state text of the box, e.g. «SW 버전 선택». */
  placeholder?: string;
  clearPlacement?: ClearPlacement;
  value: SoftwareChoice | null;
  onChange(value: SoftwareChoice | null): void;
  disabled: boolean;
  error: string | undefined;
};
export type Presentation = { useReading?(): boolean; issueDetail?(parts: IssueDetailParts): ReactNode; /** Owns attachment writes for the selected Issue across recoverable Round errors. */ issueAttachmentOwner?(parts: { issueId: string; admitRound(): NextStepDecision; children: ReactNode }): ReactNode; /** Absent → the Round's VF tab opens no item detail. */ vfItemDetail?(parts: VfItemDetailParts): ReactNode; page(parts: PageParts): ReactNode; table<T extends { id: string }>(parts: TableParts<T>): ReactNode; drawer(parts: DrawerParts): ReactNode; timeline(events: ProjectEvent[], projectId: string, rounds: readonly Pick<RoundWorkspace['rounds'][number], 'id' | 'seq'>[]): ReactNode; trust(reasons: string[], completedAt?: number | null): ReactNode; /** The Round «원본/시퀀스» tab body; the app injects it (#1475). Absent → the Round detail has no such tab. */ sourceView?(parts: { roundId: string; sampleSet: RoundDetail['sampleSet'] }): ReactNode };
export type ProtectedRegionParts = {
  identity: string;
  reading: boolean;
  terminal: boolean;
  announce?: boolean;
  standIn?: ReactNode;
  className?: string;
  children: ReactNode;
};
export type ProtectedPresentation = Presentation & { region(parts: ProtectedRegionParts): ReactNode };
export type ScreenProps = { RuleSetLink?(p: { ruleSetKey: string; children: ReactNode }): ReactNode; /** Approved resolver for VF apply report references (`VfReference.locator` is never a UI URL; draw no link when absent or returning null). */ resolveVfReport?(ref: VfReference): string | null; state?: Record<string, string>; /** One address write. A host calls `onWritten` once when that very write lands (also after the unsaved-edit guard's confirm), never for a write kept out («머무르기») or dropped (`@ap/kernel` `setPage` `onWritten`). */ setState?(patch: Record<string, string | undefined>, options?: { onWritten?(): void; focus?: 'page'; replace?: boolean }): void; api: LifecycleApi; ui: Presentation; canProject: boolean; canRound: boolean; canGate?: boolean; /** `lifecycle:issue-contribute`: register and comment (#1808). */ canContribute?: boolean; /** `lifecycle:issue-link`: link a rule result and its evidence to an issue. */ canLink?: boolean; actorId: string; /** Session generation for memory-only drafts (`adapter:revision:userId`, K6). */ sessionGeneration?: string; /** Workspace boundary for memory-only drafts (K6). */ workspaceId?: string; selection?: string; setSelection(id: string | undefined): void };
