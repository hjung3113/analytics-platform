import { GLOSSARY } from '../../../../lib/copy/glossary';
import { MILESTONE_COPY } from '../../../../lib/copy/tasks';
import { useHostNavigate, useHostSeam } from '../../../../lib/host/host-seam';
import type { MilestoneDetailDto } from '@ap/feature-shared';
import { Button, DirtyConfirmation } from '@ap/ui';
import { ArrowRight } from 'lucide-react';
import * as React from 'react';
import { MilestoneOutlineBadge, MilestonePanelSectionTitle } from '../MilestoneIdentity';

export function MilestoneSourceSection({
  sourceFinding,
  titleDirty,
  discardTitleEdit,
}: {
  sourceFinding: MilestoneDetailDto['source_finding'];
  titleDirty: boolean;
  discardTitleEdit: () => void;
}) {
  const navigate = useHostNavigate();
  const { canLink } = useHostSeam();
  // The Finding screen is the host's to link: a host without it shows no action.
  const findingHref = sourceFinding !== null ? `/findings/${sourceFinding.id}` : null;
  const [pendingFindingId, setPendingFindingId] = React.useState<string | null>(null);

  return (
    <>
      <div className="mb-8">
        {/* Title row carries the prototype's Open finding action when a
            source Finding is linked (finding 3): navigation to the existing
            Finding detail route only — no Finding → Milestone writer. */}
        <div className="flex items-center justify-between">
          <MilestonePanelSectionTitle className="mb-0">출처</MilestonePanelSectionTitle>
          {sourceFinding !== null && findingHref !== null && canLink(findingHref) && (
            <Button
              variant="subtle"
              size="sm"
              spacing="compact"
              padding="compact"
              className={
                // eslint-disable-next-line shadcn/no-restyle -- the source Finding action is a 24px secondary link aligned to the section title
                'h-6 text-xs'
              }
              onClick={() => {
                // R4 — an unsaved title draft confirms before the panel
                // is left; a clean panel navigates immediately.
                if (titleDirty) {
                  setPendingFindingId(sourceFinding.id);
                  return;
                }
                navigate(findingHref);
              }}
            >
              <ArrowRight className="h-[11px] w-[11px]" aria-hidden="true" />
              Finding 열기
            </Button>
          )}
        </div>
        {sourceFinding ? (
          <div className="mt-2.5 flex flex-col gap-1.5 rounded-md bg-surface-canvas p-3">
            <span className="text-xs text-text-muted">{GLOSSARY.fromFinding}</span>
            <div className="text-sm font-medium text-text-primary">
              <span className="mr-1.5 font-mono text-xs text-text-muted">
                {sourceFinding.display_id}
              </span>
              {sourceFinding.title}
            </div>
            {/* Prototype renders the finding summary at 12px (text-xs) with
                1.55 line height (screen-milestones.jsx Source block). */}
            <p className="text-xs leading-note text-text-muted">{sourceFinding.summary}</p>
            <div className="flex flex-wrap gap-2">
              <MilestoneOutlineBadge>
                근거 · {sourceFinding.evidence_count}
              </MilestoneOutlineBadge>
            </div>
          </div>
        ) : (
          // No Finding → Milestone writer exists (#514 out-of-scope list):
          // ship the prototype's standalone copy without a Link control.
          <div className="mt-2 text-sm text-text-muted">
            {MILESTONE_COPY.sourceUnlinked}
          </div>
        )}
      </div>
      <DirtyConfirmation
        open={pendingFindingId !== null}
        onConfirm={() => {
          const findingId = pendingFindingId;
          setPendingFindingId(null);
          discardTitleEdit();
          if (findingId !== null) navigate(`/findings/${findingId}`);
        }}
        onCancel={() => setPendingFindingId(null)}
      />
    </>
  );
}
