import { Mark, type JSONContent } from '@tiptap/core';
import { generateHTML } from '@tiptap/html';
import * as React from 'react';
import { cn } from '../utils/cn';
import type { TipTapDoc } from './RichEditor';
import { AttachmentRef, type AttachmentRefAttrs } from './extensions/attachmentRef';
import { Mention } from './extensions/mention';
import { AttachmentImage, readerBaseSchemas, readerBlockSchemas } from './content-schema';
import { hasFullEditorChrome, rendersStructuralBlocks } from './allowlist-local';
import { withOutlineAnchors } from './outline';
import { sanitizeClient, type ClientSanitizeSurface } from './sanitizeClient';
import { copyTableSelection, useTableCopyButtons } from './reader-table-copy';

// PLAN-22 C10 (closes #42) — only cross-origin http(s) URLs are "external".
// Relative paths ('/foo'), hash fragments ('#anchor'), same-origin absolute
// URLs, and the empty href produced by the C9 sanitizer for hostile schemes
// all stay internal: no target, no rel injection.
//
// SSR / non-browser render contexts have no `window`; we conservatively treat
// any http(s)://-prefixed href as external in that case. The sanitizer is the
// authoritative gate for hostile schemes (javascript:, data:, etc.) — they
// arrive here as '' and short-circuit to internal.
function isExternalHref(href: unknown): boolean {
  if (typeof href !== 'string' || href === '') return false;
  if (!/^https?:\/\//i.test(href)) return false;
  if (typeof window === 'undefined' || !window.location?.origin) return true;
  try {
    return new URL(href).origin !== window.location.origin;
  } catch {
    return false;
  }
}

// Schema-only link rendering preserves the existing external anchor contract.
const ExternalAwareLink = Mark.create({
  name: 'link',
  addAttributes() { return { href: { default: null } }; },
  renderHTML({ HTMLAttributes }) {
    const extra = isExternalHref(HTMLAttributes.href)
      ? { rel: 'noopener noreferrer', target: '_blank' } : {};
    return ['a', { ...HTMLAttributes, ...extra }, 0];
  },
});

export type RichContentMode = 'reporter_visible' | 'internal';

export interface RichContentRendererProps {
  doc: TipTapDoc;
  mode: RichContentMode;
  /**
   * Allowlist surface for the render-time defence-in-depth sanitizer (PLAN-22
   * C9). Defaults to the safest reader for each `mode` when omitted, so
   * existing call sites do not need to change. Callers SHOULD pass an explicit
   * `surface` when they know it (e.g. `reporter-reply` rendering uses
   * `reporter-reply`; internal-comment threads use `internal-comment`).
   */
  surface?: ClientSanitizeSurface;
  /**
   * Linked attachment list (id → display name). The stored `attachmentRef`
   * carries only `{ id }`, so the label text is resolved from this list. The
   * renderer never prints the UUID as text.
   */
  attachments?: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  /** Label for a reference whose id is not in `attachments`. Defaults to 'attachment'. */
  attachmentFallbackLabel?: string;
  resolveAttachmentUrl?: (id: string) => string | null;
  /** Display name of a mentioned actor (`actor_id` → name). Unresolved mentions show `@멘션`, never the id. */
  resolveMentionLabel?: (actorId: string) => string | null | undefined;
  size?: 'default' | 'sm';
  className?: string;
}

function stripMentions(doc: TipTapDoc): TipTapDoc {
  function walk(node: JSONContent): JSONContent | null {
    if (node.type === 'mention') return null;
    if (Array.isArray(node.content)) {
      const filtered = node.content.map(walk).filter((x): x is JSONContent => x !== null);
      return { ...node, content: filtered };
    }
    return node;
  }
  return walk(doc) as TipTapDoc;
}

/** The surface allowlist silently drops mentions whose `actor_id` is missing or is not a UUID. */
export function RichContentRenderer({
  doc,
  mode,
  surface,
  attachments,
  attachmentFallbackLabel,
  resolveAttachmentUrl,
  resolveMentionLabel,
  size = 'default',
  className,
}: RichContentRendererProps) {
  // Unique per renderer instance so two readers on one page never share heading anchors.
  const anchorPrefix = `rich-heading-${React.useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const html = React.useMemo(() => {
    // PLAN-22 C9: defence-in-depth client sanitize before TipTap render.
    // Mode is the public/internal split (drives mention stripping); `surface`
    // selects the allowlist. Default surface mirrors the safest reader for
    // each mode so legacy call sites stay safe without code changes.
    const effectiveSurface: ClientSanitizeSurface =
      surface ?? (mode === 'reporter_visible' ? 'public-update' : 'internal-comment');
    const extended = rendersStructuralBlocks(effectiveSurface);
    const sanitized = sanitizeClient(doc, effectiveSurface);
    // stripMentions is moved inside useMemo so generateHTML is only re-invoked
    // when doc or mode actually change — not on every parent render.
    const safe = mode === 'reporter_visible' ? stripMentions(sanitized) : sanitized;
    const names = new Map((attachments ?? []).map((a) => [a.id, a.name]));
    return generateHTML(withOutlineAnchors(safe, anchorPrefix) as JSONContent, [
      ...readerBaseSchemas(extended),
      ...(extended ? readerBlockSchemas(safe, anchorPrefix) : []),
      ...(extended ? [AttachmentImage.configure({ resolveAttachmentUrl, label: id => names.get(id) ?? attachmentFallbackLabel ?? 'attachment' })] : []),
      ExternalAwareLink,
      AttachmentRef.configure({
        label: ({ id }: AttachmentRefAttrs) => names.get(id) ?? attachmentFallbackLabel ?? 'attachment',
      }),
      Mention.configure({ label: actorId => resolveMentionLabel?.(actorId) }),
    ]);
  }, [doc, mode, surface, attachments, attachmentFallbackLabel, resolveAttachmentUrl, resolveMentionLabel, anchorPrefix]);

  const root = React.useRef<HTMLDivElement>(null);
  const copyButtons = useTableCopyButtons(root, html);

  return (
    <>
      <div
        ref={root}
        onCopy={copyTableSelection}
        className={cn('rich-content max-w-none break-keep wrap-anywhere [&_a]:text-text-link [&_a]:underline-offset-4 [&_a]:hover:underline', size === 'sm' && 'text-sm', className)}
        data-mode={mode}
        data-rich-list-content=""
        data-rich-extended={surface && rendersStructuralBlocks(surface) || undefined}
        data-rich-typography={surface && hasFullEditorChrome(surface) || undefined}
        // biome-ignore lint/security/noDangerouslySetInnerHtml: BE sanitizer is authoritative per ADR-0011
        dangerouslySetInnerHTML={{ __html: html }}
      />
      {copyButtons}
    </>
  );
}
