// IdentitySection — shared title block + status pill + reporter/time meta line.
// Managed System and source context live in the compact strip below the body.
// Reference: docs/design/history/feedbackops-prototype/screen-voc.jsx overview panel title.

import { useMeBridge } from '../../../../lib/api/me';
import { useManagedSystem } from '../../../../lib/cross-system/useManagedSystem';
import { FeatureTimestamp } from '../../../../components/FeatureTimestamp';
import type { VocDetailEnvelope } from '@ap/feature-shared';
import { ReporterStatusBadge } from '../../../../ui/index';
import { PanelTitleBlock, personFallbackLabel } from '@ap/ui';
import type * as React from 'react';

import { managedSystemText } from '../../../../lib/copy/voc';
import { Fact, FactLine } from '../FactLine';

// ── Source context labels ────────────────────────────────────────────────────

const SOURCE_CONTEXT_LABELS: Record<string, string> = {
  direct_use: '직접 사용',
  proxy_report: '타인 대신 보고',
  operational_discovery: '운영 중 발견',
  stakeholder_request: '이해관계자 요청',
};

// ── Props ────────────────────────────────────────────────────────────────────

export interface IdentitySectionProps {
  voc: VocDetailEnvelope;
  reporterDisplayName?: string | undefined;
  reporterEmail?: string | undefined;
  reporterPending?: boolean | undefined;
  /** The host's frame already shows the title; the block keeps only the status · reporter · time row (#1168 C-1). */
  titleInHeader?: boolean;
}

// ── Component ────────────────────────────────────────────────────────────────

export function IdentitySection({
  voc,
  reporterDisplayName,
  reporterEmail,
  reporterPending,
  titleInHeader,
}: IdentitySectionProps): React.ReactElement {
  const { data: me } = useMeBridge();
  const directoryLabel = personFallbackLabel({
    id: voc.reporter_id,
    displayName: reporterDisplayName,
    email: reporterEmail,
    unavailableText: '',
  });
  const resolvedReporterDisplayName = directoryLabel || personFallbackLabel({
    id: voc.reporter_id,
    displayName: me?.actor.id === voc.reporter_id ? me.actor.display_name : undefined,
    pending: reporterPending,
  });

  // Title block: prototype .panel-title typography via PanelTitleBlock.
  // Rhythm:
  //   - pt-2  (8 px)  — top inset (reference shows ~8 px from panel top).
  //   - mb-4  (16 px) — gap to next section, matches reference badge→BODY (~16 CSS).
  //   - title mb-1 (4 px) — tight gap to the status row (reference ≈ 8 CSS but
  //     visually feels too wide once the pill carries weight; user feedback
  //     "제목과 뱃지/날짜 간격 너무 넓음").
  //   - horizontal inset now provided by the scroll container (pt-7 px-6 in VocDetailPanel).
  return (
    <div className="mb-4 pt-2">
      {!titleInHeader && <PanelTitleBlock title={voc.title} inset="none" className="mb-1" />}
      <div className="flex items-center gap-2 text-xs text-text-muted">
        <ReporterStatusBadge status={voc.reporter_facing_status} />
        <span aria-hidden="true">·</span>
        <span>{resolvedReporterDisplayName}</span>
        <span aria-hidden="true">·</span>
        <span><FeatureTimestamp at={voc.created_at} notation="summary" /></span>
      </div>
    </div>
  );
}

// ── Metadata strip ───────────────────────────────────────────────────────────
// Managed System and source context as text. Severity stays in the
// row and Triage block; Analytics Area stays in Triage details.
export interface IdentityMetadataStripProps {
  voc: VocDetailEnvelope;
}

export function IdentityMetadataStrip({ voc }: IdentityMetadataStripProps): React.ReactElement {
  const managedSystem = useManagedSystem(voc.primary_managed_system_id);

  const sourceContextLabel = SOURCE_CONTEXT_LABELS[voc.source_context] ?? voc.source_context;

  return (
    <FactLine className="mt-3 text-xs text-text-secondary">
      {managedSystem !== null && <Fact>{managedSystemText(managedSystem)}</Fact>}
      <Fact>{sourceContextLabel}</Fact>
    </FactLine>
  );
}
