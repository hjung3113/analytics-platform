import { CREATE_OR_LINK_FINDING_LABEL, GLOSSARY } from './glossary';

// #582 / FO ADR-0031 replaces the prototype's old "similar" wording for this heuristic.
export const SAME_MANAGED_SYSTEM_VOC_LABEL = '같은 시스템의 VOC';
export const SEMANTIC_VOC_RECOMMENDATIONS_LABEL = '유사 VOC 추천';
export const SEMANTIC_VOC_RECOMMENDATIONS_NOTICE =
  '자동 클러스터링은 추천만 합니다. 확정이 필요합니다.';
export const VOC_TRIAGE_SUMMARY_SECTION_LABEL = '요약 · 변경 사항';
export const VOC_DETAIL_BODY_LABEL = '본문';
export const VOC_DETAIL_BODY_EMPTY_LABEL = '본문 없음';

export const VOC_SCREEN_INFO_COPY = {
  title: '화면 정보',
  screen: '화면',
  open: '화면 열기',
  more: '조건 더 보기',
  less: '접기',
  emptyValue: '값 없음',
} as const;

// #821: one string for every "server search returned nothing" surface
// (inbox list empty state and the Evidence VOC picker listbox).
export const VOC_SEARCH_EMPTY_LABEL = '검색 결과가 없습니다.';

export const VOC_INBOX_COPY = {
  list: 'VOC 목록',
  loading: 'VOC 목록 로딩 중',
  columns: { title: '제목', severity: '심각도', status: '상태', facts: '등록 정보', owner: GLOSSARY.owner },
  reporter: (name: string) => `신고 ${name}`,
  attachments: (count: number) => `첨부 ${count}개`,
} as const;

/** A system's name as text; an archived one says so in words. */
export function managedSystemText({ name, archived }: { name: string; archived: boolean }): string {
  return archived ? `${name} (보관됨)` : name;
}

export const VOC_CREATE_COPY = {
  titleField: '제목',
  descriptionField: '상세 설명',
  managedSystemField: '시스템',
  analyticsAreaField: '분석 영역',
  selectSystemFirst: '시스템을 먼저 선택하세요.',
  proxyReportHint: '타인 대신 보고는 다른 팀원이나 고객의 경험을 대신 등록하는 경우입니다.',
  analyticsAreaHint: '분석 영역은 VOC를 분석할 때 함께 볼 주제에 맞춰 선택하세요.',
  requiredFieldsPrefix: '필수 항목: ',
  // #656: merged editor + dropzone attachments over the per-parent cap block the submit.
  attachmentLimit: '첨부는 최대 10개까지 연결할 수 있습니다.',
  contextLinkTooLong: '화면 링크가 너무 길어 첨부하지 못했습니다.',
  // #1358: a system the actor may not file in (ADR-0113); the same line serves the picker, a blocked default and a 403 at submit.
  createDenied: '등록 권한이 없습니다 · 관리자에게 문의',
  open: '열기',
} as const;

export const VOC_REPLY_COPY = {
  reporterPlaceholder: '담당자에게 보낼 답글 내용을 입력하세요...',
} as const;

export const VOC_TRIAGE_PUBLIC_UPDATE_COPY = {
  title: '담당자 답변 작성',
  description:
    '답변을 공개할 때 선택한 공개 상태도 함께 저장됩니다. 답변을 게시하면 분류 실행 취소가 사라집니다. 창을 닫으면 저장되지 않습니다.',
  prefill: '접수해 주신 내용을 확인했습니다. 현재 검토 중이며, 확인이 끝나면 다시 안내드리겠습니다.',
  loading: 'VOC 정보를 불러오는 중…',
  loadError: '답변 작성에 필요한 VOC 상세 정보를 불러오지 못했습니다.',
  retry: '다시 시도',
} as const;

export const VOC_AREA_FILTER_EMPTY_COPY = {
  title: '현재 조건에 맞는 VOC가 없습니다',
  body: (label: string) => `${label} 조건으로 표시 중입니다.`,
} as const;

// #935: one set of strings for every "list fetch failed" surface
// (inbox VocList error state and the Triage queue error state).
export const VOC_LIST_LOAD_ERROR_LABELS = {
  title: '불러오기 실패',
  body: '잠시 후 다시 시도해 주세요.',
  retry: '다시 시도',
} as const;

export const VOC_SOURCE_PICKER_COPY = {
  label: 'VOC 선택',
  placeholder: 'VOC 선택',
  searchPlaceholder: 'VOC ID 또는 제목 검색',
  listboxLabel: 'VOC 목록',
  emptyText: VOC_SEARCH_EMPTY_LABEL,
  empty: '선택할 수 있는 VOC가 없습니다.',
  required: 'VOC를 선택하세요.',
  limitHint: '최근 100건만 표시됩니다. VOC ID나 제목으로 검색하세요.',
  searchLimitHint: '결과가 많습니다. 검색어를 더 입력하세요.',
  loading: 'VOC 목록을 불러오는 중입니다.',
  error: 'VOC 목록을 불러오지 못했습니다.',
} as const;

export function formatSameManagedSystemVocCount(count: number): string {
  return `${SAME_MANAGED_SYSTEM_VOC_LABEL} ${count}건`;
}

export const VOC_FOLLOW_UP_COPY = {
  createFinding: CREATE_OR_LINK_FINDING_LABEL,
  showExecution: '연결된 실행 확인',
  requestTask: 'Task 요청',
  relatedEntities: '관련 엔티티',
  linkedRequest: '연결된 Task 요청',
  linkedTo: (targets: string) => `${targets}에 연결됨`,
  trailBranchRegion: (chainIds: readonly string[], targetIds: readonly string[]) => {
    const edges: string[] = [];
    for (let i = 0; i < chainIds.length - 1; i += 1) {
      edges.push(`${chainIds[i]}에서 ${chainIds[i + 1]}에 연결됨`);
    }
    const tail = chainIds[chainIds.length - 1];
    if (tail && targetIds.length > 0) {
      edges.push(`${tail}에서 ${targetIds.join(', ')}에 연결됨`);
    }
    return edges.length > 0 ? edges.join(', ') : (chainIds[0] ?? '');
  },
} as const;

export const VOC_NO_FOLLOW_UP = {
  record: '후속 조치 불필요로 결정',
  current: '후속 조치 불필요',
  withdraw: '결정 철회',
  reason: '결정 사유',
  description: '후속 조치가 필요하지 않은 이유를 입력해 주세요.',
  cancel: GLOSSARY.cancel,
  submit: '결정 기록',
  error: '결정을 저장하지 못했습니다. 다시 시도해 주세요.',
} as const;
