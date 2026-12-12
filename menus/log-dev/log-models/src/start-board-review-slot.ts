import type { EndpointSpec } from '@ap/contracts';
import type { Text } from '@ap/kernel';

type ReviewPage = { rows: { modelId: string; roundSeq: number; waitingReason: string }[]; total: number };

export type StartBoardReviewSource = {
  endpoint: EndpointSpec<{ order?: string; limit?: number; cursor?: string }, ReviewPage>;
  alsoInvalidatedBy: readonly string[];
  waitingText: (reason: string) => Text | undefined;
};

// ADR-0128: the app supplies the queue's read and copy without a dependency between menus.
let source: StartBoardReviewSource | null = null;
export function setStartBoardReviewSource(value: StartBoardReviewSource | null): void { source = value; }
export function startBoardReviewSource(): StartBoardReviewSource | null { return source; }
