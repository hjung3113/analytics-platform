import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { OutcomeView, PlatformDataTable, useInPlaceDetail, type InPlaceDetail, type PlatformColumn } from '@ap/components';
import { formatNumber, isUuid, shortId, type ApiResponse } from '@ap/contracts';
import { GATE_TEXT, isClosedProjectStage, MODEL_SEARCH_MAX_LENGTH, evaluateSubject, proveRead, sharedText, STAGE_TEXT, STATE_TEXT, useSubject, vfText, type Model, type VfBlock } from '@ap/feature-screens/operator-screens/log-lifecycle';
import { PlatformLink, useI18n, useMenuFetch, usePlatform, useProtectedCursorList, useTimeNotation, type Text } from '@ap/kernel';
import { Button, Callout, EmptyState, Input, StatusBadge, useImeEnterGuard } from '@ap/ui';
import { GATE_DECIDE, ITEM_DECIDE, PROJECT_ACTIVITY_INVALIDATED_BY, ROUND_MANAGE, isVfItemId } from '../endpoints';
import { projectRoundAddress } from '../round-address';
import { startBoardText as text } from '../messages';
import { startBoardReviewSource, type StartBoardReviewItemLabel, type StartBoardReviewItemNames, type StartBoardReviewRow, type StartBoardReviewSource } from '../start-board-review-slot';
import { protectedLifecycleApi } from './lifecycleApi';
import type { VfItemSelection, VfItemViewProps } from '../vf-item-view';

type ModelPage = { rows: Model[]; total: number };
type ModelParams = Record<string, unknown>;
type ProjectModel = Model & { project: NonNullable<Model['project']> };
type BoardRead<Row> =
  | { status: 'loading' }
  | { status: 'unavailable'; notice: ReactNode }
  | { status: 'answered'; rows: readonly Row[]; total?: number; confirmedEmpty: boolean };

export const MODEL_PICKER_PAGE_SIZE = 10;
const PREVIEW_LIMIT = 4;
const MODEL_MENU = 'log-models';
const PROJECT_MENU = 'log-model-project';
const REVIEW_MENU = 'log-my-queue';
const LINK_CLASS = 'text-accent-primary hover:underline';
const DASH = '—';
const PAGE_OWNED_TOOLBAR = {};
const REVIEW_STACK = 'queue';
const projectRowId = (row: ProjectModel) => row.id;
const reviewRowId = ({ requestId, itemId }: VfItemSelection) => JSON.stringify([requestId, itemId]);
const reviewTargetId = ({ projectId, roundId, requestId, attemptId, itemId }: VfItemSelection) =>
  JSON.stringify([projectId, roundId, requestId, attemptId, itemId]);
type ReviewItemLabelMap = ReadonlyMap<StartBoardReviewRow, StartBoardReviewItemLabel>;
const ReviewItemLabelsContext = createContext<ReviewItemLabelMap | undefined>(undefined);

export function visibleRoundValidation(model: Model) {
  return model.project?.latestRound && Object.hasOwn(STATE_TEXT, model.validation) ? STATE_TEXT[model.validation] : undefined;
}

export function modelPickerParams(
  { q, index }: { q: string; index: number },
  { projectsOnly, pageSize = MODEL_PICKER_PAGE_SIZE }: { projectsOnly: boolean; pageSize?: number },
): ModelParams {
  return {
    q: q || null, page: index, pageSize,
    ...(projectsOnly ? {
      includeClosedProjects: false,
      filters: [{ id: 'stage', op: 'isNotEmpty' }],
      sorting: [{ id: 'projectActivity', desc: true }],
    } : {}),
  };
}

function isActiveProject(row: Model): row is ProjectModel {
  return !!row.project && !isClosedProjectStage(row.project.stage);
}

