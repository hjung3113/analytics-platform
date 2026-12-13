import type { EndpointSpec } from '@ap/contracts';
import type { Lang, Text } from '@ap/kernel';
import type { VfItemViewComponent } from './pages/vf-item/VfItemView';

export type StartBoardReviewRow = {
  requestId: string;
  projectId: string;
  roundId: string;
  attemptId: string;
  itemId: string;
  modelCode: string;
  softwareLabel: string | null;
  roundSeq: number;
  reviewKind: string;
  waitingReason: string;
  waitingSince: string;
  checkIds: string[];
};

type ReviewPage = { rows: StartBoardReviewRow[]; total?: number };

export type StartBoardReviewSource = {
  endpoint: EndpointSpec<{ order?: string; limit?: number; cursor?: string }, ReviewPage>;
  alsoInvalidatedBy: readonly string[];
  itemSuffixes?: (
    rows: readonly StartBoardReviewRow[],
    options: { itemText: (row: StartBoardReviewRow) => string; waitingTime: (at: string) => string; lang: Lang },
  ) => ReadonlyMap<StartBoardReviewRow, string>;
  reviewKindText: (kind: string) => Text | undefined;
  waitingText: (reason: string) => Text | undefined;
  ItemView?: VfItemViewComponent;
};

// ADR-0128: the app supplies the queue's read and the shared item view without a dependency between menus.
let source: StartBoardReviewSource | null = null;
export function setStartBoardReviewSource(value: StartBoardReviewSource | null): void { source = value; }
export function startBoardReviewSource(): StartBoardReviewSource | null { return source; }
