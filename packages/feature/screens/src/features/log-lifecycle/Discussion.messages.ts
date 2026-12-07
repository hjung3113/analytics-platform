import type { LifecycleText } from './contracts';
import { countedNoun } from './messages';

export const discussionText = {
  actorSelf: { ko: '나', en: 'Me' }, actorOther: (shortId: string): LifecycleText => ({ ko: `사용자 ${shortId}`, en: `User ${shortId}` }),
  charCount: (n: number, limit: number, over: boolean): LifecycleText => ({ ko: `${n} / ${limit}자${over ? ' · 상한을 넘어 저장할 수 없습니다.' : ''}`, en: `${n} / ${limit} ${countedNoun(limit, 'char')}${over ? ' · Exceeds limit and cannot be saved.' : ''}` }),
  editAndResend: { ko: '초안 고쳐 새로 보내기', en: 'Edit draft and send new request' }, commentPosted: { ko: '댓글을 남겼습니다.', en: 'Comment posted.' }, postComment: { ko: '댓글 남기기', en: 'Post comment' },
  nextPageError: { ko: '다음 페이지를 읽지 못했습니다. 목록이 바뀌었거나 이어 읽기 시간이 지났을 수 있습니다.', en: 'Could not load the next page. The list may have changed or the cursor may have expired.' },
  restartFirstPage: { ko: '처음부터 다시 보기', en: 'Restart from first page' }, loadMore: { ko: '더 보기', en: 'Load more' }, correctsComment: { ko: ' · 이전 댓글 정정', en: ' · Corrects earlier comment' },
  roundDiscussionTitle: { ko: 'Round 전체 토론', en: 'Round discussion' }, roundDiscussionDesc: (seq: number): LifecycleText => ({ ko: `Round ${seq} 전체에 대한 대화입니다. 사람 등록 항목별 토론은 각 항목 상세에 따로 있습니다.`, en: `Conversation for all of Round ${seq}. Discussions for individual human-reported items are in each item's detail.` }),
  roundCommentsLabel: { ko: 'Round 전체 댓글', en: 'Round comments' }, noRoundComments: { ko: 'Round 전체 댓글 없음', en: 'No Round comments' },
  noLinkedEvidence: { ko: '연결된 근거 위치 없음', en: 'No linked evidence locations' }, hashMismatch: { ko: '해시 불일치', en: 'Hash mismatch' }, otherRoundEvidence: { ko: '다른 Round 근거', en: 'Evidence location from another Round' },
  reportedBy: (actor: string): LifecycleText => ({ ko: `등록 ${actor} · `, en: `Reported by ${actor} · ` }), reportedThisRound: { ko: ' · 이 Round에서 등록', en: ' · Reported in this Round' }, reportedOtherRound: { ko: ' · 다른 Round에서 등록', en: ' · Reported in another Round' },
  occurrencesTitle: { ko: '발생·연결 근거', en: 'Occurrences · Linked evidence' }, occurrencesDesc: { ko: '근거는 위치 참조만 보여 줍니다. 로그 발췌는 규칙 상세의 발췌 보기 권한으로만 엽니다.', en: 'Evidence shows location references only. Log excerpts require excerpt view permission in rule detail.' },
  noOccurrences: { ko: '연결된 규칙 결과·근거 없음', en: 'No linked rule results or evidence' }, otherRound: { ko: '다른 Round', en: 'Another Round' }, ruleLinked: { ko: '규칙 결과 연결', en: 'Rule result linked' }, noRule: { ko: '규칙 없음', en: 'No rule' },
  itemDiscussionTitle: { ko: '항목 토론', en: 'Item discussion' }, itemCommentsLabel: { ko: '항목 댓글', en: 'Item comments' }, noItemComments: { ko: '항목 댓글 없음', en: 'No item comments' },
  correctionHistoryTitle: { ko: '정정 이력', en: 'Correction history' }, noCorrectionHistory: { ko: '정정 이력 없음', en: 'No correction history' }, fieldCorrected: (field: string): LifecycleText => ({ ko: `${field} 정정 · `, en: `${field} corrected · ` }),
  issueDetailFallback: { ko: '사람 등록 항목 상세', en: 'Human-reported item detail' }, issueSubtitle: (seq: number): LifecycleText => ({ ko: `사람 등록 항목 · Round ${seq}`, en: `Human-reported item · Round ${seq}` }),
  issueEmpty: { ko: '선택한 사람 등록 항목을 찾을 수 없거나 읽을 수 없습니다.', en: 'Selected human-reported item was not found or cannot be read.' }, wrongProjectIssue: { ko: '이 개발 건에 속한 사람 등록 항목이 아닙니다.', en: 'This human-reported item does not belong to this development project.' },
  issueRegisterNote: { ko: '규칙이 없어도 등록할 수 있습니다. 로그 원문은 붙여 넣지 말고, 등록 뒤 규칙 상세에서 근거 위치로 연결해 주세요. 등록은 규칙 결과·판정·Gate를 바꾸지 않습니다.', en: 'You can register an item without a rule. Do not paste raw log text; link evidence locations from rule detail after registering. Registration does not change rule results, verdicts, or Gates.' },
  linkSectionTitle: { ko: '사람 등록 항목 연결', en: 'Link human-reported item' }, linkListLabel: { ko: '연결할 사람 등록 항목', en: 'Human-reported item to link' },
  noLinkCandidates: { ko: '이 개발 건에 연결할 사람 등록 항목이 없습니다. 먼저 항목을 등록해 주세요.', en: 'No human-reported items to link in this development project. Register an item first.' },
  candidateMeta: (sameRound: boolean, occ: number, rounds: number): LifecycleText => ({ ko: `${sameRound ? '이 Round에서 등록' : '다른 Round에서 등록'} · 연결 ${occ}건 · Round ${rounds}개`, en: `${sameRound ? 'Reported in this Round' : 'Reported in another Round'} · ${occ} ${countedNoun(occ, 'link')} · ${rounds} ${countedNoun(rounds, 'Round')}` }),
  linkWithEvidence: (count: number): LifecycleText => ({ ko: `근거 위치 ${count}개도 연결 (위치 참조만, 원문 복사 없음)`, en: `Also link ${count} evidence ${countedNoun(count, 'location')} (location reference only, no text copy)` }),
  linkWithoutEvidence: { ko: '이 규칙 결과에는 근거 위치가 없어 규칙 결과만 연결합니다.', en: 'This rule result has no evidence locations, so only the rule result will be linked.' },
  linkedAdded: { ko: '규칙 결과를 연결했습니다.', en: 'Rule result linked.' }, linkedExisting: { ko: '이미 연결된 규칙 결과입니다.', en: 'Rule result already linked.' },
  linkedEvidenceCount: (count: number): LifecycleText => ({ ko: ` 근거 위치 ${count}개 추가.`, en: ` Added ${count} evidence ${countedNoun(count, 'location')}.` }), openItem: { ko: '항목 열기', en: 'Open item' }, linking: { ko: '연결 중…', en: 'Linking…' }, linkRuleResult: { ko: '규칙 결과 연결', en: 'Link rule result' },
} as const;
