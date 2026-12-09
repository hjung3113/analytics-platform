import { sharedText } from './messages';
import { countedNoun, type HostText } from '../../lib/host/host-text';

export const gateText = {
  unavailable: { ko: '확인 불가', en: 'Unavailable' }, countItem: (label: string, count: number): HostText => ({ ko: `${label} ${count}건`, en: `${label} ${count}` }),
  fail: { ko: '실패', en: 'Fail' }, unchecked: { ko: '미검증', en: 'Unchecked' }, totalRulesUnavailable: { ko: '전체 규칙 확인 불가', en: 'Total rules unavailable' }, totalRules: (count: number): HostText => ({ ko: `전체 규칙 ${count}건`, en: `${count} total ${countedNoun(count, 'rule')}` }),
  differsFromSelected: (n: number): HostText => ({ ko: ` (선택한 시도 #${n}와 다름)`, en: ` (differs from selected attempt #${n})` }), completedAttemptSummary: (num: string, note: string, verdict: string, endedAt: string): HostText => ({ ko: `완료 시도 ${num}${note} · ${verdict} · ${endedAt}`, en: `Completed attempt ${num}${note} · ${verdict} · ${endedAt}` }),
  noRuleVersion: { ko: '규칙 버전 없음', en: 'No rule version' }, unpinned: sharedText.unpinned,
  noBasisAttempt: { ko: 'Gate 기준 시도 없음 · 서버가 결정 근거로 삼은 완료 시도가 아직 없습니다.', en: 'No Gate basis attempt · The server has no completed attempt as decision basis yet.' }, basisAttemptError: { ko: '결정 근거 시도를 확인할 수 없습니다.', en: 'Could not verify the decision basis attempt.' },
  gateDecision: sharedText.gateDecision, humanApproval: { ko: '사람의 업무 승인', en: 'Human approval' }, availabilityUnknown: { ko: '결정 가능 여부를 확인하지 못했습니다.', en: 'Could not verify decision availability.' },
  serverBasis: { ko: '서버 결정 근거', en: 'Server decision basis' }, basisAttempt: { ko: '기준 시도', en: 'Attempt used for decision' }, validationResults: { ko: '검증 결과', en: 'Validation results' }, requiredVerdict: { ko: '필수 판정', en: 'Required verdict' },
  rules: { ko: '규칙', en: 'Rules' }, spec: { ko: '명세', en: 'Spec' }, samples: { ko: '샘플', en: 'Samples' }, evidenceLinks: { ko: '근거 링크', en: 'Evidence links' }, attempts: { ko: '시도 수', en: 'Attempts' }, linkCount: (n: number): HostText => ({ ko: `${n}개`, en: `${n}` }),
  noFailingRules: { ko: '실패 규칙 없음', en: 'No failing rules' }, failingShown: (total: number, shown: number): HostText => ({ ko: `실패 규칙 ${total}건 중 ${shown}건 표시`, en: `Showing ${shown} of ${total} failing ${countedNoun(total, 'rule')}` }),
  issuesNote: { ko: `${sharedText.issueTotalUnavailable.ko} · 이 Round 전체 · 사람 기록이며 판정에 쓰이지 않음`, en: `${sharedText.issueTotalUnavailable.en} · Whole Round · Human records, not used in verdicts` },
  recentIssues: (shown: number | null): HostText => ({ ko: `최근 활동 사람 등록 항목${shown !== null ? ` ${shown}건만 표시` : ''}`, en: `Recently active human-reported items${shown !== null ? ` (showing ${shown})` : ''}` }),
  rawBasisJson: { ko: '원시 근거 JSON', en: 'Raw basis JSON' }, decision: sharedText.decision, reasonOneLine: { ko: '결정 사유 (한 줄)', en: 'Decision reason (one line)' }, decisionReasonRequired: { ko: '결정 사유를 입력해 주세요.', en: 'Enter a decision reason.' },
  riskAccepter: { ko: '위험 수용자 Actor ID', en: 'Risk acceptor’s Actor ID' }, exceptionScope: { ko: '예외 범위', en: 'Exception scope' }, exceptionUntil: { ko: '예외 기한', en: 'Exception expiry' },
  recording: { ko: '기록 중…', en: 'Recording…' }, recordDecision: { ko: 'Gate 결정 기록', en: 'Record Gate decision' }, recorded: { ko: 'Gate 결정을 기록했습니다.', en: 'Gate decision recorded.' }, verdictKept: { ko: '검증 판정은 유지됩니다.', en: 'The validation verdict remains unchanged.' },
  copyBasis: { ko: '근거 JSON 복사', en: 'Copy evidence JSON' },
  exceptionConfirm: (scope: string, risk: string): HostText => ({ ko: `예외 범위 ${scope} · 위험 수용자 ${risk}`, en: `Exception scope ${scope} · Risk acceptor ${risk}` }),
  immutableWarning: { ko: '기록하면 이력에 남고 지울 수 없습니다. 바꾸려면 새 결정을 기록합니다.', en: 'Once recorded, this remains in history and cannot be erased. Record a new decision to change it.' },
  cancel: { ko: '취소', en: 'Cancel' }, record: { ko: '기록', en: 'Record' }, historyTitle: { ko: 'Gate 결정 이력', en: 'Gate decision history' }, noDecisions: { ko: '아직 결정 없음', en: 'No decisions yet' },
  selfApproved: { ko: ' · 자기 승인', en: ' · Self-approved' }, exceptionHistory: (scope: string, risk: string, until?: string): HostText => ({ ko: `예외 범위: ${scope} · 위험 수용자 ${risk}${until ? ` · ${until}까지` : ''}`, en: `Exception scope: ${scope} · Risk acceptor ${risk}${until ? ` · until ${until}` : ''}` }),
  basisAtDecision: { ko: '결정 시점 근거', en: 'Basis at decision time' },
} as const;
