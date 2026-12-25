import type { ReactNode, RefObject, MouseEvent } from 'react';

export type Params = Record<string, unknown>;
export type Page<T> = { rows: T[]; total: number };
export type Person = { id: string; displayName: string };
export type ReadState<T> = { status: 'loading' | 'done' | 'error'; data: T | null; completedAt?: number | null; denied?: boolean;
  /** The host SDK notice for a non-ok answer. Supplying emptyText to useRead also requests a notice for an empty answer. */
  notice?: ReactNode; retry(): void };
export type WriteResult = { outcome: string; data: Params | null; version: string | null; fieldErrors: readonly { path: readonly string[]; code: string }[]; retry?: () => Promise<WriteResult> };
export type Action = { pending: boolean; run(input: Params, options?: { expectedVersion?: string }): Promise<WriteResult> };
export type DatasetApi = { useRead<T>(name: string, params: Params, enabled?: boolean, emptyText?: string): ReadState<T>; useAction(name: string): Action };
export type Column<T> = { id: string; header: string; size?: number; cell(row: T): ReactNode; sortable: false; exportValue?: (row: T) => string | number | boolean | null };
export type TableParts<T extends { id: string }> = { title: string; rows: T[]; columns: Column<T>[]; pagination?: ReactNode; summary?: ReactNode; search?: ReactNode; pageControls?: ReactNode; loading?: boolean; /** Identity of the list read (search, filters, sort, page): a change drops rows of the previous read. */ filterKey?: string; rowAction?: { label(row: T): string; open(row: T): void }; fill?: boolean; preferenceKey: string };
export type DatasetListParts = Omit<TableParts<Dataset>, 'rows' | 'pagination' | 'summary' | 'loading' | 'filterKey'> & {
  params: { q: string | null; sorting: { id: string; desc: boolean }[]; filters: { id: string; op: 'in'; value: string[] }[] };
  emptyText?: string;
  emptyBody?: string;
};
export type DrawerParts = { title: ReactNode; body: ReactNode; footer?: ReactNode; requestClose(): void; returnFocusRef?: RefObject<HTMLElement | null> | undefined };
/** `crumbs[].id` is a stable identity the host recognizes without reading display text (`datasets`: the list parent crumb, which the Registry already draws on hidden detail routes). */
export type PageParts = { title?: string; crumbs?: { id?: string; label: string; datasetId?: string }[]; primaryAction?: ReactNode; children: ReactNode };
export type Presentation = { page(parts: PageParts): ReactNode; cellLink(parts: { children: ReactNode; datasetId?: string; onClick?: (event: MouseEvent<HTMLElement>) => void; label?: string }): ReactNode; table<T extends { id: string }>(parts: TableParts<T>): ReactNode; drawer(parts: DrawerParts): ReactNode; timeline(events: BaselineEvent[], baselineId: string): ReactNode; trust(reasons: string[], completedAt?: number | null): ReactNode };
export type RunNavigation = { suiteId: string; page: number; suitePage: number };
/** Set while a text form is open: asks before `proceed` drops the text, or proceeds at once when nothing was typed. */
export type LeaveForm = { current: ((proceed: () => void) => void) | null };
export type ScreenProps = { api: DatasetApi; ui: Presentation; actorId: string; canManage: boolean; canApprove: boolean; canRun: boolean; navigate(datasetId?: string, suiteRunId?: string): void; runNavigation?: { current: RunNavigation; change(next: RunNavigation): void } };
export type Stale = { state: 'fresh' | 'stale' | 'unknown'; reasons: string[]; unknown: string[] };
export type Dataset = { id: string; name: string; purpose: string | null; owner: Person; shareScope: string; modelIds: string[]; scenarioTags: string[]; status: string; synthetic: boolean; revisionCount: number; latestRevisionSeq: number | null; version: string; createdAt: string; updatedAt: string };
export type Revision = { id: string; seq: number; sourceOwner: string; fileCount: number; digest: string; inputMeta: { encoding?: string; format?: string }; note: string | null; createdBy: Person; createdAt: string; availability: string; availabilityChecked: boolean; files?: { fileRef: string; order: number; sha256: string; state: string }[]; baselines: { draftCount: number; supersededCount: number; approved: { id: string; seq: number; stale: Stale | null } | null } };
export type DatasetDetail = Dataset & { revisions: Revision[] };
export type BaselineEvent = { id: string; kind: string; actor: Person; before: unknown; after: unknown; reason: string | null; selfApproved: boolean; at: string };
export type ProfilePin = { specPinHidden?: true; specPin?: { modelId: string; softwareId: string | null; revisionId: string; changeSetDigest: string }; ruleSetRevision?: string; parserVersion?: string; engineProfileRef?: string };
export type Expectation = { ruleId: string; expected: string; exception?: { reason: string; scope: string }; evidence?: { fileRef: string; line: number }[] };
export type BaselineRow = { id: string; datasetId?: string; datasetRevisionId: string; revisionSeq?: number; seq: number; status: string; profilePin: ProfilePin; expectationCount: number; scopeCount: number; author: Person; approvedBy: Person | null; approvedAt: string | null; version: string; stale: Stale | null };
export type Baseline = BaselineRow & { expectedScope: string[]; expectations: Expectation[]; events: BaselineEvent[] };
type SuiteMetadata = {
  id: string;
  name: string;
  engineProfileRef: string | null;
  version: string;
  createdBy: Person;
  createdAt: string;
  updatedAt: string;
};
type SuiteSummary = SuiteMetadata & { itemCount: number; lastRunAt: string | null };
type RestrictedSuiteItem = { ordinal: number; restricted: true };
type SuiteResolveProblem = 'not_found' | 'archived' | 'no_approved_baseline' | 'baseline_not_approved';
type SuiteDetailItem<Problem extends string> = RestrictedSuiteItem | {
  ordinal: number;
  restricted: false;
  datasetId: string;
  datasetName: string;
  datasetRevisionId: string | null;
  baselineId: string | null;
  resolvesTo:
    | { ok: true; revisionId: string; revisionSeq: number; baselineId: string; baselineSeq: number }
    | { ok: false; problem: Problem };
};
type VisibleRunItem = {
  ordinal: number;
  restricted: false;
  datasetId: string;
  datasetName: string;
  datasetRevisionId: string;
  revisionSeq: number;
  baselineId: string;
  baselineSeq: number;
  sampleManifestDigest: string;
  baselineDigest: string;
  /** JSON snapshot from storage, forwarded as recorded. */
  baselineStale: unknown;
  requestId: string;
  requestState: string | null;
  attemptCount: number | null;
  latestVerdict: string | null;
};
type SuiteRun = {
  id: string;
  suiteId: string;
  requestedBy: Person;
  engineProfileRef: string | null;
  requiredPin: ProfilePin;
  createdAt: string;
  state: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  counts: Record<'queued' | 'claimed' | 'succeeded' | 'failed' | 'cancelled' | 'expired', number>;
  items: (RestrictedSuiteItem | VisibleRunItem)[];
};

