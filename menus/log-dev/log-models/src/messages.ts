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
  rowCount: (count: number) => ({ ko: `${count}건`, en: `${count} ${count === 1 ? 'item' : 'items'}` }),
  detailTab: { ko: '상세', en: 'Detail' },
  unassigned: { ko: '미지정', en: 'Not set' },
  unknownName: { ko: '이름 확인 불가', en: 'Name unavailable' },
  roundSourceReadonly: { ko: '이 Round의 샘플 목록을 읽기 전용으로 보여 줍니다. 근거 위치 담기와 조사 저장은 로그 탐색에서 합니다.', en: 'Displays this Round’s sample set in read-only mode. Add evidence locations and save investigations in Log explorer.' },
  timelineEvents: {
    created: { ko: '개발 건 등록', en: 'Project created' }, stage_changed: { ko: '개발 단계', en: 'Stage' }, owner_changed: { ko: '담당', en: 'Owner' },
    target_changed: { ko: '목표일·SW', en: 'Target date · SW' }, cancelled: { ko: '취소', en: 'Cancelled' }, reopened: { ko: '재개', en: 'Reopened' }, gate_decided: { ko: 'Gate 결정', en: 'Gate decision' },
  } as Record<string, { readonly ko: string; readonly en: string }>,
  timelineFields: {
    stage: { ko: '단계', en: 'Stage' }, ownerActorId: { ko: '담당 ID', en: 'Owner ID' }, targetDate: { ko: '목표일', en: 'Target date' }, softwareId: { ko: 'SW ID', en: 'SW ID' },
    decision: { ko: '결정', en: 'Decision' }, targetStage: { ko: '대상 단계', en: 'Target stage' }, gateDecisionId: { ko: '결정 ID', en: 'Decision ID' }, selfApproved: { ko: '자기 승인', en: 'Self-approved' },
  } as Record<string, { readonly ko: string; readonly en: string }>,
} as const;
