import type { Text } from '@ap/contracts';

/** The words the shell needs before the window is loaded, or when it cannot be. All others are in `text.ts`, in the window's own file. */
export const WINDOW_TITLE: Text = { ko: '개인 설정', en: 'Personal settings' };
export const WINDOW_BACK: Text = { ko: '돌아가기', en: 'Back' };
export const WINDOW_FAILED: Text = { ko: '설정을 불러오지 못했습니다', en: 'Could not load the settings' };
export const WINDOW_FAILED_BODY: Text = {
  ko: '다시 불러오려면 페이지를 새로고침해야 합니다. 새로고침하면 보던 화면에서 저장하지 않은 작업은 사라집니다.',
  en: 'Loading them again reloads the page, and unsaved work on the screen behind is lost.',
};
export const WINDOW_RELOAD: Text = { ko: '페이지 새로고침', en: 'Reload page' };
