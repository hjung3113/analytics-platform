import { useContext, useEffect, useRef, useState } from 'react';
import { Database, TriangleAlert } from 'lucide-react';
import { useI18n, useMessages, type QueryState } from '@ap/kernel';
import { type Assessment, formatMetricVersion, type Trust } from '@ap/contracts';
import { cn, Dot, Popover, PopoverContent, PopoverTrigger, StatusBadge, type Tone } from '@ap/ui';
import { trustCoverageText, trustInstantText, type TrustFooterText } from './trustFormat';
import { COMPONENTS_MESSAGES } from '../messages';
import { HeaderTrustYieldContext } from '../archetypes/headerYield';

const KIND_KEY: Record<Assessment['kind'], keyof typeof COMPONENTS_MESSAGES> = {
  collection: 'trustKindCollection',
  processing_delay: 'trustKindProcessingDelay',
  coverage: 'trustKindCoverage',
  time_domain: 'trustKindTimeDomain',
  respondent_history: 'trustKindRespondentHistory',
};

/** Lead priority when several problems are confirmed (#4036): coverage → collection → time basis → processing delay → history. */
const PROBLEM_PRIORITY: readonly Assessment['kind'][] = [
  'coverage',
  'collection',
  'time_domain',
  'processing_delay',
  'respondent_history',
];

const PROBLEM_KEY: Record<Assessment['kind'], keyof typeof COMPONENTS_MESSAGES> = {
  coverage: 'trustProblemCoverage',
  collection: 'trustProblemCollection',
  time_domain: 'trustProblemTimeDomain',
  processing_delay: 'trustProblemProcessingDelay',
  respondent_history: 'trustProblemRespondentHistory',
};

function assessmentTone(a: Assessment): Tone {
  return a.state === 'confirmed' ? 'warning' : a.state === 'clear' ? 'success' : 'neutral';
}

const STATE_KEY: Record<Assessment['state'], keyof typeof COMPONENTS_MESSAGES> = {
  confirmed: 'trustStateConfirmed',
  clear: 'trustStateClear',
  unknown: 'trustNotConfirmed',
};

const REASON_KEY: Record<NonNullable<Assessment['reason']>, keyof typeof COMPONENTS_MESSAGES> = {
  source_unavailable: 'trustReasonSourceUnavailable',
  check_failed: 'trustReasonCheckFailed',
};

function noTrustSummaryKey({ hasUpdated, hasCoverage }: { hasUpdated: boolean; hasCoverage: boolean }): keyof typeof COMPONENTS_MESSAGES {
  if (hasUpdated && hasCoverage) return 'trustNoTrustSummaryFinalUnknown';
  if (hasUpdated) return 'trustNoTrustSummaryNoCoverage';
  if (hasCoverage) return 'trustNoTrustSummaryNoUpdated';
  return 'trustNoTrustSummary';
}

/** Whether a query state is worded as a notice (checking / no result / unavailable) instead of a Trust button. */
export function isQueryTrustNotice(query: Pick<QueryState<unknown>, 'status' | 'response' | 'cancelled'>, hasDetails: boolean) {
  return query.status === 'loading' || query.response?.outcome !== 'ok' || (!query.response.trust && !hasDetails) || Boolean(query.cancelled);
}

/** Count of mounted indicators showing each warning per document: only the one joining from 0 speaks. */
const warningCountsByDoc = new WeakMap<Document, Map<string, number>>();

function warningCountsFor(doc: Document): Map<string, number> {
  let counts = warningCountsByDoc.get(doc);
  if (!counts) {
    counts = new Map();
    warningCountsByDoc.set(doc, counts);
  }
  return counts;
}

