import { type Editor, type MarkConfig, getExtensionField, mergeAttributes, ResizableNodeView } from '@tiptap/core';
import StarterKit, { type StarterKitOptions } from '@tiptap/starter-kit';
import Link, { type LinkOptions } from '@tiptap/extension-link';
import Placeholder from '@tiptap/extension-placeholder';
import Underline from '@tiptap/extension-underline';
import { TaskList, TaskItem } from '@tiptap/extension-list';
import { TableCell, TableHeader, TableKit } from '@tiptap/extension-table';
import { Details, DetailsSummary, DetailsContent } from '@tiptap/extension-details';
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import FileHandler from '@tiptap/extension-file-handler';
import type { RichEditorSurface } from './RichEditor';
import { getExtensionsForSurface, RICH_CONTENT_IMAGE_WIDTH, type UIRichContentExtensionCapability } from './allowlist-local';
import { AttachmentRef } from './extensions/attachmentRef';
import { Mention } from './extensions/mention';
import { AttachmentImage, languageClass, OutlineNode, PaletteHighlight, PaletteColor } from './content-schema';
import { lowlight } from './highlight';
import { richContentOutline } from './outline';
import { isValidWriteHref } from './sanitizeClient';
import { imageLabel, type TableCopyLabels } from './node-labels';
import { SpreadsheetClipboard, type LargePaste } from './clipboard';

// Tiptap's generic attribute parser leaves fractions and strings that TableMap cannot use.
// Parse HTML's non-negative integer prefix without the browser's colSpan/rowSpan clamping.
function htmlCellSpan(element: HTMLElement, attribute: 'colspan' | 'rowspan'): number {
  const digits = /^\s*\+?(\d+)/.exec(element.getAttribute(attribute) ?? '')?.[1];
  const span = digits === undefined ? 1 : Math.min(Number(digits), Number.MAX_SAFE_INTEGER);
  if (attribute === 'colspan') return span || 1;
  const row = element.closest('tr');
  const group = row?.parentElement;
  // A row span never reaches past its row group, and ProseMirror's table repair loops by the stored value: store the clamped one.
  const remaining = row && group instanceof HTMLTableSectionElement ? group.rows.length - row.sectionRowIndex : 1;
  return span > 0 ? Math.min(span, remaining) : remaining;
}

const tableSpanAttributes = {
  colspan: { default: 1, parseHTML: (element: HTMLElement) => htmlCellSpan(element, 'colspan') },
  rowspan: { default: 1, parseHTML: (element: HTMLElement) => htmlCellSpan(element, 'rowspan') },
};
const HtmlTableCell = TableCell.extend({
  addAttributes() { return { ...this.parent?.(), ...tableSpanAttributes }; },
});
const HtmlTableHeader = TableHeader.extend({
  addAttributes() { return { ...this.parent?.(), ...tableSpanAttributes }; },
});

