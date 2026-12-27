import { formatRecordDocumentTitle } from '../../../lib/host/document-title-format';
import { useHostTitle } from '../../../lib/host/host-seam';
import type { useSurvey } from './useSurveys';

/** The Survey names the document while its screen is shown. An error with data is a failure that may pass, or a 401: the screen stays, and its name with it. */
export function useSurveyHostTitle(
  query: Pick<ReturnType<typeof useSurvey>, 'data' | 'isSuccess' | 'isFetching' | 'isError'>,
  shown: boolean,
): void {
  useHostTitle(
    query.data && ((query.isSuccess && !query.isFetching) || query.isError) && shown
      ? formatRecordDocumentTitle({ displayId: query.data.display_id, title: query.data.title })
      : null,
  );
}
