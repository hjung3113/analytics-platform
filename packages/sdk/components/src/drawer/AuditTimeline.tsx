import { useEffect, useId, useRef, type ReactNode } from 'react';
import { Ban, ChevronDown, FilePen, FilePlus2, FileX2, Loader2, RefreshCw, RotateCw, Trash2 } from 'lucide-react';
import { formatFeedTime, useI18n, useMessages, type AuditMore } from '@ap/kernel';
import { Button, cn, StatusBadge } from '@ap/ui';
import { compareAuditEvents, type AuditEvent, type Text } from '@ap/contracts';
import { COMPONENTS_MESSAGES } from '../messages';
import { outcomeTone } from '../state/outcomePresentation';
import { releaseFocusLater } from '../state/releaseFocusLater';
import { StateMessageContent, useStateMessageBox } from '../StateView';

const ICONS = { create: FilePlus2, update: FilePen, retire: FileX2, sync: RefreshCw, delete: Trash2 };
const DENIAL_MESSAGE = { compact: true, tone: outcomeTone({ outcome: 'forbidden' }) };
const ACTION_KEY = {
  create: 'auditActionCreate',
  update: 'auditActionUpdate',
  retire: 'auditActionRetire',
  sync: 'auditActionSync',
  delete: 'auditActionDelete',
} as const;
// Same words as the admin audit table's source column (W-336 F3); kept local — components never import menu helpers.
const SOURCE_KEY = { user: 'auditSourceUser', system: 'auditSourceSystem' } as const;

export type AuditFieldDisplay = { label: Text; format?: (value: unknown) => string };
export type AuditTimelineProps<TEvent extends AuditEvent = AuditEvent> = {
  events: readonly TEvent[];
  more?: AuditMore;
  /** Display-only labels and formatters; unlisted keys retain their recorded key and values. */
  fields?: Readonly<Record<string, AuditFieldDisplay>>;
  /** Synchronous, consumer-owned lookup. Undefined keeps the raw actor; a resolved name retains the id in its title. */
  actorName?: (actor: string) => string | undefined;
  /** Optional tooltip title for a formatted before/after change value (for example a raw ID behind a resolved name). */
  changeTitle?: (event: AuditEvent, field: string, side: 'before' | 'after') => string | undefined;
  /** Optional non-interactive metadata for the original event. Return null or undefined to keep the plain row. */
  renderRowMetadata?: (event: TEvent) => ReactNode;
};

/** Platform AuditTimeline (§13): who/when/what changed with before→after, newest first. Domain supplies events.
 *  `at` is a real instant (§6.3): sorted by instantEpochMs desc (string compare is wrong once `Z` and `+09:00`
 *  both occur), id asc as tie-break, and shown in the viewer's zone by formatFeedTime. A bad `at`
 *  throws — producers are in this repo, so the error surfaces instead of hiding behind a fallback. `changes`
 *  values are text, not instants: a naive validTo prints digit-for-digit and keeps its wall-clock digits.
 *  `more` (ADR-0085, from `useEntityAudit`) adds the older-pages control after the list; without it the markup is
 *  the plain list. The whole list, appended pages included, is sorted by the same comparison. */
