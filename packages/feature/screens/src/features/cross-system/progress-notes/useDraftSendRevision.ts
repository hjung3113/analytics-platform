// Shared draft-send content comparator for rich-text composers (#4801, C5).
// Ensures a late send success only clears the draft it actually sent by comparing
// real content (normalized body, status, attachment ids, and no upload running)
// within the same discard generation and record.
import type { TipTapDoc } from '@ap/ui';
import { useCallback, useLayoutEffect, useRef } from 'react';

export interface DraftSnapshot {
  body: TipTapDoc | null;
  status?: string | undefined;
  attachmentIds?: readonly string[] | undefined;
  /** True while a dropzone attachment upload is running. */
  uploading?: boolean | undefined;
  /** True while an in-editor attachment upload is running. */
  editorUploading?: boolean | undefined;
}

export interface DraftSendRevision {
  /** Synchronously update the live snapshot from an event handler before React commits. */
  update: (patch: Partial<DraftSnapshot>) => void;
  /** Bump the discard generation so any in-flight send can no longer clear later edits. */
  markDiscarded: () => void;
  /** Record the exact draft content being sent within the current generation. */
  markSending: (snapshot?: DraftSnapshot) => void;
  /**
   * True only when no discard/scope switch happened since `markSending()`,
   * no upload is running, and the current normalized content matches what was sent.
   */
  isSentCurrent: () => boolean;
  /** True only when no discard/scope switch happened since `markSending()`. */
  isSentGenerationCurrent: () => boolean;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = canonicalize(v);
    }
    return out;
  }
  return value;
}

function fingerprintDraft(snapshot: DraftSnapshot): string {
  return JSON.stringify(
    canonicalize({
      body: snapshot.body ?? null,
      status: snapshot.status ?? null,
      attachmentIds: snapshot.attachmentIds ?? [],
    }),
  );
}

/** Compares two TipTap draft documents with the same canonicalization as `useDraftSendRevision`. */
export function areDraftDocsEqual(a: TipTapDoc | null, b: TipTapDoc | null): boolean {
  return JSON.stringify(canonicalize(a ?? null)) === JSON.stringify(canonicalize(b ?? null));
}

export function useDraftSendRevision(
  scopeKey: string | number,
  current: DraftSnapshot,
): DraftSendRevision {
  const generationRef = useRef(0);
  const lastScopeKeyRef = useRef(scopeKey);
  const liveRef = useRef<DraftSnapshot>(current);
  const sentRef = useRef<{ generation: number; fingerprint: string } | null>(null);

  useLayoutEffect(() => {
    liveRef.current = current;
    if (lastScopeKeyRef.current !== scopeKey) {
      lastScopeKeyRef.current = scopeKey;
      generationRef.current += 1;
      sentRef.current = null;
    }
  });

  const update = useCallback((patch: Partial<DraftSnapshot>) => {
    liveRef.current = { ...liveRef.current, ...patch };
  }, []);

  const markDiscarded = useCallback(() => {
    generationRef.current += 1;
    sentRef.current = null;
  }, []);

  const markSending = useCallback((snapshot?: DraftSnapshot) => {
    const target = snapshot ?? liveRef.current;
    sentRef.current = {
      generation: generationRef.current,
      fingerprint: fingerprintDraft(target),
    };
  }, []);

  const isSentGenerationCurrent = useCallback(() => {
    const sent = sentRef.current;
    return sent !== null && sent.generation === generationRef.current;
  }, []);

  const isSentCurrent = useCallback(() => {
    const sent = sentRef.current;
    if (sent === null || sent.generation !== generationRef.current) return false;
    if (liveRef.current.uploading || liveRef.current.editorUploading) return false;
    return fingerprintDraft(liveRef.current) === sent.fingerprint;
  }, []);

  return { update, markDiscarded, markSending, isSentCurrent, isSentGenerationCurrent };
}
