import type { Outcome } from '@ap/contracts';
import type { ThemeColorToken } from '@ap/ui/theme';
import type { TableSize } from './tableSize';

type Failure = Exclude<Outcome, 'ok' | 'empty'>;

export type TableStateSample =
  | { kind: 'rows'; mode?: 'loading' | 'empty' | 'active' | 'muted' | 'highlighted' | 'pinned' }
  | { kind: 'refresh' | 'hold' | 'selection' | 'grid' | 'filter' | 'sort' | 'group' | 'size' }
  | { kind: 'outcome'; outcome: Failure };

type StateDescription = {
  label: string;
  expected: string;
  interaction?: string;
  tokens: readonly ThemeColorToken[];
  constants?: readonly ('BASE_ROW_HEIGHT' | 'TABLE_SIZE_STEPS')[];
};

export type TableStateDesign = StateDescription & (
  | { sample: TableStateSample }
  | { reason: string }
);

const rows = { kind: 'rows' } as const;
// Use the actual utility names so design-system lint validates the token references.
const token = (utility: `bg-${ThemeColorToken}` | `text-${ThemeColorToken}`): ThemeColorToken =>
  utility.slice(utility.indexOf('-') + 1) as ThemeColorToken;
const accent = token('bg-accent-primary');
const mutedText = [token('text-text-muted'), token('text-text-secondary')] as const;
const selection = ['surface-row-selected', token('bg-border-selected')] as const;
const focus = [...selection, 'focus-ring'] as const;

export const tableSharedMeanings = {
  selection: '선택한 행과 분석 칸은 바탕과 표식으로 구별한다. 현재 행에는 별도의 표식이 있다.',
  focus: '키보드로 이동한 위치는 선택한 행이나 칸에서도 보인다.',
  valuePreservation: '같은 조건으로 다시 읽을 때 기본 동작은 이전 행을 표시한다. 숨김을 켠 표는 결과가 올 때까지 행을 가린다.',
};

const failures = {
  error: {
    label: '조회 오류', expected: '오류 안내와 다시 시도 버튼이 보인다.',
    interaction: '다시 시도하면 행이 나타난다.', tokens: [],
  },
  timeout: { label: '조회 시간 초과', expected: '시간 초과와 기간을 줄이는 방법을 안내한다.', tokens: [] },
  forbidden: { label: '접근 권한 없음', expected: 'Scope에 대한 접근 권한이 없음을 안내한다.', tokens: [] },
  too_large: { label: '조회 범위 초과', expected: '조건을 좁혀 다시 조회하도록 안내한다.', tokens: [] },
} satisfies Record<Failure, StateDescription>;

const sizeLabels = { small: '작게', normal: '보통', large: '크게' } satisfies Record<TableSize, string>;
const sizeState = (size: TableSize): TableStateDesign => ({
  label: `표 크기 · ${sizeLabels[size]}`,
  expected: '머리와 본문 셀의 최소 높이가 바뀌고 글자 역할은 유지된다.',
  interaction: `표 크기 메뉴에서 «${sizeLabels[size]}»를 고른다.`,
  constants: ['BASE_ROW_HEIGHT', 'TABLE_SIZE_STEPS'], tokens: [], sample: { kind: 'size' },
});

