import { useHostLang } from '../../lib/host/host-seam';
import type { LifecycleText } from './contracts';

/** Attempt-diagnostic copy; API-provided text is rendered literally. */
export const diagnosticMessages = {
  diagnostics: { ko: '진단', en: 'Diagnostics' }, attemptDiagnostics: { ko: '시도 진단', en: 'Attempt diagnostics' }, attempt: { ko: '시도', en: 'Attempt' },
  list: { ko: '진단 목록', en: 'Diagnostic list' }, title: { ko: '제목 · 상세', en: 'Title · Detail' }, producer: { ko: '생산자', en: 'Producer' },
  key: { ko: '항목 키', en: 'Item key' }, shape: { ko: '형태 요약', en: 'Shape summary' }, evidence: { ko: '근거 위치', en: 'Evidence' },
  tables: { ko: '표', en: 'Tables' }, rows: { ko: '행', en: 'rows' }, rule: { ko: '규칙', en: 'Rule' },
  analysis: { ko: '시도 전체 분석', en: 'Attempt-wide analysis' }, state: { ko: '본문 상태', en: 'Body state' }, live: { ko: '보관 중', en: 'Live' },
  no_permission: { ko: '본문 열람 권한 없음', en: 'No permission to read body' }, erased_retention: { ko: '보관 만료', en: 'Retention expired' }, erased_admin: { ko: '관리자 삭제', en: 'Deleted by administrator' },
  denied: { ko: '원본 열람 권한이 없어 진단 본문을 볼 수 없습니다. 형태 메타데이터만 표시합니다.', en: 'You do not have permission to view Source, so the diagnostic body is hidden. Only shape metadata is shown.' },
  retained: { ko: '보관 기간이 지나 본문이 삭제되었습니다.', en: 'The body was deleted after the retention period expired.' },
  admin: { ko: '관리자가 본문을 삭제했습니다.', en: 'An administrator deleted the body.' },
  hiddenTitle: { ko: '제목 열람 불가', en: 'Title unavailable' }, untitled: { ko: '제목 없는 진단', en: 'Untitled diagnostic' },
  noItems: { ko: '이 시도에 제출된 진단이 없습니다', en: 'No diagnostics submitted for this attempt' },
  missing: { ko: '찾을 수 없음 · 진단 항목을 찾을 수 없습니다.', en: 'Not found · Diagnostic item could not be found.' },
  noAttempt: { ko: '선택한 시도가 없습니다. 설정·이력에서 시도를 선택해 주세요.', en: 'No attempt selected. Select an attempt in Settings · History.' },
  incompleteAttempt: { ko: '선택한 시도는 결과 저장이 완료되지 않아 진단을 볼 수 없습니다.', en: 'Diagnostics are unavailable because the selected attempt has not finished saving results.' },
  explanation: { ko: '설명', en: 'Explanation' }, openSource: { ko: '원본에서 보기', en: 'Open in Source' },
  unavailableSource: { ko: '원본 확인 불가 · 샘플 위치 또는 해시를 확인해 주세요.', en: 'Source unavailable · Check the sample location or hash.' },
  noEvidence: { ko: '근거 위치 없음', en: 'No evidence location' }, sourceUnavailable: { ko: '이 화면에서는 원본 보기를 사용할 수 없습니다.', en: 'Source view is unavailable on this screen.' },
  openDiagnostics: { ko: '이 규칙의 진단 보기', en: 'View diagnostics for this rule' }, openRule: { ko: '출처 규칙 열기', en: 'Open source rule' },
  filter: { ko: '출처 규칙', en: 'Source rule' }, clearFilter: { ko: '규칙 필터 해제', en: 'Clear rule filter' },
  emptyFilter: { ko: '이 규칙에 연결된 진단이 없습니다', en: 'No diagnostics linked to this rule' },
  yes: { ko: '예', en: 'Yes' }, no: { ko: '아니오', en: 'No' }, expand: { ko: '셀 전체 보기', en: 'Expand cell' }, collapse: { ko: '셀 접기', en: 'Collapse cell' },
  allTables: { ko: '전체 표 보기', en: 'Show all tables' }, selectedTable: { ko: '선택한 표', en: 'Selected table' },
} as const satisfies Record<string, LifecycleText>;

type DiagnosticCopy = { [K in keyof typeof diagnosticMessages]: string };
const pick = (lang: 'ko' | 'en') => Object.fromEntries(Object.entries(diagnosticMessages).map(([k, v]) => [k, v[lang]])) as DiagnosticCopy;
export const diagnosticCopy: DiagnosticCopy = pick('ko');
const diagnosticEnCopy: DiagnosticCopy = pick('en');
export function useDiagnosticCopy(): DiagnosticCopy {
  return useHostLang() === 'en' ? diagnosticEnCopy : diagnosticCopy;
}
