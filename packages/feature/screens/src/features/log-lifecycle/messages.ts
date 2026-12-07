import { useHostLang } from '../../lib/host/host-seam';
import type { LifecycleText } from './contracts';

export function useLifecycleI18n() {
  const lang = useHostLang();
  return { lang, tx: (text: LifecycleText) => text[lang] };
}

export function countedNoun(count: number, singular: string) {
  return count === 1 ? singular : `${singular}s`;
}

export const sharedText = {
  latestExecution: { ko: '최신 실행', en: 'Latest execution' },
  attempt: { ko: '시도', en: 'Attempt' },
  decision: { ko: '결정', en: 'Decision' },
  evidenceLocation: { ko: '근거 위치', en: 'Evidence location' },
  issueTotalUnavailable: { ko: '사람 등록 항목 집계 불가', en: 'Human-reported item count unavailable' },
  all: { ko: '전체', en: 'All' }, requiredMark: { ko: '· 필수', en: '· Required' }, unassigned: { ko: '미지정', en: 'Not set' }, unknownName: { ko: '이름 확인 불가', en: 'Name unavailable' }, noVerdict: { ko: '판정 없음', en: 'No verdict' },
  stage: { ko: '개발 단계', en: 'Stage' }, stageDone: { ko: '완료', en: 'Completed' },
  required: { ko: '필수', en: 'Required' }, optional: { ko: '선택', en: 'Optional' }, none: { ko: '없음', en: 'None' },
  title: { ko: '제목', en: 'Title' }, description: { ko: '설명', en: 'Description' }, expected: { ko: '기대', en: 'Expected' }, observed: { ko: '관측', en: 'Observed' }, actual: { ko: '실제', en: 'Actual' }, repro: { ko: '재현 절차', en: 'Reproduction steps' },
  openSource: { ko: '원본에서 보기', en: 'Open in Source' }, sourceUnavailable: { ko: '원본 확인 불가', en: 'Source unavailable' },
  noCompletedAttempt: { ko: '완료된 검증 시도 없음', en: 'No completed validation attempt' }, unpinned: { ko: '미고정', en: 'Unpinned' }, gateDecision: { ko: 'Gate 결정', en: 'Gate decision' },
  itemCount: (count: number): LifecycleText => ({ ko: `${count}건`, en: `${count} ${countedNoun(count, 'item')}` }),
  loading: { ko: '불러오는 중…', en: 'Loading…' }, denied: { ko: '읽기 권한이 없습니다. 관리자에게 요청해 주세요.', en: 'You do not have permission to read this. Ask an administrator for access.' },
  loadError: { ko: '데이터를 불러오지 못했습니다.', en: 'Could not load data.' }, retry: { ko: '다시 시도', en: 'Retry' },
  notFound: { ko: '항목을 찾을 수 없거나 읽을 수 없습니다.', en: 'Item not found or unreadable.' },
  pageSummary: (total: number, page: number): LifecycleText => ({ ko: `${total}건 · ${page}페이지`, en: `${total} ${countedNoun(total, 'item')} · page ${page}` }),
  previous: { ko: '이전', en: 'Previous' }, next: { ko: '다음', en: 'Next' },
  catalogActive: { ko: ' · 적용 중', en: ' · Active' },
  catalogSearch: (label: string): LifecycleText => ({ ko: `${label} 검색`, en: `Search ${label}` }),
  catalogSelected: { ko: '선택한 항목', en: 'Selected item' },
  catalogPrev: (label: string): LifecycleText => ({ ko: `이전 ${label}`, en: `Previous ${label}` }),
  catalogNext: (label: string): LifecycleText => ({ ko: `다음 ${label}`, en: `Next ${label}` }),
  ruleSetNotCurrent: { ko: '현재 아님', en: 'Not current' },
} as const;

