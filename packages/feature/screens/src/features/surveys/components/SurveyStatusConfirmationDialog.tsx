import type { ApiError } from '../../../lib/api/types';
import { hasValidationField } from '../../../lib/api/validationFields';
import { RereadFailedNotice, type RereadFailure } from '../../../components/RereadFailedNotice';
import { Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@ap/ui';
import { useRef } from 'react';

function messageFor(error: ApiError | null, target: 'open' | 'close') {
  // #561: a network TypeError or non-JSON body is not an ApiError and has no envelope.
  if (target === 'open' && hasValidationField(error, 'questions', 'required'))
    return '설문 시작 전에 질문을 하나 이상 추가해야 합니다.';
  if (hasValidationField(error, 'status', 'invalid_transition'))
    return target === 'open'
      ? '이 설문은 더 이상 시작할 수 없는 상태입니다.'
      : '이 설문은 더 이상 종료할 수 없는 상태입니다.';
  return '상태 변경에 실패했습니다. 다시 시도하세요.';
}

export function SurveyStatusConfirmationDialog({
  open,
  target,
  isPending,
  confirmDisabled = false,
  error,
  saveError,
  rereadFailure,
  onClose,
  onConfirm,
}: {
  open: boolean;
  target: 'open' | 'close';
  isPending: boolean;
  confirmDisabled?: boolean;
  error: ApiError | null;
  saveError?: string;
  rereadFailure?: RereadFailure;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const contentRef = useRef<HTMLDivElement>(null);
  const launch = target === 'open';
  const errorMessage = saveError ?? (error ? messageFor(error, target) : null);
  return (
    <Dialog open={open} onOpenChange={(isOpen) => !isOpen && !isPending && onClose()}>
      <DialogContent ref={contentRef} tabIndex={-1} data-testid={`survey-${target}-confirmation`}>
        <DialogHeader>
          <DialogTitle>{launch ? '설문 시작' : '설문 종료'}</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-text-muted">
          {launch
            ? '설문을 시작하면 워크스페이스의 모든 구성원에게 공개되어 응답 수집이 시작됩니다.'
            : '설문 종료 후에는 응답을 받을 수 없으며 다시 열 수 없습니다.'}
        </p>
        {rereadFailure && (
          <RereadFailedNotice failure={rereadFailure} detailRef={contentRef} framed />
        )}
        {errorMessage && (
          <p className="text-sm text-text-danger" role="alert">
            {errorMessage}
          </p>
        )}
        <DialogFooter spacing="compact">
          <Button
            type="button"
            variant="secondary"
            onClick={onClose}
            disabled={isPending}
            data-testid="survey-status-cancel"
          >
            취소
          </Button>
          <Button
            type="button"
            onClick={onConfirm}
            disabled={isPending || confirmDisabled}
            data-testid="survey-status-confirm"
          >
            {launch ? '설문 시작' : '설문 종료'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
