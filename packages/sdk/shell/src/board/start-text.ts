import type { Lang } from '@ap/kernel';

/** The board strings the start of the app draws: the rail entry, the restore chip and the first step of «분석 보드에 열기…». `text.ts` adds the rest, in the board's lazy chunk. */
export const START_KO = {
  cancel: '취소',
  close: '닫기',
  openInBoard: '분석 보드에 열기…',
  openInBoardTitle: '분석 보드에 열기',
  openInBoardBody: '이 화면을 지금 조건 그대로 보드의 칸으로 엽니다. 확인하기 전에는 아무것도 바뀌지 않습니다.',
  reload: '새로고침',
  chipLabel: (sheet: string | null) => (sheet ? `분석 보드 · ${sheet}` : '분석 보드'),
  chipHint: '눌러 보드를 원래 자리로 복원합니다',
  railClosed: '분석 보드',
  railOpen: '분석 보드(열림)',
  railMinimized: '분석 보드(최소화됨, 눌러 복원)',
  railFloating: '분석 보드(창으로 열림, 눌러 앞으로)',
  announceRestored: '분석 보드를 복원했습니다',
};

export type Strings<T> = { [K in keyof T]: T[K] extends (...args: infer A) => string ? (...args: A) => string : T[K] extends object ? Strings<T[K]> : string };

export const START_EN: Strings<typeof START_KO> = {
  cancel: 'Cancel',
  close: 'Close',
  openInBoard: 'Open in the analysis board…',
  openInBoardTitle: 'Open in the analysis board',
  openInBoardBody: 'Opens this screen with its current conditions as a board pane. Nothing changes until you confirm.',
  reload: 'Reload',
  chipLabel: (sheet: string | null) => (sheet ? `Analysis board · ${sheet}` : 'Analysis board'),
  chipHint: 'Press to restore the board where you left it',
  railClosed: 'Analysis board',
  railOpen: 'Analysis board (open)',
  railMinimized: 'Analysis board (minimized, press to restore)',
  railFloating: 'Analysis board (open as a window, press to bring forward)',
  announceRestored: 'Analysis board restored',
};

const START_TEXT: Record<Lang, Strings<typeof START_KO>> = { ko: START_KO, en: START_EN };
export const boardStartText = (lang: Lang): Strings<typeof START_KO> => START_TEXT[lang];
