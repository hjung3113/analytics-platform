// @ap/menu-dev-guide — the package's ko/en copy (one entry per phrase, values typed Text; docs/contract/components/23-design-tokens.md).
import type { Text } from '@ap/contracts';

export const MESSAGES = {
  skeleton: { ko: '화면 준비 중이에요. 아래 내용이 이 자리에 들어와요.', en: 'This screen is being built. The content below will go here.' },
  lessonCount: { ko: '강의 {count}개', en: '{count} lessons' },
  lessonOutline: { ko: '내용 준비 중', en: 'Being written' },
  lessonMissing: { ko: '이 주소의 강의를 찾지 못했어요. 강의 목록에서 다시 골라 주세요.', en: 'No lesson matches this address. Pick one again from the lesson list.' },
  backToList: { ko: '강의 목록으로', en: 'Back to lessons' },
} satisfies Record<string, Text>;

/** Menu ids of the group, one per screen (ROO-146). Each id is also its route under `/dev-guide`. */
export type ScreenId = 'lessons' | 'lesson' | 'setup' | 'repo-map' | 'patterns' | 'symptoms' | 'glossary';

/** Label, one-line description and the planned content of each screen (mockup 2026-12-15). */
export const SCREENS = {
  lessons: {
    label: { ko: '강의 목록', en: 'Lessons' },
    description: { ko: '4부 16강 · 진도', en: '4 parts, 16 lessons · Progress' },
    planned: [{ ko: '부별 강의 목록과 내 진도', en: 'Lessons by part and my progress' }],
  },
  lesson: {
    label: { ko: '강의 상세', en: 'Lesson' },
    description: { ko: '학습 목표 · 읽을 것 · 실습 · 확인 질문', en: 'Goals · Reading · Exercises · Check questions' },
    planned: [
      { ko: '학습 목표와 읽을 문서', en: 'Goals and documents to read' },
      { ko: '핵심 개념과 실제 코드 발췌', en: 'Key ideas and real code excerpts' },
      { ko: '실습과 확인 질문, 진도 표시', en: 'Exercises, check questions and progress' },
    ],
  },
  setup: {
    label: { ko: '세팅 체크리스트', en: 'Setup checklist' },
    description: { ko: '저장소 안 개발 · 시작 키트', en: 'In-repo development · Start kit' },
    planned: [
      { ko: '두 갈래(저장소 안, 시작 키트)의 단계별 명령', en: 'Step-by-step commands for both paths (in-repo, start kit)' },
      { ko: '실제로 돌려 본 결과에서 찾은 막히는 곳', en: 'Blockers found when the setup was actually run' },
    ],
  },
  'repo-map': {
    label: { ko: '저장소 지도', en: 'Repository map' },
    description: { ko: '최상위 폴더 · 패키지 · 폴더 지침', en: 'Top-level folders · Packages · Folder guides' },
    planned: [{ ko: '폴더마다 들어 있는 것, 패키지 예, 먼저 읽을 지침', en: 'What each folder holds, package examples and the guide to read first' }],
  },
  patterns: {
    label: { ko: '패턴 카드', en: 'Pattern cards' },
    description: { ko: '자주 쓰는 코드 모양 · 실제 예', en: 'Recurring code shapes · Real examples' },
    planned: [{ ko: '언제 쓰는지, 실제 코드 한 조각, 지킬 규칙 (8강)', en: 'When to use it, one real excerpt, the rules to keep (lesson 8)' }],
  },
  symptoms: {
    label: { ko: '증상별 찾기', en: 'Find by symptom' },
    description: { ko: '증상 → 볼 파일 · 확인 명령', en: 'Symptom → Files to read · Commands to run' },
    planned: [{ ko: '층별로 거르는 증상 목록과 관련 Invariants (11강)', en: 'Symptoms filtered by layer, with related invariants (lesson 11)' }],
  },
  glossary: {
    label: { ko: '용어 찾기', en: 'Glossary' },
    description: { ko: 'GLOSSARY.md 바로 찾기', en: 'Quick search into GLOSSARY.md' },
    planned: [{ ko: '용어, 뜻, 섞어 쓰면 안 되는 말', en: 'Term, meaning and words to avoid' }],
  },
} as const satisfies Record<ScreenId, { label: Text; description: Text; planned: readonly Text[] }>;
