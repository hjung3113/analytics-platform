import type { Text } from '@ap/contracts';

/** Words only the code that reports an action and its undo reads. Apart from `COMPONENTS_MESSAGES`, so they load with that code and not with every screen (#4900). */
export const ACTION_OUTCOME_MESSAGES = {
  actionOutcomeUndo: { ko: '되돌리기', en: 'Undo' },
  actionOutcomeOpen: { ko: '열기', en: 'Open' },
  actionOutcomeUndone: { ko: '되돌렸습니다', en: 'Undone' },
  actionOutcomeUndoFailed: { ko: '{message} 변경은 그대로 남아 있습니다.', en: '{message} The change stays.' },
  actionOutcomeUndoRefused: { ko: '되돌리지 못했습니다.', en: 'Could not undo.' },
  actionOutcomeUndoUnknown: { ko: '되돌렸는지 확인하지 못했습니다. 화면을 새로 고쳐 확인해 주세요.', en: 'Could not confirm whether the undo was applied. Refresh the screen to check.' },
} satisfies Record<string, Text>;
