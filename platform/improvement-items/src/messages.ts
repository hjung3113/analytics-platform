import { useMemo } from 'react';
import { useI18n } from '@ap/kernel';
import type { Text } from '@ap/contracts';

export const IMPROVEMENT_ITEMS_MESSAGES = {

  // HomeAssignments
  homeAssignmentsOpenImprovementItemsAssignedToMe: { ko: '{homeTitle} {total}건', en: '{total} open improvement items assigned to me' },
  homeAssignmentsItems: { ko: '{total}건', en: '{total} items' },
  homeAssignmentsDoneAwaitingEffectCheck: { ko: '조치 완료 · 효과 확인 대기 {waiting}건', en: 'Done · Awaiting effect check: {waiting}' },

  // model
  modelUnknownStart: { ko: '시작 미상', en: 'Unknown start' },
  modelUnknownEnd: { ko: '종료 미상', en: 'Unknown end' },

  // ImprovementItems
  improvementItemsQuestLink: { ko: '과제(Quest) 연결', en: 'Quest link' },
  improvementItemsAnalysisSource: { ko: '분석 출처', en: 'Analysis source' },

  // ImprovementDetail events
  eventCreated: { ko: '개선 아이템 생성', en: 'Item created' },
  eventUpdated: { ko: '내용 변경', en: 'Content updated' },
  eventStatusChanged: { ko: '상태 변경', en: 'Status changed' },
  eventAssigned: { ko: '담당 변경', en: 'Assignee changed' },
  eventQuestLinked: { ko: '과제(Quest) 연결 변경', en: 'Quest link changed' },
  eventReopened: { ko: '다시 열기', en: 'Reopened' },
} satisfies Record<string, Text>;

