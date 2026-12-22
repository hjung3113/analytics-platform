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
