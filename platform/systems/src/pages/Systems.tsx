import { useMemo } from 'react';
import { formatText, useMessages, useI18n, usePlatform } from '@ap/kernel';
import { SYSTEMS_MESSAGES } from '../messages';
import { RotateCw } from 'lucide-react';
import { PlatformPage, LoadingBlock, Panel, StateMessage, DetailDrawer } from '@ap/components';
import { FeatureBridge, useSystemsOverview } from '@ap/feature-bridge';
import { Button, Card, StatusBadge } from '@ap/ui';
import { SystemVocPermissions } from '@ap/feature-screens/operator-screens/managed-systems';
import { systemRows, type SystemRow } from '../system-rows';
import { SystemsVocTable, type SystemsRow } from './SystemsVocTable';

type Copy = { ko: string; en: string };
const HEADERS: readonly Copy[] = [SYSTEMS_MESSAGES.systemsBusinessSystem, SYSTEMS_MESSAGES.systemsTrackedSystem, SYSTEMS_MESSAGES.systemsLink];

function linkOf(row: SystemRow) {
  if (row.kind === 'platform') return { tone: 'info', text: SYSTEMS_MESSAGES.systemsPlatformDefault } as const;
  if (row.kind === 'manual') return { tone: 'neutral', text: SYSTEMS_MESSAGES.systemsOutsideThePlatform } as const;
  return row.link === 'connected'
    ? { tone: 'success', dot: true, text: SYSTEMS_MESSAGES.systemsLinked } as const
    : { tone: 'warning', dot: true, text: SYSTEMS_MESSAGES.systemsDisconnected } as const;
}
function LinkState({ row, lang }: { row: SystemRow; lang: 'ko' | 'en' }) {
  const { text, ...badge } = linkOf(row);
  return <StatusBadge {...badge}>{formatText(text, lang)}</StatusBadge>;
}

/** The business-system cell: the Registry's label, the space id when the Registry does not hold the space, a dash for rows with no space. */
function SpaceCell({ row, lang, tx }: { row: SystemRow; lang: 'ko' | 'en'; tx: (text: Copy) => string }) {
  if (row.spaceId === null) return <span className="text-text-muted">—</span>;
  if (row.spaceLabel !== null) return <>{tx(row.spaceLabel)}</>;
  return <><span className="t-mono">{row.spaceId}</span><span className="ml-2 text-xs text-text-muted">{formatText(SYSTEMS_MESSAGES.systemsNotInTheRegistry, lang)}</span></>;
}

function SystemsTable() {
  const { status, data, refetch } = useSystemsOverview();
  const m = useMessages(SYSTEMS_MESSAGES);
  if (status === 'pending') return <Panel><LoadingBlock rows={4} /></Panel>;
  if (status === 'error' || data === undefined) {
    return <Card padding="compact"><StateMessage tone="danger" icon={<RotateCw className="size-4" aria-hidden />} title={m('systemsCouldNotLoadTheSystems')}
      body={m('systemsTheLinkListCouldNotBeRead')}
      action={<Button size="sm" variant="secondary" onClick={refetch}><RotateCw className="size-3.5" aria-hidden />{m('systemsRetry')}</Button>} /></Card>;
  }
  return <LoadedSystems data={data} />;
}

function LoadedSystems({ data }: { data: NonNullable<ReturnType<typeof useSystemsOverview>['data']> }) {
  const m = useMessages(SYSTEMS_MESSAGES);
  const { lang, tx } = useI18n();
  const { registry } = usePlatform();
  const rows = useMemo(() => systemRows(data, registry.spaces), [data, registry]);
  const permissionRows = useMemo(() => rows.map((row): SystemsRow => {
    const id = row.kind === 'platform' ? data.platformManagedSystemId
      : row.kind === 'space' ? data.links.find(link => link.spaceId === row.spaceId)?.managedSystemId
      : row.key.slice('manual:'.length);
    return {
      key: row.key, id: id ?? row.key, name: row.systemName ?? formatText(SYSTEMS_MESSAGES.systemsNotInTheList2, lang),
      kind: row.kind, platform: row.kind === 'platform', archived: row.archived,
      business: row.spaceId === null ? null : row.spaceLabel?.[lang] ?? `${row.spaceId} · ${formatText(SYSTEMS_MESSAGES.systemsNotInTheRegistry, lang)}`,
      link: <LinkState row={row} lang={lang} />, linkText: formatText(linkOf(row).text, lang),
    };
  }), [rows, data, lang]);
  if (rows.length === 0) {
    return <Card padding="compact"><StateMessage icon={<RotateCw className="size-4" aria-hidden />} title={m('systemsNoSystemsAreRegistered')}
      body={m('systemsBusinessSystemsAppearHereOnceTheServer')} /></Card>;
  }
  const baseline = <Card className="relative overflow-x-auto"><table className="w-full text-sm">
    <caption className="sr-only">{m('systemsBusinessSystemsAndTheirTrackedSystems')}</caption>
    <thead><tr className="t-table-header text-left text-text-muted">{HEADERS.map(header => <th key={header.en} scope="col" className="px-4 py-1 font-semibold">{tx(header)}</th>)}</tr></thead>
    <tbody>{rows.map(row => <tr key={row.key} data-kind={row.kind} className="border-t border-border-subtle">
      <td className="px-4 py-2"><SpaceCell row={row} lang={lang} tx={tx} /></td>
      <td className="px-4 py-2">
        {row.systemName ?? <span className="text-text-muted">{m('systemsNotInTheList')}</span>}
        {row.kind === 'platform' && <span className="ml-2 text-xs text-text-muted">{m('systemsDefaultForScreensWithoutASpace')}</span>}
        {row.archived && <span className="ml-2 text-xs text-text-muted">{m('systemsArchived')}</span>}
      </td>
      <td className="px-4 py-2"><LinkState row={row} lang={lang} /></td>
    </tr>)}</tbody>
  </table></Card>;
  return <SystemVocPermissions rows={permissionRows} fallback={baseline} renderList={parts => <SystemsVocTable {...parts} />} renderDetail={parts => <DetailDrawer id={parts.id} title={parts.title} copyPage={null} subtitle={parts.subtitle} onClose={parts.requestClose} tabs={[{ id: 'voc', label: 'VOC 등록 권한', content: parts.body }]} />} />;
}

/** 시스템 (#1289 node j): business systems, tracked systems and link state, with admin VOC creation settings through the feature bridge. */
export default function SystemsScreen() {
  return <PlatformPage>
    <FeatureBridge><SystemsTable /></FeatureBridge>
  </PlatformPage>;
}
