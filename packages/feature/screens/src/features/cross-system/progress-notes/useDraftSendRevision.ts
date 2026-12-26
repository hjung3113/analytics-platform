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
  /** Record the exact draft content being sent within the current generation (creates no key). */
  markSending: (snapshot?: DraftSnapshot) => void;
  /** Return the idempotency key for the given draft content, minting one only when requested. */
  getIdempotencyKey: (snapshot?: DraftSnapshot) => string;
  /** End the idempotency key and retry state for the content that just succeeded. */
  markSucceeded: (idempotencyKey?: string) => void;
  /** Record that the send outcome for this content is unknown (no answer, timeout, 5xx). */
  markUnknownOutcome: (idempotencyKey?: string) => void;
  /** Clear unknown-outcome state after a definite refusal (4xx). */
  clearUnknownOutcome: (idempotencyKey?: string) => void;
  /** Lock only the exact content that hit conflict.idempotency_key_reuse; editing unlocks. */
  markConflict: (idempotencyKey?: string) => void;
  /** True only while the current draft content matches the conflicted content. */
  isConflictLocked: boolean;
  /** True only while the current draft content matches an unchanged send whose outcome is unknown. */
  hasUnknownOutcome: boolean;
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
  const [unknownFingerprints, setUnknownFingerprints] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  if (seenScopeKey !== scopeKey) {
    setSeenScopeKey(scopeKey);
    setLockedFingerprint(null);
    setUnknownFingerprints(new Set());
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
    setUnknownFingerprints(new Set());
  }, []);

  const markSending = useCallback((snapshot?: DraftSnapshot): void => {
    const target = snapshot ?? liveRef.current;
    const fingerprint = fingerprintDraft(target);
    sentRef.current = {
      generation: generationRef.current,
      fingerprint,
    };
  }, []);

  const getIdempotencyKey = useCallback((snapshot?: DraftSnapshot): string => {
    const target = snapshot ?? liveRef.current;
    const fingerprint = fingerprintDraft(target);
    const existing = keysByFingerprintRef.current.get(fingerprint);
    if (existing !== undefined) return existing;
    const minted = mintIdempotencyKey();
    keysByFingerprintRef.current.set(fingerprint, minted);
    return minted;
  }, []);

  const findFingerprint = useCallback((idempotencyKey?: string): string | null => {
    if (idempotencyKey !== undefined) {
      for (const [fp, key] of keysByFingerprintRef.current) {
        if (key === idempotencyKey) return fp;
      }
      return null;
    }
    const sent = sentRef.current;
    return sent !== null && sent.generation === generationRef.current ? sent.fingerprint : null;
  }, []);

  const markSucceeded = useCallback(
    (idempotencyKey?: string) => {
      const fp = findFingerprint(idempotencyKey);
      if (fp === null) return;
      keysByFingerprintRef.current.delete(fp);
      setLockedFingerprint((prev) => (prev === fp ? null : prev));
      setUnknownFingerprints((prev) => {
        if (!prev.has(fp)) return prev;
        const next = new Set(prev);
        next.delete(fp);
        return next;
      });
    },
    [findFingerprint],
  );

  const markUnknownOutcome = useCallback(
    (idempotencyKey?: string) => {
      const fp = findFingerprint(idempotencyKey);
      if (fp === null) return;
      setUnknownFingerprints((prev) => {
        if (prev.has(fp)) return prev;
        const next = new Set(prev);
        next.add(fp);
        return next;
      });
    },
    [findFingerprint],
  );

  const clearUnknownOutcome = useCallback(
    (idempotencyKey?: string) => {
      const fp = findFingerprint(idempotencyKey);
      if (fp === null) return;
      setUnknownFingerprints((prev) => {
        if (!prev.has(fp)) return prev;
        const next = new Set(prev);
        next.delete(fp);
        return next;
      });
    },
    [findFingerprint],
  );

  const markConflict = useCallback(
    (idempotencyKey?: string) => {
      const fp = findFingerprint(idempotencyKey);
      if (fp !== null) {
        setLockedFingerprint(fp);
      }
    },
    [findFingerprint],
  );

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

  const currentFingerprint = fingerprintDraft(current);
  const isConflictLocked = lockedFingerprint !== null && lockedFingerprint === currentFingerprint;
  const hasUnknownOutcome = unknownFingerprints.has(currentFingerprint);

  return {
    update,
    markDiscarded,
    markSending,
    getIdempotencyKey,
    markSucceeded,
    markUnknownOutcome,
    clearUnknownOutcome,
    markConflict,
    isConflictLocked,
    hasUnknownOutcome,
    isSentCurrent,
    isSentGenerationCurrent,
  };
}
