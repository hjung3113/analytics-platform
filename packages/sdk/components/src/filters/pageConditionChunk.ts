import { lazyChunk } from '../lazyChunk';
import type { PageConditionCategoriesProps } from './PageConditionCategories';

/** The page-condition editor's chunk handle: few menus declare page conditions, so the editor stays out of the start (#4380). `PageConditionLayer` starts it as it mounts, where the Host can download ahead. */
export const pageConditionChunk = lazyChunk<PageConditionCategoriesProps>(async () => ({ default: (await import('./PageConditionCategories')).PageConditionCategories }));
