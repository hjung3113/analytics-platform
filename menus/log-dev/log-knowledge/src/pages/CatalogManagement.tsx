import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Plus } from 'lucide-react';
import type { CatalogPageParams } from '../endpoints';
import { isUuid, menuPermission, type EndpointSpec } from '@ap/contracts';
import { useI18n, useMenuQuery, usePlatform } from '@ap/kernel';
import { ManagementLayout, PageKeyWarning, QueryView, PlatformPage, usePageKeyRules } from '@ap/components';
import { Button, Tabs, TabsContent, TabsList, TabsTrigger } from '@ap/ui';
import { CATALOG_TABS, DEFAULT_TAB, PROJECT_MODEL_CREATE, defaultFilterParams, isCatalogTab, isFocusValue, tabOf, tabPatch, type CatalogKind, type CatalogRow } from './catalogModel';
import { catalogMessages as c, TAB_LABEL_TEXT } from '../messages';
import { CatalogDrawer } from './CatalogDrawer';
import { CatalogTable } from './CatalogTable';
import { ImportWizard } from './import/ImportWizard';
import { useCatalogOptions } from './useCatalogOptions';
import { vendorsEndpoint, processesEndpoint, modelsEndpoint, softwareVersionsEndpoint } from '../endpoints';
import type { GuardedLeave } from './items/ItemFormParts';

const COUNT_PARAMS = { q: null, page: 0, pageSize: 1, sorting: [] };
const TOTAL_ENDPOINTS = { vendor: vendorsEndpoint, process: processesEndpoint, model: modelsEndpoint, software: softwareVersionsEndpoint };
function useCatalogTotal(kind: CatalogKind) {
  const spec = TOTAL_ENDPOINTS[kind] as unknown as EndpointSpec<CatalogPageParams, { total: number }>;
  return useMenuQuery(spec, COUNT_PARAMS);
}

function CatalogTotal({ kind }: { kind: CatalogKind }) {
  const response = useCatalogTotal(kind).response;
  const total = response?.outcome === 'ok' ? response.data?.total : undefined;
  return total === undefined ? null : <span className="tabular ml-1.5 text-text-muted">{total}</span>;
}

/** A count read that did not answer ok, named by its tab (the same read as `CatalogTotal`, so no second request). */
function CatalogTotalNotice({ kind }: { kind: CatalogKind }) {
  const { tx } = useI18n();
  const query = useCatalogTotal(kind);
  return query.response && query.response.outcome !== 'ok'
    ? <QueryView query={query} widgetName={tx(TAB_LABEL_TEXT[kind])} emptyText={tx(c.noCatalogEntries)} compact>{() => null}</QueryView> : null;
}

/** `revision` re-reads only the counts: the tab triggers stay mounted, so a save never takes focus from a tab. */
function CatalogTabs({ kind, revision, onChange, children }: { kind: CatalogKind; revision: number; onChange: (next: string) => void; children: ReactNode }) {
  const { tx } = useI18n();
  return <Tabs value={kind} onValueChange={onChange}>
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 *:min-w-0">
      <div><TabsList aria-label={tx(c.tabList)}>
        {CATALOG_TABS.map(id => <TabsTrigger key={id} value={id}>{tx(TAB_LABEL_TEXT[id])}<CatalogTotal key={revision} kind={id} /></TabsTrigger>)}
      </TabsList></div>
      {CATALOG_TABS.map(id => <CatalogTotalNotice key={`${id}:${revision}`} kind={id} />)}
      {CATALOG_TABS.map(id => <TabsContent key={id} value={id} tabIndex={-1} className="mt-0">{id === kind && children}</TabsContent>)}
    </div>
  </Tabs>;
}

// One number per catalog mount, for the kept-page key (#2380).
let mounts = 0;
const nextMountKey = () => ++mounts;

/**
 * 로그 지식 허브 카탈로그 관리 (#1194, owner-confirmed variant A): four tabs (page key `tab`, default 모델), a server-paged table per tab
 * and one detail drawer (`focus` = row id or a create mode) for create and edit. Every table condition is the hidden repeated key `filter`.
 */
