// Shared draft-send content comparator for rich-text composers (#4801, C5).
// Ensures a late send success only clears the draft it actually sent by comparing
// real content (normalized body, status, attachment ids, and no upload running)
// within the same discard generation and record.
import { mintIdempotencyKey } from '../../../lib/api/idempotency';
import { ApiError, isRateLimited } from '../../../lib/api/types';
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
  /**
   * Record that the send with this idempotency key failed. No answer, an unreadable one, a timeout or a 5xx leaves its
   * outcome unknown. A definite refusal (4xx) ends `hasUnknownOutcome`, not `hasUnresolvedSend`; a 429 changes neither.
   * A key that is not open in this generation (discarded, settled, or none) changes nothing.
   */
  markFailed: (error: unknown, idempotencyKey: string | undefined) => void;
  /** Lock only the exact content that hit conflict.idempotency_key_reuse; editing unlocks. */
  markConflict: (idempotencyKey?: string) => void;
  /** True only while the current draft content matches the conflicted content. */
  isConflictLocked: boolean;
  /** True only while the current draft content matches an unchanged send whose outcome is unknown. */
  hasUnknownOutcome: boolean;
  /**
   * True while any send of this generation is unaccounted for, whatever the draft holds now. Only a success of the same
   * content or a discard ends it: a refused retry does not say what happened to the first send.
   */
  hasUnresolvedSend: boolean;
  /** True once `markSending()` ran in this generation; a discard or scope switch resets it. */
  hasSentInGeneration: boolean;
  /**
   * True only when no discard/scope switch happened since `markSending()`,
   * no upload is running, and the current normalized content matches what was sent.
   */
  isSentCurrent: () => boolean;
  /** True only when no discard/scope switch happened since `markSending()`. */
  isSentGenerationCurrent: () => boolean;
}

/** An unknown send, by content: still without a definite answer, or its retry was refused. */
type UnresolvedSend = 'unknown' | 'retry-refused';

function isUnknownSendOutcome(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true;
  return error.status < 400 || error.status === 408 || error.status >= 500;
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
  const [unresolvedSends, setUnresolvedSends] = useState<ReadonlyMap<string, UnresolvedSend>>(
    () => new Map(),
  );
  const [hasSentInGeneration, setHasSentInGeneration] = useState(false);

  if (seenScopeKey !== scopeKey) {
    setSeenScopeKey(scopeKey);
    setLockedFingerprint(null);
    setUnresolvedSends(new Map());
    setHasSentInGeneration(false);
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
    setUnresolvedSends(new Map());
    setHasSentInGeneration(false);
  }, []);

  const markSending = useCallback((snapshot?: DraftSnapshot): void => {
    const target = snapshot ?? liveRef.current;
    const fingerprint = fingerprintDraft(target);
    sentRef.current = {
      generation: generationRef.current,
      fingerprint,
    };
    setHasSentInGeneration(true);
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
      setUnresolvedSends((prev) => {
        if (!prev.has(fp)) return prev;
        const next = new Map(prev);
        next.delete(fp);
        return next;
      });
    },
    [findFingerprint],
  );

  const markFailed = useCallback(
    (error: unknown, idempotencyKey: string | undefined) => {
      if (idempotencyKey === undefined || isRateLimited(error)) return;
      const fp = findFingerprint(idempotencyKey);
      if (fp === null) return;
      const outcome: UnresolvedSend = isUnknownSendOutcome(error) ? 'unknown' : 'retry-refused';
      setUnresolvedSends((prev) => {
        const before = prev.get(fp);
        // A send refused at its first try was never unknown.
        if (before === outcome || (before === undefined && outcome === 'retry-refused')) return prev;
        return new Map(prev).set(fp, outcome);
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
  const hasUnknownOutcome = unresolvedSends.get(currentFingerprint) === 'unknown';

  return {
    update,
    markDiscarded,
    markSending,
    getIdempotencyKey,
    markSucceeded,
    markFailed,
    markConflict,
    isConflictLocked,
    hasUnknownOutcome,
    hasUnresolvedSend: unresolvedSends.size > 0,
    hasSentInGeneration,
    isSentCurrent,
    isSentGenerationCurrent,
  };
}