type DataTrustIndicatorProps = {
  className?: string;
  /** Scope named in the button and its details, such as the time window this evidence covers. */
  subjectLabel?: string;
  /** @deprecated Clear/unconfirmed status is always icon-only. In page headers, confirmed problem labels and badges can fold independently of this prop (#4036). */
  compact?: boolean;
  /** @deprecated Provisional and mixed-version badges never disappear silently (#4036). */
  hideProvisional?: boolean;
  /** Let the warning label and provisional/mixed badges wrap inside narrow containers (e.g. 200px table result line). */
  wrap?: boolean;
  /** @deprecated The indicator no longer switches to a separate summary fallback (#4036). */
  summary?: boolean;
  /** @deprecated Width probing is no longer needed without a summary fallback (#4036). */
  probe?: (node: HTMLElement | null) => void;
  /** When `trust` is null and `assessments` is non-empty, show the assessment items alone. The button and popover claim no update time, coverage or final/provisional status and say the response carried no Trust. Off by default: a null `trust` renders nothing. */
  showWithoutTrust?: boolean;
} & (
  | { trust: Trust | null; assessments: Assessment[]; query?: never }
  | { query: Pick<QueryState<unknown>, 'status' | 'response' | 'cancelled'>; trust?: never; assessments?: never }
);

/**
 * Data Trust indicator (§18, #4036):
 * - Clear / unconfirmed: grey database-cylinder icon only, with a descriptive accessible name; details in a popover.
 * - Confirmed problem: orange warning icon plus a short label of the highest-priority problem (and «외 N건»), announced once when it appears.
 * - Provisional and mixed logic-version badges never disappear silently.
 */
export function DataTrustIndicator(props: DataTrustIndicatorProps): import("react").JSX.Element | null {
  return <DataTrustIndicatorContent {...props} />;
}

type DataTrustIndicatorContentProps = (DataTrustIndicatorProps
  /* A chart given no assessments: the indicator claims no status. */
  | { trust: Trust | null; assessments?: undefined; query?: never; className?: string; wrap?: boolean; probe?: undefined; showWithoutTrust?: boolean; subjectLabel?: string }
) & {
  footerDetails?: Pick<TrustFooterText, 'source'> & Partial<TrustFooterText>;
  /** `trust` comes from a response, so a null one is said even when `footerDetails` words its values. */
  responseBacked?: boolean;
};

