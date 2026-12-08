import { isAnswered } from '@ap/contracts';
import { useMenuFetch } from '@ap/kernel';
import { endpointNamed, type CursorPage, type ValidationIssueRow } from '../../endpoints';

/** `VI-<n>`, the display form of `displayNo` (any case); the number must still be a safe integer. */
const ISSUE_NO = /^VI-([1-9]\d{0,15})$/i;
/** The server's page maximum of `validationIssues` (`VALIDATION_ISSUE_LIMITS.pageMax`): the VI-n walk reads as few pages as it can. */
const ISSUE_PAGE_MAX = 100;

export type IssueNoLookup = { kind: 'found'; id: string } | { kind: 'not_found' | 'malformed' | 'error' };

/**
 * Finds a 사람 등록 항목 of one project by its `VI-<n>`, walking the project's list page by page until the number is found or
 * the list ends. Shared by every input that names an item by number (state change «중복 항목», VF «사람 등록 항목으로 토론»).
 */
export function useIssueNoLookup() {
  const { fetch } = useMenuFetch(endpointNamed('validationIssues'));
  return async (projectId: string, text: string): Promise<IssueNoLookup> => {
    const match = ISSUE_NO.exec(text.trim());
    const no = match ? Number(match[1]) : Number.NaN;
    if (!Number.isSafeInteger(no)) return { kind: 'malformed' };
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const answer = await fetch({ projectId, limit: ISSUE_PAGE_MAX, ...(cursor === undefined ? {} : { cursor }) });
      if (!isAnswered(answer.outcome)) return { kind: 'error' };
      const page = answer.data as CursorPage<ValidationIssueRow> | null;
      if (!page) return { kind: 'not_found' };
      const row = page.rows.find(candidate => candidate.displayNo === no);
      if (row) return { kind: 'found', id: row.id };
      cursor = page.nextCursor;
      // A cursor that repeats would loop forever: the list cannot be read to its end.
      if (cursor !== undefined && seen.has(cursor)) return { kind: 'error' };
      if (cursor !== undefined) seen.add(cursor);
    } while (cursor !== undefined);
    return { kind: 'not_found' };
  };
}
