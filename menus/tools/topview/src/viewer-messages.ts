import type { Text } from '@ap/kernel';

/**
 * Copy of the drawing viewers (the model profile's Top View and the Top View screen). Kept apart from `messages.ts`, which pulls
 * `@eqv/views`: the model profile's Top View body is a lazy chunk and must not load the replay views for a few words.
 */
export const VIEWER_MESSAGES = {
  zoomIn: { ko: '확대', en: 'Zoom in' },
  zoomOut: { ko: '축소', en: 'Zoom out' },
  fit: { ko: '맞춤', en: 'Fit' },
  revisionChecking: { ko: 'Revision을 확인하는 중', en: 'Checking the Revision' },
  revisionMismatch: { ko: 'Top View 확인에 같은 Revision 필요', en: 'Top View needs the same Revision' },
  disclosure: { ko: '개략도 · 실측 아님 · 제조사 도면 아님', en: 'Schematic · not from measurements · not a manufacturer drawing' },
} satisfies Record<string, Text>;
