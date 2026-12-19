/** Labels the manifest and panel declarations name before any screen mounts. The message tables in `messages.ts` spread these, so each label is written once (#4380). */
import type { Text } from '@ap/contracts';

export const LIFECYCLE_LABELS = {
  startBoard: { ko: '개발 작업', en: 'Development work' },
  startBoardDescription: { ko: '모델을 등록하고, 받은 로그를 올리고, 검수할 항목을 확인합니다.', en: 'Register models, upload received logs, and find items to review.' },
  models: { ko: '모델 목록', en: 'Model list' },
  requests: { ko: '검증 요청', en: 'Validation requests' },
} as const;
