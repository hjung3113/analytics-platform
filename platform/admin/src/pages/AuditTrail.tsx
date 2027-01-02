import { formatListTime, useMessages, PlatformLink, useI18n, usePlatformSelector, useQueryContext, type Lang } from '@ap/kernel';
import { ADMIN_MESSAGES } from '../messages';
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject, createContext, useContext } from 'react';
import { isAnswered, isUuid, labelComparisonKey, personFallbackLabel, personLabelAlternate, preferDistinctLabels, serializeGlobal, shortId, type AuditEvent, type ColumnFilter } from '@ap/contracts';
import { Minus, ArrowRight, PanelRight } from 'lucide-react';
import { DetailDrawer, useClearFiltersAction, useTableFilterDeclaration, type TableFilterDeclaration, ManagementLayout, RowAction, type PlatformColumn, type TableCell, PlatformDataTable, PlatformPage, TableUrlWarning, useTableUrlState } from '@ap/components';
import { Button, Popover, PopoverContent, PopoverTrigger, StatusBadge } from '@ap/ui';
import { auditChangeFieldLabel, formatAuditChanges } from '../audit-changes';
import { auditDestination } from '../audit-destination';
import { auditActionLabel, auditTypeLabel, SORT_FIELDS, SOURCE_LABEL, TYPE_LABEL } from '../audit-query';
import { AUDIT_PINNED, auditFilterSpecs, auditTimeEntry, auditValueCheck, toAuditQuery } from '../audit-filters';
import { viewerTimeZone } from '../audit-window';

const NO_FILTERS: ColumnFilter[] = [];

type AuditRow = AuditEvent & {
  actorChoice: LabelChoice;
  targetChoice: LabelChoice;
  targetDisplayId: string;
  actorDisplayLabel?: string;
  targetDisplayLabel?: string;
};

function personBaseName(id: string, displayName: string | undefined, labelIsLogin?: true): string {
  return personFallbackLabel({ id: labelIsLogin === true ? undefined : id, displayName, unavailableText: '' });
}

function actorLabel(row: AuditRow, unavailableText: string): string {
  return row.actorDisplayLabel ?? (row.actorChoice.label || unavailableText);
}

function targetLabel(row: AuditRow, unavailableText: string): string {
  if (row.target.type !== 'actor') return row.target.label?.trim() || row.targetDisplayId;
  return row.targetDisplayLabel ?? (row.targetChoice.label || unavailableText);
}

/** Computes display labels for unnamed targets on one page: `shortId(id)`, or the full ID when its normalized label collides with another unnamed ID. */
function unnamedTargetLabels(rows: readonly AuditEvent[]): Map<string, string> {
  const labels = new Map<string, string>();
  const idsByNormalizedLabel = new Map<string, string[]>();
  for (const row of rows) {
    const { id, label } = row.target;
    if (label?.trim() || labels.has(id)) continue;
    const short = shortId(id);
    labels.set(id, short);
    const normalized = short.trim().replace(/\s+/g, ' ');
    const group = idsByNormalizedLabel.get(normalized);
    if (group) group.push(id);
    else idsByNormalizedLabel.set(normalized, [id]);
  }
  for (const ids of idsByNormalizedLabel.values()) {
    if (ids.length <= 1) continue;
    for (const id of ids) labels.set(id, id);
  }
  return labels;
}

type LabelChoice = {
  value: string;
  label?: string | undefined;
  context?: string | null | undefined;
  person?: boolean;
  disambiguation?: string | undefined;
};

function actorChoice(row: AuditEvent): LabelChoice {
  return {
    value: row.actor,
    label: personBaseName(row.actor, row.actorLabel, row.actorLabelIsLogin),
    person: true,
    disambiguation: row.actorDisambiguation,
  };
}

function targetChoice(row: AuditEvent): LabelChoice {
  return {
    value: row.target.id,
    label: row.target.type === 'actor'
      ? personBaseName(row.target.id, row.target.label)
      : row.target.label,
    context: row.target.scopeId,
    person: row.target.type === 'actor',
    disambiguation: row.target.disambiguation,
  };
}

