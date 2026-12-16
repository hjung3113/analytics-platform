import type { EndpointSpec } from '@ap/contracts';
import type { Lang, Text } from '@ap/kernel';
import type { VfItemViewComponent } from './pages/vf-item/VfItemView';

export type StartBoardReviewRow = {
  requestId: string;
  projectId: string;
  roundId: string;
  attemptId: string;
  itemId: string;
  title?: string;
  modelCode: string;
  softwareLabel: string | null;
  roundSeq: number;
  reviewKind: string;
  waitingReason: string;
  waitingSince: string;
  checkIds: string[];
};

type ReviewPage = { rows: StartBoardReviewRow[]; total?: number };

export type StartBoardReviewItemLabel = { itemText: string; requestSuffix: string; collisionSuffix?: string };
export type StartBoardReviewItemNames = (
  row: StartBoardReviewRow,
  parts: StartBoardReviewItemLabel,
) => { label: string; accessible: string };

export type StartBoardReviewSource = {
  endpoint: EndpointSpec<{ order?: string; limit?: number; cursor?: string }, ReviewPage>;
  alsoInvalidatedBy: readonly string[];
  itemLabels?: (
    rows: readonly StartBoardReviewRow[],
    options: { lang: Lang; projectNames?: StartBoardReviewItemNames },
  ) => ReadonlyMap<StartBoardReviewRow, StartBoardReviewItemLabel>;
  reviewKindText: (kind: string) => Text | undefined;
  waitingText: (reason: string) => Text | undefined;
  ItemView?: VfItemViewComponent;
};

// ADR-0128: the app supplies the queue's read and the shared item view without a dependency between menus.
let source: StartBoardReviewSource | null = null;
export function setStartBoardReviewSource(value: StartBoardReviewSource | null): void { source = value; }
export function startBoardReviewSource(): StartBoardReviewSource | null { return source; }