export default function CatalogManagement() {
  const { pageParam, pageParams, setPage, can, resolveLink, navigate, toast } = usePlatform();
  const { tx } = useI18n();
  const tab = tabOf(pageParam('tab'));
  const keys = usePageKeyRules([
    { key: 'tab', label: c.keyTab, valid: isCatalogTab },
    { key: 'focus', label: c.keyFocus, valid: value => isFocusValue(value) && (value !== PROJECT_MODEL_CREATE || tab === 'model') },
  ]);
  const q = pageParam('q') ?? '', focus = pageParam('focus');
  const continueRegistration = tab === 'model' && focus === PROJECT_MODEL_CREATE;
  const openProjectRegistration = (modelId: string) => {
    const mayRegister = can(menuPermission('lifecycle:project-manage'));
    if (mayRegister && isUuid(modelId)) {
      const target = resolveLink('log-models', { page: { register: modelId } });
      if (target.allowed) { navigate(target.href, { focus: 'page', replace: true }); return; }
    }
    toast(tx(mayRegister ? c.projectRegistrationUnavailable : c.projectRegistrationDenied), { tone: 'warning' });
    setPage({ focus: modelId }, { replace: true });
  };
  // Server reads are not refreshed by a write (backlog #502), so a write remounts the table, which reads its URL page again.
  const [revision, setRevision] = useState(0);
  // Pages each tab already read: switching back to a tab shows them at once instead of reading again (#2380). A write clears it with the remount.
  // Every write (drawer saves, and any import exit: a stopped import may have applied rows) reads all tabs again: the kept pages are keyed by it.
  const written = () => setRevision(n => n + 1);
  // Kept pages outlive this screen and `revision` restarts at 0 on every mount, so the key also names the mount: a reopened catalog reads again.
  const [mountKey] = useState(nextMountKey);
  // 가져오기 (#1195 c) replaces the list area while it is open; it keeps its own state, not a page key.
  const [importing, setImporting] = useState(false);
  const drawerLeave = useRef<((next: GuardedLeave) => void) | null>(null);
  const startImport = () => {
    const enter = () => {
      if (continueRegistration) setPage({ focus: null }, { replace: true });
      setImporting(true);
    };
    if (drawerLeave.current) drawerLeave.current({ run: enter, title: tx(c.importTitle), message: tx(c.importMessage), confirmLabel: tx(c.importConfirm) });
    else enter();
  };
  const rowsRef = useRef(new Map<string, CatalogRow>());
  const kind = tab === 'invalid' ? null : tab;
  const options = useCatalogOptions({ vendors: kind === 'model', processes: kind === 'model', models: kind === 'software' });

  // A bare address opens the default tab with the 상태 filter at 활성. The tab is written with it, so an address that names a tab never gets
  // the default again: a later clear of the filter stays cleared on refresh, Back and a shared link.
  const rawTab = pageParam('tab'), rawQ = pageParam('q'), hasFilter = pageParams('filter').length > 0;
  useEffect(() => {
    if (rawTab === null && !hasFilter && rawQ === null) setPage({ tab: DEFAULT_TAB, filter: defaultFilterParams() }, { replace: true });
  }, [rawTab, hasFilter, rawQ, setPage]);

  const body = keys.invalid || kind === null ? <PageKeyWarning sentences={keys.sentences} onRecover={keys.recover} /> : <CatalogTabs revision={revision} kind={kind} onChange={next => { if (isCatalogTab(next)) setPage(tabPatch({ tab: next, filter: defaultFilterParams() })); }}>
    <CatalogTable key={`${kind}:${revision}`} kind={kind} onImport={kind === 'software' ? undefined : startImport} q={q} focus={continueRegistration ? 'new' : focus} rowsRef={rowsRef} options={options} labels={options.labels} rememberLinkLabel={options.rememberLinkLabel} cacheKey={`log-knowledge-catalog:${mountKey}:${kind}:${revision}`} />
  </CatalogTabs>;
  return <PlatformPage description={tx(c.description)}
    primaryAction={kind && !importing && <Button type="button" size="sm" onClick={() => setPage({ focus: 'new' })}><Plus className="size-3.5" aria-hidden />{tx(c.add(tx(TAB_LABEL_TEXT[kind])))}</Button>}>
    {importing ? <ImportWizard onExit={() => { setImporting(false); written(); }} /> : <ManagementLayout table={body}
      drawer={!keys.invalid && kind && focus && <CatalogDrawer key={`${kind}:${focus}`} kind={kind} focus={focus} rowsRef={rowsRef} options={options} onWritten={written} onCreated={continueRegistration ? openProjectRegistration : undefined} leaveRef={drawerLeave} />} />}
  </PlatformPage>;
}
