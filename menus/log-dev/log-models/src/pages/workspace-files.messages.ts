import { projectText } from '@ap/feature-screens/operator-screens/log-lifecycle';

export const workspaceFilesText = {
  materials: projectText.materials,
  noMaterials: { ko: '올린 자료가 없습니다.', en: 'No materials uploaded.' },
  materialDrop: { ko: '자료 파일 끌어 놓기', en: 'Drop material files' },
  materialHint: { ko: '문서·표·그림·PDF · 파일당 32 MB', en: 'Documents, tables, images, PDF · 32 MB per file' },
  logs: { ko: '차수 로그 파일', en: 'Round log files' },
  logDrop: { ko: '받은 로그 또는 폴더 끌어 놓기', en: 'Drop received logs or folders' },
  nextRound: { ko: '열린 차수를 닫은 뒤 다음 차수의 로그를 올릴 수 있습니다.', en: 'Close the open Round to upload logs for the next Round.' },
  openRoundBlocksUpload: { ko: '이미 열린 차수가 있어 새 차수를 열 수 없습니다.', en: 'A Round is already open, so a new Round cannot open.' },
  roundChanged: { ko: '그사이 차수가 바뀌었습니다.', en: 'The Round changed in the meantime.' },
  chooseRoundAgain: { ko: '로그를 올릴 차수를 다시 선택하세요.', en: 'Choose the destination Round again.' },
  chooseRound: (n: string) => ({ ko: `${n}차 선택`, en: `Select Round ${n}` }),
  chooseNextRound: { ko: '다음 차수 선택', en: 'Select the next Round' },
  projectClosed: { ko: '완료되거나 취소된 개발 건입니다.', en: 'This project is completed or cancelled.' },
  noPermission: { ko: '파일을 올릴 권한이 없습니다.', en: 'You do not have permission to upload files.' },
  file: { ko: '파일', en: 'File' },
  hash: { ko: '해시', en: 'Hash' },
  lines: { ko: '줄 수', en: 'Line count' },
  result: { ko: '자동 검증', en: 'Automated validation' },
  evidence: { ko: '실패 근거', en: 'Failure evidence' },
  line: (n: string) => ({ ko: `${n}줄`, en: `Line ${n}` }),
  clipped: { ko: '일부 열이나 셀이 잘렸습니다.', en: 'Some columns or cells were truncated.' },
  replaced: { ko: '읽을 수 없는 문자가 바뀌었습니다.', en: 'Unreadable characters were replaced.' },
  clearBatch: { ko: '다시 선택', en: 'Select again' },
  batchBusy: { ko: '파일 묶음 확인 중', en: 'Checking the file batch' },
  batchFailed: { ko: '파일 묶음을 저장했는지 확인할 수 없습니다.', en: 'Could not confirm that the file batch was saved.' },
  inspectionFailed: { ko: '저장된 파일을 검사하지 못했습니다. 계속하여 다시 검사할 수 있습니다.', en: 'Could not inspect the stored files. Continue to inspect them again.' },
  openFailed: { ko: '차수를 열었는지 확인하지 못했습니다. 저장된 파일을 사용해 계속할 수 있습니다.', en: 'Could not confirm that the Round opened. Continue with the stored files.' },
  clearLogBatch: { ko: '선택한 파일 모두 지우기', en: 'Clear selected files' },
  roundAfterUpload: (n: string) => ({ ko: `파일 검사를 통과하면 ${n}차를 열 수 있습니다.`, en: `Round ${n} can open if the files pass inspection.` }),
  roundAfterUploadUnnumbered: { ko: '파일 검사를 통과하면 다음 차수를 열 수 있습니다.', en: 'The next Round can open if the files pass inspection.' },
  batchOverLimit: { ko: '차수 로그 한도 초과', en: 'Round log budget exceeded' },
  archiveRefused: { ko: '압축 파일 거절', en: 'Archive refused' },
  opened: { ko: '차수를 열었습니다.', en: 'Round opened.' },
  deleteFile: (name: string) => ({ ko: `${name} 삭제`, en: `Delete ${name}` }),
  reason: { ko: '사유', en: 'Reason' },
  remove: { ko: '삭제', en: 'Delete' },
  materialDelete: { ko: '삭제 사유를 입력하세요.', en: 'Enter the reason for deleting the file.' },
  materialStored: { ko: '파일은 저장되었습니다.', en: 'Uploaded files were stored.' },
  materialAttachSkippedPermission: { ko: '권한이 없어 개발 건 자료 연결을 건너뛰었습니다.', en: 'Skipped attaching files to the project because you do not have permission.' },
  materialAttachSkippedAccess: { ko: '개발 건에 접근할 수 없어 자료 연결을 건너뛰었습니다.', en: 'Skipped attaching files to the project because the project is no longer accessible.' },
} as const;

export type AttachmentKind = 'documents' | 'logs';

const sharedRefusals = {
  not_found: { ko: '올린 파일을 사용할 수 없습니다. 다시 올려 주세요.', en: 'The upload is unavailable. Upload the file again.' },
  forbidden: { ko: '이 파일을 사용할 권한이 없습니다.', en: 'You do not have permission to use this file.' },
  not_unlinked: { ko: '이미 연결된 파일입니다.', en: 'The file is already linked.' },
} as const;
const logRefusals = {
  wrong_profile: { ko: '받은 로그로 올린 압축 파일을 선택해 주세요.', en: 'Select an archive uploaded as received logs.' },
  too_large: { ko: '압축 파일 크기 한도를 넘었습니다.', en: 'The archive exceeds the file size limit.' },
  log_total_too_large: workspaceFilesText.batchOverLimit,
} as const;
const invalidDocument = { ko: '파일을 연결할 수 없습니다. 이미 연결됐거나 올린 파일을 사용할 수 없습니다.', en: 'The file is already linked or the upload is unavailable.' };

export function fileRefusalText(kind: AttachmentKind, code: string | undefined) {
  if (code && Object.hasOwn(sharedRefusals, code)) return sharedRefusals[code as keyof typeof sharedRefusals];
  if (kind === 'documents') return invalidDocument;
  if (code && Object.hasOwn(logRefusals, code)) return logRefusals[code as keyof typeof logRefusals];
  return workspaceFilesText.archiveRefused;
}

export const workspaceSendText = {
  recipient: { ko: '받는 사람', en: 'Recipient' },
  unavailable: { ko: '결과를 보낼 수 없습니다.', en: 'Could not send results.' },
  recipientError: {
    required: { ko: '받는 사람을 입력하세요.', en: 'Enter a recipient.' },
    too_long: { ko: '받는 사람은 200자까지 입력할 수 있습니다.', en: 'Use at most 200 characters.' },
    malformed: { ko: '받는 사람을 한 줄로 입력하세요.', en: 'Enter the recipient on one line.' },
    secret_detected: { ko: '받는 사람에서 민감한 정보를 지워 주세요.', en: 'Remove sensitive information from the recipient.' },
  },
};
