/** Labels the manifest and panel declarations name before any screen mounts. The message tables in `messages.ts` spread these, so each label is written once (#4380). */
import type { Text } from '@ap/kernel';

export const DEFECTS_LABELS = {
  title: { ko: '결함 목록', en: 'Defects' },
} as const satisfies Record<string, Text>;
