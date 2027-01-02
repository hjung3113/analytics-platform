import { GLOSSARY } from './glossary';

export const VOC_TRIAGE_TAB_LABELS = {
  unassigned: GLOSSARY.unassigned,
  high: GLOSSARY.high,
  waiting: '보류',
} as const;

/** The two parts of the triage panel, named for a screen reader. */
export const VOC_TRIAGE_PANEL_REGION_LABELS = { text: 'VOC 내용', decision: '분류 결정' } as const;

/** #922: shown when the active tab has no rows but the queue total is greater than zero. */
export const VOC_TRIAGE_EMPTY_LABEL = '큐가 비었습니다';
export const VOC_TRIAGE_EMPTY_DESCRIPTION =
  '현재 범위에 분류할 VOC가 없습니다. 새 VOC가 들어오면 자동으로 추가됩니다.';
export const VOC_TRIAGE_TAB_EMPTY_LABEL = '이 탭에 해당하는 VOC가 없습니다';

export const VOC_INBOX_ASSIGNMENT_COPY = {
  ko: { all: '전체', mine: '내 담당', mineEmpty: '직접 담당한 VOC가 없습니다' },
  en: { all: 'All', mine: 'Assigned to me', mineEmpty: 'No feedback is assigned to you' },
} as const;

export const VOC_INBOX_NO_LINK_TAB_LABEL = GLOSSARY.noLink;
export const VOC_INBOX_LABEL = 'VOC 처리함';

export const VOC_POSTPONE_INVALID_STATE_LABEL = '미분류 VOC만 보류할 수 있습니다.';
export const VOC_ALREADY_POSTPONED_LABEL = '이미 보류된 VOC입니다.';

export const VOC_OWNER_FAILURE_PREFIX = '담당자를 배정할 수 없습니다.';

/** The triage screen could not be opened, because a read that gates it failed before its first answer. */
export const VOC_TRIAGE_GATE_ERROR_TITLES = {
  session: '분류 화면을 불러오지 못했습니다',
  permission: '분류 권한을 확인하지 못했습니다',
} as const;

/** Beside a disabled «답변 공개»: the permission it needs is missing or could not be read. */
export const PUBLISH_ACCESS_COPY = {
  lost: '이 시스템의 VOC 분류 권한이 없어 답변을 공개할 수 없습니다.',
  failed: VOC_TRIAGE_GATE_ERROR_TITLES.permission,
  checking: '확인 중',
  retry: '다시 확인',
} as const;

export const VOC_TRIAGE_PAGING_COPY = {
  partial: (count: number) => `${count}건 표시 중 · 더 있습니다.`,
  more: '더 보기',
  loading: '불러오는 중…',
  error: 'VOC 목록을 불러오지 못했습니다.',
  retry: '다시 시도',
  selectionLoading: 'VOC 정보를 불러오는 중…',
  selectionRefused: '선택한 VOC를 볼 수 없습니다.',
} as const;
