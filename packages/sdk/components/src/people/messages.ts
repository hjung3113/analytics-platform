import type { Text } from '@ap/contracts';

/** Words only the people and entity pickers read. Apart from `COMPONENTS_MESSAGES`, so they load with the pickers and not with every screen (#4900). */
export const PEOPLE_MESSAGES = {
  pickerRequired: { ko: '필수', en: 'Required' },
  entityPickerPlaceholder: { ko: '항목 선택', en: 'Select an item' },
  personPickerPlaceholder: { ko: '사람 선택', en: 'Select a person' },
  pickerSearch: { ko: '이름으로 검색', en: 'Search by name' },
  pickerSearchTooLong: { ko: '검색어를 {limit}자 이하로 줄여 주세요.', en: 'Shorten your search to {limit} characters or fewer.' },
  pickerClear: { ko: '{name} 선택 해제', en: 'Clear {name}' },
} satisfies Record<string, Text>;
