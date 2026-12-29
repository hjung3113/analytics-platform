/** Labels the manifest and panel declarations name before any screen mounts. The message tables in `messages.ts` spread these, so each label is written once (#4380). */
import type { Text } from '@ap/contracts';

export const SEARCH_LABELS = {
  description: { ko: '발행된 기술 Item을 모델·SW에 걸쳐 찾고, 일치한 이유와 Event 순서를 확인합니다.', en: 'Search released technical Items across models and software, with match reasons and Event order.' },
} as const;

export const SPEC_LABELS = {
  title: { ko: '모델 명세', en: 'Model specification' },
  description: { ko: '모델 Revision과 SW 실효 명세·변경점·Revision 이력을 확인합니다', en: 'Read model revisions, effective software specifications and changes' },
} as const;

export const ITEM_LABELS = {
  allTechnicalItems: { ko: '전체 기술 Item', en: 'Technical items' },
  detailManifestLabel: { ko: '기술 Item 상세', en: 'Item detail' },
  listManifestDescription: { ko: '모든 모델·SW 버전의 기술 Item을 유형·검증·처리·발행 상태로 찾습니다', en: 'Find technical items of every model and software version by type, verification, processing and publication state' },
  detailManifestDescription: { ko: 'Item 한 건의 본문·근거·연결·리비전·판단 변경 이력을 읽습니다', en: 'Read one item: body, evidence, links, revisions and assessment history' },
} as const;
