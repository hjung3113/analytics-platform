import type { HighlightLineSummary, HighlightMatch } from '../barHighlight';
import type { HighlightLine } from '../highlightList';
import {
  projectHighlightLineContent, projectHighlightLineWalk,
  type BarLineProjectionData, type HighlightLineView, type HighlightLineWalkData, type WaferLineProjectionData,
} from '../highlightLineView';

export type HighlightLineProjectionData = BarLineProjectionData & WaferLineProjectionData & HighlightLineWalkData;

/** Content and walk of one line together, as the page puts them. */
export function projectHighlightLine(
  line: HighlightLine,
  match: HighlightMatch | undefined,
  data: HighlightLineProjectionData,
  summary?: HighlightLineSummary,
): HighlightLineView {
  return projectHighlightLineWalk(
    projectHighlightLineContent(line, match, data, data),
    data,
    summary,
  );
}
