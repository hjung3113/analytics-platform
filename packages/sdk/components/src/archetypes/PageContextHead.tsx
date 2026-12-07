import { createPortal } from 'react-dom';
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronUp, Pin, PinOff } from 'lucide-react';
import { useI18n, useMessages } from '@ap/kernel';
import { Button, cn, Popover, PopoverContent, PopoverTrigger, useIsTruncated } from '@ap/ui';
import { WorkspaceQueryBarContext } from './WorkspaceQueryBar';
import { COMPONENTS_MESSAGES } from '../messages';
import { bindInlineEditorEscape, isInlineEditor, type PageExtension } from './usePageExtension';
import type { PageFilterSummaryItem } from '../filters/PageFilterBar';
import { pageInsetX, useCompactPageDensity } from '../pageDensity';
import { useCollapsePreference } from '../filters/useCollapsePreference';

/** Notes above the page-owned extension; the same stack on a flow page and in an expanded fill head. */
export function PageHeadBody({ notes, extension }: { notes: readonly ReactNode[]; extension: ReactNode }) {
  const shown = notes.filter(note => note != null && note !== false);
  return <>
    {shown.length > 0 && <div data-page-notes className="mb-2 space-y-2">{shown.map((note, index) => <div key={index}>{note}</div>)}</div>}
    {extension}
  </>;
}

export type PageContextHeadProps = {
  /** Per-menu preference id: the head memory is `platform:page-head-collapsed:v1:<userId>:<menuId>`. */
  menuId: string;
  notes: readonly ReactNode[];
  extension: PageExtension;
  /** Applied labels of the page conditions (never a draft label: the collapsed line sits above results). */
  summary: readonly PageFilterSummaryItem[];
  /** Any draft page key of this menu differs from the applied one. */
  pendingChanges: boolean;
  /** Invalid page keys: the head starts expanded (the body message points at the reset inside it). */
  issueCount: number;
};

/**
 * Fill pages: the head area (notes + extension) behind a disclosure. Collapsed by default; one line of applied chips plus the
 * markers that must stay visible (pending, needs-attention, notes count). The content stays mounted with `hidden`, so the
 * consumer's state and the `aria-controls` target survive a toggle (06 §12.8).
 */
