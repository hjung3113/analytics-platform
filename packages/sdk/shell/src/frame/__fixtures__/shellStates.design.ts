import type { ThemeColorToken } from '@ap/ui/theme';

export const appShellStates = {
  'app-shell-sidebar': {
    label: 'AppShell 사이드바',
    expected: '펼친 240px 사이드바는 본문을 밀어낸다. 접으면 레일만 남고 같은 본문이 넓어진다.',
    interaction: '사이드바의 접기 버튼에서 Enter를 누른다. 초점을 받은 레일의 현재 섹션 버튼에서 Enter를 누르면 다시 펼쳐진다.',
    tokens: ['surface-sidebar', 'focus-ring'] satisfies ThemeColorToken[],
  },
};