export const platformDataTableStates = {
  ready: { label: '조회 완료', expected: '열 머리, 결과 행과 건수를 표시한다.', tokens: [], sample: rows },
  'initial-loading': {
    label: '첫 조회 중', expected: '열 머리와 스켈레톤을 유지하고 조회 중임을 알린다.',
    tokens: [], sample: { kind: 'rows', mode: 'loading' },
  },
  'refreshing-with-rows': {
    label: '기존 행을 보이며 갱신', expected: '이전 행과 갱신 중 안내를 함께 표시한다.',
    interaction: '«다시 읽기»를 누른다.', tokens: [], sample: { kind: 'refresh' },
  },
  'refresh-failed-after-rows': {
    label: '기존 행이 있던 조회의 갱신 실패', expected: '갱신에 실패하면 이전 행 대신 오류를 표시한다.',
    interaction: '«다시 읽기»를 누르고 기존 행이 보이면 «오류로 완료»를 누른다.', tokens: [], sample: { kind: 'refresh' },
  },
  'withholding-same-scope': {
    label: '같은 조건으로 다시 읽는 행 가리기', expected: '머리와 본문 공간을 유지한다. 이전 행, 건수, 선택, 복사와 내보내기는 사용할 수 없다.',
    interaction: '행을 선택한 뒤 «다시 읽기»를 누른다.', tokens: [], sample: { kind: 'hold' },
  },
  'withholding-changed-scope': {
    label: '조건을 바꾸며 행 가리기', expected: '머리를 유지하고 이전 본문 공간을 버린다.',
    interaction: '«다시 읽기»를 누른 뒤 «조회 조건 변경»을 누른다.', tokens: [], sample: { kind: 'hold' },
  },
  'withholding-revealed': {
    label: '가린 자리에서 새 행 표시', expected: '새 행을 표시하고 스크롤 위치를 새 범위에 맞춘다.',
    interaction: '아래로 스크롤한 뒤 «다시 읽기»와 «새 행 표시»를 차례로 누른다.', tokens: [], sample: { kind: 'hold' },
  },
  empty: {
    label: '빈 결과', expected: '조회는 끝났고 결과가 없음을 안내한다.', tokens: [], sample: { kind: 'rows', mode: 'empty' },
  },
  'filtered-empty': {
    label: '필터에 맞는 행 없음', expected: '조건 초기화를 제공하고 초기화하면 행이 돌아온다.',
    interaction: '이름 필터에 Delta를 입력해 적용한다.', tokens: [], sample: { kind: 'filter' },
  },
  error: { ...failures.error, sample: { kind: 'outcome', outcome: 'error' } },
  timeout: { ...failures.timeout, sample: { kind: 'outcome', outcome: 'timeout' } },
  forbidden: { ...failures.forbidden, sample: { kind: 'outcome', outcome: 'forbidden' } },
  too_large: { ...failures.too_large, sample: { kind: 'outcome', outcome: 'too_large' } },
  'active-row': {
    label: '현재 행', expected: '현재 행에 바탕과 왼쪽 표식을 표시한다.',
    tokens: ['surface-row-selected', accent], sample: { kind: 'rows', mode: 'active' },
  },
  'selected-row': {
    label: '선택한 행', expected: '현재 행과 별도로 체크한 행을 표시한다.',
    interaction: 'Beta 행의 체크박스를 누른다.', tokens: selection, sample: { kind: 'rows', mode: 'active' },
  },
  'selected-hover-focus': {
    label: '선택한 행의 포인터와 키보드 포커스', expected: '선택 상태와 체크박스의 포커스 표시가 함께 보인다.',
    interaction: 'Beta 체크박스를 선택하고 키보드로 초점을 옮긴 뒤 Beta 위에 포인터를 올린다.',
    tokens: [...focus, 'surface-row-hover'], sample: { kind: 'rows', mode: 'active' },
  },
  'pinned-selected-hover': {
    label: '선택한 행의 고정 열에 포인터 올리기', expected: '선택한 행의 왼쪽 고정 열, 가운데 열과 오른쪽 동작 열이 같은 불투명 바탕을 유지한다.',
    interaction: 'Beta를 선택하고 가운데 수량 칸에 포인터를 올린다.',
    tokens: [...selection, 'surface-row-hover'], sample: { kind: 'rows', mode: 'pinned' },
  },
  'muted-row': {
    label: '흐린 행', expected: 'Beta의 데이터만 흐리게 표시한다.',
    tokens: mutedText, sample: { kind: 'rows', mode: 'muted' },
  },
  'muted-active-or-selected': {
    label: '흐린 행의 현재·선택 상태', expected: '현재 행과 선택한 흐린 행의 글자를 보조 글자색으로 표시한다.',
    interaction: '현재 행 Alpha를 확인하고 Beta를 선택한다.', tokens: mutedText, sample: { kind: 'rows', mode: 'muted' },
  },
  'highlighted-row': {
    label: '분석 결과에 포함된 행', expected: 'Beta의 가장자리에 강조색을 표시한다. 행을 선택하면 선택 표시가 우선한다.',
    interaction: '강조된 Beta를 확인한 뒤 체크한다.', tokens: [accent, ...selection], sample: { kind: 'rows', mode: 'highlighted' },
  },
  'page-selection-partial': {
    label: '현재 페이지 일부 선택', expected: '머리 체크박스가 일부 선택 상태가 되고 선택 수를 표시한다.',
    interaction: 'Alpha를 체크한다.', tokens: selection, sample: { kind: 'selection' },
  },
  'all-results-selected': {
    label: '전체 결과 선택', expected: '현재 페이지를 넘어 모든 결과를 선택하고 그 범위를 알린다.',
    interaction: '머리 체크박스와 «필터 결과 전체 12행 선택»을 차례로 누른다.', tokens: selection, sample: { kind: 'selection' },
  },
  'all-results-excluded': {
    label: '전체 선택에서 일부 제외', expected: '제외 수를 표시하고 머리 체크박스는 일부 선택 상태가 된다.',
    interaction: '전체 결과를 선택한 뒤 Beta의 체크를 푼다.', tokens: selection, sample: { kind: 'selection' },
  },
  'grid-focus': {
    label: '분석 칸 키보드 포커스', expected: '화살표로 이동한 칸에 초점이 표시된다.',
    interaction: 'Tab으로 Alpha 칸에 들어가서 아래 화살표로 Beta 칸으로 이동한다.', tokens: focus, sample: { kind: 'grid' },
  },
  'grid-selected-focus': {
    label: '선택한 분석 칸의 포커스', expected: '선택 막대 옆에 별도의 포커스 링이 보인다.',
    interaction: '키보드로 Alpha 칸에 초점을 두고 Enter를 누른다.', tokens: focus, sample: { kind: 'grid' },
  },
  'grid-adjacent-selection': {
    label: '붙어 있는 분석 칸 두 개 선택', expected: '두 선택 막대가 행 구분선을 지나 이어진다.',
    interaction: 'Alpha를 선택하고 아래 화살표로 이동한 뒤 Shift+Enter로 Beta를 추가한다.', tokens: focus, sample: { kind: 'grid' },
  },
  'sort-ascending': {
    label: '오름차순 정렬', expected: '머리가 오름차순임을 알리고 작은 수량부터 표시한다.',
    interaction: '수량 머리를 눌러 오름차순을 고른다.', tokens: [], sample: { kind: 'sort' },
  },
  'sort-descending': {
    label: '내림차순 정렬', expected: '머리가 내림차순임을 알리고 큰 수량부터 표시한다.',
    interaction: '수량 머리를 눌러 내림차순을 고른다.', tokens: [], sample: { kind: 'sort' },
  },
  'filter-applied': {
    label: '열 필터 적용', expected: '적용한 조건 칩과 일치하는 행만 표시한다.',
    interaction: '이름 필터에 Beta를 입력해 적용한다.', tokens: [], sample: { kind: 'filter' },
  },
  'size-small': sizeState('small'),
  'size-normal': sizeState('normal'),
  'size-large': sizeState('large'),
  'group-expanded': {
    label: '그룹 펼침', expected: '그룹이 펼쳐져 있고 그 아래 행이 보인다.',
    interaction: '그룹 메뉴에서 «라인»을 고른다.', tokens: ['surface-sunken'], sample: { kind: 'group' },
  },
  'group-collapsed-with-selection': {
    label: '선택을 유지한 그룹 접기', expected: '접은 그룹의 행을 가리고 그 안에 남은 선택 수를 표시한다.',
    interaction: '그룹 메뉴에서 «라인»을 고른다. Alpha를 체크하고 A 그룹을 접는다.', tokens: ['surface-sunken', ...selection], sample: { kind: 'group' },
  },
  'given-rows-service-failure': {
    label: '행을 건네는 표의 조회 실패', expected: '호출자가 공통 조회 상태를 표시한다.',
    reason: 'rows를 건네는 표에는 실패 응답을 받는 속성이 없다. 해당 응답은 호출자의 QueryView에서 처리한다.', tokens: [],
  },
} satisfies Record<string, TableStateDesign> & Record<Failure | `size-${TableSize}`, TableStateDesign>;