export const modelsText = {
  title: { ko: '모델 목록', en: 'Model stages' }, search: { ko: '모델 코드·이름 검색', en: 'Search model code or name' }, filters: { ko: '모델 필터·정렬', en: 'Filter & sort models' },
  stage: sharedText.stage, allStages: { ko: '전체 단계', en: 'All stages' }, noProject: { ko: '개발 건 없음', en: 'No project' },
  validation: { ko: '검증 상태', en: 'Validation' }, allStates: { ko: '전체 상태', en: 'All states' }, maker: { ko: '설비사', en: 'Maker' }, process: { ko: '공정', en: 'Process' },
  active: { ko: '활성', en: 'Active' }, activeTrue: { ko: '활성', en: 'Active' }, activeFalse: { ko: '비활성', en: 'Inactive' },
  sort: { ko: '모델 정렬', en: 'Sort models' }, sortCode: { ko: '모델 코드순', en: 'Model code' }, sortMaker: { ko: '설비사순', en: 'Maker' }, sortStage: { ko: '개발 단계순', en: 'Stage' }, sortUpdated: { ko: '최근 갱신순', en: 'Recently updated' },
  modelId: (id: string): LifecycleText => ({ ko: `모델 ID: ${id}`, en: `Model ID: ${id}` }), clearModelId: { ko: '모델 ID 조건 해제', en: 'Clear model ID filter' },
  emptyFiltered: { ko: '조건에 맞는 모델이 없습니다. 검색·필터를 변경해 주세요.', en: 'No models match your filters. Change your search or filters.' }, empty: { ko: '등록된 모델이 없습니다.', en: 'No registered models.' },
  summary: (total: number): LifecycleText => ({ ko: `${total}개 모델`, en: `${total} models` }), colModel: { ko: '모델', en: 'Model' }, colMaker: { ko: '제조사/설비사', en: 'Maker' }, unclassified: { ko: '미분류', en: 'Unclassified' },
  colPending: { ko: '대기 요청', en: 'Pending' }, colUpdated: { ko: '갱신', en: 'Updated' }, createProject: { ko: '개발 건 만들기', en: 'New project' },
} as const;

