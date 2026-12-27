import type { Result } from '@ap/contracts';
import type { Text } from '@ap/kernel';

export const FAILURE_MESSAGES = {
  conflict: {
    ko: '다른 곳에서 먼저 바뀌었습니다. 바뀐 저장본을 불러왔습니다. 내용을 확인하고 다시 저장하세요.',
    en: 'Changed elsewhere first. The latest saved version was loaded. Review it and save again.',
  },
  overwriteConflict: {
    ko: '이 화면을 연 뒤 저장본이 바뀌어 저장하지 않았습니다. 다시 저장하면 바뀐 저장본을 먼저 확인합니다.',
    en: 'The stored view changed after this screen opened, so it was not saved. Saving again checks the changed copy first.',
  },
  forbidden: { ko: '저장할 권한이 없습니다. 입력은 그대로입니다.', en: 'You cannot save this. Your input is kept.' },
  unavailable: {
    ko: '지금은 저장할 수 없습니다. 입력은 그대로이니 다시 시도하세요.',
    en: 'Saving is unavailable now. Your input is kept; try again.',
  },
  invalid: { ko: '저장할 수 없는 내용입니다. 입력은 그대로입니다.', en: 'This content cannot be saved. Your input is kept.' },
} as const satisfies Record<string, Text>;

export const failureText = (outcome: Extract<Result<unknown>, { ok: false }>, tx: (text: Text) => string, options?: { overwrite?: boolean }): string =>
  tx(options?.overwrite && outcome.reason === 'conflict' ? FAILURE_MESSAGES.overwriteConflict : FAILURE_MESSAGES[outcome.reason]);
