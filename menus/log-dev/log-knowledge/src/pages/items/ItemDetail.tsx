import { catalogMessages, commonMessages, itemMessages } from '../../messages';
import { SearchX } from 'lucide-react';
import { useRef, useState, type RefObject } from 'react';
import { formatSummaryTime, PlatformLink, useI18n, useMenuQuery, usePlatform, type PageProps } from '@ap/kernel';
import { DetailDrawer, PageKeyWarning, PlatformPage, QueryView, ReturnLink, StateMessage, usePageKeyRules } from '@ap/components';
import { Button } from '@ap/ui';
import { isUuid, ITEM_PUBLISH_PERMISSION, itemDetailEndpoint, type ItemDetail as ItemDetailData, type ItemDetailParams } from '../../endpoints';
import { SubjectChips } from './ItemSubjects';
import { ArchiveAction } from './ArchiveAction';
import { AssessDrawer } from './AssessDrawer';
import { itemWriteDraftKey, ItemWriteDrawer, useItemWriteDraft, type ItemWriteTarget } from './ItemWriteDrawer';
import { OwnerChip, StateBadges, TypeBadge } from './ItemBadges';
import { AssessmentTimeline, EvidenceList, ItemBodyBlocks, LinkList, RevisionList, Section } from './ItemDetailParts';
import { isRevisionParam, itemNoLabel, revisionOf, shortActor } from './itemModel';

const DRAWERS = ['revise', 'assess', 'derive'] as const;
type DrawerKind = (typeof DRAWERS)[number];
const RULES = [
  { key: 'rev', label: itemMessages.revision, valid: isRevisionParam },
  { key: 'drawer', label: itemMessages.drawer, valid: (raw: string) => (DRAWERS as readonly string[]).includes(raw) },
];

function NotFound({ revision }: { revision: number | null }) {
  const { tx } = useI18n();
  const { linkTo } = usePlatform();
  return <StateMessage icon={<SearchX className="size-4" aria-hidden />} title={tx(itemMessages.itemNotFound)}
    body={revision === null ? tx(itemMessages.itemNotReadable) : tx(itemMessages.missingRevision(revision))}
    action={<Button asChild size="sm" variant="secondary"><PlatformLink href={linkTo('log-knowledge-items')}>{tx(itemMessages.backToItems)}</PlatformLink></Button>} />;
}

function Header({ detail, viewing, onAssess, assessDisabled, waitingReason, assessActionRef }: { detail: ItemDetailData; viewing: number; onAssess?: () => void; assessDisabled: boolean; waitingReason?: string; assessActionRef: RefObject<HTMLButtonElement | null> }) {
  const { lang, tx } = useI18n();
  const { item, revision } = detail;
  return <header className="grid gap-2">
    <div className="flex flex-wrap items-center gap-1.5">
      <OwnerChip owner={item.owner} /><TypeBadge code={revision.typeCode} /><StateBadges item={item} />
      {onAssess && <Button ref={assessActionRef} type="button" variant="secondary" size="sm" disabled={assessDisabled} title={waitingReason} onClick={onAssess}>{tx(itemMessages.changeAssessment)}</Button>}
    </div>
    {onAssess && waitingReason && <p role="status" className="text-xs text-text-secondary">{waitingReason}</p>}
    <p className="text-xs text-text-muted">
      <span className="t-mono">{itemNoLabel(item.itemNo)}</span> · r{viewing} · {tx(itemMessages.created)} <span title={item.createdBy}>{shortActor(item.createdBy)}</span> {formatSummaryTime(item.createdAt, lang)} · {tx(itemMessages.updated)} {formatSummaryTime(item.updatedAt, lang)}
      {viewing !== item.latestRevisionNo && <> · r{viewing} {tx(itemMessages.released)} {formatSummaryTime(revision.publishedAt, lang)}</>}
    </p>
  </header>;
}