export const requestsText = {
  title: { ko: '검증 실행 요청', en: 'Validation requests' }, register: { ko: '요청 등록', en: 'Register request' }, registering: { ko: '등록 중…', en: 'Registering…' },
  registerSubtitle: { ko: 'Round의 샘플·명세 검증을 요청합니다', en: 'Validate Round samples & spec' },
  modelSearch: { ko: '모델 검색', en: 'Search models' },
  selectProject: { ko: '개발 건 선택', en: 'Development project' }, selectOpenProject: { ko: '모델의 열린 개발 건 선택', en: 'Select an open development project' },
  noOpenProject: { ko: '선택할 개발 건이 없습니다. 모델에서 개발 건을 먼저 만들어 주세요.', en: 'No development project to select. Create one from a model first.' },
  selectOpenRound: { ko: '열린 Round 선택', en: 'Select an open Round' },
  sampleReadonlyNote: { ko: 'Round의 샘플과 명세는 읽기 전용입니다. 샘플을 바꾸려면 새 Round를 열어 주세요.', en: 'A Round’s samples and specification are read-only. Open a new Round to change samples.' },
  priority: { ko: '우선순위', en: 'Priority' }, priority0: { ko: '0 · 낮음', en: '0 · Low' }, priority1: { ko: '1 · 보통', en: '1 · Normal' }, priority2: { ko: '2 · 높음', en: '2 · High' },
  immediate: { ko: '즉시 실행', en: 'Allow outside the run window' },
  immediateHelp: { ko: '시간대 밖에서도 가져갈 수 있습니다. 시작을 보장하지 않으며 우선순위와 별개입니다. 작업자 토큰이 필요합니다.', en: 'Can be claimed outside the run window. Does not guarantee immediate start and is separate from priority. Requires a worker token.' },
  currentWindow: { ko: '현재 실행 시간대', en: 'Current run window' }, windowUnavailable: { ko: '실행 시간대를 확인하지 못했습니다.', en: 'Could not verify the run window.' },
  windowCompact: (from: number, to: number): LifecycleText => ({ ko: `실행 시간대 평일 ${String(from).padStart(2, '0')}–${String(to).padStart(2, '0')}`, en: `Run window weekdays ${String(from).padStart(2, '0')}–${String(to).padStart(2, '0')}` }),
  weekendAllDay: { ko: '주말 종일', en: 'Weekends all day' }, weekendSame: { ko: '주말 동일 시간대', en: 'Weekends same hours' },
  outside: { ko: '시간대 밖', en: 'Outside window' }, inside: { ko: '시간대 안', en: 'Within window' }, queueInfo: { ko: '실행 시간대 안내', en: 'Run window details' },
  queueDetail: (zone: string, server: string, limit: number): LifecycleText => ({ ko: `시간대 ${zone} · 서버 시각 ${server} · 사용자당 즉시 대기 요청 동시 ${limit}건까지`, en: `Zone ${zone} · Server time ${server} · Up to ${limit} concurrent immediate queued requests per user` }),
  windowFull: (from: string, to: string, weekend: string, zone: string): LifecycleText => ({ ko: `평일 ${from}:00–${to}:00 · 주말 ${weekend} (${zone})`, en: `Weekdays ${from}:00–${to}:00 · Weekends ${weekend} (${zone})` }),
  windowAllDay: { ko: '종일', en: 'all day' }, windowSameHours: { ko: '동일 시간대', en: 'same hours' },
  windowServer: (server: string, zone: string, status: string, limit: number): LifecycleText => ({ ko: `서버 시각 ${server} (${zone}) · ${status} · 사용자당 즉시 대기 요청 동시 ${limit}건까지`, en: `Server time ${server} (${zone}) · ${status} · Up to ${limit} concurrent immediate queued requests per user` }),
  attemptsEmpty: { ko: '작업자가 아직 가져가지 않았습니다. 실행 시간대를 확인해 주세요.', en: 'Not yet claimed by a worker. Check the run window.' },
  attemptHistory: { ko: '시도 이력', en: 'Attempt history' },
  attemptLabel: (n: number): LifecycleText => ({ ko: `시도 ${n}`, en: `Attempt ${n}` }),
  colAttempt: sharedText.attempt, colRunState: { ko: '실행 상태', en: 'Run state' }, colServerVerdict: { ko: '서버 판정', en: 'Server verdict' },
  fixedRoundHint: (seq: number): LifecycleText => ({ ko: `Round ${seq} · 이 Round로 고정`, en: `Round ${seq} · Selection locked` }),
  worker: { ko: '작업자', en: 'Worker' }, ruleSet: { ko: '규칙 세트', en: 'RuleSet' }, started: { ko: '시작', en: 'Started' },
  requiredUnchecked: (count: number): LifecycleText => ({ ko: ` · 필수 규칙 ${count}건 미검증`, en: ` · ${count} required ${countedNoun(count, 'rule')} not checked` }),
  manifestMismatch: { ko: ' · 샘플 매니페스트 불일치', en: ' · Sample manifest mismatch' },
  resultEmpty: { ko: '아직 결과가 없습니다. 작업자가 실행 결과를 저장하면 표시됩니다.', en: 'No results yet. Results appear once a worker submits them.' },
  cancelRequest: { ko: '요청 취소', en: 'Cancel request' }, drawerTitle: { ko: '검증 실행 요청 상세', en: 'Request detail' },
  gateChecking: { ko: '확인 중', en: 'checking' }, gateUnavailable: { ko: '확인 불가', en: 'unavailable' },
  priorityLine: (priority: number): LifecycleText => ({ ko: `우선순위 ${priority}`, en: `Priority ${priority}` }),
  immediateTag: { ko: ' · 즉시', en: ' · Immediate' }, leaseExpires: { ko: 'lease 만료 ', en: 'Lease expires ' },
  openRoundResults: { ko: 'Round 결과 열기', en: 'Open Round results' },
  cancelReason: (reason: string): LifecycleText => ({ ko: `취소 사유: ${reason}`, en: `Cancellation reason: ${reason}` }),
  endedNote: { ko: '종료된 요청은 다시 실행되지 않습니다. 재실행하려면 새 요청을 등록해 주세요.', en: 'Ended requests cannot be re-run. Register a new request to run again.' },
  filters: (count: number): LifecycleText => ({ ko: `추가 필터 (${count})`, en: `More filters (${count})` }),
  modelId: { ko: '모델 ID', en: 'Model ID' }, modelIdInvalid: { ko: '모델 ID는 UUID 형식이어야 합니다.', en: 'Model ID must be a valid UUID.' },
  requestedFrom: { ko: '요청 시작', en: 'Requested from' }, requestedTo: { ko: '요청 종료, 미포함', en: 'Requested to (exclusive)' }, requestState: { ko: '요청 상태', en: 'Request state' },
  emptyFiltered: { ko: '조건에 맞는 검증 실행 요청이 없습니다. 필터를 변경하거나 해제해 주세요.', en: 'No validation requests match your filters. Change or clear your filters.' },
  empty: { ko: '검증 실행 요청이 없습니다. Round를 열고 요청을 등록해 주세요.', en: 'No validation requests. Open a Round and register a request.' },
  clearFilters: { ko: '필터 해제', en: 'Clear filters' }, colRequest: { ko: '요청', en: 'Request' }, colModelSw: { ko: '모델·SW', en: 'Model · SW' },
  colState: { ko: '상태', en: 'State' }, colProgress: { ko: '진행', en: 'Progress' }, colAttempts: { ko: '시도', en: 'Attempts' }, colRequester: { ko: '요청자', en: 'Requester' },
  queuedMinutes: (minutes: number): LifecycleText => ({ ko: `대기 ${minutes}분`, en: `Queued ${minutes}m` }),
  ended: { ko: '종료', en: 'Ended' }, heartbeatPrefix: { ko: '하트비트 ', en: 'Heartbeat ' }, none: { ko: '없음', en: 'None' },
  periodRefused: {
    gap: { ko: '일광 절약 시간 전환으로 이 시각은 없습니다. 다른 시각을 입력해 주세요.', en: 'This time does not exist due to a daylight saving time transition. Enter another time.' },
    fold: { ko: '일광 절약 시간 전환으로 이 시각이 두 번 있습니다. 다른 시각을 입력해 주세요.', en: 'This time occurs twice due to a daylight saving time transition. Enter another time.' },
    calendar: { ko: '없는 날짜입니다. 날짜를 확인해 주세요.', en: 'This date does not exist. Check the date.' },
    format: { ko: '날짜와 시각 형식을 확인해 주세요.', en: 'Check the date and time format.' },
    zone: { ko: '시간대를 확인하지 못했습니다.', en: 'Could not determine the time zone.' },
  },
} as const;

