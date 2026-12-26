// Shared draft-send content comparator for rich-text composers (#4801, C5).
// Ensures a late send success only clears the draft it actually sent by comparing
// real content (normalized body, status, attachment ids, and no upload running)
// within the same discard generation and record.
import { mintIdempotencyKey } from '../../../lib/api/idempotency';
import type { TipTapDoc } from '@ap/ui';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';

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
  /** Record the exact draft content being sent within the current generation and return its idempotency key. */
  markSending: (snapshot?: DraftSnapshot) => string;
  /** End the idempotency key for the content that just succeeded. */
  markSucceeded: (idempotencyKey?: string) => void;
  /** Lock only the exact content that hit conflict.idempotency_key_reuse; editing unlocks. */
  markConflict: (idempotencyKey?: string) => void;
  /** True only while the current draft content matches the conflicted content. */
  isConflictLocked: boolean;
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

export function useDraftSendRevision(
  scopeKey: string | number,
  current: DraftSnapshot,
): DraftSendRevision {
  const generationRef = useRef(0);
  const lastScopeKeyRef = useRef(scopeKey);
  const liveRef = useRef<DraftSnapshot>(current);
  const sentRef = useRef<{ generation: number; fingerprint: string } | null>(null);
  const keysByFingerprintRef = useRef<Map<string, string>>(new Map());
  const [seenScopeKey, setSeenScopeKey] = useState(scopeKey);
  const [lockedFingerprint, setLockedFingerprint] = useState<string | null>(null);

  if (seenScopeKey !== scopeKey) {
    setSeenScopeKey(scopeKey);
    setLockedFingerprint(null);
  }

  useLayoutEffect(() => {
    liveRef.current = current;
    if (lastScopeKeyRef.current !== scopeKey) {
      lastScopeKeyRef.current = scopeKey;
      generationRef.current += 1;
      sentRef.current = null;
      keysByFingerprintRef.current.clear();
    }
  });

  const update = useCallback((patch: Partial<DraftSnapshot>) => {
    liveRef.current = { ...liveRef.current, ...patch };
  }, []);

  const markDiscarded = useCallback(() => {
    generationRef.current += 1;
    sentRef.current = null;
    keysByFingerprintRef.current.clear();
    setLockedFingerprint(null);
  }, []);

  const markSending = useCallback((snapshot?: DraftSnapshot): string => {
    const target = snapshot ?? liveRef.current;
    const fingerprint = fingerprintDraft(target);
    sentRef.current = {
      generation: generationRef.current,
      fingerprint,
    };
    const existing = keysByFingerprintRef.current.get(fingerprint);
    if (existing !== undefined) return existing;
    const minted = mintIdempotencyKey();
    keysByFingerprintRef.current.set(fingerprint, minted);
    return minted;
  }, []);

  const markSucceeded = useCallback((idempotencyKey?: string) => {
    if (idempotencyKey !== undefined) {
      for (const [fp, key] of keysByFingerprintRef.current) {
        if (key === idempotencyKey) {
          keysByFingerprintRef.current.delete(fp);
          setLockedFingerprint((prev) => (prev === fp ? null : prev));
          return;
        }
      }
      return;
    }
    const sent = sentRef.current;
    if (sent !== null && sent.generation === generationRef.current) {
      keysByFingerprintRef.current.delete(sent.fingerprint);
      setLockedFingerprint((prev) => (prev === sent.fingerprint ? null : prev));
    }
  }, []);

  const markConflict = useCallback((idempotencyKey?: string) => {
    if (idempotencyKey !== undefined) {
      for (const [fp, key] of keysByFingerprintRef.current) {
        if (key === idempotencyKey) {
          setLockedFingerprint(fp);
          return;
        }
      }
    }
    const sent = sentRef.current;
    if (sent !== null && sent.generation === generationRef.current) {
      setLockedFingerprint(sent.fingerprint);
    }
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

  const isConflictLocked =
    lockedFingerprint !== null && lockedFingerprint === fingerprintDraft(current);

  return {
    update,
    markDiscarded,
    markSending,
    markSucceeded,
    markConflict,
    isConflictLocked,
    isSentCurrent,
    isSentGenerationCurrent,
  };
}
