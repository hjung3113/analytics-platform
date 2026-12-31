import { useId, useState, type ReactNode } from 'react';
import { useI18n } from '@ap/kernel';
import { cn } from '@ap/ui';
import { useInQueryPanel } from '../workspace/panelContext';
import { usePanelPreview } from '../workspace/panelPreview';
import { LoadingSkeletonLines } from './LoadingSkeletonLines';

// The shell draws these before any page, so this file stays free of the query reads of `StateView`, which load with the pages.

export type StateProps = { icon: ReactNode; title: string; body?: ReactNode; action?: ReactNode; tone?: 'neutral' | 'danger' | 'warning'; correlationId?: string; compact?: boolean; detail?: string;
  /** `false` when another live region of the page says the same words, so that they are read once. */
  live?: boolean;
  /** Keep the trace number inside the folded «기술 정보» instead of an inline caption: a successful empty result is not a failure (#3764 UX-02, 06 §19). */
  foldTrace?: boolean };

export function ServerDetail({ detail, correlationId }: { detail?: string; correlationId?: string }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const panel = useId();
  if (!detail && !correlationId) return null;
  // Support detail is folded until the user opens it (#1940).
  return <span className="max-w-full text-tiny">
    <button type="button" aria-expanded={open} aria-controls={panel} onClick={() => setOpen(value => !value)} className="cursor-pointer rounded-sm underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-focus-ring">{t('technicalInfo')}</button>
    {open && <span id={panel} className="mt-1 block max-w-full break-all" role="note" aria-label={t('serverDetail')}>{correlationId && <span className="t-mono block">{t('correlationId')}: {correlationId}</span>}{detail}</span>}
  </span>;
}

export function StateMessage(props: StateProps) {
  const box = useStateMessageBox(props);
  return <div role={box.role} className={box.className}><StateMessageContent {...props} /></div>;
}

/**
 * Package-internal (not re-exported by `index.ts`): the role and classes of the `StateMessage` box, for a caller that
 * keeps its own live-region element mounted across states and moves focus to it (`AuditTimeline`'s denial, #3807).
 */
export function useStateMessageBox({ tone = 'neutral', compact, live = true }: Pick<StateProps, 'tone' | 'compact' | 'live'>) {
  const panel = useInQueryPanel();
  const surface = { danger: 'border border-text-danger-label bg-accent-danger-soft text-text-secondary', warning: 'bg-accent-warn-soft text-text-warning-label', neutral: 'bg-surface-sunken text-text-secondary' }[tone];
  return {
    role: !live ? undefined : tone === 'danger' ? 'alert' as const : 'status' as const,
    className: cn('flex flex-col items-start gap-2', panel ? 'text-text-secondary' : ['rounded-md p-4', surface], compact ? 'p-3' : 'min-h-24'),
  };
}

/** Package-internal: what a `StateMessage` box holds — icon and title, body, actions and support detail (trace folded with `foldTrace`). */
export function StateMessageContent({ icon, title, body, action, tone = 'neutral', correlationId, detail, foldTrace }: StateProps) {
  const { t } = useI18n();
  const preview = usePanelPreview();
  return <>
    <div className={cn("flex items-center gap-2 font-semibold text-sm", tone === 'danger' && 'text-text-danger-label')}><span className={cn(tone === 'danger' ? 'text-text-danger' : tone === 'warning' && 'text-text-warning')}>{icon}</span>{title}</div>
    {body && <div className={cn("max-w-prose text-xs leading-4 break-keep", tone === 'danger' && 'text-text-secondary')}>{body}</div>}
    {!preview && (action || correlationId || detail) && <div className="flex flex-wrap items-center gap-3">
      {action}
      {correlationId && !foldTrace && <span className="t-mono text-tiny">{t('correlationId')}: {correlationId}</span>}
      <ServerDetail detail={detail} correlationId={foldTrace ? correlationId : undefined} />
    </div>}
  </>;
}

export function LoadingBlock({ rows = 3, height = 96, className }: { rows?: number; height?: number; className?: string }) {
  const { t } = useI18n();
  // eslint-disable-next-line shadcn/no-inline-styles -- block height comes from the height prop at runtime
  return <div role="status" aria-busy className={cn('space-y-2', className)} style={{ minHeight: height }}>
    <span className="sr-only">{t('loading')}</span>
    <LoadingSkeletonLines rows={rows} />
  </div>;
}