function Body({ detail, onAssess, assessDisabled, waitingReason, assessActionRef }: { detail: ItemDetailData; onAssess?: () => void; assessDisabled: boolean; waitingReason?: string; assessActionRef: RefObject<HTMLButtonElement | null> }) {
  const { tx } = useI18n();
  const { setPage } = usePlatform();
  const { item, revision } = detail;
  const viewing = revision.revisionNo;
  const old = viewing !== item.latestRevisionNo;
  return <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 *:min-w-0">
    <Header detail={detail} viewing={viewing} onAssess={onAssess} assessDisabled={assessDisabled} waitingReason={waitingReason} assessActionRef={assessActionRef} />
    {item.publicationState === 'archived' && <div role="status" className="rounded-md bg-surface-sunken px-3 py-2 text-sm text-text-secondary">{tx(itemMessages.archivedItem)}</div>}
    {old && <div role="status" className="flex flex-wrap items-center gap-3 rounded-md bg-accent-warn-soft px-3 py-2 text-sm text-text-warning-label">
      {tx(itemMessages.viewingOlder(viewing))}
      <Button type="button" variant="link" size="sm" onClick={() => setPage({ rev: null })}>{tx(itemMessages.viewLatest)}</Button>
    </div>}
    <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)] items-start gap-4">
      <ItemBodyBlocks revision={revision} />
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3">
        <SubjectChips subjects={detail.subjects} />
        <Section title={tx(itemMessages.evidence)} count={revision.evidence.length}><EvidenceList evidence={revision.evidence} /></Section>
        <Section title={tx(itemMessages.linkedItems)} count={detail.links.length}><LinkList links={detail.links} /></Section>
        <Section title={tx(itemMessages.revision)} count={detail.revisions.length}>
          <RevisionList revisions={detail.revisions} latest={item.latestRevisionNo} viewing={viewing}
            onSelect={n => setPage({ rev: n === item.latestRevisionNo ? null : String(n) })} />
        </Section>
      </div>
    </div>
    <Section title={tx(itemMessages.assessmentHistory)} count={detail.assessments.length}><AssessmentTimeline assessments={detail.assessments} /></Section>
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
  const { tx } = useI18n();
  const { setPage } = usePlatform();
  // The derive form is pinned to the revision it was opened on (#1365): a later response for another `rev` must not rebuild it or change its source.
  const [pinnedSource, setPinnedSource] = useState<ItemDetailData | undefined>(detail);
  if (detail && !pinnedSource) setPinnedSource(detail);
  const [pinnedRevisionNo] = useState(revisionNo);

  const shownIsLatest = detail ? detail.revision.revisionNo === detail.item.latestRevisionNo : false;
  const latestQuery = useMenuQuery(itemDetailEndpoint, { itemId } satisfies ItemDetailParams, kind === 'revise' && !!detail && !shownIsLatest);
  const fresh = latestQuery.response?.outcome === 'ok' ? latestQuery.response.data : null;
  // A failed re-read after a conflict keeps the form (and its draft) on the last good latest instead of unmounting it.
  // One source per render (the shown detail when it is the latest, else the re-read), so the two can never alternate in an update loop.
  const source = detail ? (shownIsLatest ? detail : fresh) : null;
  const [kept, setKept] = useState(source);
  const [retain, setRetain] = useState(false);
  if (source && source !== kept) setKept(source);
  const latest = shownIsLatest ? detail! : fresh ?? (retain ? kept : null);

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
      tabs={[{ id: 'form', label: tx(itemMessages.content), content: latestQuery.response === null || latestQuery.response === undefined
        ? <p role="status" className="text-sm text-text-muted">{tx(itemMessages.loadingLatestRevision)}</p>
        : <div className="grid gap-3"><p role="alert" className="text-sm text-text-danger-label">{tx(itemMessages.latestRevisionFailed)}</p>
          <div className="flex gap-2"><Button type="button" size="sm" variant="secondary" onClick={() => latestQuery.refetch()}>{tx(commonMessages.retry)}</Button><Button type="button" size="sm" variant="ghost" onClick={close}>{tx(commonMessages.close)}</Button></div></div> }]} />;
  }
  if (!target) return null;
  return <ItemWriteDrawer target={target} draftState={draftState} onClose={close} />;
}

/**
 * 기술 Item 상세 (#1197 s2, owner-confirmed variant A), read-only: the four body blocks (opinion set apart from fact) on the left,
 * evidence, links and revisions on the right, the assessment history below. `rev` re-reads an older revision; `null` data is not-found.
 */
