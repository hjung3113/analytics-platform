import type { Text } from '@ap/contracts';
import type { ThemeProblem } from '@ap/ui/theme';

/** The words of the window. They are in its lazy file; `messages.ts` is in the files every start loads. */
export const T = {
  general: { ko: '일반', en: 'General' },
  display: { ko: '화면', en: 'Display' },
  language: { ko: '언어', en: 'Language' },
  languageHint: { ko: '메뉴와 안내 문구에 쓰는 언어입니다.', en: 'Used for menus and messages.' },
  motionPreference: { ko: '움직임', en: 'Motion' },
  motionFollow: { ko: '컴퓨터 설정 따르기', en: 'Follow computer setting' },
  motionOn: { ko: '움직임 켜기', en: 'Turn on motion' },
  motionReduce: { ko: '움직임 줄이기', en: 'Reduce motion' },
  motionHint: { ko: '화면이 바뀔 때 나오는 움직임입니다.', en: 'Animation on screen changes.' },
  theme: { ko: '화면 테마', en: 'Theme' },
  themeHint: { ko: '화면 전체에 쓰는 색 묶음입니다.', en: 'The color set for the whole screen.' },
  blue: { ko: '블루', en: 'Blue' },
  violet: { ko: '퍼플', en: 'Purple' },
  green: { ko: '그린', en: 'Green' },
  own: { ko: '직접 고르기', en: 'Custom' },
  ownName: { ko: '내 색', en: 'My color' },
  pick: { ko: '색 고르기', en: 'Pick a color' },
  hex: { ko: '색 값', en: 'Color value' },
  hexReason: { ko: '# 뒤에 0~9와 a~f로 여섯 자리를 적어 주세요. 예: #635bce', en: 'Enter six characters after #, using 0–9 and a–f. Example: #635bce' },
  unchanged: { ko: '쓰던 색은 그대로입니다.', en: 'The color in use has not changed.' },
  load: { ko: '파일 불러오기', en: 'Import file' },
  save: { ko: '파일로 저장', en: 'Export file' },
  fileRead: { ko: '불러온 색', en: 'Imported color' },
  chartKept: { ko: '차트 색도 들어 있습니다. 함께 저장하지만 아직 화면에는 쓰지 않습니다.', en: 'The file also has chart colors. They are saved but not used yet.' },
  chartReplaced: { ko: '적용하면 지금 저장된 차트 색은 이 파일의 색으로 바뀝니다.', en: 'Applying replaces the chart colors saved now with the ones in this file.' },
  apply: { ko: '적용', en: 'Apply' },
  cancel: { ko: '취소', en: 'Cancel' },
  close: { ko: '닫기', en: 'Close' },
  base: { ko: '기본', en: 'Base' },
  hover: { ko: '올렸을 때', en: 'Hover' },
  soft: { ko: '옅은 배경', en: 'Soft' },
  row: { ko: '선택한 행', en: 'Selected row' },
  changed: { ko: '바꿈', en: 'Changed' },
  reset: { ko: '기본값으로', en: 'Reset' },
  resetOf: { ko: '{item} 기본값으로', en: 'Reset {item} to default' },
  waiting: { ko: '저장하지 못했습니다. 저장되기 전에 새로고침하면 마지막으로 저장한 값으로 돌아갑니다.', en: 'Could not save. Reloading before it is saved brings back the last saved value.' },
  themeWaiting: { ko: '«{theme}» 테마를 저장하지 못했습니다. 저장되기 전에 새로고침하면 마지막으로 저장한 테마로 돌아갑니다.', en: 'Could not save the theme “{theme}”. Reloading before it is saved brings back the last saved theme.' },
  themeLost: { ko: '«{theme}» 테마를 저장하지 못해 전에 쓰던 테마로 되돌렸습니다.', en: 'Could not save the theme “{theme}”, so the previous theme is back.' },
  again: { ko: '다시 저장', en: 'Save again' },
  themeLoading: { ko: '저장된 테마를 불러오는 중입니다.', en: 'Loading your saved theme.' },
  themeUnread: { ko: '저장된 테마를 불러오지 못했습니다. 불러온 뒤에 바꿀 수 있습니다.', en: 'Could not load your saved theme. You can change it once it loads.' },
  readAgain: { ko: '다시 불러오기', en: 'Load again' },
  preview: { ko: '미리보기', en: 'Preview' },
  query: { ko: '조회', en: 'Search' },
  clear: { ko: '초기화', en: 'Clear' },
  equipment: { ko: '설비', en: 'Equipment' },
  equipmentStatus: { ko: '설비 현황', en: 'Equipment status' },
  operationTime: { ko: '동작 시간', en: 'Operation time' },
  metrics: { ko: '지표', en: 'Metrics' },
  seconds: { ko: '초', en: 's' },
  time: { ko: '동작 시간(초)', en: 'Operation time (s)' },
  chart: { ko: '설비별 동작 시간', en: 'Operation time by equipment' },
  share: { ko: '동작별 비중', en: 'Share by operation' },
} as const satisfies Record<string, Text>;

