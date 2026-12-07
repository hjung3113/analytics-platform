/**
 * Paired Korean/English labels of the technical Item state codes. A leaf module: `endpoints.ts`, which the server's
 * drift test also compiles, derives its Korean label maps from here, so this file imports nothing but contract types.
 */
import type { Text } from '@ap/contracts';

export const itemStateMessages = {
  publication: { published: { ko: '발행됨', en: 'Released' }, archived: { ko: '보관됨', en: 'Archived' } },
  verification: { not_checked: { ko: '미확인', en: 'Not checked' }, observed: { ko: '관찰됨', en: 'Observed' }, verified: { ko: '검증됨', en: 'Verified' }, disputed: { ko: '이견 있음', en: 'Disputed' } },
  processing: { open: { ko: '열림', en: 'Open' }, under_investigation: { ko: '조사 중', en: 'Under investigation' }, resolved: { ko: '해결됨', en: 'Resolved' } },
  type: { anomaly: { ko: '이상 사례', en: 'Anomaly' }, needs_check: { ko: '확인 필요', en: 'Needs check' }, behavior_note: { ko: '동작 설명', en: 'Behavior note' }, guideline: { ko: '작업 기준', en: 'Guideline' } },
} as const satisfies Record<string, Record<string, Text>>;