function PreviewTable<Row>({ id, title, read, columns, getRowId, controls, empty, activeRowId, filterKey }: {
  id: string;
  title: string;
  read: BoardRead<Row>;
  columns: PlatformColumn<Row>[];
  getRowId: (row: Row) => string;
  controls?: ReactNode;
  empty: ReactNode;
  activeRowId?: string | null | undefined;
  filterKey?: string | undefined;
}) {
  const { tx, lang } = useI18n();
  let count: Text | undefined;
  if (read.status === 'answered' && typeof read.total === 'number') {
    const total = formatNumber(read.total, lang);
    count = read.total > read.rows.length
      ? text.previewCount(formatNumber(read.rows.length, lang), total)
      : text.count(total);
  }
  return <section aria-label={title} className="min-w-0 overflow-hidden elevation-panel bg-surface-card">
    <div className="flex min-h-12 flex-wrap items-center justify-between gap-2 px-4 py-2">
      <div className="flex items-baseline gap-3">
        <h2 className="t-body font-semibold">{title}</h2>
        {(count || read.status === 'loading') && <span role="status" className={count ? 't-caption text-text-secondary' : 'sr-only'}>
          {tx(count ?? sharedText.loading)}
        </span>}
      </div>
      {controls}
    </div>
    {read.status === 'unavailable' ? read.notice : read.status === 'answered' && !read.rows.length ? empty
      : <PlatformDataTable title={title} ariaLabel={title} preferenceKey={id} compact hideTitle pageOwnedToolbar={PAGE_OWNED_TOOLBAR}
          rows={read.status === 'answered' ? read.rows : []} rowsLoading={read.status === 'loading'} withholdRowsWhileLoading
          filterKey={filterKey}
          columns={columns} getRowId={getRowId} pageSize={PREVIEW_LIMIT} activeRowId={activeRowId ?? null} />}
  </section>;
}

function useProjectColumns(canUpload: boolean): PlatformColumn<ProjectModel>[] {
  const { tx, lang } = useI18n();
  const { can, resolveLink } = usePlatform();
  const canGate = can(GATE_DECIDE);

  return useMemo(() => {
    const projectLink = ({ projectId }: ProjectModel['project'], stage?: 'logs') => isUuid(projectId)
      ? resolveLink(PROJECT_MENU, { params: { projectId }, page: stage ? { stage } : undefined, returnTo: true }) : undefined;
    const roundLink = ({ projectId, latestRound }: ProjectModel['project'], view?: 'gate') =>
      latestRound && isUuid(projectId) && isUuid(latestRound.id)
        ? resolveLink(PROJECT_MENU, { params: { projectId }, page: projectRoundAddress(latestRound.id, view), returnTo: true })
        : undefined;
    const stageLabel = (stage: string) => Object.hasOwn(STAGE_TEXT, stage) ? tx(STAGE_TEXT[stage]) : DASH;
    const labelForRound = (project: ProjectModel['project']) => {
      const round = project.latestRound;
      if (!round) return tx(text.noRound);
      const label = tx(text.round(formatNumber(round.seq, lang)));
      if (round.status === 'open') return tx(text.roundOpen(label));
      if (round.status === 'closed') return tx(text.roundClosed(label));
      return label;
    };

    return [
      { id: 'model', header: tx(text.model), size: 195, sortable: false, cell: row => {
        const target = projectLink(row.project);
        const code = row.name.trim() === row.code.trim() ? null : row.code;
        return <span className="flex flex-wrap items-baseline gap-x-2">
          {target?.allowed ? <PlatformLink className={LINK_CLASS} href={target.href}>{row.name}</PlatformLink> : row.name}
          {code && <span className="t-caption text-text-secondary">{code}</span>}
        </span>;
      } },
      { id: 'vendor', header: tx(text.vendor), size: 120, sortable: false, cell: row => row.vendorName },
      { id: 'stage', header: tx(text.stage), size: 105, sortable: false, cell: row => stageLabel(row.project.stage) },
      { id: 'round', header: tx(text.latestRound), size: 110, sortable: false, cell: row => labelForRound(row.project) },
      { id: 'validation', header: tx(text.validation), size: 112, sortable: false, cell: row => {
        const verdict = visibleRoundValidation(row);
        if (!verdict) return DASH;
        const tone = row.validation === 'fail' ? 'danger' : row.validation === 'pass' ? 'success' : 'neutral';
        return <StatusBadge tone={tone}>{tx(row.validation === 'none' ? text.noValidationResults : verdict)}</StatusBadge>;
      } },
      { id: 'gate', header: 'Gate', size: 150, sortable: false, cell: row => {
        if (!row.project.latestRound) return DASH;
        const decision = row.gateDecision;
        if (decision && Object.hasOwn(GATE_TEXT, decision)) return tx(GATE_TEXT[decision]);
        if (row.validation !== 'fail' && row.validation !== 'incomplete') return DASH;
        const gate = canGate ? roundLink(row.project, 'gate') : undefined;
        if (gate?.allowed) return <PlatformLink className={LINK_CLASS} href={gate.href}>{tx(text.gate)}</PlatformLink>;
        const results = roundLink(row.project);
        return <span>{tx(canGate ? text.gateUnavailable : text.gatePermission)}{results?.allowed && <>
          {' '}<PlatformLink className={LINK_CLASS} href={results.href}>{tx(text.roundResults)}</PlatformLink>
        </>}</span>;
      } },
      { id: 'work', header: tx(text.work), size: 182, sortable: false, cell: ({ project }) => {
        const round = project.latestRound;
        if (!canUpload || (round && round.status !== 'open' && round.status !== 'closed')) {
          const detail = projectLink(project);
          return detail?.allowed ? <PlatformLink className={LINK_CLASS} href={detail.href}>{tx(text.viewProject)}</PlatformLink> : DASH;
        }
        if (round?.status === 'open') {
          const target = roundLink(project);
          return target?.allowed ? <PlatformLink className={LINK_CLASS} href={target.href}>
            {tx(text.viewRound(tx(text.round(formatNumber(round.seq, lang)))))}
          </PlatformLink> : DASH;
        }
        const target = projectLink(project, 'logs');
        return target?.allowed ? <PlatformLink className={LINK_CLASS} href={target.href}>
          {tx(round ? text.nextLogs : text.firstLogs)}
        </PlatformLink> : DASH;
      } },
    ];
  }, [canGate, canUpload, lang, resolveLink, tx]);
}