export const COPY = {
  ko: {
    restricted: '권한 밖', restrictedDetail: '출처 Site를 확인할 수 없거나 출처의 Site 또는 공정이 접근 범위 밖이라 대상과 분석 정보를 표시할 수 없습니다.', restrictedComparison: '저장된 비교의 분석 조건이 접근 범위 밖이라 열 수 없습니다.',
    homeTitle: '내 담당 개선 아이템', homeZero: '담당 건수 없음', homeOpen: '내 담당 목록 열기', homeDenied: '담당 건수를 볼 권한이 없습니다.', homeFailed: '담당 건수를 불러오지 못했습니다.',
    title: '개선 아이템', description: '분석에서 찾은 문제 · 조치 · 효과 확인', create: '개선 아이템 남기기', mine: '내 담당', all: '전체', unlinked: '과제(Quest) 미연결',
    mineHint: '담당: 나 · 효과 확인됨·취소 제외 · 조치 완료는 효과 확인까지 유지', clear: '조건 지우기', search: '문제·조치 검색', questIdEntry: '과제(Quest) ID로 찾기', questIdPrefix: 'Quest ID', mineHintLabel: '내 담당 설명', apply: '적용', number: '번호', problem: '문제', action: '조치', status: '상태', assignee: '담당', quest: '과제(Quest)', questLinked: '과제(Quest) 연결', target: '대상', actionDate: '조치일', unset: '미지정', nameUnavailable: '이름 확인 불가', open: '열기', list: '목록',
    denied: '개선 아이템을 만들거나 상태를 바꾸려면 개선 아이템 관리 권한이 필요합니다.', summary: '문제와 조치', origin: '분석 출처', period: '분석 기간', metric: '지표', sourceMenu: '분석 메뉴', selection: '설비 선택', unknownMenu: '알 수 없는 분석 메뉴', unknownMetric: '알 수 없는 지표', targetSuggestionLimit: '설비 선택 중 처음 50개를 대상으로 제안했습니다. 필요 없는 대상은 제거하세요.', equipmentKeyHelp: 'EquipmentID를 그대로 입력', processKeyHelp: '공정 이름, 예: PHOTO', sourceMissing: '전달된 분석 Context가 없습니다. 대상 설비나 공정을 추가하세요.', openAnalysis: '분석 화면 열기', sourceUnavailable: '분석 화면을 열 수 없습니다. 저장된 출처를 확인하세요.',
    savedTargets: '저장할 대상', originTooLarge: '분석 출처가 8KiB를 초과했습니다. 출처를 제외하고 저장할 수 있습니다. 입력한 내용은 유지됩니다.', excludeOrigin: '분석 출처 제외', questResults: '과제(Quest) 검색 결과', entryDenied: '개선 아이템을 열 권한이 없습니다.', entryNoManage: '개선 아이템을 만들 권한이 없습니다.',
    comparisonLength: '앞뒤 구간 길이', days: '일', day: '일', before: '조치 전', after: '조치 후', comparisonOpen: '분석 화면에서 전후 비교 열기', comparisonUse: '효과 확인에 이 비교 사용', comparisonSelected: '효과 확인에 사용할 비교를 선택했습니다.', comparisonSave: '선택한 비교 링크 함께 저장', comparisonSaved: '저장한 비교 열기', comparisonNoDate: '조치일을 기록하면 전후 비교를 열 수 있습니다.', comparisonNoOrigin: '분석 출처가 없어 전후 비교를 열 수 없습니다.', comparisonUnavailable: '전후 비교를 지원하는 분석 화면을 열 수 없습니다. 저장된 출처를 확인하세요.', comparisonHint: '조치일 00:00 KST를 기준으로 같은 길이의 전후 기간을 엽니다. 분석 화면에서 비교를 켜세요.', recordedResult: '저장된 효과 확인 결과',
    effect: '효과 확인', effectPending: '효과 확인 대기', history: '변경 이력', noHistory: '변경 이력이 없습니다.', targetHistory: '대상 설비·공정별 적용 이력', noTarget: '등록된 대상이 없습니다.', more: '더 보기', previous: '이전', next: '다음',
    reopen: '다시 열기', moveTitle: '상태 변경 확인', confirm: '상태 변경 확인', cancel: '닫기', save: '저장', saving: '저장 중…', requiredAction: '조치 · 필수', requiredDate: '조치일 · 필수', result: '효과 확인 결과 · 필수', resultPlaceholder: '효과 확인 결과 선택', note: '판단 메모', reason: '사유 · 필수', required: '필수', inputError: '필수 입력을 확인하세요: ',
    conflict: '다른 사람이 먼저 고쳤습니다. 입력을 보관했습니다. 최신 내용을 확인한 뒤 다시 시도하세요.', reload: '최신 내용 확인', recheck: '최신 상태를 읽었습니다. 입력과 변경할 상태를 확인하세요.', failed: '저장하지 못했습니다. 입력을 확인하거나 잠시 뒤 다시 시도하세요.', unknown: '저장 여부를 확인하지 못했습니다. 목록을 확인한 뒤 다시 시도하세요.', retry: '다시 시도', notFound: '개선 아이템을 찾을 수 없습니다.', created: '개선 아이템을 저장했습니다.', changed: '상태를 변경했습니다.',
    createDescription: '분석 Context를 먼저 확인하고 문제와 조치를 기록하세요. 과제(Quest) 연결은 선택입니다.', inherited: '분석에서 가져온 Context', requiredProblem: '문제 · 필수', problemHint: '분석에서 추론한 문제 한 가지', createError: '문제와 분석 출처 또는 대상을 확인하세요.', problemInvalid: '문제를 입력하세요.', targetRequired: '입력한 대상을 추가하세요. 분석 Context가 없을 때는 대상이 필수입니다.', targetKind: '대상 종류', equipment: '설비', process: '공정', targetKey: '외부 키', targetName: '표시 이름', addTarget: '대상 추가', remove: '제거', invalidTarget: '대상의 외부 키와 표시 이름을 입력하세요.',
    questSearch: '과제(Quest) 제목 또는 ID 검색', directId: '과제(Quest) ID 직접 입력', lookup: '과제(Quest) 확인', choose: '과제(Quest) 선택', questNone: '과제(Quest) 미연결', questGone: 'BRAVO에서 확인되지 않음', questDown: '지금 확인할 수 없음', questDenied: '과제(Quest)를 볼 권한이 없습니다.', questUnsupported: '과제(Quest) 검색을 지원하지 않아 ID를 직접 입력합니다.', questNoMatch: '일치하는 과제(Quest)가 없습니다.', loading: '불러오는 중…', unsupportedView: '등록되지 않은 보기입니다. 조건을 지우거나 다른 보기를 선택하세요.', invalidOrigin: '분석 출처를 확인할 수 없습니다. 출처를 지우고 대상을 입력하세요.', clearOrigin: '출처 지우기', discard: '작성 중인 내용을 버릴까요?', discardConfirm: '버리고 닫기', continueEditing: '계속 작성', discardMoveDescription: '입력한 내용은 저장되지 않습니다.',
  },
  en: {
    homeTitle: 'My improvement items', homeZero: 'No assigned items', homeOpen: 'Open assigned items', homeDenied: 'You do not have permission to view assignment counts.', homeFailed: 'Could not load assignment counts.',
    title: 'Improvement items', description: 'Problems found in analysis · Actions · Effect checks', create: 'Record improvement item', mine: 'Assigned to me', all: 'All', unlinked: 'No Quest linked',
    mineHint: 'Assigned to me · Excludes verified and dropped · Done stays until effect checking', clear: 'Clear conditions', search: 'Search problems and actions', questIdEntry: 'Find by Quest ID', questIdPrefix: 'Quest ID', mineHintLabel: 'About Assigned to me', apply: 'Apply', number: 'Number', problem: 'Problem', action: 'Action', status: 'Status', assignee: 'Assignee', quest: 'Quest', questLinked: 'Quest link', target: 'Target', actionDate: 'Action date', restricted: 'Out of Scope', restrictedDetail: 'The source Site cannot be confirmed, or the source Site or process is outside your access scope, so targets and analysis information cannot be displayed.', restrictedComparison: 'The saved comparison uses analysis conditions outside your access scope, so it cannot be opened.', unset: 'Not set', nameUnavailable: 'Name unavailable', open: 'Open', list: 'List',
    denied: 'Creating items and changing status requires permission to manage improvement items.', summary: 'Problem and action', origin: 'Analysis source', period: 'Analysis period', metric: 'Metric', sourceMenu: 'Analysis menu', selection: 'Equipment selection', unknownMenu: 'Unknown analysis menu', unknownMetric: 'Unknown metric', targetSuggestionLimit: 'The first 50 selected equipment IDs are suggested as targets. Remove any you do not need.', equipmentKeyHelp: 'Enter the EquipmentID as-is', processKeyHelp: 'Process name, e.g. PHOTO', sourceMissing: 'No analysis Context was supplied. Add an equipment or process target.', openAnalysis: 'Open analysis', sourceUnavailable: 'Cannot open the analysis. Review the stored source.',
    savedTargets: 'Targets to save', originTooLarge: 'The analysis source exceeds 8KiB. You can save without it. Your draft is retained.', excludeOrigin: 'Exclude analysis source', questResults: 'Quest search results', entryDenied: 'You do not have permission to open improvement items.', entryNoManage: 'You do not have permission to create improvement items.',
    comparisonLength: 'Before/after window length', days: ' days', day: ' day', before: 'Before action', after: 'After action', comparisonOpen: 'Open before/after comparison in analysis', comparisonUse: 'Use this comparison for effect checking', comparisonSelected: 'Comparison selected for effect checking.', comparisonSave: 'Save the selected comparison link', comparisonSaved: 'Open saved comparison', comparisonNoDate: 'Record an action date to open a before/after comparison.', comparisonNoOrigin: 'No analysis source is recorded, so a before/after comparison cannot be opened.', comparisonUnavailable: 'Cannot open an analysis screen supporting comparison. Review the stored source.', comparisonHint: 'The action date at 00:00 KST is the boundary between two equal windows. Turn on Compare in the analysis screen.', recordedResult: 'Recorded effect result',
    effect: 'Effect check', effectPending: 'Awaiting effect check', history: 'Change history', noHistory: 'No changes yet.', targetHistory: 'Equipment and process history', noTarget: 'No targets recorded.', more: 'More', previous: 'Previous', next: 'Next',
    reopen: 'Reopen', moveTitle: 'Confirm status change', confirm: 'Confirm status change', cancel: 'Close', save: 'Save', saving: 'Saving…', requiredAction: 'Action · Required', requiredDate: 'Action date · Required', result: 'Effect result · Required', resultPlaceholder: 'Choose an effect result', note: 'Judgment note', reason: 'Reason · Required', required: 'Required', inputError: 'Check required fields: ',
    conflict: 'Someone changed this item first. Your input is retained. Review the latest item before trying again.', reload: 'Review latest item', recheck: 'Latest status loaded. Review your input and intended change.', failed: 'Could not save. Check the input or try again later.', unknown: 'Save outcome is unknown. Check the list before trying again.', retry: 'Retry', notFound: 'Improvement item not found.', created: 'Improvement item saved.', changed: 'Status changed.',
    createDescription: 'Review the analysis Context first, then record the problem and action. Linking a Quest is optional.', inherited: 'Context from analysis', requiredProblem: 'Problem · Required', problemHint: 'One problem inferred from analysis', createError: 'Check the problem and either an analysis source or a target.', problemInvalid: 'Enter the problem.', targetRequired: 'Add the entered target. Without analysis Context a target is required.', targetKind: 'Target kind', equipment: 'Equipment', process: 'Process', targetKey: 'External key', targetName: 'Display name', addTarget: 'Add target', remove: 'Remove', invalidTarget: 'Enter an external key and display name.',
    questSearch: 'Search Quest title or ID', directId: 'Enter Quest ID directly', lookup: 'Look up Quest', choose: 'Choose Quest', questNone: 'No Quest linked', questGone: 'Not found in BRAVO', questDown: 'Cannot verify right now', questDenied: 'You do not have permission to read this Quest.', questUnsupported: 'Quest search is unsupported. Enter its ID directly.', questNoMatch: 'No matching Quests.', loading: 'Loading…', unsupportedView: 'Unknown view. Clear conditions or select another view.', invalidOrigin: 'Cannot verify the analysis source. Clear it and enter a target.', clearOrigin: 'Clear source', discard: 'Discard the draft?', discardConfirm: 'Discard and close', continueEditing: 'Keep editing', discardMoveDescription: 'What you entered will not be saved.',
  },
};
export const STATUS_LABELS = { ko: { open: '문제 기록', in_progress: '조치 중', done: '조치 완료', verified: '효과 확인됨', dropped: '취소' }, en: { open: 'Problem recorded', in_progress: 'In progress', done: 'Action done', verified: 'Effect verified', dropped: 'Dropped' } };
export const EFFECT_LABELS = { ko: { effective: '효과 있음', ineffective: '효과 없음', inconclusive: '판단 보류' }, en: { effective: 'Effective', ineffective: 'Ineffective', inconclusive: 'Inconclusive' } };
export function useCopy() { const { lang } = useI18n(); return useMemo(() => ({ ...COPY[lang], lang, statuses: STATUS_LABELS[lang], effects: EFFECT_LABELS[lang] }), [lang]); }
