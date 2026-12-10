import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import { attachmentPreviewRequestSchema, type AttachmentPreviewRequest } from '@ap/contract-schemas';
import { z } from 'zod/v4';

import type { TextPreviewStart, TextPreviewWindow } from './preview-text.js';

const ephemeralKey = randomBytes(32);
const DOMAIN = 'attachment-preview-v1.';
const tokenShape = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const checkpointSchema = z.strictObject({
  attachmentId: z.string(),
  sha256: z.string(),
  size: z.number().int().positive(),
  delimiter: attachmentPreviewRequestSchema.shape.delimiter.unwrap(),
  encoding: attachmentPreviewRequestSchema.shape.encoding.unwrap(),
  detectedDelimiter: z.boolean().optional(),
  row: attachmentPreviewRequestSchema.shape.from,
  offset: z.number().int().positive(),
});

interface PreviewFile {
  attachmentId: string;
  sha256: string;
  size: number;
}

type ResumeRequest = Pick<AttachmentPreviewRequest, 'from' | 'encoding' | 'resume'> & { delimiter: TextPreviewWindow['delimiter'] | undefined };
type TextPreviewCheckpoint = TextPreviewStart & Pick<TextPreviewWindow, 'delimiter'> & { detectedDelimiter: boolean };

/** The resume token's key comes only from its own setting; an IdP credential never signs app tokens (rq16 Q64). */
export function previewResumeSigningKey(config: { ATTACHMENT_PREVIEW_RESUME_KEY?: string | undefined }): string | undefined {
  return config.ATTACHMENT_PREVIEW_RESUME_KEY;
}

export function createPreviewResumeCodec(signingKey: string | undefined) {
  const sign = (payload: string) => createHmac('sha256', signingKey ?? ephemeralKey).update(DOMAIN).update(payload).digest();

  return {
    /** Only sign positions emitted by the streaming parser after it found a record start. */
    encode(file: PreviewFile, checkpoint: TextPreviewCheckpoint): string {
      const payload = Buffer.from(JSON.stringify({ ...file, ...checkpoint })).toString('base64url');
      return `${payload}.${sign(payload).toString('base64url')}`;
    },

    decode(file: PreviewFile, request: ResumeRequest): TextPreviewCheckpoint | null {
      const raw = attachmentPreviewRequestSchema.shape.resume.safeParse(request.resume);
      if (!raw.success || !raw.data || !tokenShape.test(raw.data)) return null;
      const [payload, signature] = raw.data.split('.');
      if (!payload || !signature) return null;
      const supplied = Buffer.from(signature, 'base64url');
      const expected = sign(payload);
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected) || signature !== supplied.toString('base64url')) return null;

      let data: unknown;
      try {
        data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      } catch {
        // A malformed continuation uses the ordinary from-start read.
        return null;
      }
      const parsed = checkpointSchema.safeParse(data);
      if (!parsed.success) return null;
      const { attachmentId, sha256, size, ...checkpoint } = parsed.data;
      const { delimiter, row, offset, encoding } = checkpoint;
      // Older .txt/.log windows signed their default 'none' without provenance.
      const detectedDelimiter = checkpoint.detectedDelimiter ?? (request.delimiter === undefined && delimiter === 'none');
      const matchesDelimiter = request.delimiter === undefined ? detectedDelimiter : delimiter === request.delimiter;
      if (attachmentId !== file.attachmentId || sha256 !== file.sha256 || size !== file.size ||
          !matchesDelimiter || row !== request.from || offset >= file.size ||
          (request.encoding !== undefined && encoding !== request.encoding)) return null;

      return { row, offset, encoding, delimiter, detectedDelimiter };
    },
  };
}
