import type { ThemeColorToken } from '../../theme/tokens.generated';

export const uiShellStates = {
  'page-list-workbench-shells': {
    label: 'PageShell · ListShell · WorkbenchShell',
    expected: '머리와 툴바는 50px이다. PageShell의 본문과 ListShell의 목록만 스크롤된다. ListShell 탭은 목록 위에 남고 WorkbenchShell은 툴바 아래를 작업면에 내준다.',
    interaction: '페이지 본문과 목록을 스크롤한다. 작업면은 주어진 높이를 채운다.',
    tokens: ['surface-band', 'surface-canvas', 'surface-list'] satisfies ThemeColorToken[],
  },
};
