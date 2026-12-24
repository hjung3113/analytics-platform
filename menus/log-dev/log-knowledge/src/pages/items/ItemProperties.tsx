import { itemBadgeMessages, itemMessages } from '../../messages';
import { useI18n, useQueryContext } from '@ap/kernel';
import { FieldList, FieldRow } from '@ap/ui';
import type { AssessmentDimension, ItemDetail } from '../../endpoints';
import { AssessControl, type AssessChoices } from './AssessFields';
import { OwnerChip, StateBadge, TypeBadge } from './ItemBadges';

/** What a publisher can do from the properties column; absent for a reader and on an archived Item. */
export type PropertiesWrite = {
  /** Why no write may start now (the picked Revision is still loading); undefined when writes are open. */
  waitingReason: string | undefined;
  /** The shown version is not confirmed current (being read again, or kept after a failed re-read): an assessment send waits instead of writing. */
  reloading: boolean;
  onConflict: () => void;
  /** Open the 검증 상태 control once (the `drawer=assess` link). */
  openVerification: boolean;
};

/**
 * The properties column of the Item detail (#3808): the SDK label–value list of single values (owner, type, publication and the two
 * assessment axes). An assessment row's value is the publisher's state-change control, which shows the current state itself; a reader
 * and an archived Item get the plain badge. The lists (subjects, links, Revisions) are body sections.
 */
export function ItemProperties({ detail, write, choices }: { detail: ItemDetail; write: PropertiesWrite | null; choices?: AssessChoices }) {
  const { tx } = useI18n();
  const { scopeId } = useQueryContext();
  const { item, revision } = detail;
  // An assessment judges the Item as its latest Revision states it: an older Revision is reading only.
  const assessReason = write?.waitingReason ?? (revision.revisionNo === item.latestRevisionNo ? undefined : tx(itemMessages.assessLatestOnly));
  const current: Record<AssessmentDimension, string> = { verification: item.verificationState, processing: item.processingState };
  // A state change belongs to this Item, person and Scope. The page keys the first two; a Scope move starts the control anew.
  const state = (axis: AssessmentDimension) => write
    ? <AssessControl key={scopeId ?? undefined} axis={axis} item={item} disabledReason={assessReason} reloading={write.reloading} onConflict={write.onConflict} choices={choices} autoOpen={axis === 'verification' && write.openVerification} />
    : <StateBadge axis={axis} value={current[axis]} />;
  return <FieldList>
    <FieldRow layout="property" label={tx(itemMessages.owner)}><OwnerChip owner={item.owner} /></FieldRow>
    <FieldRow layout="property" label={tx(itemMessages.type)}><TypeBadge code={revision.typeCode} /></FieldRow>
    <FieldRow layout="property" label={tx(itemBadgeMessages.axis.publication)}>
      <span className="flex flex-wrap items-center gap-1.5"><StateBadge axis="publication" value={item.publicationState} /><span className="t-mono text-xs text-text-muted">r{item.latestRevisionNo}</span></span>
    </FieldRow>
    <FieldRow layout="property" label={tx(itemMessages.filterVerification)}>{state('verification')}</FieldRow>
    <FieldRow layout="property" label={tx(itemMessages.filterProcessing)}>{state('processing')}</FieldRow>
  </FieldList>;
}
