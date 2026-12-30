import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { RowSelectionState } from '@tanstack/react-table';
import type { ColumnFilter, ColumnFilterSpec, PageSort } from '@ap/contracts';
import { useEquipmentAxes, useI18n, useMessages, useQueryContext } from '@ap/kernel';
import { useHostPlatformSelector } from '@ap/kernel/host';
import { TABLE_MESSAGES } from './messages';
import type { PlatformColumn, TableExportOptions } from './PlatformDataTable';
import type { ColumnGroups } from './columnGroups';
import { copyWithClipboardEvent, hasAsyncClipboard, writeClipboard } from './clipboard';
import { downloadBlob, fileStamp, safeFileName } from './download';
import { exportCell, exportColumns, exportHeaders, type ExportHeaders, toClipboardHtml, toCsv, toTsv, toXlsx } from './tableExport';
import {
  clipboardFailure, copiedText, copyingNote, copyRowCapNote, copyUnavailable, exportDoneText, EXPORT_REFUSAL, exportPreparingNote, exportRefusal, EXPORT_ROW_CAP,
  exportRowCapNote, exportTarget, globalContextRows, loadedRowsOnlyNote, noSelectedOnPage, provisionalSuffix, selectionShortNote,
  type ExportFormat, type ExportScopeKind,
} from './tableMessages';
import type { Preferences } from './useColumnPreferences';
import type { TableExportRequest } from './useTableSelection';
import { filterInfoRows } from './columnFilters';
import type { InstantEntry } from './filterFields';
import { trustCoverageText, trustInstantText } from '../state/trustFormat';
import { isAnswered } from '@ap/contracts';

/** A copy that stops with a message for the user (refusal, reconciliation to zero rows, cap, serializer bug). */
class CopyStop extends Error { constructor(message: string, readonly detail?: string) { super(message); } }
type CopyPayload = { tsv: string; html: string; count: number };
type CopyTransfer = { controller: AbortController; cancelHandoff?: () => void };
/** The clipboard write itself was rejected (not the row read): carries the browser's error. */
class ClipboardRejected extends Error { constructor(readonly cause: unknown) { super('clipboard rejected'); } }

type TransferInput<T> = {
  columns: PlatformColumn<T>[];
  columnGroups?: ColumnGroups;
  getRowId: (row: T) => string;
  exportOptions: TableExportOptions<T> | undefined;
  canExport: boolean;
  selectedIds: string[];
  selection: RowSelectionState;
  /** A whole-result selection (#556c): exported as the `all` scope; copy is unavailable (it reads loaded rows only). */
  allSelection: { excludedIds: string[]; count: number } | null;
  /** Active column filters: sent with a `filtered` export and listed on the 조회 정보 sheet (#556b). */
  columnFilters: ColumnFilter[];
  /** Filterable fields (columns and non-column) — the one label source of the XLSX 조회 정보 `필터 · <label>` rows. */
  filterFields: readonly { id: string; label: string; spec: ColumnFilterSpec; entry?: InstantEntry }[];
  /** Rows of the shown page, for the loaded-rows-only copy path. */
  loadedRows: T[];
  /** Total of the shown result; only meaningful when `resultOk`. */
  total: number;
  /** The shown response is `ok` (the filtered count is known). */
  resultOk: boolean;
  activeSorting: PageSort[];
  preferences: Preferences;
  /** Column popover / export menu open: the Ctrl/⌘+C shortcut stays native while either is open. */
  overlayOpen: { columns: boolean; export: boolean };
  /** Present for given rows opting in to withholding. True blocks new transfers. */
  withholding?: boolean;
};

/**
 * Table-owned export (#173, 06 §15) and row copy (#174): the abort controllers, busy flags and polite announcements,
 * the clipboard paths and the Ctrl/⌘+C shortcut. `abortTransfers` is for the table's Context change; unmount aborts here.
 */
