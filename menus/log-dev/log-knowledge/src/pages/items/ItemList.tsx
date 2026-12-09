import { commonMessages, itemBadgeMessages, itemMessages, modelsMessages } from '../../messages';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ExternalLink, Plus } from 'lucide-react';
import { type ApiResponse, type ColumnFilterSpec, type PageResult, type TableQuery, type Text, isAnswered } from '@ap/contracts';
import { useI18n, PlatformLink, useMenuFetch, usePlatform, type Lang } from '@ap/kernel';
import { ManagementLayout, PageKeyWarning, PlatformDataTable, PlatformPage, RowAction, TableUrlWarning, useTableUrlState, type PlatformColumn, type TableFilterField } from '@ap/components';
import { Button, Callout, SearchInput } from '@ap/ui';
import { isUuid, ITEM_PUBLISH_PERMISSION, ITEM_SORT_IDS, itemFilterSpecs, itemsEndpoint, modelsEndpoint, type CatalogPageParams, type ItemRow, type ModelRow } from '../../endpoints';
import { OwnerChip, StateBadge, TypeBadge } from './ItemBadges';
import { ItemWriteDrawer } from './ItemWriteDrawer';
import { chosenOwnerModelIds, defaultFilterParams, instantText, isRowMuted, itemNoLabel, ownerKindText, ownerText, stateLabel, itemTypeText } from './itemModel';

const FIELD_NAME = { ownerKind: itemMessages.owner, ownerModelId: commonMessages.model, typeCode: itemMessages.type, verificationState: itemMessages.filterVerification, processingState: itemMessages.filterProcessing, publicationState: itemMessages.filterPublication } as const;
/** Filter row order: 소유, 유형, 검증 상태, 처리 상태, 발행 상태. A field that is also a column (유형, 검증, 처리) rides on its column; the shared id space allows no second declaration. */
const FIELD_PINNED = { ownerKind: 1, publicationState: 5 } as const;
const FIELD_OPTIONS: Record<string, Record<string, Text>> = {
  ownerKind: { model: commonMessages.model, software: commonMessages.swVersion },
  typeCode: itemBadgeMessages.type,
  verificationState: itemBadgeMessages.verification,
  processingState: itemBadgeMessages.processing,
  publicationState: itemBadgeMessages.publication,
};
const COLUMN_SIZE = { ko: { type: 92, verification: 130, processing: 130 }, en: { type: 126, verification: 180, processing: 216 } } as const;

function filterSpecs(lang: Lang = 'ko'): Record<string, ColumnFilterSpec> {
  return Object.fromEntries(Object.entries(FIELD_OPTIONS).map(([id, labels]) => {
    const spec = itemFilterSpecs[id]!;
    return [id, spec.kind === 'enum'
      ? { ...spec, options: spec.options.map(option => ({ ...option, label: labels[option.value]?.[lang] ?? option.label })) }
      : spec];
  }));
}

/** Names of the models the address filters on (`ownerModelId`), read by id in one catalog read; the id itself reads until the name arrives. */
function useModelNames(ids: readonly string[]): ReadonlyMap<string, string> {
  const { fetch } = useMenuFetch(modelsEndpoint) as unknown as ReturnType<typeof useMenuFetch<CatalogPageParams, PageResult<ModelRow>>>;
  const fetchRef = useRef(fetch);
  useEffect(() => { fetchRef.current = fetch; });
  const key = ids.join(',');
  const [names, setNames] = useState<ReadonlyMap<string, string>>(() => new Map());
  useEffect(() => {
    if (key === '') return;
    const controller = new AbortController();
    void fetchRef.current({ q: null, page: 0, pageSize: 200, sorting: [{ id: 'name', desc: false }], filters: [{ id: 'id', op: 'in', value: key.split(',') }] }, controller.signal).then(res => {
      if (controller.signal.aborted || !isAnswered(res.outcome) || !res.data) return;
      setNames(new Map(res.data.rows.map(r => [r.id, r.name || r.code] as const)));
    }).catch(() => undefined);
    return () => controller.abort();
  }, [key]);
  return names;
}

type OwnerPreset = { state: 'none' } | { state: 'pending' } | { state: 'ok'; id: string } | { state: 'refused' } | { state: 'failed'; retry: () => void };
/**
 * The `owner` address value is accepted as the create form's owner only after it resolves to an active model (the picker offers active
 * ones only). A malformed, unknown or inactive id gives `refused`; failed reads remain unknown and can be retried.
 */