export function AuditTimeline<TEvent extends AuditEvent>({ events, more, fields, actorName, changeTitle, renderRowMetadata }: AuditTimelineProps<TEvent>) {
  const { t, tx, lang } = useI18n();
  const m = useMessages(COMPONENTS_MESSAGES);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const captionRef = useRef<HTMLParagraphElement>(null);
  const noticeRef = useRef<HTMLDivElement>(null);
  const metadataPrefix = useId();
  const itemRefs = useRef(new Map<string, HTMLLIElement>());
  // Remember which button held focus so its removal can hand focus to the result.
  const buttonFocused = useRef<HTMLButtonElement | null>(null);
  const last = more?.last ?? null;
  // Withdrawn access shows no change already read, whatever `events` the caller still holds.
  const forbidden = more?.status === 'error' && more.error?.outcome === 'forbidden';
  const denialBox = useStateMessageBox(DENIAL_MESSAGE);
  const showsButton = !forbidden && events.length > 0 && more !== undefined && more.status !== 'end';
  useEffect(() => {
    const button = buttonRef.current;
    if (showsButton) {
      if (!button || button.ownerDocument.activeElement !== button) return;
    } else {
      const focusedButton = buttonFocused.current;
      buttonFocused.current = null;
      if (!focusedButton) return;
      const { activeElement, body } = focusedButton.ownerDocument;
      if (activeElement && activeElement !== body) return;
    }
    if (forbidden) noticeRef.current?.focus();
    else if (last) (last.firstId ? itemRefs.current.get(last.firstId) : captionRef.current)?.focus();
  }, [forbidden, last, showsButton]);
  // Same three slots as the paging markup below, so the status region stays mounted and announces the denial; it is the
  // visible notice too, and the focus target.
  if (forbidden) return <div className="space-y-3">
    {null}
    {null}
    <div ref={noticeRef} role={denialBox.role} tabIndex={-1} className={cn(denialBox.className, 'outline-none focus-visible:ring-2 focus-visible:ring-focus-ring')}>
      <StateMessageContent tone={DENIAL_MESSAGE.tone} icon={<Ban className="size-4" aria-hidden />} title={m('auditForbidden')} body={m('auditForbiddenBody')} />
    </div>
  </div>;
  if (!events.length) return <p className="rounded-md bg-surface-sunken p-3 text-xs text-text-secondary">{m('auditEmpty')}</p>;
  const sorted = [...events].sort(compareAuditEvents);
  const list = <ol aria-busy={more ? more.status === 'loading' : undefined} className="relative space-y-3 before:absolute before:bottom-2 before:left-[11px] before:top-2 before:w-px before:bg-border-subtle">
    {sorted.map((e, index) => {
      const Icon = ICONS[e.action];
      const actor = actorName?.(e.actor) ?? e.actorLabel ?? e.actor;
      const at = formatFeedTime(e.at, lang);
      const metadata = renderRowMetadata?.(e);
      const metadataId = metadata == null || typeof metadata === 'boolean' ? undefined : `${metadataPrefix}-metadata-${index}`;
      return <li key={e.id} ref={node => { if (node) itemRefs.current.set(e.id, node); else itemRefs.current.delete(e.id); }} tabIndex={more ? -1 : undefined}
        aria-describedby={metadataId}
        className={more ? 'relative grid grid-cols-[24px_1fr] gap-3 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-focus-ring' : 'relative grid grid-cols-[24px_1fr] gap-3'}>
        <span className="z-[1] grid size-6 place-items-center rounded-pill border border-border-subtle bg-surface-card text-text-muted"><Icon className="size-3.5" aria-hidden /></span>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-semibold text-text-primary">{m(ACTION_KEY[e.action])}</span>
            <StatusBadge tone={e.source === 'system' ? 'neutral' : 'info'}>{m(SOURCE_KEY[e.source])}</StatusBadge>
            <span className="t-mono text-text-secondary" title={actor !== e.actor ? e.actor : undefined}>{actor}</span>
            <time className="ml-auto tabular text-text-muted" dateTime={e.at} title={at.title}>{at.text}</time>
          </div>
          {metadataId && <div id={metadataId} className="mt-1 text-xs text-text-secondary">{metadata}</div>}
          {e.changes && <dl className="mt-1 space-y-0.5 rounded-md bg-surface-sunken px-2 py-1.5 text-xs">
            {Object.entries(e.changes).map(([field, [before, after]]) => {
              const display = fields && Object.hasOwn(fields, field) ? fields[field] : undefined;
              const label = display ? tx(display.label) : field;
              const valueText = (value: string | null) => display?.format ? display.format(value) : value ?? '∅';
              const beforeTitle = changeTitle?.(e, field, 'before');
              const afterTitle = changeTitle?.(e, field, 'after');
              return <div key={field} className="flex flex-wrap gap-x-2">
                <dt className="t-mono text-text-secondary" aria-label={display ? label : undefined}>{label}</dt>
                <dd className="tabular"><span className="text-text-danger-label line-through decoration-1" title={beforeTitle}>{valueText(before)}</span> → <span className="text-text-success-label" title={afterTitle}>{valueText(after)}</span></dd>
              </div>;
            })}
          </dl>}
          {e.reason && <p className="mt-1 text-xs text-text-secondary">{e.reason}</p>}
        </div>
      </li>;
    })}
  </ol>;
  if (!more) return list;

  const endText = m('auditNoOlder');
  const loading = more.status === 'loading';
  const failed = more.status === 'error' ? more.error : null;
  const announcement = last && (last.added > 0 ? m(last.added === 1 ? 'auditLoadedMoreOne' : 'auditLoadedMoreMany', { count: last.added }) : '') + (more.status === 'end' ? `${last.added > 0 ? ' ' : ''}${endText}` : '');
  return <div className="space-y-3">
    {list}
    {more.status === 'end' ? (last && <p ref={captionRef} tabIndex={-1} className="t-caption rounded-sm text-text-muted outline-none focus-visible:ring-2 focus-visible:ring-focus-ring">{endText}</p>)
      : <div className="space-y-2">
        <Button ref={buttonRef} type="button" variant="secondary" size="sm" className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
          aria-disabled={loading || undefined} aria-busy={loading || undefined}
          onFocus={event => { buttonFocused.current = event.currentTarget; }}
          onBlur={event => {
            const node = event.currentTarget;
            if (event.relatedTarget === null) {
              releaseFocusLater(node, () => { if (buttonFocused.current === node) buttonFocused.current = null; });
            } else if (buttonFocused.current === node) buttonFocused.current = null;
          }}
          onClick={() => { if (!loading) more.load(); }}>
          {loading ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : failed ? <RotateCw className="size-3.5" aria-hidden /> : <ChevronDown className="size-3.5" aria-hidden />}
          {failed ? m('auditRetry') : m('auditLoadOlder')}
        </Button>
        {failed && <p role="alert" className="t-caption text-text-danger-label">
          {m('auditLoadError')} <span className="t-mono">{t('correlationId')}: {failed.correlationId}</span>
        </p>}
      </div>}
    <div role="status" className="sr-only">{last && <span key={last.seq}>{announcement}</span>}</div>
  </div>;
}