interface EditingOptions extends TableCopyLabels {
  resolveAttachmentUrl: (id: string) => string | null;
  onFiles: (editor: Editor, files: File[], pos?: number) => void;
  onPasteRefused?: (paste: LargePaste | undefined) => void;
}
export function buildExtensionsForSurface(surface: RichEditorSurface, placeholder: string, options: EditingOptions) {
  const capabilities = new Set(getExtensionsForSurface(surface));
  const has = (capability: UIRichContentExtensionCapability) => capabilities.has(capability);
  const allowedHref = (url: string) => isValidWriteHref(url, surface);
  // Tiptap 3.23.5's autolink plugin validates linkify's original text, not its resolved href.
  // Adapt only that plugin's candidates to the default protocol, keeping stored/HTML href checks
  // absolute. Email candidates become credentialed URLs and fail the same shared validator.
  const autoLinkHref = (url: string) => allowedHref(/^[a-z][a-z\d+.-]*:/i.test(url) ? url : `http://${url}`);
  const surfaceLink = Link.extend({
    addProseMirrorPlugins() {
      return getExtensionField<NonNullable<MarkConfig<LinkOptions>['addProseMirrorPlugins']>>(Link, 'addProseMirrorPlugins', {
        ...this, options: { ...this.options, isAllowedUri: autoLinkHref },
      })();
    },
  });
  const starter: Partial<StarterKitOptions> = {
    blockquote: has('blockquote') ? {} : false,
    heading: has('heading') ? { levels: [1, 2, 3] } : false,
    horizontalRule: has('horizontalRule') ? {} : false,
    strike: has('strike') ? {} : false,
    codeBlock: false, hardBreak: false, link: false, underline: false,
  };
  if (!has('bold')) starter.bold = false;
  if (!has('italic')) starter.italic = false;
  if (!has('code')) starter.code = false;
  if (!has('list')) { starter.bulletList = false; starter.orderedList = false; starter.listItem = false; }
  const image = AttachmentImage.extend({
    addNodeView() {
      return ({ node, editor, getPos }) => {
        const id = String(node.attrs.id ?? '');
        const url = options.resolveAttachmentUrl(id);
        const name = imageLabel(id, options.resolveAttachmentName);
        if (!url) {
          const dom = document.createElement('div'); dom.dataset.type = 'attachment-ref'; dom.dataset.attachmentId = id;
          const icon = document.createElement('span'); icon.className = 'attachment-icon'; icon.textContent = '📎';
          const label = document.createElement('span'); label.className = 'attachment-id'; label.textContent = name;
          dom.append(icon, label);
          return { dom };
        }
        const element = document.createElement('img'); element.src = url; element.alt = name;
        const syncWidth = (width: unknown) => {
          // Resize writes inline CSS px; clear it so the width attribute (the stored value) is the only source.
          element.style.width = ''; element.style.height = '';
          if (typeof width === 'number' && width > 0) element.width = width; else element.removeAttribute('width');
        };
        syncWidth(node.attrs.width);
        return new ResizableNodeView({ element, node, editor, getPos,
          onResize: width => { element.width = Math.round(width); },
          onCommit: width => {
            const pos = getPos();
            if (pos !== undefined) editor.chain().setNodeSelection(pos).updateAttributes('image', { width: Math.max(RICH_CONTENT_IMAGE_WIDTH.min, Math.min(RICH_CONTENT_IMAGE_WIDTH.max, Math.round(width))) }).run();
          },
          onUpdate: next => {
            if (next.type !== node.type || next.attrs.id !== node.attrs.id) return false;
            syncWidth(next.attrs.width);
            return true;
          },
          options: { directions: ['bottom-right'], min: { width: RICH_CONTENT_IMAGE_WIDTH.min }, max: { width: RICH_CONTENT_IMAGE_WIDTH.max }, preserveAspectRatio: true },
        });
      };
    },
  }).configure({ resolveAttachmentUrl: options.resolveAttachmentUrl, label: options.resolveAttachmentName });
  return [StarterKit.configure(starter),
    ...(has('link') ? [surfaceLink.configure({ openOnClick: false, protocols: [], isAllowedUri: allowedHref, shouldAutoLink: autoLinkHref })] : []), ...(has('underline') ? [Underline] : []),
    Placeholder.configure({ placeholder }), ...(has('attachmentRef') ? [AttachmentRef] : []), ...(has('mention') ? [Mention.configure({ label: id => options.resolveMentionLabel?.(id) })] : []),
    ...(has('highlight') ? [PaletteHighlight] : []), ...(has('color') ? [PaletteColor] : []),
    ...(has('taskList') ? [TaskList, TaskItem.configure({ nested: true, HTMLAttributes: { 'data-type': 'taskItem' } })] : []),
    ...(has('table') ? [TableKit.configure({ table: { resizable: true, cellMinWidth: 25 }, tableCell: false, tableHeader: false }), HtmlTableCell, HtmlTableHeader, SpreadsheetClipboard.configure({
      surface, onPasteRefused: options.onPasteRefused, resolveMentionLabel: options.resolveMentionLabel, resolveAttachmentName: options.resolveAttachmentName,
    })] : []),
    ...(has('details') ? [Details.configure({ persist: true }), DetailsSummary, DetailsContent] : []),
    ...(has('tableOfContents') ? [OutlineNode.extend({
      addNodeView() {
        return ({ editor }) => {
          const dom = document.createElement('nav');
          dom.dataset.richOutline = ''; dom.setAttribute('aria-label', '목차');
          dom.className = 'flex flex-col gap-1 text-xs break-keep';
          const refresh = () => {
            dom.replaceChildren(...richContentOutline(editor.getJSON()).map((entry, index) => {
              const link = document.createElement('a'); link.href = `#${entry.id}`; link.textContent = entry.text;
              if (entry.level > 1) link.className = 'pl-3';
              link.onclick = event => { event.preventDefault(); editor.view.dom.querySelectorAll('h1,h2,h3')[index]?.scrollIntoView({ block: 'center' }); };
              return link;
            }));
          };
          refresh(); editor.on('update', refresh);
          return { dom, update: () => { refresh(); return true; }, destroy: () => { editor.off('update', refresh); } };
        };
      },
    })] : []),
    ...(has('codeBlock') ? [CodeBlockLowlight.extend({
      // The stored language is a free string: only a plain token may become a class name (as in the reader).
      renderHTML({ node, HTMLAttributes }) {
        return ['pre', mergeAttributes(this.options.HTMLAttributes, HTMLAttributes), ['code', { class: languageClass(node.attrs.language) || null }, 0]];
      },
    }).configure({ lowlight, defaultLanguage: null, enableTabIndentation: true })] : []),
    ...(has('image') ? [image, FileHandler.configure({
      onPaste: (editor, files) => options.onFiles(editor, files),
      onDrop: (editor, files, pos) => options.onFiles(editor, files, pos),
    })] : []),
  ];
}
