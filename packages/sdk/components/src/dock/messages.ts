import type { Text } from '@ap/contracts';

/** Words only the dock reads. Apart from `COMPONENTS_MESSAGES`, so they load with the dock and not with every screen (#4900). */
export const DOCK_MESSAGES = {
  dockMoreTabs: { ko: '탭 더 보기', en: 'More tabs' },
  dockMoveLanding: { ko: '{title} · {direction}', en: '{title} · {direction}' },
  dockMoveLeft: { ko: '왼쪽', en: 'Left' },
  dockMoveRight: { ko: '오른쪽', en: 'Right' },
  dockMoveTop: { ko: '위', en: 'Above' },
  dockMoveBottom: { ko: '아래', en: 'Below' },
  dockMoveCenter: { ko: '탭으로 합치기', en: 'Join tabs' },
} satisfies Record<string, Text>;
