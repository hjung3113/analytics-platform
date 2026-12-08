import { itemBadgeMessages, itemMessages } from '../../messages';
import { useI18n, usePlatform } from '@ap/kernel';
import { Button, FieldList, FieldRow } from '@ap/ui';
import type { ItemDetail } from '../../endpoints';
import { AssessControl } from './AssessFields';
import { OwnerChip, StateBadge, TypeBadge } from './ItemBadges';
import { LinkList, RevisionList } from './ItemDetailParts';
import { SubjectChips } from './ItemSubjects';

/** What a publisher can do from the properties column; absent for a reader and on an archived Item. */
export type PropertiesWrite = {
  /** Why no write may start now (the picked Revision is still loading); undefined when writes are open. */
  waitingReason: string | undefined;
  /** Why «새 리비전» is closed (also while only a kept detail is shown after a failed re-read); undefined when it is open. */
  reviseReason: string | undefined;
  /** The shown version is not confirmed current (being read again, or kept after a failed re-read): an assessment send waits instead of writing. */
  reloading: boolean;
  onConflict: () => void;
  /** Open the 검증 상태 control once (the `drawer=assess` link). */
  openVerification: boolean;
};

/**
 * The properties column of the Item detail (#3808): the SDK label–value list (owner, type, publication, the two assessment axes, subjects,
 * links, Revisions), then the publisher's actions — «새 리비전» and one state-change control per assessment axis.
 */
export function ItemProperties({ detail, write }: { detail: ItemDetail; write: PropertiesWrite | null }) {
  const { tx } = useI18n();
  const { setPage } = usePlatform();
  const { item, revision } = detail;
  const viewing = revision.revisionNo;
  // An assessment judges the Item as its latest Revision states it: an older Revision is reading only.
  const assessReason = write?.waitingReason ?? (viewing === item.latestRevisionNo ? undefined : tx(itemMessages.assessLatestOnly));
  return <div className="grid min-w-0 gap-4">
    <FieldList>
      <FieldRow layout="detail" label={tx(itemMessages.owner)}><OwnerChip owner={item.owner} /></FieldRow>
      <FieldRow layout="detail" label={tx(itemMessages.type)}><TypeBadge code={revision.typeCode} /></FieldRow>
      <FieldRow layout="detail" label={tx(itemBadgeMessages.axis.publication)}>
        <span className="flex flex-wrap items-center gap-1.5"><StateBadge axis="publication" value={item.publicationState} /><span className="t-mono text-xs text-text-muted">r{item.latestRevisionNo}</span></span>
      </FieldRow>
      <FieldRow layout="detail" label={tx(itemMessages.filterVerification)}><StateBadge axis="verification" value={item.verificationState} /></FieldRow>
      <FieldRow layout="detail" label={tx(itemMessages.filterProcessing)}><StateBadge axis="processing" value={item.processingState} /></FieldRow>
      <FieldRow layout="detail" label={tx(itemMessages.target)}><SubjectChips subjects={detail.subjects} /></FieldRow>
      <FieldRow layout="detail" label={tx(itemMessages.linkedItems)}><LinkList links={detail.links} /></FieldRow>
      <FieldRow layout="detail" label={tx(itemMessages.revision)}>
        <RevisionList revisions={detail.revisions} latest={item.latestRevisionNo} viewing={viewing}
          onSelect={n => setPage({ rev: n === item.latestRevisionNo ? null : String(n) })} />
      </FieldRow>
    </FieldList>
    {write && <div className="grid gap-3">
      <Button type="button" variant="secondary" size="sm" className="justify-self-start" disabled={write.reviseReason !== undefined} title={write.reviseReason}
        onClick={() => setPage({ drawer: 'revise' })}>{tx(itemMessages.newRevision)}</Button>
      <AssessControl axis="verification" item={item} disabledReason={assessReason} reloading={write.reloading} onConflict={write.onConflict} autoOpen={write.openVerification} />
      <AssessControl axis="processing" item={item} disabledReason={assessReason} reloading={write.reloading} onConflict={write.onConflict} />
    </div>}
  </div>;
}
