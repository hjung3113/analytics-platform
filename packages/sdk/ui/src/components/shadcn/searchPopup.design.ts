import type { ThemeColorToken } from '../../theme/tokens.generated.js';
import type { ComboboxOption, ComboboxProps } from './combobox.js';
import type { MultiComboboxOption, MultiComboboxProps } from './multi-combobox.js';

/** Convert a typed Tailwind colour utility to its ThemeColorToken name without tripping raw-color lint rules. */
const themeColorFromClass = (
  utility: `bg-${ThemeColorToken}` | `text-${ThemeColorToken}` | `border-${ThemeColorToken}`,
): ThemeColorToken => utility.slice(utility.indexOf('-') + 1) as ThemeColorToken;

type Density = NonNullable<ComboboxProps['density'] | MultiComboboxProps['density']>;

// Density is a rendered prop union. The remaining IDs name combinations of values and
// interaction state (open, search, active option, selected values), which have no shared source union.
export type SearchPopupState =
  | `density-${Density}`
  | 'closed-empty'
  | 'closed-selected'
  | 'closed-invalid'
  | 'closed-disabled'
  | 'trigger-focus'
  | 'open-idle'
  | 'open-filtering'
  | 'option-active'
  | 'option-selected'
  | 'option-selected+active'
  | 'option-disabled'
  | 'open-empty'
  | 'open-loading'
  | 'open-loading+results'
  | 'open-loading+has-more'
  | 'open-has-more'
  | 'open-error'
  | 'open-selected-view'
  | 'open-max-selected'
  | 'open-ime-composing'
  | 'search-input-invalid'
  | 'inline-mention-popup';

type SearchPopupUnrenderedId = 'search-input-invalid' | 'inline-mention-popup';
export type SearchPopupRenderedId = Exclude<SearchPopupState, SearchPopupUnrenderedId>;

export type SearchPopupSurface = 'combobox' | 'multi-combobox';

export type SearchPopupReachStep =
  | { kind: 'focus-trigger' }
  | { kind: 'open' }
  | { kind: 'open-selected' }
  | { kind: 'query'; value: string }
  | { kind: 'arrow-down' }
  | { kind: 'composing-enter'; variant: 'native' | 'legacy' | 'after-composition' };

export type SearchPopupSample = {
  surface: SearchPopupSurface;
  combobox?: Partial<Omit<ComboboxProps, 'onChange'>>;
  multi?: Partial<Omit<MultiComboboxProps, 'onValuesChange'>>;
  steps?: readonly SearchPopupReachStep[];
  clearLabel?: string;
};

type SearchPopupStateBase = {
  label: string;
  expected: string;
  interaction?: string;
  tokens: readonly ThemeColorToken[];
};

export type SearchPopupRenderedState = SearchPopupStateBase & {
  sample: SearchPopupSample;
};

export type SearchPopupUnrenderedState = SearchPopupStateBase & {
  reason: string;
};

export type SearchPopupStateDesign = SearchPopupRenderedState | SearchPopupUnrenderedState;

type SearchPopupStateDefinitions = Record<SearchPopupRenderedId, SearchPopupRenderedState>
  & Record<SearchPopupUnrenderedId, SearchPopupUnrenderedState>;

export const searchPopupSharedMeanings = {
  selection:
    '탐색 후보와 확정 선택을 구분한다. 화살표로 후보를 옮겨도 값이나 경로는 바뀌지 않는다.',
  focus:
    '팝업이 열리면 초점은 내부 popup-search-field 입력에 머물고(focus-ring), 탐색 후보는 aria-activedescendant로 연결한다. 닫히면 트리거 또는 opener로 초점을 복원한다.',
  valuePreservation:
    '열기·검색어 입력·화살표 이동·Escape 닫기는 현재 값이나 경로를 유지한다. IME 조합 Enter는 useImeEnterGuard로 차단한다.',
} as const;

export const SEARCH_POPUP_SAMPLE_OPTIONS: readonly (ComboboxOption & MultiComboboxOption)[] = [
  { value: 'syn-a', label: 'SYN-A · 식각', description: '라인 1' },
  { value: 'syn-b', label: 'SYN-B · 증착', description: '점검 중', disabled: true },
  { value: 'syn-c', label: 'SYN-C · 세정', description: '라인 2' },
  { value: 'syn-d', label: 'SYN-D · 검사', description: '라인 3' },
];

