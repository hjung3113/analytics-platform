import { catalogMessages, commonMessages, fileMessages, itemMessages } from '../../messages';
import { SearchX } from 'lucide-react';
import { useEffect, useLayoutEffect, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { isLostRead, type ApiResponse } from '@ap/contracts';
import { formatSummaryTime, PeopleNamesScope, PlatformLink, useI18n, useMenuAction, useMenuFetch, useMenuQuery, usePlatform, useQueryContext, useUnsavedGuard, type PageProps } from '@ap/kernel';
import { ActorName, DetailDrawer, DetailRegions, FileAttachmentRegion, OutcomeView, PageKeyWarning, PlatformPage, QueryView, ReturnLink, StateMessage, useFileAttachments, usePageKeyRules, type FileCitationDraft } from '@ap/components';
import { Button, Callout, useFocusHome } from '@ap/ui';
import { isUuid, ITEM_PUBLISH_PERMISSION, itemAttachFiles, itemAttachmentPreviewEndpoint, itemComment, itemDeleteFile, itemDetailEndpoint, type ItemDetail as ItemDetailData, type ItemDetailParams } from '../../endpoints';
import { ArchiveAction } from './ArchiveAction';
import { useAssessChoices, type AssessChoices } from './AssessFields';
import { itemWriteDraftKey, ItemWriteDrawer, useItemWriteDraft, type ItemWriteTarget } from './ItemWriteDrawer';
import { EvidenceList, ItemBodyBlocks, LinkList, RevisionList, Section } from './ItemDetailParts';
import { ItemActivity, useItemComments, type ItemActivityAttachments, type ItemActivityFiles } from './ItemActivity';
import { ItemProperties, type PropertiesWrite } from './ItemProperties';
import { SubjectChips } from './ItemSubjects';
import { isRevisionParam, itemNoLabel, revisionOf } from './itemModel';
import { pageHeading, useFocusKeeper } from '../useFocusKeeper';

/** `assess` is the former assessment drawer's linkable value (#3808): it opens the 검증 상태 control and leaves the address. */
const DRAWERS = ['revise', 'assess', 'derive'] as const;
/** Detail read outcomes after which the last good detail of the same target stays on screen (#2109). */
const FAILED_READS: readonly string[] = ['error', 'timeout'];
const RULES = [
  { key: 'rev', label: itemMessages.revision, valid: isRevisionParam },
  { key: 'drawer', label: commonMessages.drawer, valid: (raw: string) => (DRAWERS as readonly string[]).includes(raw) },
];

function NotFound({ revision }: { revision: number | null }) {
  const { tx } = useI18n();
  const { linkTo } = usePlatform();
  return <StateMessage icon={<SearchX className="size-4" aria-hidden />} title={tx(itemMessages.itemNotFound)}
    body={revision === null ? tx(itemMessages.itemNotReadable) : tx(itemMessages.missingRevision(revision))}
    action={<Button asChild size="sm" variant="secondary"><PlatformLink href={linkTo('log-knowledge-items')}>{tx(itemMessages.backToItems)}</PlatformLink></Button>} />;
}

function Header({ detail, viewing }: { detail: ItemDetailData; viewing: number }) {
  const { lang, t, tx } = useI18n();
  const { item, revision } = detail;
  return <header className="grid gap-2">
    <p className="text-xs text-text-muted">
      <span className="t-mono">{itemNoLabel(item.itemNo)}</span> · r{viewing} · {tx(itemMessages.created)} <ActorName id={item.createdBy} /> {formatSummaryTime(item.createdAt, lang)} · {t('updated')} {formatSummaryTime(item.updatedAt, lang)}
      {viewing !== item.latestRevisionNo && <> · r{viewing} {tx(itemMessages.released)} {formatSummaryTime(revision.publishedAt, lang)}</>}
    </p>
  </header>;
}

/**
 * The body region: the viewed Revision's blocks, its evidence, then the Item's lists (files, subjects, links, Revisions; picking one sets `?rev=`).
 * The single values (owner, type, the state axes) live in the properties column.
 */
function Body({ detail, attachments, preview }: { detail: ItemDetailData; attachments: React.ReactNode; preview: ReturnType<typeof useFileAttachments> }) {
  const { tx } = useI18n();
  const { setPage } = usePlatform();
  const { item, revision } = detail;
  const viewing = revision.revisionNo;
  const old = viewing !== item.latestRevisionNo;
  // The attachment section leaves with its last file for a person who cannot attach (#5063).
  const home = useFocusHome<HTMLDivElement>();
  return <div data-testid="knowledge-item-body" className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 outline-hidden *:min-w-0" {...home}>
    <Header detail={detail} viewing={viewing} />
    {item.publicationState === 'archived' && <div role="status" className="rounded-md bg-surface-sunken px-3 py-2 text-sm text-text-secondary">{tx(itemMessages.archivedItem)}</div>}
    {old && <div role="status" className="flex flex-wrap items-center gap-3 rounded-md bg-accent-warn-soft px-3 py-2 text-sm text-text-warning-label">
      {tx(itemMessages.viewingOlder(viewing))}
      <Button type="button" variant="link" size="sm" onClick={() => setPage({ rev: null })}>{tx(itemMessages.viewLatest)}</Button>
    </div>}
    <ItemBodyBlocks revision={revision} />
    <Section title={tx(commonMessages.evidence)} count={revision.evidence.length}><EvidenceList evidence={revision.evidence} onOpen={preview.openReference} /></Section>
    {attachments}
    <Section title={tx(itemMessages.target)} count={detail.subjects.length}><SubjectChips subjects={detail.subjects} /></Section>
    <Section title={tx(itemMessages.linkedItems)} count={detail.links.length}><LinkList links={detail.links} /></Section>
    <Section title={tx(itemMessages.revision)} count={detail.revisions.length}>
      <RevisionList revisions={detail.revisions} latest={item.latestRevisionNo} viewing={viewing}
        onSelect={n => setPage({ rev: n === item.latestRevisionNo ? null : String(n) })} />
    </Section>
  </div>;
}

/**
 * The drawer behind `drawer=revise|derive`. Owns the session draft while the current-generation detail and latest reads are pending
 * (with `ready: false` so the form stays withheld until access succeeds) and discards explicitly when closed via the placeholder or form.
 */
function WriteDrawerOwner({
  kind, itemId, revisionNo, detail, onReload,
}: {
  kind: 'revise' | 'derive';
  itemId: string;
  revisionNo: number | null;
  detail: ItemDetailData | undefined;
  onReload: () => void;
}) {
  const { t, tx } = useI18n();
  const { setPage } = usePlatform();
  // The derive form is pinned to the revision it was opened on (#1365): a later response for another `rev` must not rebuild it or change its source.
  const [pinnedSource, setPinnedSource] = useState<ItemDetailData | undefined>(detail);
  if (detail && !pinnedSource) setPinnedSource(detail);
  const [pinnedRevisionNo] = useState(revisionNo);

  const shownLatest = detail && detail.revision.revisionNo === detail.item.latestRevisionNo ? detail : null;
  const latestQuery = useMenuQuery(itemDetailEndpoint, { itemId } satisfies ItemDetailParams, kind === 'revise' && !!detail && !shownLatest);
  const latestAnswer = latestQuery.response;
  const fresh = latestAnswer?.outcome === 'ok' ? latestAnswer.data : null;
  const canRetainLatest = !latestAnswer || (FAILED_READS.includes(latestAnswer.outcome) && !isLostRead(latestAnswer));
  // A failed re-read after a conflict keeps the form (and its draft) on the last good latest instead of unmounting it.
  // One source per render (the shown detail when it is the latest, else the re-read), so the two can never alternate in an update loop.
  const source = detail ? shownLatest ?? fresh : null;
  const [kept, setKept] = useState(source);
  const [retain, setRetain] = useState(false);
  if (source && source !== kept) setKept(source);
  else if (!source && !canRetainLatest && kept) setKept(null);
  const latest = shownLatest ?? fresh ?? (retain && canRetainLatest ? kept : null);

  const archived = detail?.item.publicationState === 'archived';
  const target: ItemWriteTarget | null = !detail
    ? null
    : kind === 'derive'
      ? { mode: 'derive', detail: pinnedSource ?? detail, viewedRevisionNo: pinnedRevisionNo }
      : archived || !latest
        ? null
        : { mode: 'revise', detail: latest, viewedRevisionNo: revisionNo, onReload: () => { setRetain(true); onReload(); latestQuery.refetch(); } };

  const draftState = useItemWriteDraft(itemWriteDraftKey(kind, itemId, pinnedRevisionNo), target);
  const [, , { discard }] = draftState;
  const close = () => { discard(); setPage({ drawer: null }); };

  if (!detail) return null;
  if (kind === 'revise' && archived) return null;
  if (kind === 'revise' && !latest) {
    return <DetailDrawer id={itemNoLabel(detail.item.itemNo)} title={tx(itemMessages.editItem)} copyPage={null} onClose={close}
      tabs={[{ id: 'form', label: tx(commonMessages.content), content: !latestAnswer
        ? <p role="status" className="text-sm text-text-muted">{tx(itemMessages.loadingLatestRevision)}</p>
        : <div className="grid gap-3"><OutcomeView response={latestAnswer.outcome === 'ok' ? { ...latestAnswer, outcome: 'empty' } : latestAnswer} onRetry={latestQuery.refetch} compact emptyText={tx(itemMessages.noLatestRevision)}>{() => null}</OutcomeView>
          <div className="flex gap-2"><Button type="button" size="sm" variant="ghost" onClick={close}>{t('close')}</Button></div></div> }]} />;
  }
  if (!target) return null;
  return <ItemWriteDrawer target={target} draftState={draftState} onClose={close} />;
}

/**
 * 기술 Item 상세 (#1197 s2, #3808 owner-confirmed variant A) on the SDK detail regions: the viewed Revision's blocks, evidence and the Item's
 * lists as the body, the single-value properties (the state rows hold the publisher's controls) beside it, one activity stream below. `rev` re-reads an older revision; `null` data is not-found.
 */
export default function ItemDetail({ params }: PageProps) {
  const { adapter, revision, session } = usePlatform();
  // These are the public inputs of the Kernel query generation. Remount every retained value and draft together.
  const [identity, setIdentity] = useState({ adapter, revision, session, epoch: 0 });
  const changed = identity.adapter !== adapter || identity.revision !== revision || identity.session !== session;
  const epoch = identity.epoch + Number(changed);
  if (changed) setIdentity({ adapter, revision, session, epoch });
  // Keyed by generation and Item, not by `rev`: the Kernel's kept previous result (#1365, ADR-0114) is for revision picks only; another Item
  // or another identity generation always starts fresh.
  // One people lookup for the screen (header creator, revision publishers, file uploaders, activity actors: comments, assessments,
  // revision publishes, files): one person reads the same everywhere.
  return <PeopleNamesScope><ItemDetailScreen key={`${epoch}:${params.itemId}`} params={params} /></PeopleNamesScope>;
}

type ItemDetailRegionsProps = {
  detail: ItemDetailData; write: PropertiesWrite | null;
  canAttach: boolean; canDelete: boolean; canComment: boolean; waitingReason: string | undefined; refetch: () => void; input: ItemInput;
};

/** What the person typed on the Item and has not sent: the comment with its cited rows, and the open choice of a state change with its rationale. */
type ItemInput = {
  comments: ReturnType<typeof useItemComments>; choices: AssessChoices;
  draft: FileCitationDraft | null; updateDraft: Dispatch<SetStateAction<FileCitationDraft | null>>;
};

/** Owns the unsent input above the Item's answer, so an answer that is lost takes its own values and not the person's. `ready`: the Item can be read. */
function ItemInputOwner({ itemId, ready, children }: { itemId: string; ready: boolean; children: (input: ItemInput) => ReactNode }) {
  const [draft, updateDraft] = useState<FileCitationDraft | null>(null);
  const comments = useItemComments(itemId, () => updateDraft(null));
  const choices = useAssessChoices(itemId, ready);
  // The comment lives as long as this Item's screen, so leaving the pathname (or the tab, or the side screen) loses it; another Revision or
  // a drawer of the Item keeps it. An open state choice asks through its own guard, and the Kernel puts both into one question.
  useUnsavedGuard(comments.unsent || (draft?.citations.length ?? 0) > 0);
  return children({ comments, choices, draft, updateDraft });
}

/** Activity keeps its own lifetime while borrowing the current attachment owner's citation and preview bindings. */
function createActivityAttachments(): ItemActivityAttachments & { publish: (files: ItemActivityFiles) => void } {
  let view: ItemActivityFiles | null = null;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => view,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    publish(files) {
      view = files;
      for (const listener of listeners) listener();
    },
  };
}

