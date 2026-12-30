/** What the menu entry and every read declare. Kept apart from the endpoints, so the app's start loads only this. */
import { menuPermission } from '@ap/contracts';

export const MCC_PERMISSION = menuPermission('analytics:view');

export const MCC_CONTEXT = {
  time: 'apply',
  selection: 'apply',
} as const;

export const MCC_REQUIRED_CONTEXT = ['time', 'selection'] as const;
