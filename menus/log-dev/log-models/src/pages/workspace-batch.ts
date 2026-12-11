import type { UploadedFile } from '@ap/contracts';

type StoredFile = Pick<UploadedFile, 'id' | 'name'>;
export type WorkspaceBatch = { expected: number; rejected: boolean; files: StoredFile[] };

export function admitWorkspaceBatch(batch: WorkspaceBatch, save: (files: StoredFile[]) => void) {
  if (!batch.rejected && batch.expected > 0 && batch.files.length === batch.expected) save(batch.files);
}
