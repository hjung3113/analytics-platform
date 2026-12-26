/**
 * The curriculum outline: 4 parts, 16 lessons (curriculum Doc, 2026-12-14). Each lesson starts as `outline`
 * and becomes `ready` when ROO-147 and the lesson's own work fill goals, reading list and body.
 */
import type { Lesson, LessonId, Part, PartId } from './types';

export const PARTS: readonly Part[] = [
  { id: 'basics', title: { ko: '1부 기초', en: 'Part 1 Basics' }, summary: { ko: '플랫폼 소개, 저장소 지도, 개발 환경, 견본 메뉴 해부, 메뉴 개발 흐름, 계약과 규칙', en: 'Platform, repository map, setup, a sample menu, menu flow, contracts and rules' } },
  { id: 'reading', title: { ko: '2부 코드 읽는 법·패턴과 컨벤션', en: 'Part 2 Reading code, patterns and conventions' }, summary: { ko: '요청 하나 끝까지 따라가기, 메뉴 패키지의 표준 모양과 패턴, 패키지 경계와 코딩 규칙, 테스트와 변경 기록', en: 'Tracing one request, menu package shape and patterns, package boundaries and coding rules, tests and change notes' } },
  { id: 'debugging', title: { ko: '3부 문제 찾아가기', en: 'Part 3 Finding problems' }, summary: { ko: '증상에서 파일까지, 디버깅 도구, 실제 버그 수정 PR 읽기와 고장 낸 코드 고치기', en: 'From symptom to file, debugging tools, reading a real fix and fixing broken code' } },
  { id: 'maintenance', title: { ko: '4부 플랫폼 기능 유지보수', en: 'Part 4 Maintaining platform features' }, summary: { ko: '플랫폼 기능의 지도, DB 마이그레이션과 권한, 계약·ADR 갱신·UI 관문·릴리스', en: 'Map of platform features, DB migrations and permissions, contracts, ADRs, UI gates and releases' } },
];

type Outline = [number, PartId, string, string];

/** [number, part, Korean title, English title] — the only lesson facts settled so far. */
const OUTLINE: readonly Outline[] = [
  [1, 'basics', '플랫폼이 뭔가', 'What the platform is'],
  [2, 'basics', '저장소 지도', 'Repository map'],
  [3, 'basics', '개발 환경 세팅', 'Development setup'],
  [4, 'basics', '메뉴 하나 해부 (wafer-runs)', 'Dissecting one menu (wafer-runs)'],
  [5, 'basics', '메뉴 개발 흐름', 'Menu development flow'],
  [6, 'basics', '계약과 규칙', 'Contracts and rules'],
  [7, 'reading', '요청 하나 끝까지 따라가기', 'Tracing one request end to end'],
  [8, 'reading', '메뉴 패키지의 표준 모양과 자주 쓰는 패턴', 'Menu package shape and common patterns'],
  [9, 'reading', '패키지 경계와 코딩 규칙', 'Package boundaries and coding rules'],
  [10, 'reading', '테스트와 변경 기록', 'Tests and change notes'],
  [11, 'debugging', '증상에서 파일까지: 증상별 찾기와 Invariants', 'From symptom to file: symptoms and invariants'],
  [12, 'debugging', '디버깅 도구 쓰기', 'Using the debugging tools'],
  [13, 'debugging', '실제 버그 수정 따라가기와 고장 내고 고치기', 'Following a real fix, then breaking and fixing'],
  [14, 'maintenance', '플랫폼 기능 지도', 'Map of platform features'],
  [15, 'maintenance', 'DB 마이그레이션과 권한', 'DB migrations and permissions'],
  [16, 'maintenance', '계약·결정 문서와 출시 흐름', 'Contracts, decision records and the release flow'],
];

export function lessonId(number: number): LessonId {
  return `l${String(number).padStart(2, '0')}` as LessonId;
}

export const LESSONS: readonly Lesson[] = OUTLINE.map(([number, part, ko, en]) => ({
  id: lessonId(number), number, part,
  title: { ko, en }, status: 'outline',
  goals: [], read: [], body: [], exercises: [], questions: [],
}));

export function findLesson(id: string | undefined): Lesson | undefined {
  return LESSONS.find(lesson => lesson.id === id);
}
