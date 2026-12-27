import type { Text } from '@ap/contracts';

/** Words only the activity stream and its comment composer read. Apart from `COMPONENTS_MESSAGES`, so they load with them and not with every screen (#4900). */
export const ACTIVITY_MESSAGES = {
  activityTitle: { ko: '활동', en: 'Activity' },
  activityFilter: { ko: '활동 필터', en: 'Activity filter' },
  activityLoadOlder: { ko: '이전 활동', en: 'Older activity' },
  activityLoadError: { ko: '활동을 불러오지 못했습니다.', en: 'Could not load activity.' },
  commentFormat: { ko: '댓글 서식', en: 'Comment formatting' },
  commentBold: { ko: '굵게', en: 'Bold' },
  commentItalic: { ko: '기울임', en: 'Italic' },
  commentCode: { ko: '인라인 코드', en: 'Inline code' },
  commentBullets: { ko: '글머리 목록', en: 'Bulleted list' },
  commentLink: { ko: '링크', en: 'Link' },
  commentLinkUrl: { ko: '링크 주소', en: 'Link URL' },
  commentLinkInvalid: { ko: '링크 주소를 확인해 주세요.', en: 'Check the link URL.' },
  commentCount: { ko: '{count} / {limit}', en: '{count} / {limit}' },
  commentBlank: { ko: '댓글 내용을 입력해 주세요.', en: 'Enter a comment.' },
  commentOverLimit: { ko: '댓글은 {limit}자까지 입력할 수 있습니다.', en: 'Use {limit} characters or fewer.' },
  commentDisabled: { ko: '댓글을 등록할 수 없습니다.', en: 'Comments are unavailable.' },
  commentSubmitError: { ko: '댓글을 등록하지 못했습니다. 다시 시도해 주세요.', en: 'Could not send the comment. Try again.' },
  commentSending: { ko: '댓글을 보내는 중입니다.', en: 'Sending a comment.' },
  commentUnconfirmed: { ko: '저장 여부를 확인할 수 없습니다. 같은 요청을 다시 보내 확인해 주세요.', en: 'The save could not be confirmed. Retry the same request.' },
  commentRetrySend: { ko: '같은 요청 다시 보내기', en: 'Retry same request' },
  commentFieldTooLong: { ko: '댓글이 글자 수 제한을 넘었습니다.', en: 'The comment exceeds the character limit.' },
  commentFieldSecret: { ko: '댓글에서 비밀 정보로 보이는 내용을 지워 주세요.', en: 'Remove content that appears to contain a secret.' },
  commentFieldInvalid: { ko: '지원하지 않는 서식 또는 값이 있습니다.', en: 'The comment contains unsupported formatting or values.' },
} satisfies Record<string, Text>;