function ItemDetailRegions({ write, input, ...props }: ItemDetailRegionsProps) {
  const { detail } = props;
  const { scopeId } = useQueryContext();
  const { comments, draft, updateDraft } = input;
  const [attachments] = useState(createActivityAttachments);
  return <DetailRegions regions={{
    body: <ItemAttachmentOwner key={scopeId ?? undefined} {...props} draft={draft} updateDraft={updateDraft}
      commentLocked={comments.locked} publish={attachments.publish} />,
    properties: <ItemProperties detail={detail} write={write} choices={input.choices} />,
    activity: <ItemActivity item={detail.item} hasFiles={detail.files.length > 0} attachments={attachments} comments={comments} />,
  }} />;
}

function ItemAttachmentOwner({
  detail, canAttach, canDelete, canComment, waitingReason, refetch, draft, updateDraft, commentLocked, publish,
}: Omit<ItemDetailRegionsProps, 'write' | 'input'> & {
  draft: FileCitationDraft | null;
  updateDraft: Dispatch<SetStateAction<FileCitationDraft | null>>;
  commentLocked: boolean;
  publish: (files: ItemActivityFiles) => void;
}) {
  const { lang } = useI18n();
  const itemId = detail.item.id;
  const attach = useMenuAction(itemAttachFiles);
  const remove = useMenuAction(itemDeleteFile);
  const { fetch } = useMenuFetch(itemAttachmentPreviewEndpoint);
  const files = useFileAttachments({
    files: detail.files, canCite: canComment && !commentLocked, draft, updateDraft,
    archivedAttachmentIds: new Set(detail.archivedAttachmentIds),
    linkFile: id => attach.run({ id: itemId, attachmentIds: [id] }), linkPending: attach.pending, onLinked: refetch,
    fetchPreview: (request, signal) => fetch({ ...request, itemId }, signal),
  });
  const { composer, openFile, readChip, references, submitBlockedReason } = files;
  useLayoutEffect(() => {
    publish({ composer, openFile, readChip, references, submitBlockedReason });
  }, [composer, openFile, publish, readChip, references, submitBlockedReason]);
  return <>
    <Body detail={detail} preview={files} attachments={<FileAttachmentRegion generation={itemId} files={detail.files}
      appearance="card" canAttach={canAttach} canDelete={canDelete} onPreview={files.openFile} link={files.link}
      linkFailed={fileMessages.linkFailed} deleteHint={fileMessages.removeHint} disabledReason={waitingReason}
      deletePending={remove.pending} deleteFile={(attachmentId, reason) => remove.run({ id: itemId, attachmentId, reason })}
      renderMetadata={file => <>{formatSummaryTime(file.uploadedAt, lang)} · <ActorName id={file.uploadedBy} /></>} />} />
    {files.dialog}
  </>;
}