export function PageContextHead({ menuId, notes, extension, summary, pendingChanges, issueCount }: PageContextHeadProps) {
  const { t } = useI18n();
  const m = useMessages(COMPONENTS_MESSAGES);
  const workspace = useContext(WorkspaceQueryBarContext);
  // Adopt one body host into either surface. Changing portal targets would remount the consumer's editor on every fold/open.
  const [bodyHost, setBodyHost] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => { setBodyHost(document.createElement('div')); }, []);
  const { adopt, captureFocus, restoreFocus, state, setState } = extension;
  const open = state === 'popover';
  const inlineOpen = isInlineEditor(state);
  const pinned = state === 'pinned';
  const pinLabel = m(pinned ? 'unpinEditor' : 'pinEditor');
  const adoptBody = useCallback((parent: HTMLDivElement | null) => {
    if (!bodyHost || !parent) return;
    if (bodyHost.parentElement !== parent) {
      captureFocus();
      parent.appendChild(bodyHost);
    }
    restoreFocus();
    return () => { if (bodyHost.parentElement === parent) captureFocus(); };
  }, [bodyHost, captureFocus, restoreFocus]);
  const id = useId();
  const contentId = `${id}-content`;
  const summaryId = `${id}-summary`;
  const summaryText = [
    summary.map(item => `${item.label} ${item.value}`).join(' · '),
    pendingChanges ? t('pageFilterPendingChanges') : '',
    issueCount > 0 ? t('pageIssuesCount', { count: issueCount }) : '',
  ].filter(Boolean).join(' · ');
  const compact = useCompactPageDensity();
  const chips = useRef<HTMLDivElement>(null);
  const overflowing = useIsTruncated(chips);
  const { collapsed: savedCollapsed, toggle, expandRef, collapseRef, liveText } = useCollapsePreference(`platform:page-head-collapsed:${menuId}`, summaryText, { defaultCollapsed: true, expandOnMount: issueCount > 0 });
  const collapsed = savedCollapsed && state === 'closed';
  const popoverTrigger = useRef<HTMLButtonElement>(null);
  const parameterTarget = workspace?.parameterTarget;
  const unpinnedState = parameterTarget ? 'popover' : 'retained';
  const closeInline = () => {
    setState('closed');
    if (parameterTarget) popoverTrigger.current?.focus({ preventScroll: true });
    else toggle(true);
  };
  // The fade shows only while the chip list is cut off at the right edge.

  const body = bodyHost ? createPortal(<PageHeadBody notes={notes} extension={<div ref={adopt} />} />, bodyHost) : null;
  const head = parameterTarget && createPortal(<Popover open={open} onOpenChange={next => setState(next && !inlineOpen ? 'popover' : 'closed')}>
    <PopoverTrigger asChild><Button ref={popoverTrigger} type="button" variant="secondary" size="toolbar" className="max-w-80 break-keep" title={summaryText}
      aria-expanded={open || inlineOpen} aria-haspopup={inlineOpen ? false : 'dialog'} {...(inlineOpen ? { 'aria-controls': contentId } : {})}>
      <span className="shrink-0 font-normal text-text-secondary">{m('workspacePageConditions')}</span>
      <span className="min-w-0 truncate">{summary.map(item => <span key={item.key}>
        <span aria-hidden className="text-text-muted"> · </span><span className="font-normal text-text-secondary">{item.label}</span> <span className="font-medium text-text-primary">{item.value}</span>
      </span>)}</span>
      {notes.length > 0 && <span data-page-head-notes className="shrink-0 whitespace-nowrap text-text-muted">{t('pageNotesCount', { count: notes.length })}</span>}
      {pendingChanges && <span data-page-head-pending className="shrink-0 whitespace-nowrap font-medium text-text-primary">{t('pageFilterPendingChanges')}</span>}
      {issueCount > 0 && <span data-page-head-issues className="shrink-0 whitespace-nowrap font-medium text-text-danger-label">{t('pageIssuesCount', { count: issueCount })}</span>}
      <ChevronDown className="size-3.5 shrink-0" aria-hidden />
    </Button></PopoverTrigger>
    <PopoverContent align="start" aria-label={m('workspacePageConditions')} className="w-auto max-w-3xl max-h-[var(--radix-popover-content-available-height)] overflow-auto break-keep"
      onInteractOutside={event => { if (extension.ownedEvents.has(event.detail.originalEvent)) event.preventDefault(); }}>
      <div ref={adoptBody} />
    </PopoverContent>
    {state === 'closed' && <div hidden ref={adoptBody} />}
    {!inlineOpen && <div aria-live="polite" className="sr-only">{liveText}</div>}
  </Popover>, parameterTarget);
  const inline = (!parameterTarget || inlineOpen) && <div data-page-head data-collapsed={collapsed ? 'true' : 'false'} className={cn(pageInsetX(compact), 'pt-3')}
    role={inlineOpen ? 'region' : undefined} aria-label={inlineOpen ? m('workspacePageConditions') : undefined}
    data-context-editor-pinned={inlineOpen && pinned || undefined} data-context-editor-retained={inlineOpen && !pinned || undefined}>
    {collapsed && <div data-page-head-line className="mb-1 flex items-center gap-2 rounded-md border border-border-subtle bg-surface-card px-3 py-1.5 text-xs text-text-secondary">
      <div className="relative flex min-w-0 flex-1">
      <div ref={chips} id={summaryId} title={summaryText} className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto whitespace-nowrap [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {summary.map((item, index) => <span key={item.key} className="shrink-0">
          <span className="font-normal text-text-secondary">{item.label}</span> <span className="font-medium text-text-primary">{item.value}</span>
          {index < summary.length - 1 && <span aria-hidden className="ml-1.5 text-text-muted">·</span>}
        </span>)}
      </div>
      {overflowing && <span data-page-head-fade aria-hidden className="pointer-events-none absolute inset-y-0 right-0 w-6 bg-gradient-to-l from-surface-card to-transparent" />}
      </div>
      {pendingChanges && <span data-page-head-pending className="shrink-0 whitespace-nowrap font-medium text-text-primary">{t('pageFilterPendingChanges')}</span>}
      {issueCount > 0 && <span data-page-head-issues className="shrink-0 whitespace-nowrap font-medium text-text-danger-label">{t('pageIssuesCount', { count: issueCount })}</span>}
      {notes.length > 0 && <span data-page-head-notes className="shrink-0 whitespace-nowrap text-text-muted">{t('pageNotesCount', { count: notes.length })}</span>}
      <Button ref={expandRef} type="button" variant="secondary" size="toolbar" className="shrink-0" onClick={() => toggle(false)}
        aria-expanded="false" aria-controls={contentId} aria-describedby={summaryId} aria-label={t('pageHeadExpand')}>
        <ChevronDown className="size-3.5" aria-hidden />{t('expandShort')}
      </Button>
    </div>}
    {/* Same id and mounted in both states: aria-controls never dangles and the extension keeps its state. */}
    <div id={contentId} hidden={collapsed} ref={inlineOpen ? node => bindInlineEditorEscape(node, closeInline) : undefined}>
      <div ref={adoptBody} />
      <div className="flex justify-end">
        {inlineOpen && <Button type="button" variant="ghost" size="toolbar" title={pinLabel}
          onClick={() => setState(pinned ? unpinnedState : 'pinned')}>
          {pinned ? <PinOff className="size-4" aria-hidden /> : <Pin className="size-4" aria-hidden />}{pinLabel}
        </Button>}
        <Button ref={collapseRef} type="button" variant="ghost" size="toolbar" onClick={closeInline}
          aria-expanded="true" aria-controls={contentId} aria-label={t('pageHeadCollapse')}>
          <ChevronUp className="size-3.5" aria-hidden />{t('collapseShort')}
        </Button>
      </div>
    </div>
    {/* Always mounted; carries only real summary changes that happened while collapsed. */}
    <div aria-live="polite" className="sr-only">{liveText}</div>
  </div>;
  return <>{head}{inline}{body}</>;
}
