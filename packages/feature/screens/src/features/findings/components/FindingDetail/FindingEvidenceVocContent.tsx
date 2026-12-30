import { SkeletonBlocks } from '@ap/ui';
import { Lock } from 'lucide-react';

import { ApiError } from '../../../../lib/api/types';
import { HostLink, useHostSeam } from '../../../../lib/host/host-seam';
import { searchHref } from '../../../../lib/host/search';
import { ReadContent } from '../../../../lib/query/ReadContent';
import type { useFindingEvidenceVocs } from '../../hooks/useFindingEvidenceVocs';

const LINK_CLASS =
  'inline-flex items-center gap-1.5 text-sm text-accent-primary underline underline-offset-2 hover:text-accent-primary/80';

function RestrictedVoc() {
  return (
    <span
      className="inline-flex items-center gap-1.5 text-sm text-text-muted"
      data-testid="linked-evidence-voc-restricted"
    >
      <span className="inline-flex items-center gap-1 rounded border border-border-subtle bg-surface-blocked px-2 py-0.5 text-xs font-medium text-text-muted">
        <Lock className="h-3 w-3" aria-hidden="true" />
        권한 제한
      </span>
      <span>접근할 수 없는 항목</span>
    </span>
  );
}

export function FindingEvidenceVocContent({
  reads: { linksQuery, vocQueryById },
}: {
  reads: ReturnType<typeof useFindingEvidenceVocs>;
}) {
  const { canLink } = useHostSeam();
  const loading = <span className="text-sm text-text-muted">불러오는 중…</span>;
  return (
    <ReadContent
      read={linksQuery}
      pending={
        <div className="w-40" aria-label="근거 VOC 불러오는 중">
          <SkeletonBlocks blocks={[{ kind: 'body', size: 'compact', width: 'full' }]} />
        </div>
      }
      failed={<p className="text-sm text-text-danger">근거 VOC 목록을 불러오지 못했습니다.</p>}
    >
      {({ shown: links }) => links.length === 0 ? (
        <span className="text-text-muted">—</span>
      ) : (
        <div className="flex flex-col items-end gap-1.5" data-testid="linked-evidence-voc-list">
          {links.map((link) => {
            if (link.visibility_state !== 'allowed') return <RestrictedVoc key={link.id} />;
            const read = vocQueryById.get(link.source_id);
            if (!read) return <span key={link.id} className="text-sm text-text-muted">불러오는 중…</span>;
            const refused = read.error instanceof ApiError && (read.error.status === 403 || read.error.status === 404);
            return (
              <ReadContent
                key={link.id}
                read={read}
                pending={loading}
                failed={refused ? <RestrictedVoc /> : (
                  <span className="text-sm text-text-danger">근거 VOC를 불러오지 못했습니다.</span>
                )}
              >
                {({ shown: voc }) => {
                  if (!('title' in voc && 'display_id' in voc)) return <RestrictedVoc />;
                  const to = searchHref('/vocs', { view: 'inbox', selected: link.source_id });
                  const label = (
                    <>
                      <span>{voc.title}</span>
                      <span className="font-mono text-xs text-text-muted">{voc.display_id}</span>
                    </>
                  );
                  return canLink(to) ? (
                    <HostLink to={to} className={LINK_CLASS}>{label}</HostLink>
                  ) : (
                    <span className={LINK_CLASS}>{label}</span>
                  );
                }}
              </ReadContent>
            );
          })}
        </div>
      )}
    </ReadContent>
  );
}
