import { z } from 'zod';

import { fileDeleteReason } from './core/file-delete-reason.js';
import { unsafeText } from './core/text-safety.js';

export { PROJECT_MATERIAL_UPLOAD_PROFILE } from './core/enums/attachments.js';
export const PROJECT_MATERIALS_PER_ATTACH = 10;

export interface ProjectMaterial {
  id: string;
  name: string;
  sizeBytes: number;
  mimeType: string;
  uploadedByActorId: string;
  linkedAt: string;
}

export interface ProjectMaterials {
  rows: ProjectMaterial[];
}

/** Project material reasons use the same body rule after checking that the input can round-trip as text. */
export const projectMaterialDeleteReason = z.string({ required_error: 'malformed', invalid_type_error: 'malformed' })
  .refine(value => !unsafeText(value), { message: 'malformed' }).pipe(fileDeleteReason);
