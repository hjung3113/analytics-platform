/**
 * @ap/menu-notice-voc — noticeVoc group manifests (docs/06 §5, §9).
 * Menus declare, the kernel's createRegistry validates and the shell consumes. 내 VOC and 설문 (screens of `@ap/menu-my-activity`) join this global 소통 group; `notices` has the list + reading screen (#1290); `faq` has a plain placeholder screen (the content is not written yet).
 */
import { HelpCircle, Megaphone } from 'lucide-react';
import { screenModule, type MenuEntry } from '@ap/kernel';
import { NO_FEATURES, contextCapabilities, groupId } from '@ap/contracts';

const GROUP = groupId('noticeVoc');

export const manifests: MenuEntry[] = [
  {
    id: 'notices', primary: true, group: GROUP, label: { ko: '공지', en: 'Notices' }, keywords: { ko: ['공지사항', '게시판'], en: ['announcements'] },
    description: { ko: '진행 중 공지 · 종료된 공지', en: 'Active notices · Ended notices' },
    path: '/notices', icon: Megaphone, permission: 'notice:view', requiresScope: false, pageType: 'management', context: contextCapabilities(), features: NO_FEATURES, pageKeys: ['focus'],
    component: screenModule(() => import('./pages/Notices')),
  },
  {
    id: 'faq', group: GROUP, label: { ko: 'FAQ', en: 'FAQ' },
    description: { ko: '자주 묻는 질문', en: 'Frequently asked questions' },
    path: '/faq', icon: HelpCircle, permission: 'notice:view', requiresScope: false, pageType: 'management', context: contextCapabilities(), features: NO_FEATURES, pageKeys: [],
    component: screenModule(() => import('./pages/Faq')),
  },
];
