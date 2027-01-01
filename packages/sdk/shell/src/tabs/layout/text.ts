import type { Lang } from '@ap/kernel';

/** Storage and layout strings shared with tab layouts (`tabs/`). */
const KO = {
  browserOnly: '이 브라우저에만 저장',
  sheetPrefix: '시트',
  storageNewer: '더 새 버전에서 저장한 배치 · 이 화면에서는 조회 전용',
  storageCorrupt: '저장된 배치를 읽을 수 없어 새 배치로 시작했습니다. 원래 값은 따로 보관했습니다.',
};

const EN: typeof KO = {
  browserOnly: 'Saved in this browser only',
  sheetPrefix: 'Sheet',
  storageNewer: 'These layouts were saved by a newer version, so this screen does not save them.',
  storageCorrupt: 'The saved layouts could not be read, so a fresh start was used. The original value was kept aside.',
};

const LAYOUT_STORAGE_TEXT = { ko: KO, en: EN } as const;
export type LayoutStorageText = typeof KO;
export const layoutStorageText = (lang: Lang): LayoutStorageText => LAYOUT_STORAGE_TEXT[lang];