export function DataTrustIndicatorContent({ trust: providedTrust, assessments: providedAssessments, className, subjectLabel, wrap = false, probe, showWithoutTrust = false, query, footerDetails: customDetails, responseBacked = false }: DataTrustIndicatorContentProps) {
  const { t, lang } = useI18n();
  const m = useMessages(COMPONENTS_MESSAGES);
  const headerStages = useContext(HeaderTrustYieldContext);
  const [announced, setAnnounced] = useState('');

  const trust = query ? query.response?.trust ?? null : providedTrust;
  const assessments = query ? query.response?.assessments ?? [] : providedAssessments;

  const queryOutcome = query?.response?.outcome;
  const queryLoading = query ? query.status === 'loading' : false;
  const showQueryNotice = Boolean(query && isQueryTrustNotice(query, Boolean(customDetails)));
  const emptyResult = !showQueryNotice && !trust && !customDetails && !(showWithoutTrust && assessments?.length);
  const interactive = !showQueryNotice && !emptyResult && !probe;

  const confirmed = interactive
    ? (assessments ?? [])
        .filter(a => a.state === 'confirmed')
        .sort((a, b) => PROBLEM_PRIORITY.indexOf(a.kind) - PROBLEM_PRIORITY.indexOf(b.kind))
    : [];
  const primaryProblem = confirmed[0] ? m(PROBLEM_KEY[confirmed[0].kind]) : undefined;
  const warning = primaryProblem
    ? (confirmed.length > 1 ? m('trustProblemMultiple', { problem: primaryProblem, count: confirmed.length - 1 }) : primaryProblem)
    : undefined;
  const announcement = warning ? `${t('dataTrust')} · ${warning}` : '';

  const liveRef = useRef<HTMLSpanElement>(null);
  const spokenRef = useRef('');
  useEffect(() => {
    if (announcement === '') {
      if (spokenRef.current !== '') {
        spokenRef.current = '';
        setAnnounced('');
      }
      return;
    }
    const doc = liveRef.current?.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
    if (!doc) return;
    const counts = warningCountsFor(doc);
    const active = counts.get(announcement) ?? 0;
    counts.set(announcement, active + 1);
    const next = active === 0 ? announcement : '';
    if (spokenRef.current !== next) {
      spokenRef.current = next;
      setAnnounced(next);
    }
    return () => {
      const remaining = (counts.get(announcement) ?? 0) - 1;
      if (remaining <= 0) counts.delete(announcement);
      else counts.set(announcement, remaining);
    };
  }, [announcement]);

  if (showQueryNotice && query) {
    // «확인 중» only while nothing is drawn: a refresh keeps the result on screen, so the indicator keeps describing that result (06 §19 keepPrevious).
    const state = queryLoading ? 'panelTrustChecking' : queryOutcome === 'empty' && !query.cancelled ? 'panelTrustEmpty' : 'panelTrustUnavailable';
    return <span className={cn('inline-flex items-center gap-1 whitespace-nowrap text-xs text-text-secondary', className)}>
      <Dot tone="neutral" /><span className="sr-only">{t('dataTrust')} · </span>{m(state)}
    </span>;
  }
  if (emptyResult || probe) return null;

  // Not supplied is not «none reported»: without assessments there is no status to word.
  const supplied = assessments !== undefined;
  const claimNoTrust = !trust && (responseBacked || !customDetails);
  // Without a Trust or a single assessment nothing was evaluated, so no status and no explanation of one.
  const evaluated = supplied && Boolean(trust || assessments.length);
  const unknown = assessments?.filter(a => a.state === 'unknown') ?? [];
  const mixed = (trust?.sourceLogicVersions?.length ?? 0) >= 2;
  const mixedFolded = mixed && headerStages?.some(fold => fold.stage === 'mixed');
  const provisionalFolded = trust?.provisional && headerStages?.some(fold => fold.stage === 'provisional');
  const problemFolded = headerStages?.some(fold => fold.stage === 'problem');
  const showBadgeDot = mixedFolded || provisionalFolded;
  const mixedText = m('trustLogicMixed');
  const noTrustText = m('trustNoTrust');

  let status: string | undefined;
  if (warning) status = warning;
  else if (unknown.length) status = m('trustSomeUnconfirmed');
  else if (evaluated) status = m('trustStateClear');

  const accessibleName = [
    t('dataTrust'),
    status,
    claimNoTrust && supplied && noTrustText,
    trust?.provisional && t('provisional'),
    mixed && mixedText,
    subjectLabel,
  ].filter(Boolean).join(' · ');

  const detailsSource = customDetails?.source ?? trust?.source;
  const detailsUpdated = customDetails?.updated ?? (trust && trustInstantText(trust.updatedAt, lang, 'minute'));
  const detailsCoverage = customDetails?.coverage ?? (trust && trustCoverageText(trust.coverage, lang));
  const hasDetailsUpdated = detailsUpdated != null;
  const hasDetailsCoverage = detailsCoverage != null;

  const databaseIcon = showBadgeDot ? (
    <span className="relative inline-flex shrink-0" aria-hidden>
      <Database className="size-3.5 text-text-muted" />
      <Dot tone="warning" className="absolute -top-0.5 -right-0.5 size-1.5" />
    </span>
  ) : <Database className="size-3.5 shrink-0 text-text-muted" aria-hidden />;

  return <>
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            'group/trust inline-flex min-h-8 items-center gap-1.5 rounded-sm px-1.5 text-xs text-text-secondary hover:bg-surface-sunken',
            wrap && 'min-w-0 max-w-full flex-wrap text-left',
            className,
          )}
          aria-label={accessibleName}
          title={accessibleName}
          data-header-trust={headerStages ? '' : undefined}
          data-header-trust-problem={headerStages && warning ? '' : undefined}
          data-header-trust-mixed={headerStages && mixed ? '' : undefined}
          data-header-trust-provisional={headerStages && trust?.provisional ? '' : undefined}
        >
          {warning ? (
            <span className={cn('inline-flex items-center gap-1', wrap ? 'min-w-0 break-keep wrap-anywhere' : 'shrink-0 whitespace-nowrap')}>
              <TriangleAlert className="size-4 shrink-0 text-text-warning" aria-hidden />
              {!problemFolded && <span className="font-medium text-text-warning-label">{warning}</span>}
            </span>
          ) : databaseIcon}
          {trust?.provisional && !provisionalFolded && <StatusBadge tone="warning" className="shrink-0 whitespace-nowrap">{t('provisional')}</StatusBadge>}
          {mixed && !mixedFolded && <StatusBadge tone="warning" className="shrink-0 whitespace-nowrap">{mixedText}</StatusBadge>}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80" aria-label={subjectLabel ? accessibleName : undefined}>
        <p className="t-card-title mb-2">{subjectLabel ? `${t('dataTrust')} · ${subjectLabel}` : t('dataTrust')}</p>
        {status && <p className="mb-2 text-text-secondary">{status}</p>}
        {claimNoTrust && supplied && <p className="mb-2 text-text-secondary">{m(noTrustSummaryKey({ hasUpdated: hasDetailsUpdated, hasCoverage: hasDetailsCoverage }))}</p>}
        {(trust || customDetails) && <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 tabular">
          {hasDetailsUpdated && <><dt className="text-text-secondary">{t('updated')}</dt><dd>{detailsUpdated}</dd></>}
          {trust && <><dt className="text-text-secondary">{t('dataThrough')}</dt><dd>{trustInstantText(trust.dataThrough, lang, 'minute')}</dd></>}
          {hasDetailsCoverage && <><dt className="text-text-secondary">{t('coverage')}</dt><dd>{detailsCoverage}</dd></>}
          {trust?.metricVersion && <><dt className="text-text-secondary">{t('metricVersion')}</dt><dd>{/^\d+$/.test(trust.metricVersion) ? formatMetricVersion(trust.metricVersion) : trust.metricVersion}</dd></>}
          {!!trust?.sourceLogicVersions?.length && <><dt className="text-text-secondary">{m('trustSourceLogicVersions')}</dt><dd>{trust.sourceLogicVersions.join(', ')}{mixed && <span className="block text-text-secondary">{mixedText}</span>}</dd></>}
          {trust && <><dt className="text-text-secondary">{t('status')}</dt><dd>{trust.provisional ? t('provisional') : t('final')}</dd></>}
          <dt className="text-text-secondary">{t('source')}</dt><dd className="t-mono">{detailsSource}</dd>
        </dl>}
        {supplied && evaluated && <><ul className="mt-3 space-y-1.5 border-t border-border-subtle pt-2">
          {assessments.map(a => <li key={a.kind} className="flex items-start justify-between gap-2">
            <span>{m(KIND_KEY[a.kind])}</span>
            <span className="min-w-0 wrap-anywhere text-right">
              <StatusBadge tone={assessmentTone(a)}>{m(STATE_KEY[a.state])}</StatusBadge>
              {a.reason && <span className="mt-0.5 block text-tiny text-text-secondary">{m(REASON_KEY[a.reason])}</span>}
              {a.state === 'unknown' && !a.reason && <span className="mt-0.5 block text-tiny text-text-secondary">{m('trustUnknownReasonFallback')}</span>}
              {a.detail && <span className="mt-0.5 block text-tiny text-text-secondary">{a.detail}</span>}
              {a.state !== 'unknown' && (a.statusSource || a.observedAt) && <span className="mt-0.5 block text-tiny text-text-secondary">
                {[a.statusSource, a.observedAt && trustInstantText(a.observedAt, lang)].filter(Boolean).join(' · ')}
              </span>}
            </span>
          </li>)}
        </ul>
        <p className="mt-2 text-tiny text-text-secondary">{m('trustClearExplanation')}</p></>}
      </PopoverContent>
    </Popover>
    <span ref={liveRef} aria-live="polite" aria-atomic="true" className="sr-only">{announced}</span>
  </>;
}