function useOwnerPreset(raw: string | null): OwnerPreset {
  const { fetch } = useMenuFetch(modelsEndpoint) as unknown as ReturnType<typeof useMenuFetch<CatalogPageParams, PageResult<ModelRow>>>;
  const fetchRef = useRef(fetch);
  useEffect(() => { fetchRef.current = fetch; });
  const [attempt, setAttempt] = useState(0);
  const [done, setDone] = useState<{ raw: string; attempt: number; state: 'ok' | 'refused' | 'failed' } | null>(null);
  useEffect(() => {
    if (raw === null || !isUuid(raw)) return;
    const controller = new AbortController();
    void fetchRef.current({ q: null, page: 0, pageSize: 1, sorting: [{ id: 'createdAt', desc: false }], filters: [{ id: 'id', op: 'in', value: [raw] }] }, controller.signal).then(res => {
      if (controller.signal.aborted) return;
      const row = (isAnswered(res.outcome)) ? res.data?.rows.find(r => r.id === raw) : undefined;
      setDone({ raw, attempt, state: !isAnswered(res.outcome) || !res.data ? 'failed' : row?.active ? 'ok' : 'refused' });
    }).catch(() => { if (!controller.signal.aborted) setDone({ raw, attempt, state: 'failed' }); });
    return () => controller.abort();
  }, [raw, attempt]);
  if (raw === null) return { state: 'none' };
  if (!isUuid(raw)) return { state: 'refused' };
  if (done?.raw !== raw || done.attempt !== attempt) return { state: 'pending' };
  if (done.state === 'failed') return { state: 'failed', retry: () => setAttempt(n => n + 1) };
  return done.state === 'ok' ? { state: 'ok', id: raw } : { state: 'refused' };
}

function ItemTable({ q }: { q: string }) {
  const { lang, tx } = useI18n();
  const { setPage, linkTo, pageParams } = usePlatform();
  const pages = useMenuFetch(itemsEndpoint) as unknown as ReturnType<typeof useMenuFetch<CatalogPageParams, PageResult<ItemRow>>>;
  const chosenKey = pageParams('filter').join('\n');
  const ownerModels = useMemo(() => chosenOwnerModelIds(chosenKey === '' ? [] : chosenKey.split('\n')), [chosenKey]);
  const modelNames = useModelNames(ownerModels);
  // The 모델 filter exists only while the address carries it (the profile's 모두 보기): its options are exactly the chosen models, named once read.
  const specs = useMemo<Record<string, ColumnFilterSpec>>(() => ({
    ...filterSpecs(lang), ownerModelId: { kind: 'enum', options: ownerModels.map(value => ({ value, label: modelNames.get(value) ?? value })), ops: ['in', 'notIn'] },
  }), [lang, ownerModels, modelNames]);
  const urlFilters = useMemo(() => ({ key: 'filter', specs, labels: Object.fromEntries(Object.entries(FIELD_NAME).map(([id, label]) => [id, tx(label)])) }), [specs, tx]);
  const { urlState, invalid, sentences, recoverKeys, cause } = useTableUrlState(ITEM_SORT_IDS, { filters: urlFilters });
  const [draft, setDraft] = useState<{ applied: string; text: string }>({ applied: q, text: q });
  if (draft.applied !== q) setDraft({ applied: q, text: q });
  const commit = () => { if (draft.text.trim() !== q) setPage({ q: draft.text.trim() === '' ? null : draft.text.trim(), page: null }); };
  const search = <SearchInput placeholder={tx(itemMessages.searchItems)} value={draft.text} onValueChange={text => setDraft({ applied: q, text })} onCommit={commit} />;
  const href = (row: ItemRow) => linkTo('log-knowledge-item', { params: { itemId: row.id }, returnTo: true });

  const columns = useMemo<PlatformColumn<ItemRow>[]>(() => [
    { id: 'itemNo', header: 'Item ID', size: 100, exportValue: r => itemNoLabel(r.itemNo),
      cell: r => <PlatformLink className="t-mono text-accent-primary hover:underline" href={href(r)}>{itemNoLabel(r.itemNo)}</PlatformLink> },
    // A muted row alone would not say why: an archived item carries its 발행 state next to the title (no extra column).
    { id: 'title', header: tx(itemMessages.title), size: 172, cell: r => <span className="flex min-w-0 items-center gap-1.5"><span className="truncate" title={r.title}>{r.title}</span>{r.publicationState !== 'published' && <StateBadge axis="publication" value={r.publicationState} />}</span> },
    { id: 'owner', header: tx(itemMessages.owner), size: 160, sortable: false, exportValue: r => `${ownerKindText(r.owner, lang)} ${ownerText(r.owner)}`, cell: r => <OwnerChip owner={r.owner} /> },
    { id: 'typeCode', header: tx(itemMessages.type), size: COLUMN_SIZE[lang].type, sortable: false, filter: specs.typeCode, filterPinned: 2, exportValue: r => itemTypeText(r.typeCode, lang), cell: r => <TypeBadge code={r.typeCode} /> },
    { id: 'verificationState', header: tx(itemMessages.verification), size: COLUMN_SIZE[lang].verification, sortable: false, filter: specs.verificationState, filterPinned: 3, exportValue: r => stateLabel('verification', r.verificationState, lang), cell: r => <StateBadge axis="verification" value={r.verificationState} /> },
    { id: 'processingState', header: tx(itemBadgeMessages.axis.processing), size: COLUMN_SIZE[lang].processing, sortable: false, filter: specs.processingState, filterPinned: 4, exportValue: r => stateLabel('processing', r.processingState, lang), cell: r => <StateBadge axis="processing" value={r.processingState} /> },
    { id: 'updatedAt', header: tx(itemMessages.updatedAt), size: 172, cell: r => <span className="tabular whitespace-nowrap">{instantText(r.updatedAt)}</span> },
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `href` only reads `linkTo`, which is stable per route
  ], [lang, linkTo, specs, tx]);
  const fields = useMemo<TableFilterField[]>(() => [
    ...(Object.keys(FIELD_PINNED) as (keyof typeof FIELD_PINNED)[]).map(id => ({ id, label: FIELD_NAME[id], spec: specs[id]!, pinned: FIELD_PINNED[id] })),
    ...(ownerModels.length > 0 ? [{ id: 'ownerModelId', label: FIELD_NAME.ownerModelId, spec: specs['ownerModelId']!, pinned: 6 }] : []),
  ], [ownerModels, specs]);

  if (invalid) return <TableUrlWarning search={search} sentences={sentences} recoverKeys={recoverKeys} cause={cause} />;
  const loadPage = async (query: TableQuery, signal: AbortSignal): Promise<ApiResponse<PageResult<ItemRow>>> =>
    pages.fetch({ q: q === '' ? null : q, ...query } as CatalogPageParams, signal);
  return <PlatformDataTable<ItemRow>
    title={tx(itemMessages.itemList)} ariaLabel={tx(itemMessages.itemList)} columns={columns} getRowId={r => r.id} filterKey={q}
    preferenceKey="log-knowledge-items:v1" pageSize={25} urlState={urlState} loadPage={loadPage} search={search}
    filterFields={fields} isRowMuted={isRowMuted}
    rowAction={(r, { compact }) => <RowAction compact={compact} icon={ExternalLink} label={tx(itemMessages.openItem(itemNoLabel(r.itemNo)))} text={tx(modelsMessages.open)} link={<PlatformLink href={href(r)} />} />}
  />;
}