function personLabels(choices: readonly LabelChoice[]) {
  const entries = choices.flatMap(({ value, label, person, disambiguation }) =>
    person && label ? [{ id: value, text: label, alternate: personLabelAlternate(label, '', disambiguation)?.text }] : [],
  );
  const labels = preferDistinctLabels(entries);
  return new Map(entries.map((entry, index) => [entry.id, labels[index] ?? entry.text]));
}

function displayChoices(choices: readonly LabelChoice[], unavailableText: string, exactIdHint: string) {
  const names = new Map<string, LabelChoice & { label: string; unnamed: boolean }>();
  for (const choice of choices) {
    if (names.has(choice.value)) continue;
    const label = choice.label?.trim();
    if (label || choice.person) names.set(choice.value, { ...choice, label: label || unavailableText, unnamed: !label });
  }
  const unique = [...names.values()];
  const preferred = personLabels(unique);
  const options = unique.flatMap(({ value, label, context, person, unnamed }) => {
    const alternate = preferred.get(value);
    if (alternate && alternate !== label) return [{ value, label: alternate }];
    const sameName = unique.filter(choice => labelComparisonKey(choice.label) === labelComparisonKey(label));
    if (sameName.length === 1) return [{ value, label }];
    if (unnamed) return [{ value, label, detail: value }];
    const distinctContext = context && sameName.filter(choice => choice.context === context).length === 1;
    if (distinctContext && (!person || !isUuid(context))) return [{ value, label: `${label} · ${context}` }];
    return person ? [] : [{ value, label: `${label} · ${value}` }];
  });
  return { exactId: true, exactIdHint, options };
}

type VerifiedLabel = { base: string; disambiguation: string | undefined; text: string };

function verifiedLabels(
  choices: readonly LabelChoice[],
  previous: ReadonlyMap<string, VerifiedLabel> | undefined,
  appliedId: string | undefined,
) {
  const names = personLabels(choices);
  const labels = new Map<string, VerifiedLabel>();
  for (const { value, label, disambiguation } of choices) {
    if (!label || labels.has(value)) continue;
    const confirmed = value === appliedId ? previous?.get(value) : undefined;
    const text = confirmed?.base === label && confirmed.disambiguation === disambiguation
      ? confirmed.text
      : names.get(value) ?? label;
    labels.set(value, { base: label, disambiguation, text });
  }
  return labels;
}

function appliedLabels(labels: ReadonlyMap<string, VerifiedLabel> | undefined) {
  const confirmedValueLabels = new Map<string, string>();
  const appliedValueLabels = new Map<string, string>();
  for (const [id, { base, text }] of labels ?? []) {
    if (text !== base) confirmedValueLabels.set(id, text);
    else appliedValueLabels.set(id, text);
  }
  return { confirmedValueLabels, appliedValueLabels };
}

function AuditOriginal({ event }: { event: AuditEvent }) {
  const m = useMessages(ADMIN_MESSAGES);
  const original = { actor: event.actor, type: event.target.type, targetId: event.target.id, scopeId: event.target.scopeId, changes: event.changes };
  // Same reach into the cell padding as the change summary, so the button text lines up with the header.
  return <div className="-mx-2 flex"><Popover>
    <PopoverTrigger asChild><Button variant="ghost" size="toolbar" aria-label={m('auditTrailOriginalView')}>{m('auditTrailOriginal')}</Button></PopoverTrigger>
    <PopoverContent align="end" aria-label={m('auditTrailOriginalView')}>
      <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all t-mono text-xs">{JSON.stringify(original, null, 2)}</pre>
    </PopoverContent>
  </Popover></div>;
}

// Keep Raw clear of pinned Actions and their scroll fade from 1425px to 1440px.
// Leave room for time, actor labels and target IDs, and let Reason scroll (#4039, #4242).
const AUDIT_WIDTHS = {
  ko: { action: 100, source: 108, targetType: 136, changes: 128, original: 68 },
  en: { action: 115, source: 119, targetType: 145, changes: 123, original: 60 },
};

