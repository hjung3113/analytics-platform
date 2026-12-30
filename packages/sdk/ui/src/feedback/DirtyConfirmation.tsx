import * as React from 'react';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogAction,
  AlertDialogCancel,
} from '../components/shadcn/alert-dialog.js';
import { buttonVariants } from '../components/Button.js';

export interface DirtyConfirmationProps {
  /** Ref to the dialog content. */
  ref?: React.Ref<HTMLDivElement>;
  open: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  title?: string;
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Keep the confirm action focusable while refusing activation. */
  confirmBlock?: { summary: string; reasons: string };
}

const DEFAULT_TITLE = '변경사항이 저장되지 않았습니다';
const DEFAULT_MESSAGE = '이동하면 작성 중인 내용이 사라집니다.';
const DEFAULT_CONFIRM = '이동';
const DEFAULT_CANCEL = '계속 작성';

export function DirtyConfirmation({
  ref,
  open,
  onConfirm,
  onCancel,
  title = DEFAULT_TITLE,
  message = DEFAULT_MESSAGE,
  confirmLabel = DEFAULT_CONFIRM,
  cancelLabel = DEFAULT_CANCEL,
  confirmBlock,
}: DirtyConfirmationProps) {
  const blockId = React.useId();
  // Buttons close the dialog through Radix since #1324; onOpenChange must not re-run the
  // callback the button already ran, so only other closes (Escape) fall through to onCancel.
  const buttonHandled = React.useRef(false);
  // Radix runs its close in the same click dispatch; if a caller's preventDefault skips it, the
  // flag must not outlive the click and swallow a later Escape.
  const markButtonHandled = () => {
    buttonHandled.current = true;
    queueMicrotask(() => { buttonHandled.current = false; });
  };
  return (
    <AlertDialog open={open} onOpenChange={(isOpen) => { if (!isOpen) { if (buttonHandled.current) buttonHandled.current = false; else onCancel(); } }}>
      <AlertDialogContent ref={ref}>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{message}</AlertDialogDescription>
        </AlertDialogHeader>
        {confirmBlock && <p className="break-words text-xs text-text-secondary" title={confirmBlock.reasons}>
          <span aria-hidden="true">{confirmBlock.summary}</span>
          <span className="sr-only" id={blockId}>{confirmBlock.reasons}</span>
        </p>}
        <AlertDialogFooter>
          <AlertDialogCancel
            className={buttonVariants({ variant: 'secondary' })}
            onClick={() => { markButtonHandled(); onCancel(); }}
          >
            {cancelLabel}
          </AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            aria-disabled={confirmBlock ? true : undefined}
            aria-describedby={confirmBlock ? blockId : undefined}
            className={confirmBlock ? 'aria-disabled:opacity-50' : undefined}
            onClick={event => {
              if (confirmBlock) { event.preventDefault(); return; }
              markButtonHandled(); onConfirm();
            }}
          >
            {confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

DirtyConfirmation.displayName = 'DirtyConfirmation';
