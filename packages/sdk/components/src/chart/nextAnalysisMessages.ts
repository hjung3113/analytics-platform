import type { Text } from '@ap/contracts';

/**
 * Words only the «다음 분석» actions read. Apart from `CHART_MESSAGES`, because the condition bar and the workspace draw these actions on
 * screens without a chart (#4900).
 */
export const NEXT_ANALYSIS_MESSAGES = {
  chartNextDrill: { ko: '나누기', en: 'Drill down' },
  chartNextPanel: { ko: '새 패널', en: 'New panel' },
  chartNextPanelHold: { ko: '{panel} · 선택 유지', en: '{panel} · Hold' },
  chartNextPanelFollowNote: { ko: '선택을 따라감', en: 'Follows the selection' },
  chartNextPanelHoldNote: { ko: '지금 선택으로 고정', en: 'Fixed to the current selection' },
  chartNextObject: { ko: '다른 분석', en: 'Other analyses' },
  chartNextBeside: { ko: '옆에 열기', en: 'Open beside' },
  chartNextBesideApplies: { ko: '{range} 적용', en: 'Applies {range}' },
  chartNextBesideNotApplied: { ko: '구간을 쓰지 않는 화면', en: 'Does not use the range' },
  chartNextBesideFull: { ko: '한 탭에 화면은 {max}개까지 열 수 있습니다. 쓰지 않는 화면을 닫은 뒤 다시 여세요.', en: 'You can open up to {max} screens in a tab. Close one you do not need, then try again.' },
  chartNextSingle: { ko: '값을 하나만 선택하세요', en: 'Select a single value' },
  chartNextCarriesObject: { ko: '전달: {value}', en: 'Carries: {value}' },
  chartNextDropped: { ko: '전달 안 됨: {keys}', en: 'Not carried: {keys}' },
  chartNextMissing: { ko: '{destination}에서 필요한 조건: {keys}', en: 'Required in {destination}: {keys}' },
  chartNextTooLong: { ko: '주소가 너무 길어 열 수 없습니다', en: 'The address is too long to open' },
  chartNextSelectionNoInbound: { ko: '{dimension} 선택은 이 화면이 받지 않습니다', en: 'This screen does not accept the {dimension} selection' },
  chartNextSelectionAmbiguous: { ko: '{dimension} 선택이 여럿이라 넘기지 않습니다', en: 'Multiple {dimension} selections were left behind' },
  chartNextSelectionScope: { ko: 'Scope가 달라 선택을 넘기지 않습니다', en: 'Selection omitted because the Scope differs' },
  chartNextSelectionLength: { ko: '주소가 길어 {dimension} 선택을 뺐습니다', en: 'The {dimension} selection was omitted because the address is too long' },
} satisfies Record<string, Text>;