export default function ItemDetail({ params }: PageProps) {
  const { adapter, revision, user } = usePlatform();
  // These are the public inputs of the Kernel query generation. Remount every retained value and draft together.
  const [identity, setIdentity] = useState({ adapter, revision, userId: user?.id, epoch: 0 });
  const changed = identity.adapter !== adapter || identity.revision !== revision || identity.userId !== user?.id;
  const epoch = identity.epoch + Number(changed);
  if (changed) setIdentity({ adapter, revision, userId: user?.id, epoch });
  // Keyed by generation and Item, not by `rev`: the Kernel's kept previous result (#1365, ADR-0114) is for revision picks only; another Item
  // or another identity generation always starts fresh.
  return <ItemDetailScreen key={`${epoch}:${params.itemId}`} params={params} />;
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
  const live = query.response?.outcome === 'ok' ? query.response.data : undefined;
  const hasPublishRight = can(ITEM_PUBLISH_PERMISSION);
  const drawerParam = pageParam('drawer');
  const drawer = hasPublishRight && drawerParam !== null && (DRAWERS as readonly string[]).includes(drawerParam) ? (drawerParam as DrawerKind) : null;
  // While another revision is loading the shown one is the previous pick (#1365): no write may start from it, an open form keeps the revision it was opened on.
  const previous = query.showingPrevious === true;
  const [owner, setOwner] = useState<{ drawer: DrawerKind | null; revisionNo: number | null }>({ drawer, revisionNo });
  const [kept, setKept] = useState<{ drawer: DrawerKind; revisionNo: number | null; detail: ItemDetailData } | null>(null);
  const [retain, setRetain] = useState(false);
  const targetChanged = owner.drawer !== drawer || owner.revisionNo !== revisionNo;
  const canCapture = (drawer === 'assess' || drawer === 'revise') && !!live && !previous && !keys.invalid;
  if (targetChanged) {
    setOwner({ drawer, revisionNo });
    if (retain) setRetain(false);
    if (canCapture) setKept({ drawer, revisionNo, detail: live });
    else if (kept !== null) setKept(null);
  } else if (canCapture && (kept?.drawer !== drawer || kept.revisionNo !== revisionNo || kept.detail !== live)) {
    setKept({ drawer, revisionNo, detail: live });
  }
  // Assess retains for its whole lifetime; revise retains after reload. Both stay within their own drawer, exact read target and Item.
  const keepEditor = !keys.invalid
    && (drawer === 'assess' || (drawer === 'revise' && retain))
    && kept !== null && kept.drawer === drawer && kept.revisionNo === revisionNo && kept.detail.item.id === itemId
    && (!query.response || ['error', 'timeout', 'too_large'].includes(query.response.outcome));
  const drawerDetail = (drawer === 'assess' && previous ? undefined : live) ?? (keepEditor ? kept.detail : undefined);
  // Only holders of the publish right see write controls; page header and actions come from the live result only.
  const canWrite = hasPublishRight && !!live;
  const waitingReason = previous ? tx(itemMessages.waitForRevision) : undefined;
  const archived = live?.item.publicationState === 'archived';
  const assessActionRef = useRef<HTMLButtonElement>(null);
  // Revise/derive own a session draft (#2108): the owner mounts while the detail read is pending (the form stays withheld until it succeeds),
  // never for a missing or forbidden Item or an archived revise.
  const terminalMissing = query.response?.outcome === 'forbidden' || (query.response?.outcome === 'ok' && query.response.data === null);
  const writeDrawer = (drawer === 'revise' || drawer === 'derive') && known && !keys.invalid && !terminalMissing && !(drawer === 'revise' && archived) ? drawer : null;
  const secondary = <>
    <ReturnLink />
    {canWrite && <Button type="button" variant="ghost" size="sm" className="w-full justify-start" disabled={previous} title={waitingReason} onClick={() => setPage({ drawer: 'derive' })}>{tx(itemMessages.deriveItem)}</Button>}
    {canWrite && live && <ArchiveAction item={live.item} onChanged={query.refetch} disabledReason={waitingReason} />}
  </>;
  return <PlatformPage title={live?.revision.title ?? tx(itemMessages.technicalItem)} crumbs={[{ label: <span className="t-mono">{live ? itemNoLabel(live.item.itemNo) : '…'}</span> }]}
    primaryAction={canWrite && !archived ? <Button type="button" disabled={previous} title={waitingReason} onClick={() => setPage({ drawer: 'revise' })}>{tx(catalogMessages.edit)}</Button> : undefined}
    secondaryActions={secondary}>
    {!canWrite && live && <p role="status" className="text-sm text-text-secondary">{tx(itemMessages.editPermission)}</p>}
    {writeDrawer && <WriteDrawerOwner key={writeDrawer} kind={writeDrawer} itemId={itemId} revisionNo={revisionNo} detail={drawerDetail} onReload={() => { setRetain(true); query.refetch(); }} />}
    {drawer === 'assess' && drawerDetail && drawerDetail.item.publicationState !== 'archived' && <AssessDrawer key={`assess:${revisionNo}`} detail={drawerDetail} reloadQuery={query} onReload={() => { setRetain(true); query.refetch(); }} onClose={() => setPage({ drawer: null })} returnFocusRef={assessActionRef} />}
    {keys.invalid ? <PageKeyWarning sentences={keys.sentences} onRecover={keys.recover} />
      : !known ? <NotFound revision={null} />
      : <QueryView widgetName={tx(itemMessages.itemDetail)} query={query}>{data => data ? <Body detail={data} onAssess={canWrite && !archived ? () => setPage({ drawer: 'assess' }) : undefined} assessDisabled={previous} waitingReason={waitingReason} assessActionRef={assessActionRef} /> : <NotFound revision={revisionNo} />}</QueryView>}
  </PlatformPage>;
}