export const formText = {
  ownerRequired: { ko: '담당 Actor ID를 입력해 주세요.', en: 'Enter an owner Actor ID.' }, reasonRequired: { ko: '사유를 입력해 주세요.', en: 'Enter a reason.' },
  sourceOwnerRequired: { ko: '원본 소유자를 입력해 주세요.', en: 'Enter a source owner.' }, sampleLocationRequired: { ko: '샘플 위치를 입력해 주세요.', en: 'Enter a sample location.' },
  sampleShaMalformed: { ko: 'SHA-256은 16진수 64자로 입력해 주세요.', en: 'Enter 64 hex characters for SHA-256.' }, riskActorRequired: { ko: '위험 수용자 Actor ID를 입력해 주세요.', en: 'Enter a risk accepter Actor ID.' },
  scopeRequired: { ko: '예외 범위를 입력해 주세요.', en: 'Enter an exception scope.' }, decisionRequired: { ko: '결정을 선택해 주세요.', en: 'Select a decision.' },
  noDecisionAllowed: { ko: '서버가 허용한 결정이 없습니다.', en: 'No server-allowed decision is available.' }, projectRequired: { ko: '개발 건을 선택해 주세요.', en: 'Select a development project.' },
  roundRequired: { ko: 'Round를 선택해 주세요.', en: 'Select a Round.' }, commentRequired: { ko: '댓글을 입력해 주세요.', en: 'Enter a comment.' },
  issueTitleRequired: { ko: '제목을 입력해 주세요.', en: 'Enter a title.' }, issueBodyRequired: { ko: '설명을 입력해 주세요.', en: 'Enter a description.' },
  tooLong: (limit: number): LifecycleText => ({ ko: `${limit}자 이하로 줄여 주세요.`, en: `Use ${limit} ${countedNoun(limit, 'character')} or fewer.` }),
  projectKind: { ko: '개발 종류', en: 'Project kind' }, kindNew: { ko: '신규', en: 'New' }, kindRedevelopment: { ko: '재개발', en: 'Redevelopment' },
  ownerActorId: { ko: '담당 Actor ID', en: 'Owner Actor ID' }, softwareId: { ko: 'SW ID', en: 'SW ID' }, targetDate: { ko: '목표일', en: 'Target date' },
  reason: { ko: '사유', en: 'Reason' }, close: { ko: '닫기', en: 'Close' }, saving: { ko: '저장 중…', en: 'Saving…' },
  roundOpenNote: { ko: 'Round를 열면 샘플 순서·위치·해시와 서버가 고정한 명세를 바꿀 수 없습니다.', en: 'Once a Round is opened, sample order, locations, hashes, and the server-pinned specification cannot be changed.' },
  sourceOwner: { ko: '원본 소유자', en: 'Source owner' }, sampleOrder: { ko: '샘플 순서', en: 'Sample order' },
  sampleLocation: (n: number): LifecycleText => ({ ko: `샘플 ${n} 위치`, en: `Sample ${n} location` }), sampleSha: (n: number): LifecycleText => ({ ko: `샘플 ${n} SHA-256`, en: `Sample ${n} SHA-256` }),
  moveUp: { ko: '위로', en: 'Move up' }, removeSample: { ko: '샘플 제외', en: 'Remove sample' }, addSample: { ko: '샘플 추가', en: 'Add sample' }, note: { ko: '메모', en: 'Note' },
  roundCloseNote: { ko: 'Round 종료는 되돌릴 수 없습니다. 샘플과 결과는 이력으로 보존됩니다.', en: 'Closing a Round cannot be undone. Samples and results are preserved in history.' },
} as const;