function ReviewItemCell({ row, control, projectNames }: {
  row: StartBoardReviewRow;
  control: InPlaceDetail<VfItemSelection>['control'];
  projectNames: StartBoardReviewItemNames;
}) {
  const { resolveLink } = usePlatform();
  const itemLabels = useContext(ReviewItemLabelsContext);
  const plainItem = shortId(row.itemId);
  const parts = itemLabels?.get(row) ?? { itemText: row.title ?? plainItem, requestSuffix: '' };
  const { label, accessible } = projectNames(row, parts);
  const { accessible: title } = projectNames(row, { itemText: row.itemId, requestSuffix: parts.requestSuffix });
  const wrapClass = parts.itemText !== plainItem || parts.requestSuffix || parts.collisionSuffix ? 'whitespace-normal wrap-anywhere' : undefined;
  const { projectId, roundId, requestId, attemptId, itemId } = row;
  const validTarget = [projectId, roundId, requestId, attemptId].every(isUuid) && isVfItemId(itemId);
  const link = validTarget && resolveLink(PROJECT_MENU, {
    params: { projectId },
    page: { ...projectRoundAddress(roundId, 'vf-review'), request: requestId, attempt: attemptId, vfItem: itemId },
    returnTo: true,
  });
  return link && link.allowed
    ? <PlatformLink className={wrapClass ? `${LINK_CLASS} ${wrapClass}` : LINK_CLASS} href={link.href} title={title} aria-label={accessible}
        {...control(REVIEW_STACK, reviewRowId(row), { projectId, roundId, requestId, attemptId, itemId })}>{label}</PlatformLink>
    : <span className={wrapClass} title={title} aria-label={accessible}>{label}</span>;
}

function useReviewItemNames(source: StartBoardReviewSource): StartBoardReviewItemNames {
  const { tx, lang } = useI18n();
  return useCallback((row, { itemText, requestSuffix, collisionSuffix = '' }) => {
    const kind = source.reviewKindText(row.reviewKind);
    const base = kind ? ` · ${tx(kind)}` : '';
    const checkIds = row.checkIds ?? []; // Older cached answers can predate the additive field.
    const first = checkIds[0];
    const more = checkIds.length > 1 ? tx(text.moreChecks(formatNumber(checkIds.length - 1, lang))) : '';
    const visible = first ? `${base} · ${tx(text.check(first))}${more}` : base;
    const accessible = first ? `${base} · ${tx(text.check(checkIds.join(', ')))}` : base;
    const tail = requestSuffix + collisionSuffix;
    return { label: itemText + visible + tail, accessible: itemText + accessible + tail };
  }, [lang, source, tx]);
}

