/** Labels for menu-owned diagnostic URL state and the screens' names. */
export const lifecycleMessages = {
  /** The list screens' names (#3728): the manifest label and the screen header read one text, so the two cannot drift. */
  models: { ko: '모델 목록', en: 'Model stages' },
  requests: { ko: '검증 실행 요청', en: 'Validation requests' },
  /** The Round page's crumb to its development project. */
  project: { ko: '개발 건', en: 'Development project' },
  pageFallback: { ko: '모델 개발', en: 'Model development' },
  invalidId: { ko: '주소의 ID가 올바르지 않습니다.', en: 'The URL contains an invalid ID.' },
  diagnosticLabel: { ko: '진단 항목', en: 'Diagnostic item' },
  diagnosticRuleLabel: { ko: '진단 출처 규칙', en: 'Diagnostic source rule' },
  rowCount: { ko: '{count}건', en: '{count} items' },
  detailTab: { ko: '상세', en: 'Detail' },
} as const;