export const writeErrorText = {
  conflict: { ko: '다른 변경이 먼저 저장되었습니다. 최신 내용을 확인한 뒤 다시 기록해 주세요.', en: 'Another change was saved first. Review the latest data and try again.' },
  forbidden: { ko: '이 동작의 권한이 없습니다. 관리자에게 요청해 주세요.', en: 'You do not have permission for this action. Ask an administrator for access.' },
  unknown: { ko: '처리 결과를 확인하지 못했습니다. 같은 요청으로 결과를 확인해 주세요.', en: 'Could not confirm the outcome. Re-check the result with the same request.' },
  error: { ko: '저장하지 못했습니다. 입력값을 확인해 주세요.', en: 'Could not save. Please check your input.' },
  recheck: { ko: '같은 요청 다시 확인', en: 'Re-check same request' },
  defaultField: { ko: '입력값', en: 'Input' },
  defaultReason: { ko: '현재 상태와 입력값을 확인해 주세요.', en: 'Check the current state and input.' },
  fields: {
    modelId: { ko: '모델', en: 'Model' }, softwareId: { ko: 'SW', en: 'SW' }, ownerActorId: { ko: '담당', en: 'Owner' }, targetDate: { ko: '목표일', en: 'Target date' },
    reason: { ko: '사유', en: 'Reason' }, sourceOwner: { ko: '원본 소유자', en: 'Source owner' }, priority: { ko: '우선순위', en: 'Priority' }, roundId: { ko: 'Round', en: 'Round' },
    sampleSet: { ko: '샘플 목록', en: 'Sample set' }, exception: { ko: '예외', en: 'Exception' }, decision: sharedText.decision, title: { ko: '제목', en: 'Title' },
    body: { ko: '내용', en: 'Body' }, expected: { ko: '기대', en: 'Expected' }, actual: { ko: '실제', en: 'Actual' }, repro: { ko: '재현 절차', en: 'Reproduction steps' },
    issueId: { ko: '사람 등록 항목', en: 'Human-reported item' }, occurrenceId: { ko: '연결', en: 'Link' }, refs: sharedText.evidenceLocation,
    firstRoundId: { ko: 'Round', en: 'Round' }, attemptId: sharedText.attempt, ruleResultId: { ko: '규칙 결과', en: 'Rule result' },
  } as Record<string, LifecycleText>,
  reasons: {
    required: { ko: '필수 항목입니다.', en: 'Required.' }, malformed: { ko: '형식을 확인해 주세요.', en: 'Check the format.' },
    not_found: { ko: '대상을 찾을 수 없습니다.', en: 'Target not found.' }, inactive: { ko: '비활성 대상입니다.', en: 'Target is inactive.' },
    too_long: { ko: '입력값이 너무 깁니다.', en: 'Input is too long.' }, illegal_transition: { ko: '현재 상태에서는 변경할 수 없습니다.', en: 'Cannot change in the current state.' },
    open_project_exists: { ko: '이미 열린 개발 건이 있습니다.', en: 'An open development project already exists.' }, open_round_exists: { ko: '이미 열린 Round가 있습니다.', en: 'An open Round already exists.' },
    round_closed: { ko: '종료된 Round에는 요청을 등록할 수 없습니다.', en: 'Cannot register requests on a closed Round.' },
    'queue.immediate_limit': { ko: '즉시 요청 한도에 도달했습니다.', en: 'Immediate request limit reached.' },
    secret_detected: { ko: '비밀 정보로 보이는 값은 저장할 수 없습니다.', en: 'Values that look like secrets cannot be saved.' },
  } as Record<string, LifecycleText>,
} as const;