function useReviewColumns(
  source: StartBoardReviewSource,
  control: InPlaceDetail<VfItemSelection>['control'],
  projectNames: StartBoardReviewItemNames,
): PlatformColumn<StartBoardReviewRow>[] {
  const { tx, lang } = useI18n();
  const time = useTimeNotation();
  return useMemo(() => [
    { id: 'item', header: tx(text.reviewItem), size: 330, sortable: false,
      cell: row => <ReviewItemCell row={row} control={control} projectNames={projectNames} /> },
    { id: 'model', header: tx(text.modelSoftware), size: 150, sortable: false,
      cell: row => [row.modelCode, row.softwareLabel].filter(Boolean).join(' · ') },
    { id: 'round', header: tx(text.roundColumn), size: 78, sortable: false,
      cell: row => tx(text.round(formatNumber(row.roundSeq, lang))) },
    { id: 'reason', header: tx(text.waitingReason), size: 172, sortable: false, cell: row => {
      const reason = source.waitingText(row.waitingReason);
      return reason ? <StatusBadge tone={row.waitingReason === 'binding_changed' ? 'warning' : 'neutral'}>{tx(reason)}</StatusBadge> : DASH;
    } },
    { id: 'since', header: tx(text.waitingSince), size: 145, sortable: false,
      cell: row => <time dateTime={row.waitingSince} className="whitespace-nowrap tabular-nums">{time.list(row.waitingSince)}</time> },
  ], [control, lang, projectNames, source, time, tx]);
}

function ReviewRead({ source, children }: {
  source: StartBoardReviewSource;
  children: (read: BoardRead<StartBoardReviewRow>, columns: PlatformColumn<StartBoardReviewRow>[], activeRowId: string | null) => ReactNode;
}) {
  const { lang } = useI18n();
  const list = useProtectedCursorList(source.endpoint, {
    stacks: [REVIEW_STACK],
    empty: { rows: [] },
    alsoInvalidatedBy: source.alsoInvalidatedBy,
    params: () => ({ order: 'oldest', limit: PREVIEW_LIMIT }),
  });
  const { ItemView } = source;
  const { ready } = useMenuFetch(source.endpoint);
  const [withdrawn, setWithdrawn] = useState<{ key: string; reason: VfBlock } | null>(null);
  const answer = list.status === 'answered' && Array.isArray(list.data?.rows) && !hasReportedEmptyCause(list.response) ? list : null;
  const staleSubject = withdrawn && answer?.data.rows.some(row => reviewTargetId(row) === withdrawn.key);
  if (withdrawn && answer && !staleSubject) setWithdrawn(null);
  const data = staleSubject ? null : answer?.data;
  const shown = useMemo(() => data?.rows.slice(0, PREVIEW_LIMIT), [data]);
  const loading = list.status === 'loading' || list.status === 'idle';
  const projectNames = useReviewItemNames(source);
  const itemLabels = useMemo(
    () => shown && source.itemLabels?.(shown, { lang, projectNames }),
    [lang, projectNames, source, shown],
  );
  const rows = useMemo(() => loading ? null : { [REVIEW_STACK]: shown?.map(reviewRowId) ?? [] }, [loading, shown]);
  let read: BoardRead<StartBoardReviewRow>;
  if (!ready) {
    read = { status: 'unavailable', notice: <Empty title={sharedText.loading} /> };
  } else if (loading) {
    read = { status: 'loading' };
  } else if (staleSubject && withdrawn) {
    // Denied or lost detail can race the queue read. Withhold the stale preview and its total until the queue catches up.
    read = { status: 'unavailable', notice: <Empty title={withdrawn.reason === 'denied' ? sharedText.denied : vfText.notFound}
      action={<RetryRead retry={list.retry} />} /> };
  } else if (answer && shown) {
    read = { status: 'answered', rows: shown, total: answer.data.total,
      confirmedEmpty: confirmsEmpty(answer.response, answer.data.total) };
  } else {
    read = { status: 'unavailable', notice: <ReadNotice response={list.response} retry={list.retry} /> };
  }
  const detail = useInPlaceDetail<VfItemSelection>({ rows, enabled: !!ItemView, refresh: list.retry });
  const { control: detailControl } = detail;
  const { send } = useSubject(evaluateSubject(REVIEW_STACK, ready && shown
    ? { kind: 'held', value: shown, gateClosed: false }
    : { kind: loading ? 'proving' : 'lost', gateClosed: !ready }));
  const leaveRef: NonNullable<VfItemViewProps['leaveRef']> = useRef(null);
  const guardedControl = useCallback<InPlaceDetail<VfItemSelection>['control']>((stack, id, target) => {
    const control = detailControl(stack, id, target);
    const open = control.onClick;
    if (!open) return control;
    return { ...control, onClick(event) {
      let authorized = false;
      send(current => {
        authorized = current.some(row => reviewTargetId(row) === reviewTargetId(target));
        if (!authorized) return;
        const leave = leaveRef.current;
        const plain = event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
        if (!leave || !plain) { open(event); return; }
        event.preventDefault();
        const opener = event.currentTarget;
        leave(target, () => { leaveRef.current = null; opener.click(); });
      });
      if (!authorized) event.preventDefault();
    } };
  }, [detailControl, send]);
  const { selected, close, refresh } = detail;
  const onPreviewWithdraw = useCallback<NonNullable<VfItemViewProps['onPreviewWithdraw']>>((target, reason) => {
    setWithdrawn({ key: reviewTargetId(target), reason });
    refresh();
  }, [refresh]);
  // Queue access and detail access are independent. The preview can still identify a replacement attempt.
  const replaced = selected && shown?.some(row =>
    reviewRowId(row) === reviewRowId(selected) && reviewTargetId(row) !== reviewTargetId(selected));
  useLayoutEffect(() => {
    if (replaced) close();
  }, [replaced, close]);
  const columns = useReviewColumns(source, guardedControl, projectNames);
  return <ReviewItemLabelsContext.Provider value={itemLabels}>
    {children(read, columns, detail.activeRowId(REVIEW_STACK))}
    {ItemView && !replaced && <ItemView selection={selected} onClose={close}
      returnFocusRef={detail.returnFocusRef} leaveRef={leaveRef} onPreviewWithdraw={onPreviewWithdraw} />}
  </ReviewItemLabelsContext.Provider>;
}

