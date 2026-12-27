import type { Text } from '@ap/contracts';

/** Words only the code that reports an action and its undo reads. Apart from `COMPONENTS_MESSAGES`, so they load with that code and not with every screen (#4900). */
export const ACTION_OUTCOME_MESSAGES = {
  actionOutcomeUndo: { ko: '되돌리기', en: 'Undo' },
  actionOutcomeOpen: { ko: '열기', en: 'Open' },
  actionOutcomeUndone: { ko: '되돌렸습니다', en: 'Undone' },
} satisfies Record<string, Text>;