export const projectText = {
  project: { ko: '개발 건', en: 'Development project' }, unknownModel: { ko: '모델 확인 불가', en: 'Model unavailable' },
  roundOpen: { ko: 'Round 열기', en: 'Open Round' }, projectUpdate: { ko: '개발 건 수정', en: 'Update project' }, cancel: { ko: '개발 건 취소', en: 'Cancel project' }, reopen: { ko: '개발 건 재개', en: 'Reopen project' }, profile: { ko: '모델·SW 프로파일', en: 'Model · SW profile' },
  projectPermission: { ko: '개발 건 관리 권한이 없습니다.', en: 'You do not have permission to manage development projects.' }, roundPermission: { ko: 'Round 관리 권한이 없습니다.', en: 'You do not have permission to manage Rounds.' }, openRound: { ko: '이미 열린 Round가 있습니다.', en: 'An open Round already exists.' },
  software: { ko: 'SW', en: 'SW' }, owner: { ko: '담당', en: 'Owner' }, target: { ko: '목표일', en: 'Target date' }, unknownVersion: { ko: '버전 이름 확인 불가', en: 'Version name unavailable' }, undecided: { ko: '미정', en: 'TBD' },
  move: (stage: string): LifecycleText => ({ ko: `${stage}로 이동`, en: `Move to ${stage}` }), projectTitle: (model: string): LifecycleText => ({ ko: `${model} · 개발 건`, en: `${model} · Development project` }),
  tabsLabel: { ko: '개발 건 상세', en: 'Development project detail' }, tabRounds: { ko: 'Round', en: 'Rounds' }, tabHistory: { ko: '이력', en: 'History' },
  noOpenRounds: { ko: '열린 Round가 없습니다. 샘플을 확정하고 Round를 열어 주세요.', en: 'No open Rounds. Confirm samples and open a Round.' }, roundsTableTitle: { ko: 'Round 목록', en: 'Rounds' },
  colRound: { ko: 'Round', en: 'Round' }, colExecution: sharedText.latestExecution, colVerdict: { ko: '완료 시도 판정', en: 'Attempt verdict' }, colCounts: { ko: '규칙 결과 · 사람 등록 항목', en: 'Results · Items' }, colGate: { ko: 'GATE', en: 'Gate' },
  historyTitle: { ko: '개발 건 이력', en: 'Development project history' },
} as const;