/** Read by the cells, so opening a record does not rebuild the columns and remount the button that opened it. */
const OpenAuditRow = createContext<string | null>(null);

function AuditChangesCell({ row, lang, onOpen }: {
  row: AuditRow;
  lang: Lang;
  onOpen: (cell: TableCell, opener: HTMLButtonElement) => void;
}) {
  const m = useMessages(ADMIN_MESSAGES);
  const open = useContext(OpenAuditRow) === row.id;
  const fields = Object.keys(row.changes ?? {});
  const [first] = fields;
  if (!first) return <span className="text-text-muted">—</span>;
  const label = auditChangeFieldLabel(first, lang);
  const rest = fields.length - 1;
  const more = rest > 0 ? m('auditTrailChangesMore', { count: String(rest) }) : '';
  const summary = more ? `${label} ${more}` : label;
  const target = targetLabel(row, m('auditTrailUnknownActor'));
  // The ghost button reaches into the cell padding so its text lines up with the header and keeps the full field name.
  return <div className="-mx-2 flex min-w-0"><Button
    type="button"
    variant="ghost"
    size="toolbar"
    aria-expanded={open}
    aria-label={m('auditTrailChangesOpenAria', { target, summary })}
    className="max-w-full min-w-0 justify-start"
    onClick={event => onOpen({ row: row.id, column: 'changes' }, event.currentTarget)}
  >
    <span className="flex min-w-0 items-baseline whitespace-nowrap text-xs font-medium text-text-primary">
      <span className="min-w-0 truncate" title={label}>{label}</span>
      {more && <span className="shrink-0 whitespace-pre text-text-secondary">{' '}{more}</span>}
    </span>
    <PanelRight className="size-3.5 shrink-0 text-text-muted" aria-hidden />
  </Button></div>;
}

function AuditChangesDrawer({ row, lang, timeZone, fullPageHref, returnFocusRef, returnFocus, onClose }: {
  row: AuditRow;
  lang: Lang;
  timeZone: string;
  fullPageHref?: string;
  returnFocusRef: RefObject<HTMLElement | null>;
  returnFocus: () => boolean;
  onClose: () => void;
}) {
  const m = useMessages(ADMIN_MESSAGES);
  const entries = useMemo(() => formatAuditChanges(row, lang), [row, lang]);
  const label = targetLabel(row, m('auditTrailUnknownActor'));
  const targetName = isUuid(label) ? auditTypeLabel(row.target.type)[lang] : label;
  const actorName = actorLabel(row, m('auditTrailUnknownActor'));
  return <DetailDrawer
    identity={row.id}
    title={row.target.type === 'actor' ? <span title={row.target.id}>{targetName}</span> : targetName}
    subtitle={formatListTime(row.at, { timeZone })}
    fullPageHref={fullPageHref}
    copyPage={null}
    closeOnSuperseded
    returnFocusRef={returnFocusRef}
    returnFocus={returnFocus}
    onClose={onClose}
    context={<span className="flex flex-wrap items-center gap-2 break-keep">
      <span>{auditTypeLabel(row.target.type)[lang]}</span>
      <span aria-hidden>·</span>
      <span className="font-medium text-text-primary">{auditActionLabel(row)[lang]}</span>
      <span aria-hidden>·</span>
      <span>{actorName}</span>
      <StatusBadge tone={row.source === 'system' ? 'neutral' : 'info'}>{SOURCE_LABEL[row.source][lang]}</StatusBadge>
    </span>}
    tabs={[{
      id: 'changes',
      label: m('auditTrailChangesTitle'),
      content: <div className="space-y-3 break-keep">
        {row.actor && <dl className="space-y-1">
          <dt className="t-caption text-text-secondary">{m('auditTrailActorID')}</dt>
          <dd className="t-mono wrap-anywhere text-xs">{row.actor}</dd>
        </dl>}
        {entries.length > 0 && <p className="t-card-title">{m('auditTrailChangesChangedHeading', { count: String(entries.length) })}</p>}
        {row.reason && <p className="t-caption text-text-secondary user-text">{row.reason}</p>}
        {entries.length === 0 ? <p className="text-xs text-text-muted">{m('auditTrailChangesEmpty')}</p> :
        <table className="w-full table-fixed border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-border-subtle bg-surface-sunken text-text-secondary">
              <th scope="col" className="t-table-header w-[34%] px-2.5 py-2">{m('auditTrailChangesFieldHeader')}</th>
              <th scope="col" className="t-table-header w-[33%] px-2.5 py-2">{m('auditTrailChangesBeforeHeader')}</th>
              <th scope="col" className="t-table-header w-[33%] px-2.5 py-2">{m('auditTrailChangesAfterHeader')}</th>
            </tr>
          </thead>
          <tbody>
            {entries.map(entry => <tr key={entry.field} className="border-b border-border-row align-top">
              <th scope="row" className="px-2.5 py-2 font-medium text-text-primary wrap-anywhere">{entry.label}</th>
              <td className={`px-2.5 py-2 wrap-anywhere tabular ${entry.rawBefore === null ? 'text-text-muted' : 'text-text-secondary'}`} title={entry.beforeTitle}>
                {entry.before}
              </td>
              <td className={`px-2.5 py-2 wrap-anywhere tabular ${entry.rawAfter === null ? 'text-text-muted' : 'font-semibold text-text-primary'}`} title={entry.afterTitle}>
                {entry.after}
              </td>
            </tr>)}
          </tbody>
        </table>}
      </div>,
    }]}
  />;
}