function Empty({ title, body, action }: { title: Text; body?: Text; action?: ReactNode }) {
  const { tx } = useI18n();
  return <EmptyState title={tx(title)} body={body && tx(body)} action={action} size="sm" density="compact" />;
}

function hasReportedEmptyCause(response: ApiResponse<unknown>) {
  return response.outcome === 'empty' && response.assessments.some(assessment => assessment.state === 'confirmed' && assessment.explainsEmpty);
}

function confirmsEmpty(response: ApiResponse<unknown>, total?: number) {
  return total === 0 || (total === undefined && response.outcome === 'empty');
}

function RetryRead({ retry }: { retry: () => void }) {
  const { tx } = useI18n();
  return <Button type="button" variant="secondary" onClick={retry}>{tx(text.retry)}</Button>;
}

function ReadNotice({ response, retry }: { response: ApiResponse<unknown>; retry: () => void }) {
  if (response.outcome === 'ok') return <Empty title={text.statusError} action={<RetryRead retry={retry} />} />;
  return <OutcomeView response={response} onRetry={retry} compact>{() => null}</OutcomeView>;
}

export function BoardLists({ canRegister, canCatalog, canCreate }: { canRegister: boolean; canCatalog: boolean; canCreate: boolean }) {
  const { tx } = useI18n();
  const { can, resolveLink } = usePlatform();
  const [draft, setDraft] = useState('');
  const [q, setQuery] = useState('');
  const ime = useImeEnterGuard();
  const review = resolveLink(REVIEW_MENU);
  const canDecide = can(ITEM_DECIDE);
  const canReview = canDecide && review.allowed;
  const canUpload = can(ROUND_MANAGE);
  const source = startBoardReviewSource();
  const projectColumns = useProjectColumns(canUpload);
  const projectParams = useMemo(
    () => modelPickerParams({ q, index: 0 }, { projectsOnly: true, pageSize: PREVIEW_LIMIT }),
    [q],
  );
  const query = protectedLifecycleApi.useRead<ModelPage>('models', projectParams, true, 'start-board-projects', PROJECT_ACTIVITY_INVALIDATED_BY);
  const subject = evaluateSubject(query.protection?.key ?? 'start-board-projects', proveRead(query, (data, empty) => {
    if (empty) return { rows: [] as Model[], total: data?.total };
    return Array.isArray(data?.rows) ? data : null;
  }));
  const moreProjects = resolveLink(MODEL_MENU, { page: q ? { q } : undefined, returnTo: true });
  const viewAll = (target: typeof moreProjects, read: BoardRead<unknown>) => target.allowed && <Button asChild size="toolbar" variant="link">
    <PlatformLink href={target.href}>{tx(read.status === 'answered' && read.total === undefined ? text.viewMore : text.viewAll)}</PlatformLink>
  </Button>;
  const response = query.response;
  let projects: BoardRead<ProjectModel>;
  if (subject.value && response && !hasReportedEmptyCause(response)) {
    const { rows, total } = subject.value;
    projects = { status: 'answered', rows: rows.filter(isActiveProject).slice(0, PREVIEW_LIMIT), total,
      confirmedEmpty: confirmsEmpty(response, total) };
  } else if (subject.keepsHeldOutput) {
    projects = { status: 'loading' };
  } else {
    const fallback = subject.gateClosed
      ? <Empty title={sharedText.loading} />
      : <Empty title={text.statusError} action={query.status === 'error' ? <RetryRead retry={query.retry} /> : undefined} />;
    projects = { status: 'unavailable',
      notice: response ? <ReadNotice response={response} retry={query.retry} /> : fallback,
    };
  }

  const registrationBody = canRegister ? text.noProjectsNext : undefined;
  const search = <form role="search" className="flex items-center gap-2"
    onKeyDown={ime.onKeyDown} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd}
    onSubmit={event => { event.preventDefault(); setQuery(draft.trim()); }}>
    <Input type="search" inputSize="toolbar" value={draft} maxLength={MODEL_SEARCH_MAX_LENGTH}
      aria-label={tx(text.boardSearch)} placeholder={tx(text.boardSearch)} onChange={event => setDraft(event.target.value)} />
  </form>;
  const clearSearch = <Button type="button" size="toolbar" variant="secondary" onClick={() => {
    setDraft('');
    setQuery('');
  }}>{tx(text.clearSearch)}</Button>;
  const allRestricted = !canRegister && !canUpload && !canDecide;
  const missing: Text[] = [];
  if (!canRegister) missing.push(text.projectManagement);
  if (canRegister && !canCatalog) missing.push(text.catalogRegistration);
  if (!canUpload) missing.push(text.roundManagement);
  if (!canDecide) missing.push(text.reviewDecision);
  const permissionNotice = allRestricted && moreProjects.allowed ? text.readOnly : missing.length ? text.missingPermissions(missing) : undefined;
  const projectTitle = tx(allRestricted ? text.readableProjects : text.projects);
  const renderLists = (reviews?: BoardRead<StartBoardReviewRow>, reviewColumns: PlatformColumn<StartBoardReviewRow>[] = [], activeRowId?: string | null) => {
    const combined = !q && projects.status === 'answered' && projects.confirmedEmpty
      && reviews?.status === 'answered' && reviews.confirmedEmpty;
    return <div className="grid min-w-0 gap-3">
      {permissionNotice && <Callout tone="blue" size="compact">{tx(permissionNotice)}</Callout>}
      {combined ? <div className="elevation-panel bg-surface-card"><Empty title={text.combinedEmpty} /></div> : <>
        <PreviewTable id="log-start-board:projects" title={projectTitle} read={projects} columns={projectColumns} getRowId={projectRowId} filterKey={subject.key}
          controls={<div className="flex flex-wrap items-center gap-2">{search}{viewAll(moreProjects, projects)}</div>}
          empty={projects.status === 'answered' && projects.total !== undefined && projects.total > 0
            ? <Empty title={text.statusError} action={<RetryRead retry={query.retry} />} />
            : q ? <Empty title={text.noSearchMatch} body={canCreate ? text.noSearchNext : undefined} action={clearSearch} />
              : <Empty title={text.noProjects} body={registrationBody} />} />
        {reviews && <PreviewTable id="log-start-board:review" title={tx(text.reviews)} read={reviews} columns={reviewColumns}
          getRowId={reviewRowId} activeRowId={reviews.status === 'answered' ? activeRowId : null} filterKey={REVIEW_STACK}
          controls={viewAll(review, reviews)} empty={<Empty title={text.noReviews} />} />}
      </>}
    </div>;
  };

  if (!canReview) return renderLists();
  if (!source) return renderLists({ status: 'unavailable', notice: <Empty title={text.statusError} /> });
  return <ReviewRead source={source}>{renderLists}</ReviewRead>;
}