export const SEARCH_POPUP_MULTI_COPY = {
  label: '대상 선택',
  listboxLabel: '선택 가능 목록',
  emptyText: '일치하는 항목이 없습니다',
  placeholder: '항목 선택…',
  searchPlaceholder: '항목 검색…',
  selectedSummaryLabel: (count: number) => `선택 ${count}건`,
  moreLabel: '더 보기',
  clearAllLabel: '모두 해제',
  removeLabel: (itemLabel: string) => `${itemLabel} 선택 해제`,
  loadingText: '불러오는 중…',
  retryLabel: '다시 시도',
} as const;

const ACCENT_DANGER = themeColorFromClass('bg-accent-danger');
const ACCENT_PRIMARY = themeColorFromClass('bg-accent-primary');
const ACCENT_PRIMARY_SOFT = themeColorFromClass('bg-accent-primary-soft');
const BORDER_CONTROL = themeColorFromClass('border-border-control');
const BORDER_SUBTLE = themeColorFromClass('border-border-subtle');
const TEXT_MUTED = themeColorFromClass('text-text-muted');
const TEXT_PRIMARY = themeColorFromClass('text-text-primary');
const TEXT_SECONDARY = themeColorFromClass('text-text-secondary');
const TEXT_DANGER_LABEL = themeColorFromClass('text-text-danger-label');

