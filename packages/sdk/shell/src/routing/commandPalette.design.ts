import type { ThemeColorToken } from '@ap/ui/theme';

export type CommandPaletteRenderedId =
  | 'closed-empty'
  | 'open-idle'
  | 'open-filtering'
  | 'option-active'
  | 'open-empty'
  | 'open-ime-composing'
  | 'open-suggested'
  | 'option-planned'
  | 'close-button'
  | 'leave-guarded';

type CommandPaletteUnrenderedId =
  | 'density-default'
  | 'density-compact'
  | 'option-selected+active'
  | 'open-loading+results'
  | 'open-loading+has-more'
  | 'closed-selected'
  | 'closed-invalid'
  | 'closed-disabled'
  | 'trigger-focus'
  | 'option-selected'
  | 'option-disabled'
  | 'open-loading'
  | 'open-has-more'
  | 'open-error'
  | 'open-selected-view'
  | 'open-max-selected'
  | 'search-input-invalid'
  | 'inline-mention-popup';

export const COMMAND_PALETTE_WORLD = {
  startAddress: '/mars/home',
  spaceId: 'mars',
  homeMenuId: 'home',
  groups: [
    { id: 'analysis', label: { ko: '분석', en: 'Analysis' }, space: 'mars' },
    { id: 'equipment-care', label: { ko: '설비관리', en: 'Equipment' }, space: 'mars' },
    { id: 'notices', label: { ko: '공지·VOC', en: 'Notice & VOC' }, space: null },
  ],
  menus: [
    { id: 'home', path: '/mars/home', group: 'analysis', label: { ko: '홈', en: 'Home' }, implemented: true },
    { id: 'equipment-analysis', path: '/mars/equipment-analysis', group: 'equipment-care', label: { ko: '설비 분석', en: 'Equipment' }, implemented: true },
    { id: 'notices', path: '/notices', group: 'notices', label: { ko: '공지', en: 'Notices' }, implemented: false },
  ],
} as const;

export type CommandPaletteReachStep =
  | { kind: 'open' }
  | { kind: 'query'; value: string }
  | { kind: 'key'; key: 'ArrowDown' | 'Enter' }
  | { kind: 'composing-enter' };

export type CommandPaletteSample = {
  steps: readonly CommandPaletteReachStep[];
  blockLeave?: boolean;
};

type CommandPaletteStateBase = {
  label: string;
  expected: string;
  interaction?: string;
  tokens: readonly ThemeColorToken[];
};

export type CommandPaletteRenderedState = CommandPaletteStateBase & {
  sample: CommandPaletteSample;
};

export type CommandPaletteUnrenderedState = CommandPaletteStateBase & {
  reason: string;
};

export type CommandPaletteStateDesign = CommandPaletteRenderedState | CommandPaletteUnrenderedState;

type CommandPaletteStateDefinitions = Record<CommandPaletteRenderedId, CommandPaletteRenderedState>
  & Record<CommandPaletteUnrenderedId, CommandPaletteUnrenderedState>;

export const commandPaletteMeaningDetails = {
  selection: 'CommandPalette는 즉시 이동 팝업이라 탐색 후보에 aria-selected와 CornerDownLeft를 사용한다.',
  focus: 'CommandPalette는 닫힐 때 paletteSession.opener 또는 #platform-main으로 초점을 복원한다.',
  valuePreservation: 'Escape 닫기나 검색어 입력만으로 현재 경로와 전역 Context를 바꾸지 않는다.',
} as const;

const paletteToken = (utility: `bg-${ThemeColorToken}` | `text-${ThemeColorToken}` | `border-${ThemeColorToken}`): ThemeColorToken =>
  utility.slice(utility.indexOf('-') + 1) as ThemeColorToken;

const ACCENT_PRIMARY = paletteToken('bg-accent-primary');
const ACCENT_PRIMARY_SOFT = paletteToken('bg-accent-primary-soft');
const BORDER_CONTROL = paletteToken('border-border-control');
const BORDER_SUBTLE = paletteToken('border-border-subtle');
const TEXT_MUTED = paletteToken('text-text-muted');
const TEXT_PRIMARY = paletteToken('text-text-primary');
const TEXT_SECONDARY = paletteToken('text-text-secondary');