/** The detail belongs to the selected, currently loaded audit record. */
export default function AuditTrail() {
  const owner = usePlatformSelector(({ revision, user, scope }) => JSON.stringify([user.id, revision, scope.scopeId, scope.status]));
  return <AuditTrailView key={owner} />;
}

function AuditTrailView() {
  const m = useMessages(ADMIN_MESSAGES);
  const { lang } = useI18n();
  const timeZone = viewerTimeZone();
  const adapter = usePlatformSelector(platform => platform.adapter);
  const user = usePlatformSelector(platform => platform.user);
  const revision = usePlatformSelector(platform => platform.revision);
  const context = useQueryContext();
  const labelScope = JSON.stringify([user.id, revision, serializeGlobal(context)]);
  const [labels, setLabels] = useState<{
    scope: string;
    actors: ReadonlyMap<string, VerifiedLabel>;
    targets: ReadonlyMap<string, VerifiedLabel>;
    targetType: string | undefined;
  } | null>(null);
  const verified = labels?.scope === labelScope ? labels : null;
  if (labels !== null && verified === null) setLabels(null);
  const [selectedCell, setSelectedCell] = useState<TableCell | null>(null);
  const [openRow, setOpenRow] = useState<AuditRow | null>(null);
  const rowsById = useRef(new Map<string, AuditRow>());
  const returnFocus = useRef<HTMLElement | null>(null);
  const close = useCallback(() => setOpenRow(null), []);
  const tableBox = useRef<HTMLDivElement>(null);
  // The panel follows the selected row, so closing returns to that record, not to the cell that first opened it.
  const returnToRecord = useCallback((rowId: string) => {
    const row = [...tableBox.current?.querySelectorAll<HTMLElement>('[data-row-id]') ?? []].find(node => node.dataset.rowId === rowId);
    const stored = returnFocus.current;
    const target = stored && row?.contains(stored) ? stored : (row ?? tableBox.current)?.querySelector<HTMLElement>('[data-table-focus-column][tabindex="0"]');
    target?.focus({ preventScroll: true });
    return !!target && document.activeElement === target;
  }, []);
  const selectCell = useCallback((cell: TableCell) => {
    setSelectedCell(cell);
    const row = rowsById.current.get(cell.row);
    if (row) setOpenRow(current => current ? row : current);
  }, []);
  const activateCell = useCallback((cell: TableCell, opener?: HTMLElement) => {
    const row = rowsById.current.get(cell.row);
    if (!row) return;
    if (opener) returnFocus.current = opener;
    setSelectedCell(cell);
    setOpenRow(row);
  }, []);
  // ADR-0105: every condition is one hidden repeated page key `filter`. A bad sort/page/condition is the table warning, which clears exactly the bad keys.
  const filterDeclarations = useMemo<TableFilterDeclaration[]>(() => {
    const specs = auditFilterSpecs(lang);
    return [
      { id: 'at', label: ADMIN_MESSAGES.auditTrailAt, spec: specs.at, entry: auditTimeEntry(timeZone) },
      { id: 'actor', label: ADMIN_MESSAGES.auditTrailActor, spec: specs.actor, pinned: AUDIT_PINNED.actor },
      { id: 'action', label: ADMIN_MESSAGES.auditTrailAction, spec: specs.action, pinned: AUDIT_PINNED.action },
      { id: 'source', label: ADMIN_MESSAGES.auditTrailSource, spec: specs.source },
      { id: 'targetType', label: ADMIN_MESSAGES.auditTrailTargetType, spec: specs.targetType },
      { id: 'targetId', label: ADMIN_MESSAGES.auditTrailTargetID, spec: specs.targetId },
    ];
  }, [lang, timeZone]);
  const { urlFilters, filterColumnProps } = useTableFilterDeclaration('filter', filterDeclarations, { lang, validate: auditValueCheck });
  const { urlState, invalid, sentences, recoverKeys, cause } = useTableUrlState(SORT_FIELDS, { filters: urlFilters });
  useEffect(() => {
    if (invalid) {
      rowsById.current.clear();
      setLabels(null);
      setSelectedCell(null);
      close();
    }
  }, [close, invalid]);
  const conditions = urlState?.filters ?? NO_FILTERS;
  // New conditions hide the rows on screen at once, so the open record cannot stay until they answer.
  const conditionKey = JSON.stringify(conditions);
  const shownConditions = useRef(conditionKey);
  useEffect(() => {
    if (shownConditions.current === conditionKey) return;
    shownConditions.current = conditionKey;
    setSelectedCell(null);
    close();
  }, [close, conditionKey]);
  const clearButton = useClearFiltersAction({ filterKey: urlFilters.key, hasFilters: conditions.length > 0 });
  const selectedType = conditions.find(condition => condition.id === 'targetType' && condition.op === 'equals');
  const targetType = selectedType?.op === 'equals' ? selectedType.value : undefined;
  const columns = useMemo<PlatformColumn<AuditRow>[]>(() => [
    { ...filterColumnProps('at'), size: 159, cell: row => <time dateTime={row.at} className="tabular">{formatListTime(row.at, { timeZone })}</time> },
    { ...filterColumnProps('actor'), size: 166, isCellEmpty: row => !row.actorChoice.label,
      filterChoices: rows => ({
        ...displayChoices(
          rows.map(row => ({ ...row.actorChoice, context: SOURCE_LABEL[row.source][lang] })),
          m('auditTrailUnknownActor'), m('auditTrailExactIDHint'),
        ),
        ...appliedLabels(verified?.actors),
      }),
      cell: row => <span title={row.actor}>{actorLabel(row, m('auditTrailUnknownActor'))}</span> },
    { ...filterColumnProps('action'), size: AUDIT_WIDTHS[lang].action, cell: row => auditActionLabel(row)[lang] },
    { ...filterColumnProps('source'), size: AUDIT_WIDTHS[lang].source, cell: row => SOURCE_LABEL[row.source][lang] },
    { ...filterColumnProps('targetType'), value: row => row.target.type, size: AUDIT_WIDTHS[lang].targetType,
      filterChoices: () => ({ options: Object.entries(TYPE_LABEL).map(([value, label]) => ({ value, label: label[lang] })), fallbackLabel: m('auditTrailUnknownType') }),
      cell: row => auditTypeLabel(row.target.type)[lang] },
    { ...filterColumnProps('targetId'), sortable: false, value: row => row.target.id, size: 120,
      filterChoices: rows => ({
        ...displayChoices(rows.filter(row => row.target.type === targetType).map(row => row.targetChoice), m('auditTrailUnknownActor'), m('auditTrailExactIDHint')),
        ...appliedLabels(verified?.targetType === targetType ? verified?.targets : undefined),
      }),
      cell: row => row.target.type === 'actor'
        ? <span title={row.target.id}>{targetLabel(row, m('auditTrailUnknownActor'))}</span>
        : row.target.label?.trim() || <span className="t-mono text-text-muted" title={row.target.id}>{row.targetDisplayId}</span> },
    { id: 'changes', header: m('auditTrailChangedFields'), sortable: false, size: AUDIT_WIDTHS[lang].changes,
      cell: row => <AuditChangesCell row={row} lang={lang} onOpen={activateCell} /> },
    { id: 'original', header: m('auditTrailOriginal'), sortable: false, size: AUDIT_WIDTHS[lang].original, cell: row => <AuditOriginal event={row} /> },
    { id: 'reason', header: m('auditTrailReason'), sortable: false, size: 88, cellKind: 'longText',
      isCellEmpty: row => !row.reason, value: row => row.reason, cell: () => '—' },
  ], [m, lang, timeZone, filterColumnProps, targetType, activateCell, verified]);
  const fullPageHref = usePlatformSelector(({ resolveLink }) => {
    const destination = openRow && auditDestination(resolveLink, openRow.target);
    return destination?.ok ? destination.href : undefined;
  });
  const drawer = !invalid && openRow && <AuditChangesDrawer
    row={openRow}
    lang={lang}
    timeZone={timeZone}
    fullPageHref={fullPageHref}
    returnFocusRef={returnFocus}
    returnFocus={() => returnToRecord(openRow.id)}
    onClose={close}
  />;
  const loadPage = useCallback<NonNullable<React.ComponentProps<typeof PlatformDataTable<AuditRow>>['loadPage']>>(async (pageQuery, signal) => {
    const query = toAuditQuery(pageQuery.filters ?? NO_FILTERS, { page: pageQuery.page + 1, pageSize: 25, sorting: pageQuery.sorting });
    const settleRows = (rows: readonly AuditRow[]) => {
      if (signal.aborted) return;
      // Keep exact labels through the pending read and revalidate against the settled projection.
      const actors = rows.map(row => row.actorChoice);
      const targets = query.type === 'actor' ? rows.filter(row => row.target.type === 'actor').map(row => row.targetChoice) : [];
      setLabels(current => {
        const previous = current?.scope === labelScope ? current : null;
        return {
          scope: labelScope,
          actors: verifiedLabels(actors, previous?.actors, query.actor),
          targets: verifiedLabels(targets, previous?.targetType === query.type ? previous?.targets : undefined, query.targetId),
          targetType: query.type,
        };
      });
      const byId = new Map(rows.map(row => [row.id, row]));
      rowsById.current = byId;
      setOpenRow(current => current ? byId.get(current.id) ?? null : null);
      setSelectedCell(current => current && byId.has(current.row) ? current : null);
    };
    let response;
    try {
      response = await adapter.auditTrail({ ...query, includeLabels: true }, signal);
    } catch (error) {
      settleRows([]);
      throw error; // PlatformDataTable displays the failed load and its recovery.
    }
    const { data } = response;
    const items = data?.items ?? [];
    const displayIds = unnamedTargetLabels(items);
    const choices = items.map(item => ({ item, actor: actorChoice(item), target: targetChoice(item) }));
    const actorNames = personLabels(choices.map(({ actor }) => actor));
    const targetNames = personLabels(choices.map(({ target }) => target));
    const rows = choices.map(({ item, actor, target }) => {
      let actorDisplayLabel = actorNames.get(item.actor);
      let targetDisplayLabel = target.person ? targetNames.get(item.target.id) : undefined;
      if (item.actorIsTarget) {
        const shared = actorDisplayLabel !== actor.label ? actorDisplayLabel : targetDisplayLabel;
        actorDisplayLabel = targetDisplayLabel = shared ?? actorDisplayLabel;
      } else if (actorDisplayLabel && targetDisplayLabel && labelComparisonKey(actorDisplayLabel) === labelComparisonKey(targetDisplayLabel)) {
        // The actor key and target ID are in separate domains, even when their strings match.
        [actorDisplayLabel, targetDisplayLabel] = preferDistinctLabels([
          { id: 'actor', text: actorDisplayLabel, alternate: personLabelAlternate(actorDisplayLabel, '', actor.disambiguation)?.text },
          { id: 'target', text: targetDisplayLabel, alternate: personLabelAlternate(targetDisplayLabel, '', target.disambiguation)?.text },
        ]);
      }
      return {
        ...item,
        actorChoice: actor,
        targetChoice: target,
        targetDisplayId: displayIds.get(item.target.id) ?? shortId(item.target.id),
        ...(actorDisplayLabel !== undefined && { actorDisplayLabel }),
        ...(targetDisplayLabel !== undefined && { targetDisplayLabel }),
      };
    });
    settleRows(isAnswered(response.outcome) ? rows : []);
    return { ...response, data: data && { rows, total: data.total } };
  }, [adapter, labelScope]);
  const tableElement = useMemo(() => (
    <PlatformDataTable<AuditRow>
      // #1167 B-1: the page head already shows this title; keep it for the outline only, the table's name is ariaLabel.
      title={m('auditTrailAuditTrail')}
      hideTitle
      ariaLabel={m('auditTrailAuditTrailList')}
      subtitle={m('auditTrailDefaultSortIsNewestFirstNoRoom')}
      columns={columns} getRowId={getAuditRowId}
      preferenceKey="admin-audit:columns:v1" pageSize={25}
      activeRowId={openRow?.id}
      selectedCell={selectedCell}
      onSelectCell={selectCell}
      onActivateCell={activateCell}
      urlState={urlState}
      loadPage={loadPage}
      emptyAction={clearButton}
      rowAction={renderAuditRowAction}
    />
  ), [m, columns, openRow?.id, selectedCell, selectCell, activateCell, urlState, loadPage, clearButton]);
  return <PlatformPage contextNotes={[<p key="scope" className="text-xs text-text-muted">{m('auditTrailMasterChangeLogAcrossAllSitesRow')}</p>]}>
    <ManagementLayout
      drawer={drawer}
      table={invalid ? <TableUrlWarning sentences={sentences} recoverKeys={recoverKeys} cause={cause} /> : (
        <OpenAuditRow.Provider value={openRow?.id ?? null}><div ref={tableBox} className="contents" onFocusCapture={event => {
          if (event.target instanceof HTMLElement && event.target.closest('[role="gridcell"]')) returnFocus.current = event.target;
        }}>
          {tableElement}
        </div></OpenAuditRow.Provider>
      )}
    />
  </PlatformPage>;
}

const getAuditRowId = (row: AuditRow) => row.id;
const renderAuditRowAction = (row: AuditRow, { compact }: { compact: boolean }) => <AuditRowAction row={row} compact={compact} />;

function AuditRowAction({ row, compact }: { row: AuditRow; compact: boolean }) {
  const m = useMessages(ADMIN_MESSAGES);
  const href = usePlatformSelector(({ resolveLink }) => {
    const link = auditDestination(resolveLink, row.target);
    return link.ok ? link.href : null;
  });
  const name = m('auditTrailDetail', { id: targetLabel(row, m('auditTrailUnknownActor')) });
  if (href) return <RowAction compact={compact} icon={ArrowRight} label={name} text={m('auditTrailDetail2')} link={<PlatformLink href={href} />} />;
  const none = m('auditTrailNoDetailPage');
  return <span className={compact ? 'flex size-8 items-center justify-center text-text-muted' : 'text-xs text-text-muted'} title={m('auditTrailNoDetailScreenForThisTarget')}>
    {compact ? <><Minus className="size-4" aria-hidden /><span className="sr-only">{none}</span></> : none}
  </span>;
}
