import type { Lang } from '@ap/kernel';

/** Words of the tab strip and its list. They travel with the strip, not with the start-up chunk. */
const KO = {
  tabs: '열린 탭',
  add: '새 탭',
  close: '탭 닫기',
  duplicate: '복제',
  moveLeft: '왼쪽으로 옮기기',
  moveRight: '오른쪽으로 옮기기',
  menuOf: (name: string) => `${name} 탭 메뉴`,
  list: (count: number) => `탭 목록, ${count}개`,
  find: '탭 찾기',
  open: '열린 탭',
  recent: '최근 닫은 탭',
  noMatch: '맞는 탭이 없습니다',
  closed: (name: string) => `${name} 탭을 닫았습니다`,
  undo: '실행 취소',
  full: (max: number) => `탭은 ${max}개까지 열 수 있습니다. 쓰지 않는 탭을 닫은 뒤 다시 여세요.`,
  unknown: '없어진 화면',
};
const EN: typeof KO = {
  tabs: 'Open tabs',
  add: 'New tab',
  close: 'Close tab',
  duplicate: 'Duplicate',
  moveLeft: 'Move left',
  moveRight: 'Move right',
  menuOf: name => `Tab menu: ${name}`,
  list: count => `Tab list, ${count}`,
  find: 'Find a tab',
  open: 'Open tabs',
  recent: 'Recently closed',
  noMatch: 'No matching tab',
  closed: name => `Closed tab ${name}`,
  undo: 'Undo',
  full: max => `You can open up to ${max} tabs. Close one you do not need, then try again.`,
  unknown: 'Removed screen',
};
export type TabsText = typeof KO;
const TABS_TEXT: Record<Lang, TabsText> = { ko: KO, en: EN };
export const tabsText = (lang: Lang): TabsText => TABS_TEXT[lang];
