import { useHostLang } from '../host/host-seam';

const HOME_TODO_COPY = {
  ko: {
    title: '내 할 일',
    reviewPermissionRequests: '검토할 권한 요청',
    reviewPermissionRequestsLoadError: '검토할 권한 요청을 불러오지 못했습니다.',
    triageVocs: '분류할 VOC',
    surveys: '응답할 설문',
    vocs: '내 VOC',
    permissionRequests: '권한 요청',
    viewAll: (title: string) => `${title} 모두 보기`,
    loading: '내 할 일 불러오는 중',
    loadError: '불러오지 못했습니다',
    refused: '일부 할 일 목록을 볼 권한이 없습니다.',
    retry: '다시 시도',
  },
  en: {
    title: 'My tasks',
    reviewPermissionRequests: 'Permission requests to review',
    reviewPermissionRequestsLoadError: 'Could not load permission requests for review.',
    triageVocs: 'VOC to triage',
    surveys: 'Surveys to answer',
    vocs: 'My VOC',
    permissionRequests: 'Permission requests',
    viewAll: (title: string) => `View all: ${title}`,
    loading: 'Loading your tasks',
    loadError: 'Could not load tasks.',
    refused: 'You don’t have access to some task lists.',
    retry: 'Retry',
  },
} as const;

export function useHomeTodoCopy() {
  return HOME_TODO_COPY[useHostLang()];
}
