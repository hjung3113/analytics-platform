import { useI18n, PlatformLink, useMenuQuery, usePlatform } from '@ap/kernel';
import { QueryView } from '@ap/components';
import { AlertTriangle } from 'lucide-react';
import { StatusBadge } from '@ap/ui';
import { specCoverageEndpoint } from '../../endpoints';
import { specMessages } from '../../messages';

/**
 * 명세 커버리지 of this model (and SW version) beside the spec header (#1496 R-f): requirements without a rule, from the rule catalog. Configuration
 * information, never a pass/fail; when it cannot be computed the reason is said, never a zero. Links to the validation rules coverage tab.
 */
export function SpecCoverageBadge({ modelId, softwareId, enabled }: { modelId: string; softwareId: string | null; enabled: boolean }) {
  const { tx } = useI18n(), { linkTo } = usePlatform();
  const query = useMenuQuery(specCoverageEndpoint, { modelId, ...(softwareId ? { softwareId } : {}) }, enabled);
  const response = query.response;
  if (!response) return null;
  if (response.outcome !== 'ok') return <QueryView query={query} widgetName={tx(specMessages.specificationCoverage)} emptyText={tx(specMessages.specificationCoverageUnavailable)} compact>{() => null}</QueryView>;
  if (!response.data) return null;
  const data = response.data;
  // A registry without the validation rules menu (it is a separate group) has no destination: the badge then shows without the link.
  let href: string | null = null;
  try { href = linkTo('log-rules', { page: { tab: 'coverage', modelId, ...(softwareId ? { softwareId } : {}) } }); } catch { href = null; }
  const reason = data.computable ? null : specMessages.coverageReason[data.reason];
  return <p className="flex flex-wrap items-center gap-2 text-xs text-text-secondary" aria-label={tx(specMessages.specificationCoverage)}>
    {data.computable
      ? <><StatusBadge tone={data.counts.no_rule > 0 ? 'warning' : 'neutral'}>{data.counts.no_rule > 0 && <AlertTriangle className="size-3" aria-hidden />}{tx(specMessages.coverageCounts(data.counts.no_rule, data.counts.total))}</StatusBadge><span>{tx(specMessages.coverageExplanation)}</span></>
      : <><StatusBadge tone="neutral">{tx(specMessages.specificationCoverageUnavailable)}</StatusBadge><span>{reason ? tx(reason) : ''}</span></>}
    {href && <PlatformLink className="text-accent-primary hover:underline" href={href}>{tx(specMessages.viewInValidationRules)}</PlatformLink>}
  </p>;
}