function ItemDetailScreen({ params }: PageProps) {
  const { pageParam, setPage, can } = usePlatform();
  const { tx } = useI18n();
  const keys = usePageKeyRules(RULES);
  const itemId = params.itemId ?? '';
  const revisionNo = revisionOf(pageParam('rev'));
  const known = isUuid(itemId);
  // keepPrevious ON (#1365, ADR-0114): `rev` re-reads the same Item, so the shown revision stays (refreshing) until the picked one arrives; the banner and revision list follow when it does.
  const query = useMenuQuery(itemDetailEndpoint, { itemId, ...(revisionNo === null ? {} : { revisionNo }) } satisfies ItemDetailParams, known && !keys.invalid, { keepPrevious: true });
  const live = query.response?.outcome === 'ok' ? query.response.data ?? undefined : undefined;
  const hasPublishRight = can(ITEM_PUBLISH_PERMISSION);
  const drawerParam = pageParam('drawer');
  const assessLink = drawerParam === 'assess' && !keys.invalid;
  const writeKind = hasPublishRight && (drawerParam === 'revise' || drawerParam === 'derive') ? drawerParam : null;
  // While another revision is loading the shown one is the previous pick (#1365): no write may start from it, an open form keeps the revision it was opened on.
  const previous = query.showingPrevious === true;
  // The last good detail of this exact read target (#2109): after a failed re-read it stays on screen, marked as failed, so the typed
  // rationale of an open state control survives; the revise drawer takes it only after its own reload.
  const [lastGood, setLastGood] = useState<{ revisionNo: number | null; response: ApiResponse<ItemDetailData | null>; detail: ItemDetailData } | null>(null);
  const refused = isLostRead(query.response);
  if (live && query.response && !previous && !keys.invalid && (lastGood?.detail !== live || lastGood.revisionNo !== revisionNo)) setLastGood({ revisionNo, response: query.response, detail: live });
  else if (refused && lastGood) setLastGood(null);
  const failedAnswer = query.response !== null && !refused && FAILED_READS.includes(query.response.outcome) ? query.response : null;
  const kept = !live && (query.response === null || failedAnswer) && lastGood?.revisionNo === revisionNo && lastGood.detail.item.id === itemId ? lastGood : null;
  const keptShown = failedAnswer ? kept : null;
  const view = keptShown ? { ...query, status: 'done' as const, response: keptShown.response } : query;
  const shown = live ?? keptShown?.detail;
  const [retain, setRetain] = useState(false);
  const [owner, setOwner] = useState({ drawer: writeKind, revisionNo });
  if (owner.drawer !== writeKind || owner.revisionNo !== revisionNo) {
    setOwner({ drawer: writeKind, revisionNo });
    if (retain) setRetain(false);
  }
  const drawerDetail = live ?? (writeKind === 'revise' && retain ? kept?.detail : undefined);
  // Only holders of the publish right see write controls; page header and actions come from the live result only.
  const canWrite = hasPublishRight && !!live;
  const waitingReason = previous ? tx(itemMessages.waitForRevision) : undefined;
  const archived = live?.item.publicationState === 'archived';
  // Revise/derive own a session draft (#2108): the owner mounts while the detail read is pending (the form stays withheld until it succeeds),
  // never for a missing or forbidden Item or an archived revise.
  const terminalMissing = refused || (query.response?.outcome === 'ok' && query.response.data === null);
  const writeDrawer = writeKind && known && !keys.invalid && !terminalMissing && !(writeKind === 'revise' && archived) ? writeKind : null;
  // The answered read decides what `drawer=assess` opens (the control mounts in the same commit, before this effect); then the key goes.
  const answered = query.response !== null;
  useEffect(() => {
    if (assessLink && answered) setPage({ drawer: null }, { replace: true });
  }, [assessLink, answered, setPage]);
  const write: PropertiesWrite | null = hasPublishRight && shown && shown.item.publicationState !== 'archived' ? {
    waitingReason,
    // Not confirmed current: being read again (after a conflict), or only kept after a failed re-read.
    reloading: query.status !== 'done' || !live,
    onConflict: query.refetch,
    openVerification: assessLink,
  } : null;
  // Focus that was in the Item, or on Retry above it, goes to the state's own control or the heading once that part is gone.
  const outcomeControl = (area: HTMLElement) => area.querySelector<HTMLElement>('[data-outcome-retry]') ?? pageHeading(area);
  const reading = query.status !== 'done';
  const keepNoticeFocus = useFocusKeeper(reading, outcomeControl), keepItemFocus = useFocusKeeper(reading, area => shown ? null : outcomeControl(area));
  const secondary = <>
    <ReturnLink />
    {canWrite && <Button type="button" variant="ghost" size="sm" className="w-full justify-start" disabled={previous} title={waitingReason} onClick={() => setPage({ drawer: 'derive' })}>{tx(itemMessages.deriveItem)}</Button>}
    {canWrite && live && <ArchiveAction item={live.item} onChanged={query.refetch} disabledReason={waitingReason} />}
  </>;
  return <PlatformPage title={live?.revision.title ?? tx(itemMessages.technicalItem)} crumbs={[{ label: <span className="t-mono">{live ? itemNoLabel(live.item.itemNo) : '…'}</span> }]}
    primaryAction={canWrite && !archived ? <Button type="button" size="sm" disabled={previous} title={waitingReason} onClick={() => setPage({ drawer: 'revise' })}>{tx(catalogMessages.edit)}</Button> : undefined}
    secondaryActions={secondary}>
    {!canWrite && live && <p role="status" className="text-sm text-text-secondary">{tx(itemMessages.editPermission)}</p>}
    {writeDrawer && <WriteDrawerOwner key={writeDrawer} kind={writeDrawer} itemId={itemId} revisionNo={revisionNo} detail={drawerDetail} onReload={() => { setRetain(true); query.refetch(); }} />}
    <div {...keepNoticeFocus} className="contents">{keptShown && failedAnswer && <OutcomeView compact response={failedAnswer} onRetry={query.refetch}>{() => null}</OutcomeView>}</div>
    <ItemInputOwner itemId={itemId} ready={!!shown}>{input => <div {...keepItemFocus} className="contents">{keys.invalid ? <PageKeyWarning sentences={keys.sentences} onRecover={keys.recover} />
      : !known ? <NotFound revision={null} />
      : <QueryView widgetName={tx(itemMessages.itemDetail)} query={view}>{data => data
        ? <ItemDetailRegions detail={data} write={write} input={input} canAttach={canWrite && !archived}
          canDelete={!!live && !archived && !previous && can(itemDeleteFile.permission)}
          canComment={data.item.publicationState !== 'archived' && can(itemComment.permission)}
          waitingReason={waitingReason ?? (data.revision.revisionNo !== data.item.latestRevisionNo ? tx(fileMessages.latestRevision) : undefined)}
          refetch={query.refetch} />
        : <NotFound revision={revisionNo} />}</QueryView>}</div>}</ItemInputOwner>
  </PlatformPage>;
}
