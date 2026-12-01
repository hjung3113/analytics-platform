import type { VfOverview } from './VfReview.types';

export const vfCopy = {
  title: 'VF 검토 항목', noSnapshot: '이 시도의 VF 검토 항목이 없습니다.',
  notFound: 'VF 검토 항목을 찾을 수 없거나 읽을 수 없습니다.',
  item: 'VF 항목', kind: '종류', decision: '현재 결정', decidedBy: '결정자', decidedAt: '결정 시각',
  filters: { all: '전체', pending: '결정 필요', stale: '근거 변경', hold: '보류', missing: '빠진 항목' },
  missing: '빠진 항목 · 이전 결정', staleItem: '근거 변경 · 다시 결정',
  gone: '이번 VF 결과에서 빠진 항목입니다. 이전 결정과 근거를 확인할 수 있습니다.',
  kindLabel: { defect_candidate: '결함 후보', review_candidate: '검토 후보', single: '단일', group: '그룹' },
  choice: { confirm: '확인', reject: '거절', close_unverified: '미확인 종료' },
  drawerTitle: 'VF 항목 상세', drawerSubtitle: (round: number, attempt?: number) => attempt === undefined ? `Round ${round}` : `Round ${round} · 시도 #${attempt}`,
  evidence: 'VF 근거', evidenceRef: '산출물 위치', candidateReason: '후보 사유', ruleResult: '연결 규칙 결과',
  openRule: (label: string) => `${label} 열기`,
  holdReason: '보류 사유', holdNext: '지금은 결정할 수 없습니다. VF 재병합 뒤 다시 판단할 수 있습니다.',
  reason: '사유', previousDecision: '이전 결정', previousMark: '(이전)', retry: '다시 시도', decisionHistory: '결정 이력', moreHistory: '이전 결정 이력이 더 있습니다.',
  queueStatus: '대기 사유', previous: '이전', next: '다음', page: (n: number) => `${n}페이지`,
  summary: ({ counts, updateNeeded }: VfOverview) => [
    `VF 결정 필요 ${counts.pending}`, `근거 변경 ${counts.stale}`, ...(updateNeeded ? ['적용 갱신 필요'] : []),
  ].join(' · '),
  gateSummary: ({ counts, updateNeeded }: VfOverview) => [
    'VF 검토 항목', `결정 필요 ${counts.pending}`, `보류 ${counts.hold}`, ...(updateNeeded ? ['적용 갱신 필요'] : []), 'Gate 결정과 별개',
  ].join(' · '),
} as const;
