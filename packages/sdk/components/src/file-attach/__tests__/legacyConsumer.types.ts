// eslint-disable-next-line no-restricted-imports -- Compile this consumer fixture through the public package export.
import {
  StatusChangeControl,
  type FileAttachmentRegionProps,
  type FileAttachmentsOptions,
  type StatusChangeControlProps,
  type StatusChangeResult,
} from '@ap/components';
import type { UploadedFile } from '@ap/contracts';
import type { ComponentProps } from 'react';

const receipt: UploadedFile = { id: 'receipt', name: 'rows.csv', size: 10, mimeType: 'text/csv' };
export const link: FileAttachmentRegionProps<{ id: string; fileName: string; sizeBytes: number }>['link'] = {
  attach: () => {},
  pending: false,
  failures: [
    { kind: 'retryable', file: receipt, retry: () => {} },
    { kind: 'refused', file: receipt, reason: { ko: '확인 필요', en: 'Check the file' } },
  ],
};

export const options: FileAttachmentsOptions = {
  files: [], canCite: false, draft: null, updateDraft: () => {},
  fetchPreview: () => Promise.reject(new Error('Preview unavailable')),
  linkFile: () => Promise.reject(new Error('Link unavailable')),
  linkPending: false,
};

export function readResult(result: StatusChangeResult) {
  if (result === 'ok' || result === 'conflict') return {};
  return result.fieldErrors;
}

const submit: StatusChangeControlProps['onSubmit'] = async () => ({ fieldErrors: { reason: 'Required' } });
export const namedProps: StatusChangeControlProps = { current: { label: 'Open', tone: 'neutral' }, targets: [], onSubmit: submit };
export const derivedProps: ComponentProps<typeof StatusChangeControl> = namedProps;