/** Shared design evidence for search.popup (Combobox, MultiCombobox) tests and Storybook state collection. */
export const searchPopupStates: SearchPopupStateDefinitions = {
  'density-default': {
    label: '기본 밀도',
    expected: 'Combobox는 h-10, MultiCombobox는 min-h-10 트리거를 사용한다.',
    tokens: [BORDER_CONTROL],
    sample: { surface: 'combobox', combobox: { density: 'default' }, multi: { density: 'default' } },
  },
  'density-compact': {
    label: '도구 모음 밀도',
    expected: 'Combobox는 h-8, MultiCombobox는 min-h-8 트리거와 h-5 선택 칩을 사용한다.',
    tokens: [BORDER_CONTROL],
    sample: { surface: 'multi-combobox', combobox: { density: 'compact' }, multi: { density: 'compact', values: ['syn-a'] } },
  },
  'closed-empty': {
    label: '닫힘 · 미선택',
    expected: '트리거가 닫힌 상태(aria-expanded="false")에서 투명 필드 배경(--surface-field)과 제어 테두리, 자리 문구 색으로 표시된다.',
    tokens: [BORDER_CONTROL, TEXT_MUTED],
    sample: {
      surface: 'combobox',
      combobox: { value: null, options: [...SEARCH_POPUP_SAMPLE_OPTIONS] },
      multi: { values: [], options: SEARCH_POPUP_SAMPLE_OPTIONS },
    },
  },
  'closed-selected': {
    label: '닫힘 · 선택됨',
    expected: 'Combobox는 선택 라벨(또는 getLabel)을 기본 글자 색으로 보이고, MultiCombobox는 선택 칩과 +N 요약 버튼, 선택적 clearAction을 표시한다. 두 부품 모두 현재 목록 밖 선택을 getLabel로 유지한다.',
    tokens: [BORDER_CONTROL, TEXT_PRIMARY],
    sample: {
      clearLabel: '초기화',
      surface: 'multi-combobox',
      combobox: { value: 'syn-a', options: [...SEARCH_POPUP_SAMPLE_OPTIONS] },
      multi: { values: ['syn-a', 'syn-c', 'syn-d'], maxVisibleChips: 2, options: SEARCH_POPUP_SAMPLE_OPTIONS },
    },
  },
  'closed-invalid': {
    label: '닫힘 · 오류 (aria-invalid)',
    expected: 'Combobox는 트리거 버튼 자체에, MultiCombobox는 바깥 래퍼에 오류 테두리 토큰을 적용한다.',
    tokens: [ACCENT_DANGER],
    sample: {
      surface: 'combobox',
      combobox: { value: null, 'aria-invalid': true, options: [...SEARCH_POPUP_SAMPLE_OPTIONS] },
      multi: { values: [], 'aria-invalid': true, options: SEARCH_POPUP_SAMPLE_OPTIONS },
    },
  },
  'closed-disabled': {
    label: '닫힘 · 비활성 (disabled)',
    expected: '트리거가 비활성화(opacity-50, cursor-not-allowed)되어 클릭·키보드 열림을 막고, 열려 있던 Combobox가 비활성화되면 팝업을 닫고 검색어를 비운다.',
    tokens: [BORDER_CONTROL, TEXT_MUTED],
    sample: {
      surface: 'combobox',
      combobox: { value: 'syn-a', disabled: true, options: [...SEARCH_POPUP_SAMPLE_OPTIONS] },
      multi: { values: ['syn-a'], disabled: true, options: SEARCH_POPUP_SAMPLE_OPTIONS },
    },
  },
  'trigger-focus': {
    label: '트리거 키보드 초점',
    expected: '트리거 버튼이 키보드 초점 링(focus-ring)을 가지며, 열린 팝업을 Escape로 닫으면 트리거로 초점이 복원된다.',
    interaction: '트리거에 초점을 맞춘 뒤 열었다가 Escape로 닫는다.',
    tokens: ['focus-ring', BORDER_CONTROL],
    sample: {
      steps: [{ kind: 'focus-trigger' }],
      surface: 'combobox',
      combobox: { value: null, options: [...SEARCH_POPUP_SAMPLE_OPTIONS] },
      multi: { values: [], options: SEARCH_POPUP_SAMPLE_OPTIONS },
    },
  },
  'open-idle': {
    label: '열림 · 대기 (검색어 없음)',
    expected: '팝업이 열리면 내부 popup-search-field가 자동 초점(안쪽 focus-ring)을 받는다. 클릭이나 Enter·Space로 열면 활성 후보 없이 시작한다. 닫힌 트리거에서 ArrowDown은 선택 가능한 첫 항목을, ArrowUp은 마지막 항목을 강조한다. 선택 가능한 항목이 없으면 활성 후보 없이 열린다.',
    interaction: '트리거를 클릭해 팝업을 연다.',
    tokens: ['surface-popover', BORDER_SUBTLE, BORDER_CONTROL, 'surface-field-filled', 'focus-ring', TEXT_MUTED],
    sample: {
      steps: [{ kind: 'open' }],
      surface: 'combobox',
      combobox: { value: null, options: [...SEARCH_POPUP_SAMPLE_OPTIONS] },
      multi: { values: [], options: SEARCH_POPUP_SAMPLE_OPTIONS },
    },
  },
  'open-filtering': {
    label: '열림 · 검색 필터링',
    expected: '검색어를 입력하면 일치 옵션만 남기고 활성 후보를 해제한다. 검색 입력에 초점을 유지하고 확정 선택은 바꾸지 않는다.',
    interaction: '검색 입력에 «세정»을 입력한다.',
    tokens: [BORDER_CONTROL, 'surface-field-filled', TEXT_PRIMARY],
    sample: {
      steps: [{ kind: 'open' }, { kind: 'arrow-down' }, { kind: 'query', value: '세정' }],
      surface: 'combobox',
      combobox: { value: 'syn-a', options: [...SEARCH_POPUP_SAMPLE_OPTIONS] },
      multi: { values: ['syn-a'], options: SEARCH_POPUP_SAMPLE_OPTIONS },
    },
  },
  'option-active': {
    label: '후보 강조 (active)',
    expected: '화살표 이동 시 검색 입력 초점을 유지한 채 aria-activedescendant를 갱신하고 활성 행에 popup-search-option-active 배경과 forced-active-outline을 그린다.',
    interaction: '열린 검색 입력에서 ArrowDown을 누른다.',
    tokens: [ACCENT_PRIMARY_SOFT, 'focus-ring', TEXT_PRIMARY],
    sample: {
      steps: [{ kind: 'open' }, { kind: 'arrow-down' }],
      surface: 'combobox',
      combobox: { value: null, options: [...SEARCH_POPUP_SAMPLE_OPTIONS] },
      multi: { values: [], options: SEARCH_POPUP_SAMPLE_OPTIONS },
    },
  },
  'option-selected': {
    label: '확정 선택 옵션 (selected)',
    expected: '이미 고른 항목은 aria-selected="true", Check(opacity-100), font-medium으로 표시하고 후보 강조 배경은 그리지 않는다.',
    interaction: '이미 선택된 항목이 있는 상태로 팝업을 연다.',
    tokens: [TEXT_PRIMARY],
    sample: {
      steps: [{ kind: 'open' }],
      surface: 'multi-combobox',
      combobox: { value: 'syn-a', options: [...SEARCH_POPUP_SAMPLE_OPTIONS] },
      multi: { values: ['syn-a', 'syn-c'], options: SEARCH_POPUP_SAMPLE_OPTIONS },
    },
  },
  'option-selected+active': {
    label: '확정 선택 · 후보 강조 겹침',
    expected: '이미 고른 항목은 aria-selected="true", Check(opacity-100), font-medium으로 표시되며 active 강조가 겹쳐도 체크와 배경이 함께 유지된다.',
    interaction: '이미 선택된 항목이 있는 상태로 팝업을 열고 화살표로 강조를 겹쳐 본다.',
    tokens: [ACCENT_PRIMARY_SOFT, TEXT_PRIMARY],
    sample: {
      steps: [{ kind: 'open' }, { kind: 'arrow-down' }],
      surface: 'multi-combobox',
      combobox: { value: 'syn-a', options: [...SEARCH_POPUP_SAMPLE_OPTIONS] },
      multi: { values: ['syn-a', 'syn-c'], options: SEARCH_POPUP_SAMPLE_OPTIONS },
    },
  },
  'option-disabled': {
    label: '비활성 옵션 (option.disabled)',
    expected: 'disabled 옵션은 aria-disabled="true", opacity-50, cursor-not-allowed로 표시되며 화살표 탐색과 클릭 선택에서 건너뛴다.',
    interaction: '열린 목록에서 ArrowDown을 두 번 눌러 비활성 항목(SYN-B)을 건너뛰는지 확인한다.',
    tokens: [TEXT_PRIMARY],
    sample: {
      steps: [{ kind: 'open' }],
      surface: 'combobox',
      combobox: { value: null, options: [...SEARCH_POPUP_SAMPLE_OPTIONS] },
      multi: { values: [], options: SEARCH_POPUP_SAMPLE_OPTIONS },
    },
  },
  'open-empty': {
    label: '열림 · 결과 없음',
    expected: '일치 항목이 없으면 Combobox는 보조 흐린 문구(emptyText 또는 emptyContent), MultiCombobox는 보조 문구(emptyText)를 표시한다.',
    interaction: '검색 입력에 일치하지 않는 문자열을 입력한다.',
    tokens: [TEXT_MUTED, TEXT_SECONDARY],
    sample: {
      steps: [{ kind: 'open' }, { kind: 'query', value: '없는항목' }],
      surface: 'combobox',
      combobox: { value: null, options: [...SEARCH_POPUP_SAMPLE_OPTIONS] },
      multi: { values: [], options: SEARCH_POPUP_SAMPLE_OPTIONS },
    },
  },
  'open-loading': {
    label: '열림 · 불러오는 중 (loading)',
    expected: '결과가 비어 있으면 listbox에 aria-busy="true"를 설정하고 로딩 안내 문구를 표시한다. Combobox의 emptyContent가 지정되면 그 내용을 표시한다.',
    interaction: 'loading={true} 상태로 팝업을 연다.',
    tokens: [TEXT_MUTED, TEXT_SECONDARY],
    sample: {
      steps: [{ kind: 'open' }],
      surface: 'multi-combobox',
      combobox: { value: null, options: [], loading: true, loadingText: '불러오는 중…' },
      multi: { values: [], options: [], loading: true },
    },
  },
  'open-loading+results': {
    label: '열림 · 기존 결과 조회 중',
    expected: '기존 결과와 aria-busy를 유지한다. MultiCombobox는 로딩 안내를 표시한다. Combobox는 hasMore가 없으면 로딩 안내를 표시하지 않는다.',
    tokens: [TEXT_SECONDARY],
    sample: {
      steps: [{ kind: 'open' }],
      surface: 'combobox',
      combobox: { loading: true, loadingText: '불러오는 중…' },
      multi: { loading: true },
    },
  },
  'open-loading+has-more': {
    label: '열림 · 후속 결과 조회 중',
    expected: '기존 결과와 aria-busy를 유지하고 더 보기 버튼을 비활성화한다. Combobox는 버튼에 로딩 문구를, MultiCombobox는 별도 상태 안내를 표시한다.',
    tokens: [TEXT_SECONDARY, BORDER_SUBTLE],
    sample: {
      steps: [{ kind: 'open' }],
      surface: 'multi-combobox',
      combobox: { loading: true, hasMore: true, loadingText: '불러오는 중…' },
      multi: { loading: true, hasMore: true },
    },
  },
  'open-has-more': {
    label: '열림 · 더 보기 (hasMore)',
    expected: 'hasMore일 때 더 보기 버튼을 표시하고, MultiCombobox는 클릭 후에도 검색 입력 초점을 유지한다.',
    interaction: '열린 팝업 하단의 «더 보기» 버튼을 누른다.',
    tokens: [ACCENT_PRIMARY, BORDER_SUBTLE],
    sample: {
      steps: [{ kind: 'open' }],
      surface: 'combobox',
      combobox: { value: null, options: [...SEARCH_POPUP_SAMPLE_OPTIONS], hasMore: true, moreLabel: '더 보기' },
      multi: { values: [], options: SEARCH_POPUP_SAMPLE_OPTIONS, hasMore: true },
    },
  },
  'open-error': {
    label: '열림 · 조회 오류 (MultiCombobox)',
    expected: 'MultiCombobox는 role="alert" 오류 문구와 재시도 버튼을 표시한다. Combobox는 emptyContent 슬롯으로 오류 표시를 위임한다.',
    interaction: 'error와 onRetry가 있는 상태로 팝업을 연다.',
    tokens: [TEXT_DANGER_LABEL],
    sample: {
      steps: [{ kind: 'open' }],
      surface: 'multi-combobox',
      multi: { values: [], options: [], error: '목록을 불러오지 못했습니다.' },
    },
  },
  'open-selected-view': {
    label: '열림 · 선택 목록 보기 (MultiCombobox)',
    expected: 'MultiCombobox의 +N 버튼 또는 «선택 N건» 탭을 누르면 선택된 항목 목록과 «모두 해제»가 있는 selectedView 영역으로 전환되고 focus-ring을 받는다.',
    interaction: 'MultiCombobox에서 «선택 N건» 탭이나 +N 버튼을 누른다.',
    tokens: ['focus-ring', BORDER_SUBTLE, TEXT_PRIMARY],
    sample: {
      steps: [{ kind: 'open-selected' }],
      surface: 'multi-combobox',
      multi: { values: ['syn-a', 'syn-c', 'syn-d'], maxVisibleChips: 2, options: SEARCH_POPUP_SAMPLE_OPTIONS },
    },
  },
  'open-max-selected': {
    label: '열림 · 선택 상한 도달 (maxSelected)',
    expected: '선택 수가 maxSelected에 도달하면 미선택 옵션을 aria-disabled="true"로 표시하고 화살표, 포인터 강조 및 선택에서 건너뛴다. 상한 이유는 role="note"로 표시하고 검색 입력과 상한으로 비활성화된 옵션의 접근성 설명에 연결한다. 선택된 항목은 자체 비활성 상태가 아니면 선택을 해제할 수 있다.',
    interaction: '상한에 도달한 상태에서 화살표나 포인터로 미선택 옵션을 건너뛰는지 확인한 뒤 선택된 옵션을 해제한다.',
    tokens: [TEXT_SECONDARY],
    sample: {
      steps: [{ kind: 'open' }],
      surface: 'multi-combobox',
      multi: {
        values: ['syn-a', 'syn-c'],
        maxSelected: 2,
        maxSelectedText: '최대 2건까지 고를 수 있습니다.',
        options: SEARCH_POPUP_SAMPLE_OPTIONS,
      },
    },
  },
  'open-ime-composing': {
    label: '열림 · IME 조합 Enter 보호',
    expected: '한글 등 IME 조합 중 Enter(isComposing, keyCode 229, Safari compositionend 직후 Enter)는 선택을 확정하지 않고 검색 입력 초점을 유지한다.',
    interaction: '후보를 강조한 상태에서 조합 Enter를 보내 선택이 일어나지 않는지 확인한다.',
    tokens: ['focus-ring'],
    sample: {
      steps: [
        { kind: 'open' },
        { kind: 'arrow-down' },
        { kind: 'composing-enter', variant: 'native' },
        { kind: 'composing-enter', variant: 'legacy' },
        { kind: 'composing-enter', variant: 'after-composition' },
      ],
      surface: 'combobox',
      combobox: { value: null, options: [...SEARCH_POPUP_SAMPLE_OPTIONS] },
      multi: { values: [], options: SEARCH_POPUP_SAMPLE_OPTIONS },
    },
  },
  'search-input-invalid': {
    label: '팝업 내부 검색 입력 오류 (미표현)',
    expected: '팝업 내부 검색 입력에는 오류 테두리를 그리지 않는다.',
    reason: '팝업 내부 .popup-search-field에는 focus-ring-danger 오류 분기가 없다. 입력 검증 오류는 닫힌 트리거(closed-invalid), 조회 실패는 목록 오류(open-error)가 담당한다.',
    tokens: [],
  },
  'inline-mention-popup': {
    label: 'SDK 인라인 @ 멘션 팝업 (미표현)',
    expected: '@ap/ui 패키지 안에 인라인 @ 멘션 선택 팝업이 없다.',
    reason: '@ap/ui에는 Mention 노드와 툴바 @ 삽입만 있고 목록 팝업은 없다. 실제 멘션 선택기는 피처의 MentionPickerButton에 있으며, Combobox 목록 동작 재사용은 후속 단계에서 다룬다.',
    tokens: [],
  },
};
