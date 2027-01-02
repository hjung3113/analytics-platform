import type { RichEditorAttachmentResult } from '@ap/ui';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { type UploadAttachmentOpts, uploadAttachment } from '../api/attachments';

export class DiscardedEditorUploadError extends Error {
  readonly discarded = true;

  constructor() {
    super('Editor attachment upload discarded');
    this.name = 'DiscardedEditorUploadError';
  }
}

export function isDiscardedEditorUpload(error: unknown): boolean {
  return error instanceof DiscardedEditorUploadError;
}

export async function uploadRichEditorAttachment(
  file: File,
  opts: UploadAttachmentOpts = {},
): Promise<RichEditorAttachmentResult> {
  const result = await uploadAttachment(file, opts);
  return {
    attachment_id: result.id,
    name: result.name,
    size_bytes: result.size_bytes,
    mime_type: result.mime_type,
  };
}

export interface RichEditorUploadController {
  onAttach: (file: File) => Promise<RichEditorAttachmentResult>;
  isUploading: boolean;
  discard: () => void;
}

/**
 * Binds RichEditor in-editor attachment uploads to a draft generation (#4801, C1).
 * Tracks running uploads for unsaved-change guards and aborts/rejects stale uploads
 * on discard so they never insert into a later draft (even when the body stayed empty).
 */
export function useRichEditorUpload(
  scopeKey: string | number,
  options?: { onUploadingChange?: (uploading: boolean) => void },
): RichEditorUploadController {
  const generationRef = useRef(0);
  const activeControllersRef = useRef<Set<AbortController>>(new Set());
  const uploadingCountRef = useRef(0);
  const lastScopeKeyRef = useRef(scopeKey);
  const onUploadingChangeRef = useRef(options?.onUploadingChange);
  const [uploadingCount, setUploadingCount] = useState(0);

  useLayoutEffect(() => {
    onUploadingChangeRef.current = options?.onUploadingChange;
  });

  const discard = useCallback(() => {
    generationRef.current += 1;
    for (const controller of activeControllersRef.current) {
      controller.abort();
    }
    activeControllersRef.current.clear();
    if (uploadingCountRef.current !== 0) {
      uploadingCountRef.current = 0;
      setUploadingCount(0);
      onUploadingChangeRef.current?.(false);
    }
  }, []);

  useLayoutEffect(() => {
    if (lastScopeKeyRef.current !== scopeKey) {
      lastScopeKeyRef.current = scopeKey;
      discard();
    }
  }, [scopeKey, discard]);

  useEffect(
    () => () => {
      generationRef.current += 1;
      for (const controller of activeControllersRef.current) {
        controller.abort();
      }
      activeControllersRef.current.clear();
    },
    [],
  );

  const onAttach = useCallback(async (file: File): Promise<RichEditorAttachmentResult> => {
    const generation = generationRef.current;
    const controller = new AbortController();
    activeControllersRef.current.add(controller);
    uploadingCountRef.current += 1;
    setUploadingCount(uploadingCountRef.current);
    onUploadingChangeRef.current?.(true);
    try {
      const result = await uploadRichEditorAttachment(file, { signal: controller.signal });
      if (generationRef.current !== generation || controller.signal.aborted) {
        throw new DiscardedEditorUploadError();
      }
      return result;
    } catch (error) {
      if (generationRef.current !== generation || controller.signal.aborted) {
        throw new DiscardedEditorUploadError();
      }
      throw error;
    } finally {
      activeControllersRef.current.delete(controller);
      if (generationRef.current === generation) {
        uploadingCountRef.current = Math.max(0, uploadingCountRef.current - 1);
        setUploadingCount(uploadingCountRef.current);
        if (uploadingCountRef.current === 0) {
          onUploadingChangeRef.current?.(false);
        }
      }
    }
  }, []);

  return {
    onAttach,
    isUploading: uploadingCount > 0,
    discard,
  };
}
