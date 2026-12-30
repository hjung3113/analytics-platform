// Lazy saved-view bridge entry; keep it out of the eagerly loaded core.
export { isVocTabAllowedForView, savedViewFilterToMenuPage, savedViewFilterToVocSearch, vocSearchToSavedViewFilter } from '@ap/feature-shared';
export { mapUnknownError } from '../lib/api/errorMapper';
export { createSavedView, deleteSavedView, fetchSavedViews } from '../lib/api/saved-views';
export type { SavedView } from '../lib/api/saved-views';
export { searchHref } from '../lib/host/search';
export { fromConfirmed, useQueryReadResult } from '../lib/query/use-read';
export type { Decided } from '../lib/query/use-read';
export { captureApiSession } from '../lib/api/client';
