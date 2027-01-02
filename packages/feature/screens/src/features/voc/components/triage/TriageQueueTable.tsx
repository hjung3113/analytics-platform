/**
 * The rows of the triage queue: the title, then severity, status and time on one line below it. «분석 영역 미지정», the owner and «보류»
 * stand there only where they apply. The VOC ID and the area's name are in the panel of the selected VOC.
 */
import { FeatureTimestamp } from '../../../../components/FeatureTimestamp';
import { useFocusHandOver } from '../../../../components/useFocusHandOver';
import { GLOSSARY } from '../../../../lib/copy/glossary';
import { VOC_INBOX_COPY } from '../../../../lib/copy/voc';
import { VOC_TRIAGE_TAB_LABELS } from '../../../../lib/copy/voc-views';
import { actorLabelsById } from '../../../../lib/cross-system/actor-labels';
import { useWorkspaceActors } from '../../../../lib/cross-system/useWorkspaceActors';
import { useResponsibilityIdentityNames } from '../../../tasks/components/ResponsibilityEditor';
import type { VocListItem } from '@ap/feature-shared';
import {
  Fact, ListTable, ListTableCell, type ListTableColumn, ListTableLoadingRow, ListTableLowerLine, ListTableRow, useListMotion,
} from '@ap/ui';
import * as React from 'react';
import { VocSeverityCell, VocSkeletonCells, VocStatusCell, VocTitleCell, vocOwnerText } from '../list/vocListCells';

const { columns: LABEL } = VOC_INBOX_COPY;
const COLUMNS: readonly ListTableColumn[] = [
  { id: 'title', label: LABEL.title, placement: 'min-w-0' },
  { id: 'severity', label: LABEL.severity, columnAt: '2xl' },
  { id: 'status', label: LABEL.status, columnAt: '2xl' },
  { id: 'facts', label: LABEL.facts, columnAt: 'never' },
];
const SKELETON_COUNT = 10;

function QueueTable({ children, ...rest }: Pick<React.ComponentProps<typeof ListTable>, 'bodyRef' | 'busyLabel' | 'children'>) {
  return (
    <ListTable label={GLOSSARY.triageQueue} columns={COLUMNS} openColumn="title" gridClassName="grid-cols-[minmax(0,1fr)]" hideHeadings {...rest}>
      {children}
    </ListTable>
  );
}

interface QueueRowsProps {
  vocs: VocListItem[];
  selectedId: string | null;
  /** False in the «보류» tab, where every row is postponed. */
  showPostponed: boolean;
  onSelect: (id: string) => void;
}

/**
 * Stays mounted without rows, so that the last row leaves with motion and a restored one comes back with it. It is out of reach then: a
 * screen reader has the empty text beside it, not a table with nothing in it.
 */
export function TriageQueueTable(rows: QueueRowsProps): React.ReactElement {
  const bodyRef = useListMotion({ scroller: 'ancestor' });
  const empty = rows.vocs.length === 0 || undefined;
  return (
    <div aria-hidden={empty} inert={empty}>
      <QueueTable bodyRef={bodyRef}>{!empty && <QueueRows {...rows} />}</QueueTable>
    </div>
  );
}

function QueueRows({ vocs, selectedId, showPostponed, onSelect }: QueueRowsProps) {
  const { actors, isPending } = useWorkspaceActors();
  const users = React.useMemo(() => actorLabelsById(actors), [actors]);
  const teams = useResponsibilityIdentityNames(null, [...new Set(vocs.flatMap((voc) => voc.owner_team_id ? [voc.owner_team_id] : []))]);
  return vocs.map((voc) => (
    <TriageQueueRow
      key={voc.id}
      voc={voc}
      ownerText={vocOwnerText(voc, {
        user: voc.owner_user_id ? users.get(voc.owner_user_id) : null,
        team: voc.owner_team_id ? teams.teamName(voc.owner_team_id) : null,
        pending: isPending,
      })}
      postponed={showPostponed && voc.review_postponed_at != null}
      selected={voc.id === selectedId}
      onSelect={() => {
        onSelect(voc.id);
      }}
    />
  ));
}

function TriageQueueRow({ voc, ownerText, postponed, selected, onSelect }: {
  voc: VocListItem;
  ownerText: string | null;
  postponed: boolean;
  selected: boolean;
  onSelect: () => void;
}) {
  const rowRef = React.useRef<HTMLElement>(null);
  useFocusHandOver(rowRef);
  const name = [
    { column: 'title', includeLabel: false },
    // Left out of the answer for a reader who may not see it; `null` is a decision still to make.
    ...(voc.severity !== undefined ? [{ column: 'severity' }] : []),
    { column: 'status' },
    { column: 'facts', includeLabel: false },
  ];
  return (
    <ListTableRow ref={rowRef} name={name} selected={selected} onSelect={onSelect} selectionBarTestId="triage-row-selected-bar">
      <VocTitleCell title={voc.title} />
      <ListTableLowerLine until="2xl">
        <VocSeverityCell severity={voc.severity} {...(voc.severity === null ? { missing: '미지정' } : {})} />{' '}
        {/* A filled badge keeps hanging out of the line, so that its row is as tall as the others. */}
        <VocStatusCell status={voc.reporter_facing_status} badgeClassName="@max-2xl/list-table:ml-0" />{' '}
        <ListTableCell column="facts" layout="facts">
          <Fact><FeatureTimestamp at={voc.created_at} notation="list" /></Fact>
          {voc.analytics_area_id === null && <Fact>분석 영역 미지정</Fact>}
          {ownerText !== null && <Fact>{ownerText}</Fact>}
          {postponed && <Fact>{VOC_TRIAGE_TAB_LABELS.waiting}</Fact>}
        </ListTableCell>
      </ListTableLowerLine>
    </ListTableRow>
  );
}

/** The first read of a tab: the same rows, so nothing jumps when they arrive. */
export function TriageQueueLoading(): React.ReactElement {
  return (
    <QueueTable busyLabel={VOC_INBOX_COPY.loading}>
      {Array.from({ length: SKELETON_COUNT }, (_, index) => (
        <ListTableLoadingRow key={index}><VocSkeletonCells /></ListTableLoadingRow>
      ))}
    </QueueTable>
  );
}