export function useTableTransfer<T>(input: TransferInput<T>) {
  const { columns, getRowId, canExport, selectedIds, selection, activeSorting, preferences, overlayOpen } = input;
  const { lang, t } = useI18n();
  const m = useMessages(TABLE_MESSAGES);
  const { global, route, toast } = useHostPlatformSelector(({ global, route, toast }) => ({ global, route, toast }), 'shallow');
  const queryContext = useQueryContext();
  const axes = useEquipmentAxes();
  const [exporting, setExporting] = useState(false);
  /** Polite “준비 중” announcement next to the trigger (#173 UX P2-3); visually hidden so the toolbar width stays stable. */
  const [exportNote, setExportNote] = useState<string | null>(null);
  /** Copy keeps its own line (#174 review P3-1): one operation finishing never clears the other's announcement. */
  const [copyNote, setCopyNote] = useState<string | null>(null);
  const exportAbort = useRef<AbortController | null>(null);
  /** Row copy (#174): busy flag + its own abort (a Context change abandons the read). */
  const [copying, setCopying] = useState(false);
  const copyTransfer = useRef<CopyTransfer | null>(null);
  useEffect(() => () => {
    exportAbort.current?.abort();
    copyTransfer.current?.controller.abort();
    copyTransfer.current?.cancelHandoff?.();
  }, []);
  /** An in-flight export/copy belongs to the old result set. */
  function abortTransfers({ release = false }: { release?: boolean } = {}) {
    exportAbort.current?.abort();
    copyTransfer.current?.controller.abort();
    if (!release) return;
    copyTransfer.current?.cancelHandoff?.();
    exportAbort.current = null;
    copyTransfer.current = null;
    setExporting(false);
    setCopying(false);
    setExportNote(null);
    setCopyNote(null);
  }

  /** Export serializer for rows already read: header + cells of the visible exportable columns. Throws on a column bug. */
  function serialize(rows: T[]): { headers: string[]; headerRows: ExportHeaders; cells: (string | number)[][] } {
    const exportable = exportColumns(columns, preferences);
    const headers = exportHeaders(exportable, input.columnGroups);
    return { headers: headers.flat, headerRows: headers.rows, cells: rows.map(row => exportable.map(c => exportCell(c, row))) };
  }

  // Table-owned export (#173): the target (selection / all filtered rows) and format come from the chosen menu item —
  // a selection never hides "all filtered". The menu only supplies the row read; outcome handling, reconciliation,
  // size guard, file and toasts live here.
  async function runExport(format: ExportFormat, kind: ExportScopeKind) {
    if (input.withholding || exportAbort.current) return; // busy guard (#173 review P3-3): the trigger uses aria-disabled, so re-entry is possible
    const allSelection = kind === 'selected' ? input.allSelection : null;
    const scope: TableExportRequest['scope'] = allSelection ? { kind: 'all', excludedIds: allSelection.excludedIds }
      : kind === 'selected' ? { kind: 'selected', ids: selectedIds } : { kind: 'filtered' };
    const controller = new AbortController();
    exportAbort.current = controller;
    setExporting(true);
    const startTarget = exportTarget(kind, kind === 'selected' ? (allSelection ? allSelection.count : selectedIds.length) : input.resultOk ? input.total : null, lang);
    setExportNote(exportPreparingNote(startTarget, format, lang));
    // Only this export's controller cancels (#186, like the Kernel #183): an export.rows that rejects with its
    // own DOMException('…','AbortError') (internal timeout) is a failure, so the failure toast must appear.
    const cancelled = () => controller.signal.aborted;
    try {
      const filters = scope.kind !== 'selected' && input.columnFilters.length > 0 ? input.columnFilters : undefined;
      const options = input.exportOptions;
      if (!options) throw new TypeError('Table export requires export options');
      const response = await options.rows({ scope, sorting: activeSorting, ...(filters ? { filters } : {}) }, controller.signal);
      if (controller.signal.aborted) return;
      if (!isAnswered(response.outcome)) {
        const refusalOf = exportRefusal(response.outcome, response, lang);
        toast(refusalOf.text, { tone: 'warning', detail: refusalOf.detail });
        return;
      }
      let rows: T[] = response.outcome === 'empty' ? [] : response.data ?? [];
      if (scope.kind === 'selected') {
        // The server already filtered by ids; reconcile again by getRowId — a row can have left the current result.
        const wanted = new Set(scope.ids);
        rows = rows.filter(row => wanted.has(getRowId(row)));
        const missing = scope.ids.length - rows.length;
        if (missing > 0) {
          toast(selectionShortNote(scope.ids.length, rows.length, lang), { tone: 'warning' });
        }
      }
      if (rows.length > EXPORT_ROW_CAP) {
        toast(exportRowCapNote(lang), { tone: 'warning' });
        return;
      }
      // Serializer (#173 review P2-1): outside the server-request try, so a column bug is not reported as a server
      // failure. Dev logs the error — it names the column that needs exportValue; production stays silent + toast.
      let headers: string[];
      let headerRows: ExportHeaders;
      let cells: (string | number)[][];
      try {
        ({ headers, headerRows, cells } = serialize(rows));
      } catch (error) {
        if (process.env.NODE_ENV !== 'production') console.error(error);
        toast(EXPORT_REFUSAL.error[lang], { tone: 'warning' });
        return;
      }
      const now = new Date();
      const pad = (n: number) => String(n).padStart(2, '0');
      const stamp = fileStamp(now);
      const target = exportTarget(kind, rows.length, lang);
      let blob: Blob;
      if (format === 'csv') {
        blob = new Blob([toCsv(headers, cells)], { type: 'text/csv;charset=utf-8' });
      } else {
        // "조회 정보" sheet: what was exported, from which Context, with which filters and trust. Missing values stay
        // empty — never invented. Values render like the screen (shared Trust formatter): instants in the viewer's zone, coverage as a percent string or the unknown wording.
        const trust = response.trust;
        // Labels follow the UI language, like the menus' export.filterSummary (#173 review N-P3-4). 기간/Scope are written
        // only when they apply (export endpoint's — else the manifest's — time 'apply' / requiresScope) — never a condition that did not filter (N-P2-1).
        const menu = route?.menu;
        const appliedContext = input.exportOptions?.context ?? menu?.context;
        const info: [string, string | number][] = [
          [m('tableInfoMenu'), menu?.id ?? ''],
          [m('tableInfoTarget'), exportTarget(kind, rows.length, lang)],
          [m('tableInfoExportedAt'), `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`],
          ...(menu?.requiresScope ? [['Scope', global.scopeId ?? ''] as [string, string]] : []),
          ...(appliedContext?.time === 'apply' ? [[t('period'), global.from && global.to ? `${global.from} – ${global.to}` : ''] as [string, string]] : []),
          ...(input.exportOptions?.filterSummary ?? []).map(([label, value]) => [label, value] as [string, string]),
          ...(filters ? filterInfoRows(filters, input.filterFields.map(f => ({ id: f.id, label: f.label, filter: f.spec, entry: f.entry })), lang) : []),
          ...(appliedContext ? globalContextRows(queryContext, appliedContext, lang, axes, t('membershipAsOf')) : []),
          [m('tableInfoUpdatedAt'), trust?.updatedAt ? trustInstantText(trust.updatedAt, lang, 'minute') : ''],
          [m('tableInfoDataThrough'), trust?.dataThrough ? trustInstantText(trust.dataThrough, lang, 'minute') : ''],
          [t('coverage'), trust ? trustCoverageText(trust.coverage, lang) : ''],
          [t('metricVersion'), trust?.metricVersion ?? ''],
          [m('tableInfoProvisional'), trust ? (trust.provisional ? t('provisional') : t('final')) : ''],
          [t('source'), trust?.source ?? ''],
          ['Correlation ID', response.correlationId ?? ''],
        ];
        blob = await toXlsx(headerRows, cells, info, lang);
        if (controller.signal.aborted) return;
      }
      downloadBlob(blob, `${safeFileName(route?.menu.id ?? 'table')}-${stamp}${response.trust?.provisional ? '-provisional' : ''}.${format}`);
      const done = exportDoneText(target, format, lang);
      const provisional = provisionalSuffix(response.trust, lang);
      const note = input.exportOptions?.note;
      toast(note ? `${done}${provisional} · ${note}` : done + provisional);
    } catch (error) {
      if (cancelled()) return;
      toast(EXPORT_REFUSAL.error[lang], { tone: 'warning' });
    } finally {
      if (exportAbort.current === controller) { exportAbort.current = null; setExporting(false); setExportNote(null); }
    }
  }

  // Row copy (#174, ADR-0008 toolbar D): copy is an export — same gate, same `export.rows` read, columns and values; TSV
  // for spreadsheets plus `text/html` so leading zeros stay text. Secure context: ClipboardItem with promised blobs,
  // written inside the user gesture and filled after the server read (multi-page selections copy in full). Insecure
  // context (and browsers refusing promised ClipboardItem values): `execCommand('copy')` inside the gesture with a
  // document-level one-shot `copy` listener — the event goes to the selection's node or <body>, not the table
  // (review P1-1) — loaded rows only, with a toast when that is less than the selection.
  function payload(rows: T[]): CopyPayload {
    let serialized: ReturnType<typeof serialize>;
    try { serialized = serialize(rows); } catch (error) {
      if (process.env.NODE_ENV !== 'production') console.error(error);
      throw new CopyStop(EXPORT_REFUSAL.error[lang]);
    }
    return { tsv: toTsv(serialized.headers, serialized.cells), html: toClipboardHtml(serialized.headerRows, serialized.cells), count: rows.length };
  }
  /** Server read of the selection in the table's sort, reconciled by getRowId like export. Rejects with CopyStop for the user. */
  async function readSelection(ids: string[], signal: AbortSignal): Promise<CopyPayload> {
    const options = input.exportOptions;
    if (!options) throw new TypeError('Reading a table selection requires export options');
    const response = await options.rows({ scope: { kind: 'selected', ids }, sorting: activeSorting }, signal);
    // Same controller whose catch checks `signal.aborted` (#186): this throw is the table's own cancel there.
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    if (!isAnswered(response.outcome)) {
      const refusalOf = exportRefusal(response.outcome, response, lang);
      throw new CopyStop(refusalOf.text, refusalOf.detail);
    }
    const wanted = new Set(ids);
    const rows = (response.outcome === 'empty' ? [] : response.data ?? []).filter(row => wanted.has(getRowId(row)));
    const missing = ids.length - rows.length;
    if (missing > 0) {
      const note = selectionShortNote(ids.length, rows.length, lang);
      if (rows.length === 0) throw new CopyStop(note);
      toast(note, { tone: 'warning' });
    }
    if (rows.length > EXPORT_ROW_CAP) throw new CopyStop(copyRowCapNote(lang));
    return payload(rows);
  }
  /** Must run synchronously inside the click/keydown: `clipboard.write` / `execCommand` are called before any await. */
  function runCopy() {
    if (input.withholding || !canExport || input.allSelection || selectedIds.length === 0 || copyTransfer.current) return; // gate + busy guard
    if (!hasAsyncClipboard()) { copyLoaded(); return; }
    const ids = selectedIds;
    const controller = new AbortController();
    const transfer: CopyTransfer = { controller };
    // A promised ClipboardItem must reject when withholding starts, even if the read ignores abort.
    const content = input.withholding === undefined ? readSelection(ids, controller.signal) : new Promise<CopyPayload>((resolve, reject) => {
      transfer.cancelHandoff = () => reject(new DOMException('Aborted', 'AbortError'));
      copyTransfer.current = transfer;
      void readSelection(ids, controller.signal).then(resolve, reject);
    });
    content.catch(() => {}); // observed below; avoids an unhandled rejection while the clipboard write is pending
    if (controller.signal.aborted) return;
    let write: Promise<void>;
    try {
      write = writeClipboard(content);
    } catch (error) {
      if (copyTransfer.current === transfer) copyTransfer.current = null;
      controller.abort(); // the read is not needed
      transfer.cancelHandoff?.();
      // A browser that refuses promised values still has the gesture: copy the loaded rows synchronously (review P3-2).
      if (error instanceof TypeError) copyLoaded();
      else toast(clipboardFailure(error, lang), { tone: 'warning' });
      return;
    }
    if (controller.signal.aborted) { void write.catch(() => {}); return; }
    copyTransfer.current = transfer;
    setCopying(true);
    setCopyNote(copyingNote(ids.length, lang));
    void (async () => {
      try {
        try { await write; } catch (error) {
          await content; // a refusal or a failed read surfaces as itself, not as a clipboard error
          throw new ClipboardRejected(error);
        }
        const c = await content;
        if (!controller.signal.aborted) toast(copiedText(c.count, lang));
      } catch (error) {
        // Only the copy's own controller cancels (#186, like the Kernel #183). The internal throw in
        // `readSelection` uses this same controller's signal, so it still lands here as a cancellation.
        if (controller.signal.aborted) return;
        if (error instanceof CopyStop) toast(error.message, { tone: 'warning', detail: error.detail });
        // A late TypeError (promised values refused after the gesture): this browser cannot copy here.
        else if (error instanceof ClipboardRejected) toast(error.cause instanceof TypeError ? copyUnavailable(lang) : clipboardFailure(error.cause, lang), { tone: 'warning' });
        else toast(EXPORT_REFUSAL.error[lang], { tone: 'warning' }); // the row read threw (network…)
      } finally {
        if (copyTransfer.current === transfer) { copyTransfer.current = null; setCopying(false); setCopyNote(null); }
      }
    })();
  }
  /** Loaded rows only, synchronously inside the gesture. Never a silent subset, never a silent no-op. */
  function copyLoaded() {
    const loaded = input.loadedRows.filter(row => selection[getRowId(row)]);
    if (loaded.length === 0) {
      toast(noSelectedOnPage(lang), { tone: 'warning' });
      return;
    }
    let content: CopyPayload;
    try { content = payload(loaded); } catch (error) { toast((error as Error).message, { tone: 'warning' }); return; }
    if (!copyWithClipboardEvent(content)) { toast(copyUnavailable(lang), { tone: 'warning' }); return; }
    if (loaded.length < selectedIds.length) {
      toast(loadedRowsOnlyNote(loaded.length, lang), { tone: 'warning' });
    }
    toast(copiedText(content.count, lang));
  }
  /** Ctrl/⌘+C belongs to the table only with a selection, focus in the table section, and nothing native to copy. */
  function shortcutApplies(target: EventTarget | null): boolean {
    if (input.withholding || !canExport || input.allSelection || selectedIds.length === 0 || overlayOpen.columns || overlayOpen.export) return false;
    if (target instanceof Element && target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="menu"], [role="dialog"], [role="alertdialog"], [data-radix-popper-content-wrapper]')) return false;
    if (target instanceof HTMLElement && target.isContentEditable) return false;
    return !(window.getSelection()?.toString());
  }
  /** Both paths run from the keydown itself (the gesture), so the table never depends on where a copy event lands. */
  function onShortcut(e: KeyboardEvent) {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'c' || !shortcutApplies(e.target)) return;
    e.preventDefault();
    runCopy();
  }
  return {
    exporting: !input.withholding && exporting,
    copying: !input.withholding && copying,
    exportNote: input.withholding ? null : exportNote,
    copyNote: input.withholding ? null : copyNote,
    runExport, runCopy, onShortcut, abortTransfers,
  };
}
