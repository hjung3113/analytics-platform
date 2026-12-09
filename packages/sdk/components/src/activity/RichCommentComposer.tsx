import { useMessages } from '@ap/kernel';
import { Button, RichEditor, richContentPlainText, useImeEnterGuard, useMovableHost, type TipTapDoc, type TipTapEditor } from '@ap/ui';
import { Bold, Code, Italic, Link, List, Loader2 } from 'lucide-react';
import { useCallback, useEffect, useId, useReducer, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { COMPONENTS_MESSAGES } from '../messages';

export interface RichCommentComposerProps {
  surface: 'comment';
  label: string;
  placeholder?: string;
  /** Maximum number of Unicode code points in richContentPlainText(doc), including line breaks. */
  limit: number;
  submitLabel: string;
  onSubmit: (doc: TipTapDoc) => Promise<'ok' | { error: string }>;
  /** Draft to restore on a fresh mount. */
  initialDraft?: TipTapDoc | null;
  /** Receives edits and receives null when a send succeeds. */
  onDraftChange?: (doc: TipTapDoc | null) => void;
  disabled?: boolean;
  disabledReason?: string;
  /** Field validation that blocks new sends while leaving the draft and its controls editable. */
  submitBlockedReason?: string | undefined;
  toolbar?: ReactNode;
  references?: ReactNode;
  /** A send answer the caller announces itself (a replay's refusal), shown as a status line under the editor. */
  sendStatus?: string | undefined;
  /**
   * An earlier send got no answer: the caller keeps the draft locked (`disabled`) and the composer offers the same
   * request again. `retrying` marks this replay in flight; `waiting` disables it while another send is in flight.
   * `useCommentSends` provides this.
   */
  unconfirmed?: { retrying: boolean; waiting?: boolean; onRetry: () => void } | undefined;
}

const EDITOR_MIN_HEIGHT = 80;
const MARK_ACTIONS = [
  { mark: 'bold', label: 'commentBold', Icon: Bold },
  { mark: 'italic', label: 'commentItalic', Icon: Italic },
  { mark: 'code', label: 'commentCode', Icon: Code },
] as const;

function CommentToolbar({ editor, disabled, editorRegion, children }: {
  editor: TipTapEditor | null;
  disabled: boolean;
  editorRegion: RefObject<HTMLDivElement | null>;
  children?: ReactNode;
}) {
  const m = useMessages(COMPONENTS_MESSAGES);
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  const [invalidLink, setInvalidLink] = useState(false);
  useEffect(() => {
    if (!editor) return;
    // The region holds focus during a reset. Respect any move the user makes before the new editor is ready.
    if (editorRegion.current?.matches(':focus')) editor.view.dom.focus({ preventScroll: true });
    // Selection-only transactions update pressed states without changing the draft.
    editor.on('transaction', refresh);
    return () => { editor.off('transaction', refresh); };
  }, [editor, editorRegion]);

  function editLink() {
    if (!editor) return;
    const previous = editor.getAttributes('link').href;
    const url = window.prompt(m('commentLinkUrl'), typeof previous === 'string' ? previous : '');
    if (url === null) return;
    const href = url.trim();
    const chain = editor.chain().focus().extendMarkRange('link');
    const applied = href === '' ? chain.unsetLink().run() : chain.setLink({ href }).run();
    setInvalidLink(!applied);
  }

  function tool(label: string, active: boolean, icon: ReactNode, run: () => void) {
    return <Button key={label} type="button" size="icon-xs" variant={active ? 'toggle' : 'ghost'}
      aria-label={label} title={label} aria-pressed={active} disabled={disabled}
      onMouseDown={event => { event.preventDefault(); }} onClick={run}>{icon}</Button>;
  }

  if (!editor) return null;
  return <>
    <div role="group" aria-label={m('commentFormat')} className="flex flex-wrap items-center gap-0.5 border-b border-border-subtle px-2 py-1">
      {MARK_ACTIONS.map(({ mark, label, Icon }) => editor.schema.marks[mark] && tool(
        m(label), editor.isActive(mark), <Icon className="size-4" aria-hidden />,
        () => { editor.chain().focus().toggleMark(mark).run(); },
      ))}
      {editor.schema.nodes.bulletList && tool(m('commentBullets'), editor.isActive('bulletList'),
        <List className="size-4" aria-hidden />, () => { editor.chain().focus().toggleBulletList().run(); })}
      {editor.schema.marks.link && tool(m('commentLink'), editor.isActive('link'),
        <Link className="size-4" aria-hidden />, editLink)}
      {children}
    </div>
    {invalidLink && <p role="alert" className="t-caption px-2 pt-1 text-text-danger-label">{m('commentLinkInvalid')}</p>}
  </>;
}

const FIELD_ERROR_MESSAGES: Record<string, keyof typeof COMPONENTS_MESSAGES> = {
  required: 'commentBlank', too_long: 'commentFieldTooLong', secret_detected: 'commentFieldSecret',
};

/**
 * Wording for a server field code on a `comment` surface body (`required`, `too_long`, `secret_detected`; any other code
 * is unsupported formatting). Callers pass the result to `onSubmit`'s `{ error }` or show it beside the composer.
 */
export function useCommentFieldErrorText(): (code: string) => string {
  const m = useMessages(COMPONENTS_MESSAGES);
  // Own keys only: an inherited name such as `constructor` is an unknown code too.
  return useCallback((code: string) => m((Object.hasOwn(FIELD_ERROR_MESSAGES, code) ? FIELD_ERROR_MESSAGES[code] : undefined) ?? 'commentFieldInvalid'), [m]);
}

type Submission =
  | { status: 'idle' }
  | { status: 'submitting' }
  | { status: 'error'; message?: string };

/** Controlled rich editor with a local draft. Remount by key when the comment target changes. */
export function RichCommentComposer({
  surface, label, placeholder, limit, submitLabel, onSubmit, initialDraft = null, onDraftChange,
  disabled = false, disabledReason, submitBlockedReason, toolbar, references, sendStatus, unconfirmed,
}: RichCommentComposerProps) {
  const m = useMessages(COMPONENTS_MESSAGES);
  const [draft, setDraft] = useState(initialDraft);
  const [draftVersion, nextDraftVersion] = useReducer((version: number) => version + 1, 0);
  const [submission, setSubmission] = useState<Submission>({ status: 'idle' });
  // When an unconfirmed send gets its definite answer, the first send's error (its unknown answer) is stale: drop it in
  // the same render the answer arrives in, so it is never painted beside the answer.
  const isUnconfirmed = Boolean(unconfirmed);
  const [shownUnconfirmed, setShownUnconfirmed] = useState(isUnconfirmed);
  if (shownUnconfirmed !== isUnconfirmed) {
    setShownUnconfirmed(isUnconfirmed);
    if (!isUnconfirmed && submission.status === 'error') setSubmission({ status: 'idle' });
  }
  const root = useRef<HTMLDivElement>(null);
  const editorRegion = useRef<HTMLDivElement>(null);
  const inFlight = useRef(false);
  const compositionActive = useRef(false);
  const ime = useImeEnterGuard();
  // The keyed editor replaces the toolbar row. The caller's controls keep their own portal host.
  const { host: toolbarHost, adopt: adoptToolbar } = useMovableHost({ enabled: Boolean(toolbar), className: 'contents' });
  const [adoptedToolbarHost, setAdoptedToolbarHost] = useState<HTMLElement | null>(null);
  const attachToolbar = useCallback((row: HTMLDivElement | null) => {
    if (!row || !toolbarHost) return;
    const release = adoptToolbar(row);
    // The controls mount after adoption so layout effects and autofocus run in the document.
    setAdoptedToolbarHost(toolbarHost);
    return release;
  }, [adoptToolbar, toolbarHost]);
  const reasonId = useId();
  const unconfirmedId = useId();
  const submitting = submission.status === 'submitting';
  const readOnly = disabled || submitting;
  const count = draft ? [...richContentPlainText(draft)].length : 0;
  const params = { count, limit };
  const blank = count === 0;
  const overLimit = count > limit;
  const blocked = disabled || blank || overLimit || !!submitBlockedReason;
  let reason: string | undefined;
  // An unconfirmed send says why in one place, the alert above the replay button.
  if (unconfirmed) reason = undefined;
  else if (disabled) reason = disabledReason ?? m('commentDisabled');
  else if (submitBlockedReason) reason = submitBlockedReason;
  else if (overLimit) reason = m('commentOverLimit', params);
  else if (blank) reason = m('commentBlank');

  async function submit() {
    if (draft === null || blocked || compositionActive.current || inFlight.current) return;
    // The ref also covers another activation before React commits the busy state.
    inFlight.current = true;
    setSubmission({ status: 'submitting' });
    try {
      const result = await onSubmit(draft);
      if (result === 'ok') {
        const region = editorRegion.current;
        if (root.current?.matches(':focus-within')) region?.focus({ preventScroll: true });
        // A new TipTap instance starts a fresh undo stack and resets the built-in link warning.
        nextDraftVersion();
        setDraft(null);
        onDraftChange?.(null);
        setSubmission({ status: 'idle' });
      } else {
        setSubmission({ status: 'error', message: result.error });
      }
    } catch {
      setSubmission({ status: 'error' });
    } finally {
      inFlight.current = false;
    }
  }

  return <div ref={root} className="space-y-2 rounded-md border border-border-subtle bg-surface-card p-3">
    <p className="t-card-title">{label}</p>
    <div ref={editorRegion} tabIndex={-1} onCompositionStart={() => {
      compositionActive.current = true;
      ime.onCompositionStart();
    }} onCompositionEnd={event => {
      compositionActive.current = false;
      ime.onCompositionEnd(event);
    }} onKeyDownCapture={event => {
      if (event.defaultPrevented || !(event.target instanceof HTMLElement) || !event.target.closest('[contenteditable="true"]')) return;
      if (ime.isComposingEnter(event) || compositionActive.current) return;
      if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      event.stopPropagation();
      void submit();
    }}>
      <RichEditor key={draftVersion} surface={surface} ariaLabel={label} placeholder={placeholder} value={draft}
        minHeight={EDITOR_MIN_HEIGHT} disabled={readOnly}
        onChange={doc => {
          setDraft(doc);
          onDraftChange?.(doc);
          if (submission.status === 'error') setSubmission({ status: 'idle' });
        }}
        toolbar={editor => <CommentToolbar editor={editor} disabled={readOnly} editorRegion={editorRegion}>
          {toolbarHost && <div className="flex items-center gap-0.5" inert={readOnly || undefined} ref={attachToolbar} />}
        </CommentToolbar>} />
      {toolbarHost && toolbarHost === adoptedToolbarHost && createPortal(toolbar, toolbarHost)}
    </div>
    {unconfirmed ? <p id={unconfirmedId} role="alert" className="t-caption break-keep text-text-danger-label">{m('commentUnconfirmed')}</p>
      : submission.status === 'error' && <p role="alert" className="t-caption break-keep text-text-danger-label">
      {submission.message ?? m('commentSubmitError')}
    </p>}
    {sendStatus || unconfirmed ? <div className="flex flex-wrap items-center gap-2">
      {sendStatus ? <p role="status" className="t-caption break-keep">{sendStatus}</p> : null}
      {unconfirmed ? <Button type="button" variant="outline" size="sm" disabled={!!unconfirmed.waiting && !unconfirmed.retrying}
        aria-busy={unconfirmed.retrying || undefined} aria-disabled={unconfirmed.retrying || undefined} className="aria-disabled:opacity-50"
        onClick={() => { if (!unconfirmed.retrying) unconfirmed.onRetry(); }}>
        {unconfirmed.retrying && <Loader2 className="size-4 animate-spin" aria-hidden />}
        {m('commentRetrySend')}
      </Button> : null}
    </div> : null}
    {references && <div className="flex flex-wrap items-center gap-1" inert={readOnly || undefined}>{references}</div>}
    <div className="flex items-center gap-2">
      <span className="t-caption shrink-0 tabular-nums">{m('commentCount', params)}</span>
      {reason && <span id={reasonId} role={reason === submitBlockedReason ? 'status' : undefined} className="t-caption break-keep">{reason}</span>}
      <Button type="button" size="sm" disabled={!submitting && blocked}
        aria-busy={submitting || undefined} aria-disabled={submitting || undefined}
        className="ml-auto shrink-0 aria-disabled:opacity-50" aria-describedby={unconfirmed ? unconfirmedId : reason ? reasonId : undefined}
        aria-keyshortcuts="Control+Enter Meta+Enter" onClick={() => { void submit(); }}>
        {submitting && <Loader2 className="size-4 animate-spin" aria-hidden />}
        {submitLabel}
      </Button>
    </div>
  </div>;
}