export const evidenceText = {
  sectionTitle: { ko: '근거·원본 라인', en: 'Evidence locations · Source lines' }, empty: { ko: '근거 위치 없음 · 발췌 없음', en: 'No evidence location · No excerpt' },
  readEmpty: { ko: '근거 상태를 읽을 수 없습니다. 규칙 결과가 보이지 않거나 열람 권한이 없습니다.', en: 'Could not read evidence state. The rule result is unavailable or you lack read permission.' },
  viewExcerpt: { ko: '발췌 보기', en: 'View excerpt' },
  sourceReasons: { no_permission: { ko: '원본 열람 권한이 없어 열 수 없습니다.', en: 'Cannot open without permission to view Source.' }, hash_mismatch: { ko: '샘플 목록의 해시와 달라 열 수 없습니다.', en: 'Cannot open because it differs from the sample set hash.' } } as Record<string, LifecycleText>,
} as const;

export const opinionText = {
  historyAria: (itemKey: string): LifecycleText => ({ ko: `${itemKey} 의견 이력`, en: `${itemKey} opinion history` }), makerQuery: { ko: '설비사 질의', en: 'Maker query' },
  historyTitle: { ko: '의견 이력', en: 'Opinion history' }, historyEmpty: { ko: '의견 이력이 없습니다.', en: 'No opinion history.' },
  revisionProducer: (rev: string | null, prod: string | null): LifecycleText => ({ ko: `입력 리비전 ${rev ?? '없음'} · 생산자 ${prod ?? '없음'}`, en: `Input revision ${rev ?? 'None'} · Producer ${prod ?? 'None'}` }),
  noQuery: { ko: '질의 없음', en: 'No query' }, evidenceRef: (index: number, fileRef: string, line: number): LifecycleText => ({ ko: `근거 ${index} · ${fileRef}:${line}`, en: `Evidence location ${index} · ${fileRef}:${line}` }),
  unlinkedTitle: { ko: '규칙 결과에 연결되지 않은 의견', en: 'Opinions not linked to rule results' }, unlinkedEmpty: { ko: '연결되지 않은 의견이 없습니다.', en: 'No unlinked opinions.' },
  colItemKey: { ko: '항목 키', en: 'Item key' }, colCreated: { ko: '작성 시각', en: 'Created' },
} as const;

/** Copy for the lifecycle forms' submit validation (#2574): one error per required or malformed field. */
export const formCopy = {
  ownerRequired: formText.ownerRequired.ko, reasonRequired: formText.reasonRequired.ko, sourceOwnerRequired: formText.sourceOwnerRequired.ko,
  sampleLocationRequired: formText.sampleLocationRequired.ko, sampleShaMalformed: formText.sampleShaMalformed.ko,
  riskActorRequired: formText.riskActorRequired.ko, scopeRequired: formText.scopeRequired.ko,
  decisionRequired: formText.decisionRequired.ko, noDecisionAllowed: formText.noDecisionAllowed.ko,
  projectRequired: formText.projectRequired.ko, roundRequired: formText.roundRequired.ko,
  commentRequired: formText.commentRequired.ko, issueTitleRequired: formText.issueTitleRequired.ko, issueBodyRequired: formText.issueBodyRequired.ko,
  tooLong: (limit: number) => formText.tooLong(limit).ko,
} as const;