export const FILE_TOO_LARGE: Text = { ko: '파일이 너무 큽니다. 테마 파일이 아닙니다.', en: 'The file is too large to be a theme file.' };
export const FILE_UNREADABLE: Text = { ko: '파일을 읽지 못했습니다. 다시 골라 주세요.', en: 'Could not read the file. Choose it again.' };

const status = (ko: string, en: string): Text => ({ ko: `«${ko}» 표시 색과 너무 비슷합니다. 다른 색을 골라 주세요.`, en: `Too close to the ${en} status color. Pick another one.` });
const NOT_A_THEME: Text = { ko: '테마 파일이 아닙니다.', en: 'This is not a theme file.' };

/**
 * Every reason `checkTheme` can give, for a colour a person picked and for a file. The picker derives light backgrounds, so only a file can have
 * `text_on_row` and `label_unreadable`. Without `label_unreadable` a darker accent reads on both backgrounds of a file too.
 */
export const PROBLEMS: Record<ThemeProblem, Text> = {
  not_a_theme: NOT_A_THEME,
  version: { ko: '이 버전에서 쓸 수 없는 테마 파일입니다.', en: 'This version cannot use this theme file.' },
  unknown_key: { ko: '파일에 모르는 항목이 있습니다.', en: 'The file has an entry this version does not know.' },
  from: { ko: '파일의 바탕 테마가 이 버전에 없습니다.', en: 'This version does not have the theme the file is based on.' },
  name: { ko: '파일에 적힌 이름이 비었거나 40자를 넘습니다.', en: 'The name in the file is empty or longer than 40 characters.' },
  color: { ko: '파일의 색 값이 맞지 않습니다. 색 네 개를 모두 #635bce처럼 적어야 합니다.', en: 'A color value in the file is not valid. All four colors must look like #635bce.' },
  chart: { ko: '파일의 차트 색이 맞지 않거나 너무 큽니다.', en: 'The chart colors in the file are not valid or too large.' },
  text_on_base: { ko: '이 색 위에 놓인 흰 글자가 잘 안 보입니다. 더 진한 색을 골라 주세요.', en: 'White text is hard to read on this color. Pick a darker one.' },
  text_on_hover: { ko: '버튼에 마우스를 올렸을 때 흰 글자가 잘 안 보입니다. 더 진한 색을 골라 주세요.', en: 'White text is hard to read on the hover color. Pick a darker one.' },
  base_on_soft: { ko: '옅은 배경 위에서 이 색 글자가 잘 안 보입니다. 더 진한 색을 골라 주세요.', en: 'Text in this color is hard to read on the soft background. Pick a darker color.' },
  base_on_row: { ko: '선택한 행 위에서 이 색 글자가 잘 안 보입니다. 더 진한 색을 골라 주세요.', en: 'Text in this color is hard to read on a selected row. Pick a darker color.' },
  text_on_row: { ko: '선택한 행의 배경이 진해 글자가 잘 안 보입니다. 파일에서 그 배경색을 더 밝게 바꿔 주세요.', en: 'The selected row color is too dark to read text on. Make it lighter in the file.' },
  label_unreadable: { ko: '옅은 배경과 선택한 행에서 함께 잘 보이는 글자색이 없습니다. 파일에서 두 배경색을 더 밝게 바꿔 주세요.', en: 'No text color is readable on both the soft background and the selected row. Make both lighter in the file.' },
  near_success: status('정상', 'Normal'),
  near_warning: status('주의', 'Warning'),
  near_danger: status('오류', 'Error'),
  near_information: status('안내', 'Info'),
};
