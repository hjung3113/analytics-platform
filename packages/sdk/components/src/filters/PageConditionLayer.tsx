import { Suspense, useCallback, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { RotateCw, ServerCrash, X } from 'lucide-react';
import { useI18n, useMessages } from '@ap/kernel';
import { useDownloadAhead } from '@ap/kernel/host';
import { Button } from '@ap/ui';
import { LoadingBlock, StateMessage } from '../state/StateMessage';
import { ChunkLoadBoundary, useLazyChunk } from '../lazyChunk';
import type { PageConditionCategoriesProps } from './PageConditionCategories';
import { pageConditionChunk } from './pageConditionChunk';
import { PAGE_CONDITION_MESSAGES } from './pageConditionMessages';
import { scrollContainerOf, useVisibleAreaHeight } from '../visibleArea';

export type PageConditionLayerProps = PageConditionCategoriesProps & {
  id: string;
  open: boolean;
  onClose: () => void;
  globalSummary: ReactNode;
  onEditContext: () => void;
  footer?: ReactNode;
  /** A refused write (cap exceeded and the like) shown above the categories. */
  notice?: string | null;
  /** Focus this category on an automatic issue/required-value opening. */
  focusCategoryId?: string;
};

/** Mounted while the layer is open, so an opening after the download draws the editor in its first commit. */
function Editor({ onDrawn, onRetry, ...categories }: PageConditionCategoriesProps & { onDrawn: () => void; onRetry: () => void }) {
  const { t } = useI18n();
  const { Component, failed, attempt, onError, retry } = useLazyChunk(pageConditionChunk, pageConditionChunk.opened);
  if (failed) return <StateMessage tone="danger" icon={<ServerCrash className="size-4" aria-hidden />} title={t('stateError')}
    action={<Button size="sm" variant="secondary" onClick={() => { onRetry(); retry(); }}><RotateCw className="size-3.5" aria-hidden />{t('retry')}</Button>} />;
  return <ChunkLoadBoundary key={attempt} onError={onError}><Suspense fallback={<LoadingBlock rows={4} height={160} />}>
    <Component {...categories} /><Drawn onDrawn={onDrawn} />
  </Suspense></ChunkLoadBoundary>;
}
/** Commits together with the editor beside it. */
function Drawn({ onDrawn }: { onDrawn: () => void }) {
  useLayoutEffect(onDrawn, [onDrawn]);
  return null;
}

/** Page-body surface, deliberately in place: no portal, scrim, outside dismissal, inert or focus trap. */
export function PageConditionLayer({ id, open, onClose, globalSummary, onEditContext, footer, notice, focusCategoryId, ...categories }: PageConditionLayerProps) {
  const m = useMessages(PAGE_CONDITION_MESSAGES);
  const region = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const height = useVisibleAreaHeight(region, open);
  const downloadAhead = useDownloadAhead();
  useEffect(() => { downloadAhead?.(pageConditionChunk.ahead); }, [downloadAhead]);
  const focusCategory = useCallback(() => {
    const category = Array.from(content.current?.querySelectorAll<HTMLElement>('[data-page-condition]') ?? []).find(node => node.dataset.pageCondition === focusCategoryId);
    const heading = category?.querySelector<HTMLElement>('[role="heading"]');
    heading?.focus({ preventScroll: true });
    return heading != null;
  }, [focusCategoryId]);
  // The title keeps the focus for an editor still on its way. The category takes it over once, unless it left the title meanwhile.
  const holds = useRef(false);
  const holdFocus = useCallback(() => {
    title.current?.focus({ preventScroll: true });
    // The page may send focus on as the title receives it.
    holds.current = title.current !== null && (title.current.getRootNode() as Document | ShadowRoot).activeElement === title.current;
  }, []);
  useLayoutEffect(() => {
    if (open && !focusCategory()) holdFocus();
  }, [open, focusCategory, holdFocus]);
  const onDrawn = useCallback(() => {
    if (holds.current) focusCategory();
    holds.current = false;
  }, [focusCategory]);
  useLayoutEffect(() => {
    const element = region.current;
    if (!open || !element) return;
    const container = scrollContainerOf(element);
    const update = () => {
      const bottom = container ? container.getBoundingClientRect().top + container.clientHeight : window.innerHeight;
      const available = Math.max(0, bottom - element.getBoundingClientRect().top);
      element.style.setProperty('--page-condition-visible-height', `${Math.min(height ?? available, available)}px`);
    };
    update();
    container?.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    return () => { container?.removeEventListener('scroll', update); window.removeEventListener('resize', update); };
  }, [open, height]);
  return <div ref={region} data-page-condition-region className="sticky top-[var(--page-sticky-offset,0px)] z-10 h-0 shrink-0">
    <div id={id} ref={content} hidden={!open} role="dialog" aria-modal="false" aria-labelledby={`${id}-title`}
      className="h-[var(--page-condition-visible-height)] w-[var(--page-condition-layer-width)] max-w-full border-r border-border-subtle bg-surface-card shadow-xl"
      onKeyDown={event => {
        // Portaled inner Selects/popovers own their Escape even though React bubbles it through this surface.
        if (event.key !== 'Escape' || event.defaultPrevented || !event.currentTarget.contains(event.target as Node)) return;
        event.preventDefault(); event.stopPropagation(); onClose();
      }}>
      {open && <div className="flex h-full min-h-0 flex-col">
        <header className="shrink-0 space-y-2 border-b border-border-subtle p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 id={`${id}-title`} ref={title} tabIndex={-1} onBlur={() => { holds.current = false; }} className="text-sm font-semibold text-text-primary">{m('title')}</h2>
            <Button type="button" variant="ghost" size="icon-sm" aria-label={m('close')} onClick={onClose}><X className="size-4" aria-hidden /></Button>
          </div>
          <div role="group" aria-label={m('context')} className="space-y-1 text-xs text-text-secondary [overflow-wrap:anywhere]">{globalSummary}</div>
          <button type="button" className="rounded-sm text-xs text-accent-primary underline focus-visible:ring-2 focus-visible:ring-focus-ring" onClick={onEditContext}>{m('editContext')}</button>
        </header>
        <div data-page-condition-scroll className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">{notice && <p role="alert" className="mb-3 text-xs text-text-danger-label">{notice}</p>}<Editor {...categories} onDrawn={onDrawn} onRetry={holdFocus} /></div>
        {footer && <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border-subtle p-4">{footer}</footer>}
      </div>}
    </div>
  </div>;
}
