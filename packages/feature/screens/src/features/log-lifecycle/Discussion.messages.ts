import { countedNoun, type HostText } from '../../lib/host/host-text';

export const discussionText = {
  charCount: (n: number, limit: number, over: boolean): HostText => ({ ko: `${n} / ${limit}자${over ? ' · 상한을 넘어 저장할 수 없습니다.' : ''}`, en: `${n} / ${limit} ${countedNoun(limit, 'char')}${over ? ' · Exceeds limit and cannot be saved.' : ''}` }),
  editAndResend: { ko: '초안 고쳐 새로 보내기', en: 'Edit draft and send new request' }, commentPosted: { ko: '댓글을 남겼습니다.', en: 'Comment posted.' }, postComment: { ko: '댓글 남기기', en: 'Post comment' },
  nextPageError: { ko: '다음 페이지를 읽지 못했습니다. 목록이 바뀌었거나 이어 읽기 시간이 지났을 수 있습니다.', en: 'Could not load the next page. The list may have changed or the cursor may have expired.' },
  restartFirstPage: { ko: '처음부터 다시 보기', en: 'Restart from first page' }, loadMore: { ko: '더 보기', en: 'Load more' }, correctsComment: { ko: ' · 이전 댓글 정정', en: ' · Corrects earlier comment' },
  roundDiscussionTitle: { ko: '차수 전체 토론', en: 'Round discussion' }, roundDiscussionDesc: (seq: number): HostText => ({ ko: `${seq}차 전체에 대한 대화입니다. 사람 등록 항목별 토론은 각 항목 상세에 따로 있습니다.`, en: `Conversation for all of Round ${seq}. Discussions for individual human-reported items are in each item's detail.` }),
  roundCommentsLabel: { ko: '차수 전체 댓글', en: 'Round comments' }, noRoundComments: { ko: '차수 전체 댓글 없음', en: 'No Round comments' },
  issueRegisterNote: { ko: '규칙이 없어도 등록할 수 있습니다. 로그 원문은 붙여 넣지 말고, 등록 뒤 규칙 상세에서 근거 위치로 연결해 주세요. 등록은 규칙 결과·판정·Gate를 바꾸지 않습니다.', en: 'You can register an item without a rule. Do not paste raw log text; link evidence locations from rule detail after registering. Registration does not change rule results, verdicts, or Gates.' },
  linkSectionTitle: { ko: '사람 등록 항목 연결', en: 'Link human-reported item' }, linkListLabel: { ko: '연결할 사람 등록 항목', en: 'Human-reported item to link' },
  noLinkCandidates: { ko: '이 개발 건에 연결할 사람 등록 항목이 없습니다. 먼저 항목을 등록해 주세요.', en: 'No human-reported items to link in this development project. Register an item first.' },
  candidateMeta: (sameRound: boolean, occ: number, rounds: number): HostText => ({ ko: `${sameRound ? '이 차수에서 등록' : '다른 차수에서 등록'} · 연결 ${occ}건 · 차수 ${rounds}개`, en: `${sameRound ? 'Reported in this Round' : 'Reported in another Round'} · ${occ} ${countedNoun(occ, 'link')} · ${rounds} ${countedNoun(rounds, 'Round')}` }),
  linkWithEvidence: (count: number): HostText => ({ ko: `근거 위치 ${count}개도 연결 (위치 참조만, 원문 복사 없음)`, en: `Also link ${count} evidence ${countedNoun(count, 'location')} (location reference only, no text copy)` }),
  linkWithoutEvidence: { ko: '이 규칙 결과에는 근거 위치가 없어 규칙 결과만 연결합니다.', en: 'This rule result has no evidence locations, so only the rule result will be linked.' },
  linkedAdded: { ko: '규칙 결과를 연결했습니다.', en: 'Rule result linked.' }, linkedExisting: { ko: '이미 연결된 규칙 결과입니다.', en: 'Rule result already linked.' },
  linkedEvidenceCount: (count: number): HostText => ({ ko: ` 근거 위치 ${count}개 추가.`, en: ` Added ${count} evidence ${countedNoun(count, 'location')}.` }),
  linkedEvidenceSkipped: { ko: ' 근거 위치는 추가하지 않았습니다.', en: ' Evidence locations were not added.' },
  evidenceSkippedRoundClosed: { ko: '차수가 종료되어 근거 위치 추가를 건너뛰었습니다.', en: 'Skipped adding evidence locations because the Round is closed.' },
  evidenceSkippedPermission: { ko: '연결 권한이 없어 근거 위치 추가를 건너뛰었습니다.', en: 'Skipped adding evidence locations because you do not have permission to link items.' },
  openItem: { ko: '항목 열기', en: 'Open item' }, linking: { ko: '연결 중…', en: 'Linking…' }, linkRuleResult: { ko: '규칙 결과 연결', en: 'Link rule result' },
} as const;
