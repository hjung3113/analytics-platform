import { useI18n, useMessages, type Text } from '@ap/kernel';
import { Button, Input, cn, copyText, useImeEnterGuard } from '@ap/ui';
import { Pencil, X } from 'lucide-react';
import { useId, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { COMPONENTS_MESSAGES } from '../messages';
import { useInlineEdit, type InlineEditResult, type InlineEditSave } from './useInlineEdit';

export type InlineEditFieldProps = {
  label: Text;
  value: string;
  version?: string | undefined;
  canEdit: boolean;
  onSave: InlineEditSave;
  emptyText?: Text | undefined;
  renderValue?: ((value: string) => ReactNode) | undefined;
  maxLength?: number | undefined;
  validate?: ((value: string) => Text | undefined) | undefined;
  errorText?: ((result: InlineEditResult) => string) | undefined;
  className?: string | undefined;
};

const INTERACTIVE_DESCENDANT = 'a, button, input, select, textarea, summary, [role="button"], [role="link"], [contenteditable="true"], [data-interactive]';
// The editable root adds only the 24 px slot to the plain value's layout: the hover box, the editor and the slot's
// button are positioned around the text instead of padding it, so the value keeps the plain value's x and height.
// 11 px = the shared Input's 1 px border + px-2.5, which puts the editor's text on the read text's x.
const SLOT_CLASS = 'relative w-6 shrink-0 self-stretch';
const SLOT_BUTTON_CLASS = 'absolute top-1/2 left-0 h-6 w-6 -translate-y-1/2';
const BOX_CLASS = 'pointer-events-none absolute top-1/2 right-0 -left-[11px] -z-10 h-8 -translate-y-1/2 rounded-md group-hover/inline-edit:bg-text-primary/8 group-focus-within/inline-edit:bg-text-primary/8';
// The editor spans the box and the slot, so the cancel button sits inside the field. Its right padding (24 px slot - 1 px
// border) keeps the typed text inside the read text's width, which the shared Input's own px-2.5 cannot do here.
// eslint-disable-next-line shadcn/no-restyle -- the editor reserves the cancel slot inside the field (see above)
const EDITOR_CLASS = 'absolute top-1/2 -right-6 -left-[11px] w-auto min-w-0 -translate-y-1/2 pr-5.75';

export function InlineEditField(props: InlineEditFieldProps) {
  const { label, value, version, canEdit, emptyText, renderValue, maxLength, errorText, className } = props;
  const { tx } = useI18n();
  const m = useMessages(COMPONENTS_MESSAGES);
  const { edit, displayValue, rootRef, inputRef, pencilRef, open, change, compare, settle } = useInlineEdit(props);
  const ime = useImeEnterGuard();
  const feedbackId = useId();
  const [copy, setCopy] = useState<{ edit: typeof edit; ok: boolean } | null>(null);

  const labelText = tx(label);
  const placeholder = emptyText ? tx(emptyText) : m('inlineEditEmpty');
  const readValue = edit?.entry.original ?? displayValue;
  let reader: ReactNode = readValue;
  if (readValue === '') reader = placeholder;
  else if (renderValue) reader = renderValue(readValue);
  const valueClass = cn('break-keep wrap-anywhere', readValue === '' && 'text-text-muted');
  if (!canEdit) return <span className={cn(valueClass, className)}>{reader}</span>;

  const locked = edit !== null && edit.status !== 'editing';
  const busy = edit?.status === 'waiting' || edit?.status === 'saving';
  const conflict = edit?.status === 'conflict' ? edit : null;
  const unconfirmed = edit?.status === 'unconfirmed' ? edit : null;
  const feedback = edit?.status === 'editing' ? edit.feedback : undefined;
  const latestReady = conflict !== null && conflict.version !== null && version === conflict.version;
  let error: string | undefined;
  if (feedback?.kind === 'validation') error = tx(feedback.text).trim() || m('inlineEditError');
  if (feedback?.kind === 'response') {
    error = errorText?.(feedback.result).trim() || feedback.result.message?.trim() || m('inlineEditError');
  }
  if (conflict) error = m('inlineEditConflict');
  if (unconfirmed) error = m('inlineEditUnconfirmed');
  const hasFeedback = busy || !!error || unconfirmed !== null || conflict !== null;
  const progress = edit?.status === 'waiting' ? m('inlineEditWaiting') : m('inlineEditSaving');

  function onReadClick(event: MouseEvent<HTMLDivElement>) {
    const target = event.target;
    if (event.defaultPrevented || !(target instanceof Element) || !event.currentTarget.contains(target)) return;
    if (target.closest(INTERACTIVE_DESCENDANT) || window.getSelection()?.isCollapsed === false) return;
    open();
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented) return;
    if (!edit) {
      if (event.key === 'F2' || (event.key === 'Enter' && event.target !== pencilRef.current)) {
        event.preventDefault();
        open();
      }
      return;
    }
    if (event.key === 'Escape') {
      // The field owns Escape while its editor has focus, even when composition or a write prevents closing it.
      event.stopPropagation();
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      settle({ type: 'cancel' });
    }
  }

  return (
    <div ref={rootRef} className={cn('inline-flex min-w-12 max-w-full flex-col items-stretch align-middle break-keep', className)} data-inline-edit onKeyDown={onKeyDown}>
      <div className={cn('group/inline-edit relative isolate flex min-w-0 items-center', hasFeedback && 'mb-2')}>
        {!edit && <span aria-hidden className={BOX_CLASS} />}
        <div className="relative min-w-0 flex-1">
          {/* The pencil supplies the keyboard control. Clicking the value is a pointer shortcut. */}
          <div className={cn('min-w-0 text-sm break-keep', valueClass, edit && 'invisible')} inert={edit !== null} onClick={edit ? undefined : onReadClick}>
            {reader}
          </div>
          {edit && (
            <Input
              ref={inputRef}
              className={EDITOR_CLASS}
              type="text"
              inputSize="toolbar"
              aria-label={labelText}
              aria-busy={busy || undefined}
              aria-invalid={!!feedback || undefined}
              aria-describedby={error ? feedbackId : undefined}
              maxLength={maxLength}
              readOnly={locked}
              value={edit.text}
              onChange={event => change(event.currentTarget.value)}
              onCompositionStart={ime.onCompositionStart}
              onCompositionEnd={ime.onCompositionEnd}
              onKeyDown={event => {
                if (event.defaultPrevented) return;
                if (ime.isComposingEnter(event)) {
                  event.stopPropagation();
                  return;
                }
                if (event.key === 'Enter') {
                  event.preventDefault();
                  settle({ type: 'commit', via: 'enter' });
                }
              }}
              onBlur={event => {
                if (event.relatedTarget instanceof Node && rootRef.current?.contains(event.relatedTarget)) return;
                settle({ type: 'commit', via: 'blur' });
              }}
            />
          )}
        </div>
        {edit?.status === 'editing' && (
          <span className={SLOT_CLASS}>
            <Button type="button" size="icon-xs" variant="ghost" className={SLOT_BUTTON_CLASS}
              aria-label={m('inlineEditCancel', { label: labelText })} onClick={() => settle({ type: 'cancel' })}>
              <X className="size-4" aria-hidden />
            </Button>
          </span>
        )}
        {locked && <span className={SLOT_CLASS} aria-hidden />}
        {!edit && (
          <span className={cn(SLOT_CLASS, 'opacity-0 group-hover/inline-edit:opacity-100 group-focus-within/inline-edit:opacity-100')}>
            <Button ref={pencilRef} type="button" size="icon-xs" variant="ghost" className={SLOT_BUTTON_CLASS}
              aria-label={m('inlineEditOpen', { label: labelText })} onClick={open}>
              <Pencil className="size-4" aria-hidden />
            </Button>
          </span>
        )}
      </div>
      {busy && <span role="status" className="text-xs text-text-muted">{progress}</span>}
      {error && <span id={feedbackId} role="alert" className="text-xs text-text-danger-label">{error}</span>}
      {unconfirmed && (
        <Button type="button" variant="secondary" size="toolbar" className="self-start"
          disabled={!unconfirmed.replay} disabledReason={unconfirmed.replay ? undefined : m('inlineEditNoReplay')}
          onClick={() => settle({ type: 'retry' })}>
          {m('inlineEditRetry')}
        </Button>
      )}
      {conflict && <>
        <div className="flex flex-wrap items-start gap-1">
          <Button type="button" variant="secondary" size="toolbar" aria-expanded={conflict.compare} onClick={compare}>
            {m('inlineEditLatest')}
          </Button>
          <Button type="button" variant="secondary" size="toolbar"
            onClick={() => { void copyText(conflict.text).then(ok => setCopy({ edit: conflict, ok })); }}>
            {m('inlineEditCopy')}
          </Button>
          <Button type="button" variant="secondary" size="toolbar" disabled={!latestReady}
            disabledReason={latestReady ? undefined : m(conflict.version === null ? 'inlineEditRefresh' : 'inlineEditLatestWaiting')}
            onClick={() => settle({ type: 'overwrite' })}>
            {m('inlineEditOverwrite')}
          </Button>
        </div>
        {copy?.edit === conflict && <span role="status" className="text-xs">{m(copy.ok ? 'inlineEditCopied' : 'inlineEditCopyFailed')}</span>}
        {conflict.compare && latestReady && (
          <dl className="grid grid-cols-2 gap-2 rounded-md border border-border-subtle p-2 text-sm">
            <div className="min-w-0"><dt className="text-text-muted">{m('inlineEditLatestLabel')}</dt><dd className="user-text">{value || placeholder}</dd></div>
            <div className="min-w-0"><dt className="text-text-muted">{m('inlineEditMine')}</dt><dd className="user-text">{conflict.text}</dd></div>
          </dl>
        )}
      </>}
    </div>
  );
}
