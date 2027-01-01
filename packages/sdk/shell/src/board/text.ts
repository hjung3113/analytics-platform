import type { Lang } from '@ap/kernel';

/** Storage and layout strings shared with tab layouts (`tabs/`). */
const KO = {
  browserOnly: '이 브라우저에만 저장',
  sheetPrefix: '시트',
  storageNewer: '더 새 버전에서 저장한 보드 · 이 화면에서는 조회 전용',
  storageCorrupt: '저장된 보드를 읽을 수 없어 새 보드로 시작했습니다. 원래 값은 따로 보관했습니다.',
};

const EN: typeof KO = {
  browserOnly: 'Saved in this browser only',
  sheetPrefix: 'Sheet',
  storageNewer: 'This board was saved by a newer version, so this screen does not save it.',
  storageCorrupt: 'The saved board could not be read, so a new board was started. The original value was kept aside.',
};

const BOARD_TEXT = { ko: KO, en: EN } as const;
export type BoardText = typeof KO;
export const boardText = (lang: Lang): BoardText => BOARD_TEXT[lang];