/** Shell-only extension of search.popup state definitions for CommandPalette. Kept out of the runtime dist build. */
export const commandPaletteStates: CommandPaletteStateDefinitions = {
  'density-default': {
    label: '기본 밀도 (미표현)',
    expected: 'CommandPalette는 고정된 검색 필드 높이를 사용한다.',
    reason: '트리거나 density prop이 없다.',
    tokens: [],
  },
  'density-compact': {
    label: '도구 모음 밀도 (미표현)',
    expected: 'CommandPalette에는 좁은 높이 분기가 없다.',
    reason: '트리거나 density prop이 없다.',
    tokens: [],
  },
  'option-selected+active': {
    label: '확정 선택 · 후보 강조 겹침 (미표현)',
    expected: 'CommandPalette는 후보 강조를 표시한다.',
    reason: '메뉴 이동을 확정하면 별도의 확정 선택 표시 없이 팔레트를 닫는다.',
    tokens: [],
  },
  'open-loading+results': {
    label: '열림 · 기존 결과 조회 중 (미표현)',
    expected: 'CommandPalette는 일치 결과를 즉시 표시한다.',
    reason: '동기 Registry 목록에 비동기 로딩이 없다.',
    tokens: [],
  },
  'open-loading+has-more': {
    label: '열림 · 후속 결과 조회 중 (미표현)',
    expected: 'CommandPalette는 결과를 한 번에 표시한다.',
    reason: '동기 Registry 목록에 페이지네이션이 없다.',
    tokens: [],
  },
  'closed-empty': {
    label: '닫힘 (미마운트)',
    expected: 'paletteOpen이 false이면 Dialog를 마운트하지 않는다.',
    tokens: [],
    sample: { steps: [] },
  },
  'closed-selected': {
    label: '닫힘 · 선택됨 (미표현)',
    expected: 'CommandPalette는 닫힌 선택 트리거를 그리지 않는다.',
    reason: '즉시 이동 팔레트이므로 닫힌 트리거에 확정 선택 값을 표시하지 않는다.',
    tokens: [],
  },
  'closed-invalid': {
    label: '닫힘 · 오류 (미표현)',
    expected: 'CommandPalette는 닫힌 오류 테두리를 그리지 않는다.',
    reason: '폼 입력 필드가 아니므로 닫힌 트리거의 aria-invalid 오류 상태가 없다.',
    tokens: [],
  },
  'closed-disabled': {
    label: '닫힘 · 비활성 (미표현)',
    expected: 'CommandPalette에는 별도 disabled 상태가 없다.',
    reason: 'disabled prop이 없으며, 이탈 확인 중 단축키(⌘K/Ctrl+K) 차단은 leave-guarded 상태에서 다룬다.',
    tokens: [],
  },
  'trigger-focus': {
    label: '트리거 키보드 초점 (미표현)',
    expected: 'CommandPalette는 자체 닫힌 트리거를 소유하지 않는다.',
    reason: '전역 단축키나 셸 버튼이 열며, 닫힐 때 paletteSession.opener 또는 #platform-main으로 초점을 복원한다.',
    tokens: [],
  },
  'open-idle': {
    label: '열림 · 대기 (첫 항목 활성)',
    expected: '오늘 동작: DialogContent(surface-card)와 팔레트 스크림, popup-search-field 자동 초점, 하단 힌트(surface-sunken)를 표시하고 열림 즉시 첫 항목(active = 0)을 활성 상태로 둔다. 후속 결정: 즉시 이동과 검색 필터 초기 활성 기준 정리는 별도 단계.',
    interaction: '팔레트를 열어 검색 입력 초점과 첫 항목 강조를 확인한다.',
    tokens: ['surface-card', ACCENT_PRIMARY, BORDER_SUBTLE, BORDER_CONTROL, 'surface-field-filled', 'focus-ring', 'surface-sunken', TEXT_MUTED, TEXT_SECONDARY],
    sample: { steps: [{ kind: 'open' }] },
  },
  'open-filtering': {
    label: '열림 · 검색 필터링',
    expected: '검색어를 입력하면 일치 메뉴만 남기고 활성 인덱스를 0으로 초기화하며 현재 경로를 바꾸지 않는다.',
    interaction: '검색 입력에 «설비»를 입력한다.',
    tokens: [BORDER_CONTROL, 'surface-field-filled', ACCENT_PRIMARY_SOFT, TEXT_PRIMARY],
    sample: { steps: [{ kind: 'open' }, { kind: 'query', value: '설비' }] },
  },
  'option-active': {
    label: '후보 강조 (active + CornerDownLeft)',
    expected: 'ArrowDown/ArrowUp 이동 시 검색 입력 초점을 유지한 채 aria-activedescendant, aria-selected="true", 연한 강조 배경, forced-active-outline, CornerDownLeft 아이콘을 갱신한다.',
    interaction: '열린 검색 입력에서 ArrowDown을 눌러 다음 항목으로 이동한다.',
    tokens: [ACCENT_PRIMARY_SOFT, TEXT_SECONDARY, TEXT_MUTED],
    sample: { steps: [{ kind: 'open' }, { kind: 'key', key: 'ArrowDown' }] },
  },
  'option-selected': {
    label: '확정 선택 옵션 (미표현)',
    expected: 'CommandPalette에는 별도 확정 체크 선택 상태가 없다.',
    reason: '즉시 이동 팔레트이므로 Check 확정 표시 대신 탐색 후보(option-active)에 aria-selected와 CornerDownLeft를 사용한다.',
    tokens: [],
  },
  'option-disabled': {
    label: '비활성 옵션 (미표현)',
    expected: 'CommandPalette에는 비활성 옵션 분기가 없다.',
    reason: '권한 없는 메뉴는 목록에서 제외되고 미구현 메뉴는 @planned 그룹(option-planned)에서 활성·선택 가능하게 표시한다.',
    tokens: [],
  },
  'open-empty': {
    label: '열림 · 결과 없음',
    expected: '일치 메뉴와 근접 추천이 모두 없으면 paletteEmpty 안내 문구를 가운데 표시한다.',
    interaction: '검색 입력에 일치하지 않는 긴 문자열을 입력한다.',
    tokens: [TEXT_MUTED],
    sample: { steps: [{ kind: 'open' }, { kind: 'query', value: 'zzzz-no-match' }] },
  },
  'open-loading': {
    label: '열림 · 불러오는 중 (미표현)',
    expected: 'CommandPalette에는 로딩 상태가 없다.',
    reason: '동기 Registry 메뉴 목록만 검색하므로 비동기 로딩 상태가 없다.',
    tokens: [],
  },
  'open-has-more': {
    label: '열림 · 더 보기 (미표현)',
    expected: 'CommandPalette에는 더 보기 상태가 없다.',
    reason: '페이지네이션 없이 접근 가능한 전체 메뉴를 한 번에 필터링한다.',
    tokens: [],
  },
  'open-error': {
    label: '열림 · 조회 오류 (미표현)',
    expected: 'CommandPalette에는 조회 오류 상태가 없다.',
    reason: '원격 API를 호출하지 않고 인메모리 Registry를 읽는다.',
    tokens: [],
  },
  'open-selected-view': {
    label: '열림 · 선택 목록 보기 (미표현)',
    expected: 'CommandPalette에는 선택 목록 보기 탭이 없다.',
    reason: '다중 선택이 아닌 단일 이동 팔레트다.',
    tokens: [],
  },
  'open-max-selected': {
    label: '열림 · 선택 상한 (미표현)',
    expected: 'CommandPalette에는 선택 상한이 없다.',
    reason: '다중 선택이 아닌 단일 이동 팔레트다.',
    tokens: [],
  },
  'open-ime-composing': {
    label: '열림 · IME 조합 Enter 보호',
    expected: '한글 등 IME 조합 중 Enter(isComposing)는 이동을 실행하지 않고 팔레트를 열어 둔다.',
    interaction: '열린 검색 입력에서 조합 중 Enter 이벤트를 보낸다.',
    tokens: ['focus-ring'],
    sample: { steps: [{ kind: 'open' }, { kind: 'key', key: 'ArrowDown' }, { kind: 'composing-enter' }] },
  },
  'search-input-invalid': {
    label: '팝업 내부 검색 입력 오류 (미표현)',
    expected: '검색 입력에 오류 테두리를 그리지 않는다.',
    reason: '팝업 내부 .popup-search-field에는 오류 테두리 분기가 없다.',
    tokens: [],
  },
  'inline-mention-popup': {
    label: '인라인 @ 멘션 팝업 (미표현)',
    expected: 'CommandPalette는 인라인 @ 멘션 팝업이 아니다.',
    reason: '전역 메뉴 이동 팔레트로 인라인 에디터 멘션 선택을 담당하지 않는다.',
    tokens: [],
  },
  'open-suggested': {
    label: '열림 · 오타 근접 추천 (suggested)',
    expected: '직접 일치가 없고 한 글자 차이 메뉴가 있으면 paletteDidYouMean 안내와 근접 추천 섹션을 표시한다.',
    interaction: '검색 입력에 한 글자 오타(예: «Eqipment»)를 입력한다.',
    tokens: [TEXT_MUTED, ACCENT_PRIMARY_SOFT],
    sample: { steps: [{ kind: 'open' }, { kind: 'query', value: 'Eqipment' }] },
  },
  'option-planned': {
    label: '예정 메뉴 섹션 (@planned)',
    expected: 'component가 없는 미구현 메뉴는 @planned 섹션으로 묶이고 메타 줄에 예정 표시를 덧붙이며 활성·선택 가능하다.',
    tokens: [TEXT_MUTED, TEXT_SECONDARY, ACCENT_PRIMARY_SOFT],
    sample: { steps: [{ kind: 'open' }] },
  },
  'close-button': {
    label: '검색 필드 내부 닫기 버튼',
    expected: '검색 입력 오른쪽 안쪽에 단일 닫기 버튼(size-7, forced-focus-outline, focus-ring, surface-row-hover)을 배치하고 클릭 시 팔레트를 닫는다.',
    interaction: '검색 입력 오른쪽 닫기 버튼을 클릭한다.',
    tokens: ['focus-ring', 'surface-row-hover', TEXT_MUTED, TEXT_PRIMARY],
    sample: { steps: [{ kind: 'open' }] },
  },
  'leave-guarded': {
    label: '이탈 확인 중 팔레트 보호 (leaveRequest)',
    expected: 'leaveRequest가 활성화되면 ⌘K/Ctrl+K 단축키 토글을 차단하고, 보류된 이동 동안 팔레트를 닫지 않는다.',
    interaction: '작성 중인 화면에서 설비 메뉴로 이동해 이탈 요청을 띄운 뒤 ⌘K 단축키를 누른다.',
    tokens: ['surface-card', ACCENT_PRIMARY],
    sample: { blockLeave: true, steps: [{ kind: 'open' }, { kind: 'query', value: '설비' }, { kind: 'key', key: 'Enter' }] },
  },
};
