import { type Editor, EditorContent, useEditor } from '@tiptap/react';
import type { JSONContent } from '@tiptap/core';
import { Node as ProseNode } from '@tiptap/pm/model';
import * as React from 'react';
import { cn } from '../utils/cn';
import { Button } from '../components/Button';
import type { RichEditorProps, RichEditorToolbarApi, TipTapDoc } from './RichEditor';
import { getExtensionsForSurface, hasFullEditorChrome } from './allowlist-local';
import { buildExtensionsForSurface } from './editor-extensions';
import type { LargePaste } from './clipboard';
import { RichEditorToolbar } from './RichEditorToolbar';
import { EditorExtras, type SlashMenuAssociation } from './EditorExtras';
import { normalizeClient } from './sanitizeClient';

const pasteRecoveryMessages = {
  sourceRowsOnly: '빈 칸을 채우지 않고 원래 셀의 텍스트만 사용합니다.',
  outputTooLarge: '표의 텍스트가 한도를 넘습니다. 스프레드시트에서 범위를 나눠 복사해 주세요.',
};

type PasteOffer =
  | (LargePaste & { kind: 'recoverable'; generation: number })
  | { kind: 'outputTooLarge' }
  | { kind: 'overLimit' };

export default function RichEditorImpl({
  surface,
  actionMessages,
  value,
  defaultValue,
  onChange,
  placeholder,
  ariaLabel,
  disabled,
  minHeight,
  toolbar,
  onAttach,
  resolveAttachmentUrl,
  resolveMentionLabel,
  toolbarStickyOffset,
}: RichEditorProps) {
  const callbacks = React.useRef({ onAttach, resolveAttachmentUrl, resolveMentionLabel });
  React.useEffect(() => { callbacks.current = { onAttach, resolveAttachmentUrl, resolveMentionLabel }; }, [onAttach, resolveAttachmentUrl, resolveMentionLabel]);
  const draftGeneration = React.useRef(0);
  const completedAttachments = React.useRef<JSONContent[]>([]);
  const [uploadError, setUploadError] = React.useState(false);
  // A pasted table too large for the document limits is not inserted: the author is asked what to do with its text (file or plain lines).
  // It carries the draft it was pasted into: a replaced or cleared document ends it (`draftGeneration`).
  const [largePaste, setLargePaste] = React.useState<PasteOffer | null>(null);
  // From the first document: no update event reports a value that arrives over the limit until the author edits (#3043).
  const [overLimit, setOverLimit] = React.useState(() => normalizeClient(value ?? defaultValue ?? { type: 'doc', content: [{ type: 'paragraph' }] }, surface).overLimit);
  // The last value handed to onChange: a parent that echoes this same object needs no comparison.
  const lastEmitted = React.useRef<TipTapDoc | null>(null);
  const [slashMenu, setSlashMenu] = React.useState<SlashMenuAssociation | null>(null);
  const uploadFiles = React.useCallback(async (editor: Editor, files: File[], pos?: number) => {
    if (!editor.isEditable || !callbacks.current.onAttach) return;
    setUploadError(false);
    const generation = draftGeneration.current;
    let insertion = pos ?? editor.state.selection.from;
    const mapPosition = ({ transaction }: { transaction: import('@tiptap/pm/state').Transaction }) => {
      insertion = transaction.mapping.map(insertion, 1);
    };
    editor.on('transaction', mapPosition);
    try {
      for (const file of files) {
        try {
          if (generation !== draftGeneration.current || editor.isDestroyed || !editor.isEditable) { setUploadError(true); continue; }
          const result = await callbacks.current.onAttach(file);
          if (generation !== draftGeneration.current || editor.isDestroyed || !editor.isEditable) { setUploadError(true); continue; }
          if (file.type.startsWith('image/')) {
            editor.commands.insertContentAt(Math.min(insertion, editor.state.doc.content.size), { type: 'image', attrs: { id: result.attachment_id } });
          }
        } catch { setUploadError(true); }
      }
    } finally { editor.off('transaction', mapPosition); }
  }, []);
  const extensions = React.useMemo(
    () => buildExtensionsForSurface(surface, placeholder ?? '', {
      resolveAttachmentUrl: id => callbacks.current.resolveAttachmentUrl?.(id) ?? null,
      resolveMentionLabel: id => callbacks.current.resolveMentionLabel?.(id),
      onFiles: (editor, files, pos) => { void uploadFiles(editor, files, pos); },
      onPasteRefused: paste => setLargePaste(paste ? { ...paste, kind: 'recoverable', generation: draftGeneration.current } : { kind: 'overLimit' }),
    }), [surface, placeholder, uploadFiles],
  );

  // `role` is written explicitly: every setOptions call replaces the whole
  // `attributes` object, which drops the role TipTap only adds at view creation.
  const editorProps = React.useMemo(
    () => ({
      attributes: {
        role: 'textbox',
        'data-rich-list-content': '',
        'aria-multiline': 'true',
        ...(ariaLabel ? { 'aria-label': ariaLabel } : {}),
        ...(hasFullEditorChrome(surface) ? {
          'aria-expanded': slashMenu ? 'true' : 'false',
          ...(slashMenu ? { 'aria-controls': slashMenu.id, 'aria-activedescendant': slashMenu.activeId } : {}),
        } : {}),
      },
    }),
    [ariaLabel, surface, slashMenu],
  );

  const editor = useEditor({
    extensions,
    editorProps,
    // value can be null (explicit clear); fall through to defaultValue / empty doc.
    content: normalizeClient(value ?? defaultValue ?? { type: 'doc', content: [{ type: 'paragraph' }] }, surface).doc,
    editable: !disabled,
    // The outgoing value never drops what the author typed (#2021): size limits are only reported, as a
    // notice here, and the server rejects an over-limit document with an error instead of storing less.
    // Every surface emits the send-ready document (#2043): attrs the surface allowlist does not define
    // (link target/rel/class/title, orderedList start/type, attachment display attrs) and null attrs are
    // removed, or the server rejects the document. An ordered list therefore always restarts at 1.
    onUpdate({ editor, transaction, appendedTransactions }) {
      // tiptap's setEditable also emits `update`, with an empty transaction: toggling editable is not a content change, so it
      // must not reach onChange and dirty a form before anyone types (#3043). Views that follow `isEditable` still get the event.
      if (!transaction.docChanged && !appendedTransactions.some(tr => tr.docChanged)) return;
      const normalized = normalizeClient(editor.getJSON() as TipTapDoc, surface);
      setOverLimit(normalized.overLimit);
      const emitted = normalized.doc;
      lastEmitted.current = emitted;
      onChange?.(emitted);
    },
    immediatelyRender: false,
  });

  // A failed paste/drop warning belongs to that attempt: once the author edits again it is stale (the consumer's attachment
  // list keeps its own failed row and retry), so the next document change clears it.
  React.useEffect(() => {
    if (!editor || !uploadError) return;
    const clear = () => setUploadError(false);
    editor.on('update', clear);
    return () => { editor.off('update', clear); };
  }, [editor, uploadError]);

  // Re-sync value when controlled.
  // REV-3 Cluster Z: an explicit `null`/`undefined` from a controlled parent
  // must visually clear the editor. The prior implementation bailed on any
  // falsy value (`!value`), so submit-success and VOC-switch flows that
  // flipped the parent draft to null left stale content in the editor body.
  //
  // Controlled vs uncontrolled is detected via a ref on the initial render:
  // if the consumer ever passed a non-undefined `value`, the component is
  // controlled for the remainder of its life and subsequent null/undefined
  // values mean "clear me". A component that never receives a `value` prop
  // is uncontrolled (e.g. `<RichEditor surface="..." defaultValue={...} />`)
  // and the effect is a no-op for it.
  const wasControlledRef = React.useRef<boolean>(value !== undefined);
  React.useEffect(() => {
    if (!editor) return;
    if (value !== undefined) {
      wasControlledRef.current = true;
    }
    if (!wasControlledRef.current) return;
    if (value != null && value === lastEmitted.current) return;
    // Any other value ends the echo: returning later to an object emitted earlier must compare again.
    lastEmitted.current = null;
    const incoming: TipTapDoc = value ?? { type: 'doc', content: [{ type: 'paragraph' }] };
    const targetDoc = normalizeClient(incoming, surface).doc;
    // Compare as schema documents: raw getJSON() and the normalized value differ in key order and
    // default attrs even when identical, and a needless setContent moves the caret. The editor side goes
    // through the same normalisation, so an echo that only lacks attributes the allowlist strips
    // (orderedList `start`, an unlisted code language) is the same document, not a replacement (#2021).
    let same = false;
    try {
      const current = ProseNode.fromJSON(editor.schema, normalizeClient(editor.getJSON() as TipTapDoc, surface).doc);
      same = ProseNode.fromJSON(editor.schema, targetDoc).eq(current);
    } catch {
      same = false;
    }
    if (!same || value == null) {
      draftGeneration.current += 1;
      completedAttachments.current = [];
      setLargePaste(null);
    }
    if (!same) {
      editor.commands.setContent(targetDoc, { emitUpdate: false });
      // No update event fires for this replacement, so the size notice follows the new document here.
      setOverLimit(normalizeClient(targetDoc, surface).overLimit);
    }
  }, [editor, value, surface]);

  // Re-apply editable and flush completed uploads once editing resumes.
  React.useEffect(() => {
    if (!editor) return;
    editor.setEditable(!disabled);
    if (!disabled && completedAttachments.current.length) {
      const content = completedAttachments.current.splice(0);
      editor.commands.insertContent(content);
    }
  }, [editor, disabled]);

  const liveEditor = React.useRef<Editor | null>(null);
  React.useEffect(() => { liveEditor.current = editor; return () => { liveEditor.current = null; }; }, [editor]);

  // Stable toolbar API. `attach` uploads via the injected `onAttach`, and on
  // resolve inserts an attachment-backed image for an opted-in image upload,
  // otherwise the existing attachmentRef at the current selection. On failure we re-throw so the caller can toast — the
  // editor stays in its prior state (no partial node inserted).
  const onAttachRef = React.useRef(onAttach);
  React.useEffect(() => {
    onAttachRef.current = onAttach;
  }, [onAttach]);

  const toolbarApi = React.useMemo<RichEditorToolbarApi>(
    () => ({
      renderControls: opts => editor ? <RichEditorToolbar editor={editor} surface={surface} stickyOffset={toolbarStickyOffset} {...(opts?.hideAttach ? {} : { attach: toolbarApi.attach })} {...(opts?.onAttachError ? { onAttachError: opts.onAttachError } : {})} /> : null,
      attach: async (file: File) => {
        if (!liveEditor.current || liveEditor.current.isDestroyed) throw new Error('RichEditor: editor is not ready');
        if (!liveEditor.current.isEditable) throw new Error('RichEditor: editor is disabled');
        const uploader = onAttachRef.current;
        if (!uploader) {
          throw new Error('RichEditor: onAttach is not configured for this surface');
        }
        const generation = draftGeneration.current;
        const sourceEditor = liveEditor.current;
        const result = await uploader(file);
        if (generation !== draftGeneration.current || sourceEditor !== liveEditor.current) return result;
        const target = liveEditor.current;
        const content: JSONContent = {
          type: getExtensionsForSurface(surface).includes('image') && file.type.startsWith('image/') ? 'image' : 'attachmentRef',
          attrs: { id: result.attachment_id, name: result.name, size_bytes: result.size_bytes, mime_type: result.mime_type },
        };
        if (target && !target.isDestroyed) {
          if (target.isEditable) target.chain().focus().insertContent(content).run();
          // Keep the uploaded result, rather than making the user upload the same file again.
          else completedAttachments.current.push(content);
        }
        return result;
      },
    }),
    [editor, surface, toolbarStickyOffset],
  );

  // The offer to keep the pasted table as a file is only made when the attach path exists: a provider and a surface that can hold the reference.
  const canAttachPaste = Boolean(onAttach) && getExtensionsForSurface(surface).includes('attachmentRef');
  // It belongs to that paste: the next change to the document, or Escape, closes it.
  React.useEffect(() => {
    if (!editor || !largePaste) return;
    const dismiss = () => setLargePaste(null);
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') dismiss(); };
    editor.on('update', dismiss);
    editor.view.dom.addEventListener('keydown', onKeyDown);
    return () => { editor.off('update', dismiss); editor.view.dom.removeEventListener('keydown', onKeyDown); };
  }, [editor, largePaste]);
  const recoverPastedText = () => {
    if (largePaste?.kind !== 'recoverable') return null;
    setLargePaste(null);
    if (largePaste.generation !== draftGeneration.current) return null;
    const text = largePaste.getText();
    if (text === null) setLargePaste({ kind: 'outputTooLarge' });
    return text;
  };
  const pastePlainText = () => {
    if (!editor) return;
    const text = recoverPastedText();
    if (text === null) return;
    const lines = text.split(/\r\n|\r|\n/);
    if (lines.at(-1) === '') lines.pop();
    editor.commands.insertContent(lines.map(line => line === '' ? { type: 'paragraph' } : { type: 'paragraph', content: [{ type: 'text', text: line }] }));
  };
  const attachPastedTable = async () => {
    try {
      const text = recoverPastedText();
      if (text === null) return;
      setUploadError(false);
      // text/plain is accepted by the attachment service. The .tsv name identifies the delimiter for previews.
      await toolbarApi.attach(new File([text], 'pasted-table.tsv', { type: 'text/plain' }));
    } catch { setUploadError(true); }
  };

  const fullChrome = hasFullEditorChrome(surface);
  const toolbarContent = toolbar
    ? toolbar(editor, toolbarApi)
    : editor && <RichEditorToolbar editor={editor} surface={surface} stickyOffset={toolbarStickyOffset} minimal={!fullChrome}
      {...(fullChrome && onAttach ? { attach: toolbarApi.attach } : {})} />;

  return (
    <>
      {toolbarContent}
      {largePaste && largePaste.kind !== 'overLimit' && (
        <div role="alert" onKeyDown={event => { if (event.key === 'Escape') setLargePaste(null); }} className="flex flex-wrap items-center gap-2 px-3 py-1 text-sm break-keep">
          {largePaste.kind === 'outputTooLarge' ? <p>{pasteRecoveryMessages.outputTooLarge}</p> : <>
            {/* eslint-disable-next-line ap/no-direct-locale-format -- the notice is a fixed Korean sentence, like every other editor notice in this file */}
            <p>붙여넣은 표가 큽니다({largePaste.rowCount.toLocaleString('ko-KR')}행). {canAttachPaste ? '파일로 첨부할까요?' : '일반 텍스트로 붙여넣을까요?'}{largePaste.sourceRowsOnly && ` ${pasteRecoveryMessages.sourceRowsOnly}`}</p>
            {canAttachPaste && <Button type="button" size="sm" variant="secondary" onClick={() => { void attachPastedTable(); }}>파일로 첨부</Button>}
            <Button type="button" size="sm" variant="secondary" onClick={pastePlainText}>일반 텍스트로 붙여넣기</Button>
          </>}
        </div>
      )}
      {uploadError && <p role="alert" className="break-keep px-3 text-sm text-text-danger-label">첨부 파일을 올리지 못했습니다. 다시 시도해 주세요.</p>}
      {(overLimit || largePaste?.kind === 'overLimit') && <p role="alert" className="break-keep px-3 text-sm text-text-danger-label">내용이 너무 깁니다. 줄여야 저장할 수 있습니다.</p>}
      {editor && fullChrome && <EditorExtras editor={editor} surface={surface} actionMessages={actionMessages} onMenuChange={setSlashMenu} />}
      {/*
        `minHeight` sizes this wrapper, but the editable element TipTap renders
        inside it (`.ProseMirror`) is only as tall as its content. Everything
        below the first line was therefore dead space: clicking it hit the
        wrapper, not the editor, so an 84px composer only took focus on its top
        line. Laying the wrapper out as a column, letting `.ProseMirror` grow
        into it, and moving the padding onto `.ProseMirror` itself makes the
        whole box the click target. Geometry is unchanged: the padding renders
        at the same offsets, it just belongs to the editable element now, so
        the inset that used to swallow clicks no longer does.
      */}
      <EditorContent
        editor={editor}
        data-rich-gutter={!disabled && fullChrome ? '' : undefined}
        className={cn(
          'flex max-w-none flex-col focus:outline-hidden [&_.ProseMirror]:flex-1 [&_.ProseMirror]:px-3 [&_.ProseMirror]:py-2',
          minHeight ? 'min-h-(--rich-editor-min-height)' : undefined,
        )}
        style={
          minHeight
            ? ({
                '--rich-editor-min-height':
                  typeof minHeight === 'number' ? `${minHeight}px` : minHeight,
              } as React.CSSProperties)
            : undefined
        }
      />
    </>
  );
}