/**
 * 전체 기술 Item (#1197 s2, owner-confirmed variant A): one server-paged table of every model's and SW version's items. A bare address
 * opens with the 발행 상태 filter at 발행됨 (the server's default made visible); archived items show, muted, only when the filter asks.
 */
export default function ItemList() {
  const { tx } = useI18n();
  const { pageParam, pageParams, setPage } = usePlatform();
  const q = pageParam('q') ?? '';
  const bare = pageParams('filter').length === 0 && pageParam('q') === null;
  useEffect(() => { if (bare) setPage({ filter: defaultFilterParams() }, { replace: true }); }, [bare, setPage]);
  // Only holders of the publish right see write controls; the server stays the authority.
  const { can } = usePlatform();
  const canWrite = can(ITEM_PUBLISH_PERMISSION);
  const creating = canWrite && pageParam('focus') === 'new';
  const owner = useOwnerPreset(creating ? pageParam('owner') : null);
  return <PlatformPage description={tx(itemMessages.listDescription)}
    primaryAction={canWrite ? <Button type="button" size="sm" onClick={() => setPage({ focus: 'new' })}><Plus className="size-3.5" aria-hidden />{tx(modelsMessages.newItem)}</Button> : undefined}>
    {creating && owner.state === 'refused' && <PageKeyWarning sentences={[tx(itemMessages.ownerInactive)]} onRecover={() => setPage({ owner: null })} />}
    {creating && owner.state === 'failed' && <Callout tone="amber" title={tx(itemMessages.ownerCheck)}><p role="alert">{tx(itemMessages.ownerCheckFailed)}</p><Button variant="secondary" size="sm" onClick={owner.retry}>{tx(itemMessages.retryOwner)}</Button><Button variant="secondary" size="sm" onClick={() => setPage({ owner: null })}>{tx(itemMessages.chooseOwnerManually)}</Button></Callout>}
    {creating && owner.state !== 'pending' && owner.state !== 'failed' && <ItemWriteDrawer target={{ mode: 'create', ownerModelId: owner.state === 'ok' ? owner.id : '' }} onClose={() => setPage({ focus: null, owner: null })} />}
    <ManagementLayout table={<ItemTable q={q} />} />
  </PlatformPage>;
}