/** Successful menu-query data, including metadata beyond the screen projections. */
export type SuiteReadData = {
  suites: Page<SuiteSummary>;
  suiteDetail: (SuiteMetadata & { requiredPin: ProfilePin; items: SuiteDetailItem<SuiteResolveProblem>[] }) | null;
  suiteRuns: (Page<SuiteRun> & { suiteId: string }) | null;
};

export type SuiteRow = Pick<SuiteSummary, 'id' | 'name' | 'itemCount' | 'engineProfileRef' | 'lastRunAt' | 'version'>;
export type SuiteDetail = Pick<SuiteMetadata, 'id' | 'name' | 'engineProfileRef' | 'version'> & { items: SuiteDetailItem<string>[] };
export type RunItem = RestrictedSuiteItem
  | (Pick<VisibleRunItem, 'ordinal' | 'restricted' | 'requestState' | 'attemptCount' | 'latestVerdict'>
    & Partial<Pick<VisibleRunItem, 'datasetId' | 'datasetName' | 'datasetRevisionId' | 'revisionSeq' | 'baselineId' | 'baselineSeq' | 'sampleManifestDigest'>>
    & { baselineStale?: Stale });
export type Run = Pick<SuiteRun, 'id' | 'suiteId' | 'createdAt' | 'engineProfileRef'> & { state: string; items: RunItem[] };
export const CLASSIFICATIONS = ['regressed', 'new', 'fixed', 'not_comparable', 'missing', 'unchanged'] as const;
export type Classification = typeof CLASSIFICATIONS[number];
export type ReviewLabel = { label: string; reason: string; actorId: string; at: string };
export type RuleRow = { ordinal: number; ruleId: string; expected: string | null; observed: string | null; required: boolean | null; classification: Classification; label: ReviewLabel | null };
export type Coverage = { scopeCount: number; executedCount: number; notExecutedCount: number; requiredGapCount: number; ratio: number | null; notExecuted: { ruleId: string; reason: string; required: boolean | null }[] };
export type ComparedItem = { ordinal: number; restricted: true } | { ordinal: number; restricted: false; datasetId: string; datasetName: string; datasetRevisionId: string; revisionSeq: number; baselineId: string; baselineSeq: number; baselineStale: Stale | null; requestState: string | null; observed: { attemptId: string; attemptNo: number; ruleSetRevision: string | null } | null; counts: Record<Classification, number>; coverage: Coverage | null; labelCount: number };
export type Comparison = { run: { id: string; suiteId: string; createdAt: string; state: string }; items: ComparedItem[]; rules: Page<RuleRow>; labels: { total: number } };
export type RerunDiff = { from: { id: string }; to: { id: string }; revisions: { datasetRevisionId: string; revisionSeq: number; status: string }[]; diffs: Page<{ ordinal: number; datasetRevisionId: string; ruleId: string; kind: string; from: { observed: string | null; classification: string } | null; to: { observed: string | null; classification: string } | null }> };
